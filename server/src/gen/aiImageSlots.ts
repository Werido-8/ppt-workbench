/**
 * 直出画布「声明式 AI 配图占位」解析与回填：
 * 模型只输出 <div data-ai-image ...> 占位块，本模块在文本完成后并发生图并替换为普通 <img>，
 * 单张失败、超时、超额或未配置生图模型时降级为渐变图标块或直接移除，绝不留下破图或空框。
 */
import { explainModelError } from '@pptw/core';
import type { LlmUsage } from '../llm';
import { generateProjectImage, IMAGE_ASPECT_RATIOS, type GeneratedImageAsset, type ImageAspectRatio, type ImageKind } from './imageGen';
import type { StyleReferenceImage } from './templateStyle';

const SLOT_KINDS = ['hero-right', 'isometric-white', 'banner-top', 'ambient-bg', 'illustration'] as const;
type SlotKind = (typeof SLOT_KINDS)[number];

/** 单张生图最长等待时间；各张并发执行，因此也是回填阶段的总时长上限 */
const SLOT_TIMEOUT_MS = 80_000;

export interface AiImageSlot {
  start: number;
  end: number;
  kind: SlotKind;
  prompt: string;
  ratio?: ImageAspectRatio;
  icon: string;
  style: string;
  className: string;
  /** 模型误放进占位块里的可编辑文字，需要保留 */
  inner: string;
}

// 逐个跳过带引号的属性值，避免 prompt 里的 ">" 提前截断标签
const OPEN_TAG_RE = /<(div|img)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

function readAttr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return (m?.[1] ?? m?.[2] ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 从开始标签之后向后配对 </div>；未闭合时返回 null */
function findDivEnd(html: string, from: number): { innerEnd: number; end: number } | null {
  const re = /<div\b(?:[^>"']|"[^"]*"|'[^']*')*>|<\/div\s*>/gi;
  re.lastIndex = from;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) return { innerEnd: m.index, end: m.index + m[0].length };
  }
  return null;
}

export function findAiImageSlots(html: string): AiImageSlot[] {
  const slots: AiImageSlot[] = [];
  const re = new RegExp(OPEN_TAG_RE.source, OPEN_TAG_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[2];
    if (!/(?:^|\s)data-ai-image(?:\s|=|\/|$)/i.test(attrs)) continue;
    const openEnd = m.index + m[0].length;
    const close = m[1].toLowerCase() === 'div' ? findDivEnd(html, openEnd) : null;
    const end = close?.end ?? openEnd;
    const inner = close ? html.slice(openEnd, close.innerEnd).trim() : '';
    const kind = readAttr(attrs, 'data-kind').toLowerCase();
    const ratio = readAttr(attrs, 'data-ratio').replace(/\s/g, '');
    const icon = readAttr(attrs, 'data-icon');
    slots.push({
      start: m.index,
      end,
      kind: (SLOT_KINDS as readonly string[]).includes(kind) ? (kind as SlotKind) : 'illustration',
      prompt: readAttr(attrs, 'data-prompt').slice(0, 1200),
      ...((IMAGE_ASPECT_RATIOS as readonly string[]).includes(ratio) ? { ratio: ratio as ImageAspectRatio } : {}),
      icon: /^fa-(?:solid|regular|brands) fa-[a-z0-9-]+$/.test(icon) ? icon : 'fa-solid fa-cubes',
      style: readAttr(attrs, 'style'),
      className: readAttr(attrs, 'class'),
      inner: /contenteditable|<h[1-4]\b/i.test(inner) ? inner : '',
    });
    re.lastIndex = end;
  }
  return slots;
}

function parseStyle(style: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const decl of style.split(/;(?![^(]*\))/)) {
    const at = decl.indexOf(':');
    if (at > 0) out.set(decl.slice(0, at).trim().toLowerCase(), decl.slice(at + 1).trim());
  }
  return out;
}

const BOX_DECOR_RE = /^(?:background|border(?!-radius)|box-shadow|outline|padding|display|align-items|justify-content|flex-direction|gap|color|font|text-align|overflow|opacity|filter|backdrop-filter|mix-blend-mode)/;

/** 只保留占位块的定位与尺寸：底色、描边等占位外观会在羽化图片四周露出方框 */
function buildWrapperStyle(slot: AiImageSlot): { style: string; radius: string; fillsBox: boolean } {
  const css = parseStyle(slot.style);
  const radius = css.get('border-radius') ?? '';
  for (const key of [...css.keys()]) if (BOX_DECOR_RE.test(key) || key === 'border-radius') css.delete(key);
  const positioned = css.has('position') && css.get('position') !== 'static';
  // 定位可能写在 class 里，此时不能用内联 relative 覆盖它
  const fillsBox = positioned || !slot.className;
  if (!positioned && fillsBox) css.set('position', 'relative');
  const hasHeight = css.has('height') || css.has('inset') || (css.has('top') && css.has('bottom')) || css.has('aspect-ratio');
  if (!hasHeight && !slot.className) css.set('aspect-ratio', (slot.ratio ?? '16:9').replace(':', ' / '));
  if (slot.kind === 'ambient-bg') css.set('pointer-events', 'none');
  return { style: [...css].map(([k, v]) => `${k}:${v}`).join(';'), radius, fillsBox };
}

/** 遮罩均为单层渐变，与 htmlToDeck.ts 的 Canvas 烘焙能力一致，导出 PPTX 时不会露出矩形边 */
const KIND_IMG_STYLE: Record<SlotKind, string> = {
  'hero-right': 'mask-image:linear-gradient(to right, transparent 0%, #000 30%);-webkit-mask-image:linear-gradient(to right, transparent 0%, #000 30%);',
  'isometric-white':
    'mask-image:radial-gradient(ellipse closest-side at 50% 50%, #000 74%, transparent 100%);-webkit-mask-image:radial-gradient(ellipse closest-side at 50% 50%, #000 74%, transparent 100%);',
  'banner-top': 'mask-image:linear-gradient(to bottom, #000 58%, transparent 100%);-webkit-mask-image:linear-gradient(to bottom, #000 58%, transparent 100%);',
  'ambient-bg': 'opacity:0.32;pointer-events:none;',
  illustration: '',
};

const fadeEdge = (from: 'left' | 'right') => {
  const g = `linear-gradient(to ${from}, transparent 0%, #000 45%)`;
  return `mask-image:${g};-webkit-mask-image:${g};`;
};

/**
 * hero-right 只渐隐左缘；若没有贴满上、下、右三边，会露出矩形边框，此时改用四周羽化。
 * ambient-bg 本为全幅背景；只占左半或右半时，靠内的一侧要渐隐，否则与留白之间是一刀切。
 */
function imageStyle(slot: AiImageSlot): string {
  if (slot.kind !== 'hero-right' && slot.kind !== 'ambient-bg') return KIND_IMG_STYLE[slot.kind];
  const css = parseStyle(slot.style);
  const px = (k: string) => (/^-?[\d.]+(?:px)?$/.test(css.get(k) ?? '') ? parseFloat(css.get(k)!) : null);
  const [left, top, width, height, right] = ['left', 'top', 'width', 'height', 'right'].map(px);
  if (slot.kind === 'ambient-bg') {
    if (width === null || width >= 1278) return KIND_IMG_STYLE['ambient-bg'];
    // 渐变方向写的是“朝哪边变实”：贴左放的图右缘透明，贴右放的图左缘透明
    const fade = left !== null && left <= 2 ? fadeEdge('left') : (right !== null && right <= 2) || (left !== null && left + width >= 1278) ? fadeEdge('right') : '';
    return KIND_IMG_STYLE['ambient-bg'] + fade;
  }
  if (width === null || height === null || top === null || (left === null && right === null)) return KIND_IMG_STYLE['hero-right'];
  const bleeds = top <= 2 && top + height >= 718 && (right !== null ? right <= 2 : left! + width >= 1278);
  return KIND_IMG_STYLE[bleeds ? 'hero-right' : 'isometric-white'];
}

function renderFilledSlot(slot: AiImageSlot, url: string): string {
  const box = buildWrapperStyle(slot);
  const place = box.fillsBox ? 'position:absolute;inset:0;' : 'display:block;';
  const radius = slot.kind === 'illustration' ? `border-radius:${box.radius || '14px'};` : '';
  const cls = slot.className ? ` class="${escapeAttr(slot.className)}"` : '';
  const img = `<img src="${url}" alt="AI 配图" style="${place}width:100%;height:100%;object-fit:cover;${radius}${imageStyle(slot)}">`;
  return `<div${cls} style="${escapeAttr(box.style)}">${img}${slot.inner}</div>`;
}

/** 装饰性槽位直接移除；承担版面主体的槽位换成浅色渐变加图标，避免页面缺一块 */
function renderFallbackSlot(slot: AiImageSlot, accent: string): string {
  if (slot.kind === 'ambient-bg' || slot.kind === 'banner-top') return slot.inner;
  const box = buildWrapperStyle(slot);
  const cls = slot.className ? ` class="${escapeAttr(slot.className)}"` : '';
  const [r, g, b] = hexToRgb(accent);
  const panel = `display:flex;align-items:center;justify-content:center;border-radius:${box.radius || '20px'};background:linear-gradient(135deg, rgba(${r},${g},${b},0.16) 0%, rgba(${r},${g},${b},0.04) 100%);`;
  return `<div${cls} style="${escapeAttr(`${box.style};${panel}`)}"><i class="${slot.icon}" style="font-size:88px;color:${accent};"></i>${slot.inner}</div>`;
}

function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/** 从页面 HTML 提取底色与强调色，让生成图片的底色与页面贴合、配色与整套一致 */
export function extractSlidePalette(slideHtml: string, headCss = ''): { background: string; dark: boolean; accents: string[] } {
  const rootStyle = slideHtml.match(/<div\b[^>]*\bslide-container\b[^>]*>/i)?.[0] ?? '';
  const bgDecl =
    rootStyle.match(/background(?:-color|-image)?\s*:\s*([^;"]+)/i)?.[1] ??
    headCss.match(/\.slide-container[^{]*\{[^}]*background(?:-color|-image)?\s*:\s*([^;}]+)/i)?.[1] ??
    '';
  const background = (bgDecl.match(/#[0-9a-f]{6}\b/i)?.[0] ?? '#FFFFFF').toUpperCase();
  const [r, g, b] = hexToRgb(background);
  const dark = (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.4;
  const counts = new Map<string, number>();
  for (const raw of `${slideHtml}\n${headCss}`.match(/#[0-9a-f]{6}\b/gi) ?? []) {
    const hex = raw.toUpperCase();
    const rgb = hexToRgb(hex);
    // 只统计有明显色相的颜色，排除黑白灰文字与底色
    if (Math.max(...rgb) - Math.min(...rgb) >= 60) counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  const accents = [...counts.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 3).map(([h]) => h);
  return { background, dark, accents };
}

/** 统计整套中已有的自动生成图片（文件名由 imageGen.ts 以 ai- 前缀落盘） */
export function listAiImageUrls(html: string): string[] {
  return Array.from(new Set(html.match(/\/assets\/[^"'\s)]+\/ai-[\w-]+\.(?:png|jpe?g|webp)/gi) ?? []));
}

export interface HydrateResult {
  slides: string[];
  generated: number;
  failed: number;
  usages: LlmUsage[];
  /** 首个失败原因，用于告诉用户为什么没有配图 */
  error?: string;
}

export function imageFailureNotice(r: Pick<HydrateResult, 'failed' | 'error'>): string {
  const why = r.error ?? '未知原因';
  return r.failed ? `有 ${r.failed} 张配图生成失败，已用图标代替（${explainModelError(why)?.title ?? why.slice(0, 160)}）。可稍后对该页说“配一张图”重试。` : '';
}

export async function hydrateAiImageSlots(opts: {
  projectId: string;
  slides: string[];
  maxImages: number;
  headCss?: string;
  referenceImages?: StyleReferenceImage[];
  signal?: AbortSignal;
  onProgress?: (text: string) => void;
  /** 测试注入点；默认调用真实生图模型 */
  generate?: (o: Parameters<typeof generateProjectImage>[0]) => Promise<GeneratedImageAsset | null>;
}): Promise<HydrateResult> {
  const generate = opts.generate ?? generateProjectImage;
  const pages = opts.slides.map((html) => ({ html, slots: findAiImageSlots(html), palette: extractSlidePalette(html, opts.headCss) }));
  const result: HydrateResult = { slides: opts.slides, generated: 0, failed: 0, usages: [] };
  if (!pages.some((p) => p.slots.length)) return result;

  // 每页只取第一个有效槽位，按页序占用额度（封面天然优先），其余走降级渲染
  const jobs = pages
    .flatMap((p, page) => {
      const slot = p.slots.find((s) => s.prompt);
      return slot ? [{ page, slot }] : [];
    })
    .slice(0, Math.max(0, opts.maxImages));

  const urls = new Map<AiImageSlot, string>();
  if (jobs.length) opts.onProgress?.(`排版已完成，正在绘制 ${jobs.length} 张配图…`);
  let finished = 0;
  await Promise.all(
    jobs.map(async ({ page, slot }) => {
      const { palette } = pages[page];
      const css = parseStyle(slot.style);
      const timeout = AbortSignal.timeout(SLOT_TIMEOUT_MS);
      try {
        const asset = await generate({
          projectId: opts.projectId,
          prompt: slot.prompt,
          kind: slot.kind,
          aspectRatio: slot.ratio,
          width: parseFloat(css.get('width') ?? '') || undefined,
          height: parseFloat(css.get('height') ?? '') || undefined,
          palette,
          referenceImages: opts.referenceImages,
          signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        });
        if (!asset) throw new Error('未配置生图模型');
        urls.set(slot, asset.url);
        result.generated++;
        if (asset.usage) result.usages.push(asset.usage);
      } catch (e) {
        result.failed++;
        result.error ??= timeout.aborted ? '生图超时' : (e as Error).message;
        if (!opts.signal?.aborted) console.warn(`[canvas] 第 ${page + 1} 个页面配图失败，已降级：${(e as Error).message}`);
      }
      finished++;
      opts.onProgress?.(`配图绘制中（${finished} / ${jobs.length}）…`);
    }),
  );

  result.slides = pages.map(({ html, slots, palette }) => {
    let out = html;
    for (const slot of [...slots].reverse()) {
      const url = urls.get(slot);
      const next = url ? renderFilledSlot(slot, url) : renderFallbackSlot(slot, palette.accents[0] ?? '#2563EB');
      out = out.slice(0, slot.start) + next + out.slice(slot.end);
    }
    return out;
  });
  return result;
}
