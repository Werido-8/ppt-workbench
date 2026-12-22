/**
 * 视觉 DNA 与多模态素材提取器（支持「参考模板」与「用户自传参考图」两条链路）：
 * - 从所选模板（含原生导入 PPTX 模板）中提取真实配色、封面/章节/内容底图、文字明暗对比、全量素材用途目录，
 *   并按字节预算与去重策略收集极具代表性的模板图片/图标（供多模态大模型与生图模型直接“看图”学习风格并复用素材 URL）；
 * - 若未选择模板，则把用户上传的风格参考图与内容图同样转化为多模态 ImagePart 与视觉目录，传给大模型统筹风格与配图。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GradientFill, NativeTemplateSlide, Slide, Template, Theme } from '@pptw/core';
import { ASSET_DIR } from '../config';
import { imageSize } from '../export/imageSize';
import type { ImagePart } from '../llm';

export interface TemplateBgSpec {
  image?: string;
  color?: string;
  gradient?: GradientFill;
  textTone: 'dark' | 'light';
}

export interface StyleReferenceImage extends ImagePart {
  url?: string;
}

export interface VisualAssetEntry {
  url: string;
  name: string;
  width: number;
  height: number;
  sizeBytes: number;
  roleHint: string;
}

export interface TemplateVisualDNA {
  templateId: string;
  templateName: string;
  dominantColors: string[];
  coverBg?: TemplateBgSpec;
  sectionBg?: TemplateBgSpec;
  contentBg?: TemplateBgSpec;
  slideStyleGuide: string;
  illustrationStyleGuide: string;
  assetManifest: VisualAssetEntry[];
  assetManifestText: string;
  /** 风格分析阶段与生图阶段使用的全套精选模板/参考图像 */
  referenceImages: StyleReferenceImage[];
  /** 并发逐页生成阶段使用的轻量级视觉参考子集（控制每页请求体积） */
  slideReferenceImages: StyleReferenceImage[];
}

function hexLuminance(hex: string): number {
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function isSaturatedColor(hex: string): boolean {
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min >= 28 && max >= 40 && min <= 225;
}

function resolveColorHex(ref: string | null | undefined, template: Template): string | null {
  if (!ref || typeof ref !== 'string') return null;
  if (ref.startsWith('theme:')) {
    const key = ref.slice(6) as keyof Template['theme']['colors'];
    const c = template.theme.colors[key];
    return c ? c.replace(/^#/, '').toUpperCase() : null;
  }
  const clean = ref.replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(clean) ? clean : null;
}

function inferTextTone(slide: Slide, template: Template): 'dark' | 'light' {
  const textEls = slide.elements.filter((e) => e.type === 'text' && e.text.trim().length >= 2);
  let lightCount = 0;
  let darkCount = 0;
  for (const el of textEls) {
    if (el.type !== 'text') continue;
    const hex = resolveColorHex(el.style?.color, template);
    if (!hex) continue;
    if (hexLuminance(hex) > 0.65) lightCount++;
    else darkCount++;
  }
  if (lightCount > darkCount) return 'light';
  if (darkCount > 0) return 'dark';
  const bgHex = resolveColorHex(slide.background?.color, template);
  if (bgHex && hexLuminance(bgHex) < 0.42) return 'light';
  return 'dark';
}

function extractSlideBgSpec(slide: Slide | undefined, template: Template): TemplateBgSpec | undefined {
  if (!slide) return undefined;
  const textTone = inferTextTone(slide, template);
  if (slide.background?.image) {
    return { image: slide.background.image, textTone };
  }
  const fullBleedImg = slide.elements.find(
    (e) => e.type === 'image' && e.w >= 1120 && e.h >= 620 && e.x <= 80 && e.y <= 50,
  );
  if (fullBleedImg && fullBleedImg.type === 'image') {
    return { image: fullBleedImg.src, textTone };
  }
  if (slide.background?.gradient) {
    return { gradient: slide.background.gradient, textTone };
  }
  if (slide.background?.color) {
    return { color: slide.background.color, textTone };
  }
  return undefined;
}

export function resolveAssetDiskPath(url: string): string | null {
  if (!url.startsWith('/assets/')) return null;
  const rel = url.slice('/assets/'.length).replace(/^\/+/, '');
  const full = path.resolve(ASSET_DIR, rel);
  if (!full.startsWith(path.resolve(ASSET_DIR))) return null;
  return fs.existsSync(full) ? full : null;
}

function mimeFromExt(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return null;
}

/** 扫描并读取本地图片 URL 列表为多模态 ImagePart（自动去重、跳过过大文件、控制总字节数） */
export function loadVisualImagesFromItems(
  items: { url: string; label?: string; priority?: number }[],
  opts: { maxCount?: number; maxTotalBytes?: number; maxSingleBytes?: number } = {},
): StyleReferenceImage[] {
  const maxCount = opts.maxCount ?? 10;
  const maxTotalBytes = opts.maxTotalBytes ?? 7_500_000;
  const maxSingleBytes = opts.maxSingleBytes ?? 3_200_000;

  const sorted = [...items].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const out: StyleReferenceImage[] = [];
  const seenUrls = new Set<string>();
  const seenHashes = new Set<string>();
  let totalBytes = 0;

  for (const it of sorted) {
    if (out.length >= maxCount) break;
    if (!it.url || seenUrls.has(it.url)) continue;
    const diskPath = resolveAssetDiskPath(it.url);
    if (!diskPath) continue;
    const mimeType = mimeFromExt(diskPath);
    if (!mimeType) continue;
    let buf: Buffer;
    try {
      const st = fs.statSync(diskPath);
      if (st.size < 256 || st.size > maxSingleBytes) continue;
      if (totalBytes + st.size > maxTotalBytes && out.length > 0) continue;
      buf = fs.readFileSync(diskPath);
    } catch {
      continue;
    }
    const hash = crypto.createHash('sha1').update(buf).digest('hex');
    if (seenHashes.has(hash)) continue;
    seenUrls.add(it.url);
    seenHashes.add(hash);
    totalBytes += buf.byteLength;
    out.push({
      url: it.url,
      mimeType,
      dataBase64: buf.toString('base64'),
      label: it.label || path.basename(diskPath),
    });
  }
  return out;
}

function buildTemplateAssetManifest(template: Template): {
  manifest: VisualAssetEntry[];
  candidates: { url: string; label: string; priority: number }[];
} {
  const media = template.mediaAssets ?? [];
  const usageMap = new Map<string, { roles: Set<string>; archetypes: Set<string>; maxW: number; maxH: number }>();

  for (const ns of template.nativeSlides ?? []) {
    const arch = ns.archetype || (ns.index === 0 ? 'cover' : 'content');
    if (ns.slide.background?.image) {
      const u = ns.slide.background.image;
      const cur = usageMap.get(u) ?? { roles: new Set(), archetypes: new Set(), maxW: 1280, maxH: 720 };
      cur.roles.add('页面背景底图');
      cur.archetypes.add(arch);
      usageMap.set(u, cur);
    }
    for (const el of ns.slide.elements) {
      if (el.type !== 'image') continue;
      const cur = usageMap.get(el.src) ?? { roles: new Set(), archetypes: new Set(), maxW: 0, maxH: 0 };
      cur.maxW = Math.max(cur.maxW, Math.round(el.w));
      cur.maxH = Math.max(cur.maxH, Math.round(el.h));
      cur.archetypes.add(arch);
      if (el.w >= 1120 && el.h >= 620) cur.roles.add('全幅背景底图');
      else if (el.w <= 140 && el.h <= 140) cur.roles.add('精致小图标/角标');
      else if (el.role === 'decoration') cur.roles.add('模板视觉装饰图');
      else cur.roles.add('内容插图');
      usageMap.set(el.src, cur);
    }
  }

  const manifest: VisualAssetEntry[] = [];
  const candidates: { url: string; label: string; priority: number }[] = [];

  for (const m of media) {
    const disk = resolveAssetDiskPath(m.url);
    let sizeBytes = 0;
    let w = m.width ?? 0;
    let h = m.height ?? 0;
    if (disk) {
      try {
        const st = fs.statSync(disk);
        sizeBytes = st.size;
        if (!w || !h) {
          const dim = imageSize(fs.readFileSync(disk));
          if (dim) {
            w = dim.w;
            h = dim.h;
          }
        }
      } catch {
        /* ignore */
      }
    }
    const usage = usageMap.get(m.url);
    const archList = usage ? [...usage.archetypes].slice(0, 3).join('/') : '';
    const roleDesc = usage && usage.roles.size ? [...usage.roles].join('·') : w <= 320 && h <= 320 ? '模板图标/装饰素材' : '模板插图/背景';
    const roleHint = archList ? `${roleDesc}（用于 ${archList}）` : roleDesc;

    manifest.push({ url: m.url, name: m.name, width: w, height: h, sizeBytes, roleHint });

    let priority = 10;
    if (usage?.archetypes.has('cover')) priority += 60;
    if (usage?.roles.has('页面背景底图') || usage?.roles.has('全幅背景底图')) priority += 40;
    if (usage?.roles.has('内容插图') || usage?.roles.has('模板视觉装饰图')) priority += 35;
    if (usage?.roles.has('精致小图标/角标') || (w > 0 && w <= 320 && h <= 320)) priority += 22;
    if (sizeBytes > 0 && sizeBytes <= 900_000) priority += 12;

    candidates.push({
      url: m.url,
      label: `${m.name} (${roleHint}, url=${m.url})`,
      priority,
    });
  }

  return { manifest, candidates };
}

function formatManifestText(manifest: VisualAssetEntry[], maxEntries = 36): string {
  if (!manifest.length) return '';
  return manifest
    .slice(0, maxEntries)
    .map((m) => `- url="${m.url}" | ${m.name} | ${m.width || '?'}x${m.height || '?'} | ${m.roleHint}`)
    .join('\n');
}

function extractDominantColors(template: Template): string[] {
  const freq = new Map<string, number>();
  const add = (hex: string | null, weight = 1) => {
    if (!hex || !isSaturatedColor(hex)) return;
    freq.set(hex, (freq.get(hex) ?? 0) + weight);
  };

  add(resolveColorHex(template.theme.colors.primary, template), 3);
  add(resolveColorHex(template.theme.colors.accent, template), 3);
  add(resolveColorHex(template.theme.colors.secondary, template), 2);

  for (const ns of (template.nativeSlides ?? []).slice(0, 12)) {
    for (const el of ns.slide.elements) {
      if (el.type === 'shape') {
        add(resolveColorHex(el.fill, template), 2);
        if (el.gradient?.stops) {
          for (const st of el.gradient.stops) add(resolveColorHex(st.color, template), 2);
        }
      } else if (el.type === 'text' && el.role === 'title') {
        add(resolveColorHex(el.style?.color, template), 1);
      }
    }
  }

  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c]) => c);
}

function inferStyleKeywords(template: Template): string {
  const raw = `${template.name} ${template.theme.name} ${template.description ?? ''} ${(template.tags ?? []).join(' ')}`;
  const cues: string[] = [];
  if (/翡翠|翠绿|绿|emerald|jade/i.test(raw)) cues.push('emerald green / jade tech palette');
  if (/磨砂|玻璃|拟态|glass|frost/i.test(raw)) cues.push('frosted glassmorphism cards with translucent soft borders and luminous highlights');
  if (/3d|数字|立体|isometric/i.test(raw)) cues.push('sleek 3D digital / isometric geometric tech aesthetic');
  if (/蓝白|科技|蓝|tech|blue|cyber/i.test(raw)) cues.push('clean blue-and-white futuristic enterprise tech visual style');
  if (/极简|简约|minimal/i.test(raw)) cues.push('minimalist high-whitespace editorial layout');
  if (/商务|政企|深蓝|business|corp/i.test(raw)) cues.push('authoritative executive business aesthetic');
  if (/暖|橙|金|warm|gold/i.test(raw)) cues.push('warm amber/gold accent lighting');
  if (!cues.length) cues.push(`enterprise presentation visual style matching "${template.name}"`);
  return cues.join(', ');
}

/**
 * 提取单个原生模板页的结构化视觉设计蓝图（卡片圆角、阴影、渐变主卡、错落节奏、本页实际用到的模板图片 URL 与坐标），
 * 让自由设计模型真正“照着该模板页的审美与素材复用方式”来排版，而不是画平庸的直角线框。
 */
export function describeNativeSlideBlueprint(proto: NativeTemplateSlide): string {
  const s = proto.slide;
  const shapes = s.elements.filter((e) => e.type === 'shape');
  const images = s.elements.filter((e) => e.type === 'image' && !(e.w >= 1120 && e.h >= 620));
  const charts = s.elements.filter((e) => e.type === 'chart');
  const tables = s.elements.filter((e) => e.type === 'table');

  const roundCards = shapes.filter((e) => e.type === 'shape' && e.shape === 'roundRect' && e.w >= 140 && e.h >= 70);
  const gradCards = shapes.filter((e) => e.type === 'shape' && !!e.gradient && e.w >= 100 && e.h >= 60);
  const circles = shapes.filter((e) => e.type === 'shape' && e.shape === 'ellipse');
  const hasShadow = shapes.some((e) => e.type === 'shape' && !!e.shadow);
  const avgRadius = roundCards.length
    ? Math.round(roundCards.reduce((acc, e) => acc + (e.type === 'shape' ? (e.radius ?? 14) : 14), 0) / roundCards.length)
    : 14;

  // 检测是否存在高低错落卡片节奏（如 06 五阶段敏捷实施路径）
  const cardYs = roundCards.filter((e) => e.h >= 160).map((e) => Math.round(e.y));
  const uniqueYs = [...new Set(cardYs)];
  const isStaggered = uniqueYs.length >= 2 && Math.max(...uniqueYs) - Math.min(...uniqueYs) >= 24 && Math.max(...uniqueYs) - Math.min(...uniqueYs) <= 120;

  const lines: string[] = [
    `本页参考模板原型：「${proto.name}」（页型：${proto.archetype}）`,
    `- 卡片与质感特征：圆角 roundRect（radius≈${avgRadius}px）${hasShadow ? ' + 柔和弥散阴影（无生硬灰边框）' : ''}${gradCards.length ? `，包含 ${gradCards.length} 块主题渐变高亮主卡（白字）与白色悬浮卡形成强视觉对比` : ''}${isStaggered ? '，采用高低错落排列节奏（相邻卡片 y 坐标错开约 36px）' : ''}${circles.length >= 4 ? `，运用 ${circles.length} 个圆形徽章/辐射节点` : ''}`,
  ];

  if (images.length > 0) {
    const imgLines = images.slice(0, 6).map((img) => {
      if (img.type !== 'image') return '';
      const role = img.w >= 200 && img.h >= 100 && img.h <= 220 ? '卡片顶部横幅视觉图' : img.w >= 260 && img.h >= 240 ? '主视觉立体插图（无边框悬浮展示）' : '模板装饰/图标素材';
      return `  * url="${img.src}" (${Math.round(img.w)}x${Math.round(img.h)} at x=${Math.round(img.x)},y=${Math.round(img.y)}) -> ${role}`;
    });
    lines.push(`- 【强烈建议直接复用本参考页的真实模板图片素材】（请用 type="image" 直接引用以下 url，无需套灰色边框）：\n${imgLines.filter(Boolean).join('\n')}`);
  }
  if (charts.length > 0) lines.push(`- 本参考页包含原生图表，如本页有真实数值请优先使用 type="chart" 呈现`);
  if (tables.length > 0) lines.push(`- 本参考页包含原生表格，如本页为清单/对比请优先使用 type="table" 呈现`);

  return lines.join('\n');
}

export function extractTemplateVisualDNA(
  template: Template,
  opts: { maxVisualRefs?: number; maxTotalBytes?: number } = {},
): TemplateVisualDNA {
  const nativeSlides = template.nativeSlides ?? [];
  const dominantColors = extractDominantColors(template);
  const styleKeywords = inferStyleKeywords(template);
  const { manifest, candidates } = buildTemplateAssetManifest(template);

  // 分析与生图阶段：在安全体积内尽量装入模板的全部代表性背景/插图/图标
  const referenceImages = loadVisualImagesFromItems(candidates, {
    maxCount: opts.maxVisualRefs ?? 12,
    maxTotalBytes: opts.maxTotalBytes ?? 7_500_000,
    maxSingleBytes: 3_200_000,
  });
  // 并发单页排版阶段：携带最核心的 5 张模板视觉参考图（封面底图+主插图+典型图标），控制总大小 <= 3MB
  const slideReferenceImages = loadVisualImagesFromItems(candidates, {
    maxCount: 5,
    maxTotalBytes: 3_000_000,
    maxSingleBytes: 2_200_000,
  });

  const coverSlide = nativeSlides[0]?.slide;
  const sectionSlide =
    nativeSlides.find((s) => s.archetype === 'section')?.slide ??
    nativeSlides.find((s, i) => i > 0 && s.slide.background?.image && s.slide.elements.filter((e) => e.type === 'text').length <= 3)?.slide;
  const contentSlide =
    nativeSlides.find((s, i) => i > 0 && s.archetype !== 'section' && s.archetype !== 'cover' && s.archetype !== 'closing')?.slide ??
    nativeSlides[1]?.slide;

  const coverBg = extractSlideBgSpec(coverSlide, template);
  const sectionBg = extractSlideBgSpec(sectionSlide, template);
  const contentBg = extractSlideBgSpec(contentSlide, template);

  const colorList = dominantColors.length
    ? dominantColors.map((c) => `#${c}`).join('、')
    : `#${template.theme.colors.primary}、#${template.theme.colors.accent}`;

  const slideStyleGuide = [
    `参考模板名称：「${template.name}」（主题：${template.theme.name}）`,
    `视觉与材质风格：${styleKeywords}`,
    `模板核心主色与高频视觉色：${colorList}（卡片圆角建议 ${template.style.cardRadius ?? 10}px，卡片风格 ${template.style.cardStyle === 'outline' ? '细描边通透卡片' : '柔和填充卡片'}）`,
    `字体规范：标题 ${template.theme.fonts.heading}，正文 ${template.theme.fonts.body}`,
    coverBg?.image
      ? `底图复用：系统已为封面/章节等页面挂载该参考模板的真实背景图（封面文字建议${coverBg.textTone === 'light' ? '浅色/白色高对比' : '深色高对比'}），请合理利用留白与半透明/纯色卡片确保文字清晰可读，不要用不透明大矩形遮死模板底图。`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const illustrationStyleGuide = [
    `Reference template visual identity: "${template.name}" (${styleKeywords}).`,
    `Strict color harmony: ${colorList}, background tone #${template.theme.colors.background}.`,
    referenceImages.length
      ? 'Match the exact artistic style, lighting, surface texture, and graphic language of the attached template reference image(s).'
      : 'Keep every illustration strictly consistent with the reference template visual style.',
  ].join(' ');

  return {
    templateId: template.id,
    templateName: template.name,
    dominantColors,
    coverBg,
    sectionBg,
    contentBg,
    slideStyleGuide,
    illustrationStyleGuide,
    assetManifest: manifest,
    assetManifestText: formatManifestText(manifest),
    referenceImages,
    slideReferenceImages,
  };
}

/** 当未选用模板、改为上传用户参考图时，从用户上传的图片构建同等视觉 DNA */
export function buildCustomVisualDNA(opts: {
  theme: Theme;
  styleDescription?: string;
  styleImages: { url: string; filename?: string }[];
  contentImages?: { url: string; filename?: string }[];
  visualBlueprint?: string;
}): TemplateVisualDNA {
  const candidates = [
    ...opts.styleImages.map((s, i) => ({
      url: s.url,
      label: `用户风格参考图 #${i + 1}: ${s.filename || path.basename(s.url)}`,
      priority: 100 - i,
    })),
    ...(opts.contentImages ?? []).map((c, i) => ({
      url: c.url,
      label: `用户配图素材 #${i + 1}: ${c.filename || path.basename(c.url)} (url=${c.url})`,
      priority: 40 - i,
    })),
  ];

  const referenceImages = loadVisualImagesFromItems(candidates, {
    maxCount: 8,
    maxTotalBytes: 6_500_000,
    maxSingleBytes: 3_200_000,
  });
  const slideReferenceImages = loadVisualImagesFromItems(candidates, {
    maxCount: 4,
    maxTotalBytes: 3_000_000,
    maxSingleBytes: 2_200_000,
  });

  const manifest: VisualAssetEntry[] = [];
  for (const c of [...opts.styleImages, ...(opts.contentImages ?? [])]) {
    const disk = resolveAssetDiskPath(c.url);
    let w = 0;
    let h = 0;
    let sizeBytes = 0;
    if (disk) {
      try {
        const st = fs.statSync(disk);
        sizeBytes = st.size;
        const dim = imageSize(fs.readFileSync(disk));
        if (dim) {
          w = dim.w;
          h = dim.h;
        }
      } catch {
        /* ignore */
      }
    }
    const isStyle = opts.styleImages.some((s) => s.url === c.url);
    manifest.push({
      url: c.url,
      name: c.filename || path.basename(c.url),
      width: w,
      height: h,
      sizeBytes,
      roleHint: isStyle ? '用户上传风格参考图' : '用户上传内容配图',
    });
  }

  const slideStyleGuide = [
    `自定义视觉参考模式${opts.styleDescription ? `（风格要求：${opts.styleDescription}）` : ''}`,
    opts.visualBlueprint ? `多模态视觉风格解析结论：\n${opts.visualBlueprint}` : '',
    opts.styleImages.length ? `已随请求附上 ${opts.styleImages.length} 张用户参考图，请严格还原参考图里的配色体系、构图呼吸感、卡片质感与视觉元素风格！` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const illustrationStyleGuide = [
    opts.styleDescription ? `Style target: ${opts.styleDescription}.` : '',
    opts.visualBlueprint ? `Visual reference notes: ${opts.visualBlueprint.slice(0, 400)}` : '',
    `Color harmony: primary #${opts.theme.colors.primary}, accent #${opts.theme.colors.accent}, background #${opts.theme.colors.background}.`,
    referenceImages.length ? 'Closely follow the attached user reference image(s) for visual style, lighting, and rendering aesthetic.' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    templateId: 'custom-ref',
    templateName: '参考图自定义视觉风格',
    dominantColors: [opts.theme.colors.primary, opts.theme.colors.accent, opts.theme.colors.secondary],
    slideStyleGuide,
    illustrationStyleGuide,
    assetManifest: manifest,
    assetManifestText: formatManifestText(manifest),
    referenceImages,
    slideReferenceImages,
  };
}
