/**
 * 参考模板视觉 DNA 提取器：
 * - 从所选模板（含原生导入 PPTX 模板）中提取真实配色、封面/章节/内容底图、文字明暗对比、卡片与版式风格特征；
 * - 从模板素材目录中挑选最具代表性的视觉参考图（转为 base64 inlineData），供生图模型进行风格对齐（Style Conditioning），
 *   确保 AI 自由设计的页面和生成的插图/图标与用户所选参考模板保持高度一致的视觉语言。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { GradientFill, Slide, Template } from '@pptw/core';
import { ASSET_DIR } from '../config';

export interface TemplateBgSpec {
  image?: string;
  color?: string;
  gradient?: GradientFill;
  textTone: 'dark' | 'light';
}

export interface StyleReferenceImage {
  mimeType: string;
  dataBase64: string;
  label: string;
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
  referenceImages: StyleReferenceImage[];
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
  // 优先看页面标题/正文实际使用的文字颜色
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
  // 某些原生 PPTX 模板把整页底图放成最底层全幅 image 元素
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

function resolveAssetDiskPath(url: string): string | null {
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

function pickTemplateReferenceImages(template: Template, maxImages = 2): StyleReferenceImage[] {
  const media = template.mediaAssets ?? [];
  if (!media.length) return [];

  // 过滤出适合作为风格参考的位图（排除极小图标和过大文件），优先选宽高适中的插图/封面底图
  const scored = media
    .map((m) => {
      const diskPath = resolveAssetDiskPath(m.url);
      if (!diskPath) return null;
      const mimeType = mimeFromExt(diskPath);
      if (!mimeType) return null;
      let size = 0;
      try {
        size = fs.statSync(diskPath).size;
      } catch {
        return null;
      }
      if (size < 2048 || size > 2_600_000) return null;
      const w = m.width ?? 800;
      const h = m.height ?? 600;
      const area = w * h;
      // 优先选择封面底图或主插图（面积适中、清晰度高）
      let score = 0;
      if (area >= 200_000 && area <= 4_500_000) score += 40;
      else if (area >= 60_000) score += 20;
      if (w >= 400 && h >= 300) score += 20;
      if (size <= 900_000) score += 15;
      // 如果封面页直接引用了该图，大幅加分
      const cover = template.nativeSlides?.[0]?.slide;
      if (cover && (cover.background?.image === m.url || cover.elements.some((e) => e.type === 'image' && e.src === m.url))) {
        score += 50;
      }
      return { m, diskPath, mimeType, score, isWide: w / Math.max(1, h) > 1.35 };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.score - a.score);

  const picked: StyleReferenceImage[] = [];
  const usedUrls = new Set<string>();
  for (const item of scored) {
    if (picked.length >= maxImages) break;
    if (usedUrls.has(item.m.url)) continue;
    // 若已选了一张宽幅底图，第二张优先选非宽幅插图/图标，提供更全面的风格线索
    if (picked.length === 1 && scored.length > 2 && item.isWide && scored.some((s) => !usedUrls.has(s.m.url) && !s.isWide)) {
      continue;
    }
    try {
      const dataBase64 = fs.readFileSync(item.diskPath).toString('base64');
      picked.push({
        mimeType: item.mimeType,
        dataBase64,
        label: item.m.name,
      });
      usedUrls.add(item.m.url);
    } catch {
      /* ignore unreadable */
    }
  }
  return picked;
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

export function extractTemplateVisualDNA(template: Template): TemplateVisualDNA {
  const nativeSlides = template.nativeSlides ?? [];
  const dominantColors = extractDominantColors(template);
  const styleKeywords = inferStyleKeywords(template);
  const referenceImages = pickTemplateReferenceImages(template, 2);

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
    referenceImages,
  };
}
