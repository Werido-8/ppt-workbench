/**
 * 从项目封面底部取一个大致的颜色，给卡片操作区的磨砂当底色。
 * 封面是真实 DOM（iframe 页面、矢量画布或占位封面），这里在几个采样点上按层叠加背景色、渐变和图片，不做整页截图。
 */
type Rgb = [number, number, number];

export interface CoverTint {
  frost: string;
  /** 底色偏深，图标需要用浅色 */
  dark: boolean;
}

const DARK_INK: Rgb = [27, 34, 48];
const LIGHT_INK: Rgb = [255, 255, 255];
const POINTS = [0.24, 0.4, 0.5, 0.6, 0.76].flatMap((x) => [0.8, 0.93].map((y) => [x, y] as const));

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Rgb;

function luminance(c: Rgb) {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 计算样式里的颜色取平均（渐变按各色标平均），返回颜色与不透明度 */
function averageColor(css: string): { rgb: Rgb; a: number } | null {
  const found = [...css.matchAll(/rgba?\(([^)]+)\)/g)].map((m) => m[1].split(/[\s,/]+/).filter(Boolean).map(Number));
  if (!found.length) return null;
  const sum = [0, 0, 0, 0];
  for (const [r, g, b, a = 1] of found) {
    sum[0] += r * a;
    sum[1] += g * a;
    sum[2] += b * a;
    sum[3] += a;
  }
  if (!sum[3]) return null;
  return { rgb: [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]], a: sum[3] / found.length };
}

const GRID = 24;
const pixelCache = new Map<string, Promise<Uint8ClampedArray | null>>();

/** 图片缩成 24×24 后的像素；跨域或加载失败时返回 null */
function imagePixels(src: string) {
  let job = pixelCache.get(src);
  if (!job) {
    job = (async () => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = cv.height = GRID;
      const ctx = cv.getContext('2d')!;
      ctx.drawImage(img, 0, 0, GRID, GRID);
      return ctx.getImageData(0, 0, GRID, GRID).data;
    })().catch(() => null);
    if (pixelCache.size > 60) pixelCache.clear();
    pixelCache.set(src, job);
  }
  return job;
}

export async function sampleCoverTint(cover: HTMLElement): Promise<CoverTint | null> {
  const frame = cover.querySelector('iframe');
  const doc = frame?.contentDocument;
  if (frame && (!doc?.body || doc.readyState !== 'complete')) return null;
  const root = doc ? doc.documentElement : cover;
  const box = doc ? new DOMRect(0, 0, 1280, 720) : cover.getBoundingClientRect();
  if (!box.width || !box.height) return null;

  // 只看够大的层：小图标、文字标签不代表这一片的颜色
  const layers: { rect: DOMRect; color: ReturnType<typeof averageColor>; grad: ReturnType<typeof averageColor>; px: Uint8ClampedArray | null; opacity: number }[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const rect = el.getBoundingClientRect();
    if (rect.width < box.width * 0.2 || rect.height < box.height * 0.08) continue;
    if (rect.bottom < box.top + box.height * 0.78 || rect.top > box.bottom) continue;
    const cs = getComputedStyle(el);
    const opacity = Number(cs.opacity);
    if (cs.visibility === 'hidden' || opacity < 0.05) continue;
    const src = el.tagName === 'IMG' ? (el as HTMLImageElement).currentSrc : cs.backgroundImage.match(/url\("?([^")]+)"?\)/)?.[1];
    const color = averageColor(cs.backgroundColor);
    const grad = averageColor(cs.backgroundImage);
    if (src || color || grad) layers.push({ rect, color, grad, px: src ? await imagePixels(src) : null, opacity });
  }

  let total: Rgb = [0, 0, 0];
  for (const [fx, fy] of POINTS) {
    const x = box.left + box.width * fx;
    const y = box.top + box.height * fy;
    let c: Rgb = [255, 255, 255];
    for (const { rect, color, grad, px, opacity } of layers) {
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
      if (color) c = mix(c, color.rgb, color.a * opacity);
      if (px) {
        const i = (Math.floor(((y - rect.top) / rect.height) * GRID) * GRID + Math.floor(((x - rect.left) / rect.width) * GRID)) * 4;
        c = mix(c, [px[i], px[i + 1], px[i + 2]], (px[i + 3] / 255) * opacity);
      }
      if (grad) c = mix(c, grad.rgb, grad.a * opacity);
    }
    total = [total[0] + c[0], total[1] + c[1], total[2] + c[2]];
  }
  let rgb = total.map((v) => v / POINTS.length) as Rgb;

  // 中间调颜色上图标会看不清，朝同方向调亮或压暗到足够对比
  const dark = contrast(rgb, LIGHT_INK) > contrast(rgb, DARK_INK);
  for (let i = 0; i < 12 && contrast(rgb, dark ? LIGHT_INK : DARK_INK) < 6; i++) rgb = mix(rgb, dark ? [0, 0, 0] : [255, 255, 255], 0.1);
  return { frost: rgb.map(Math.round).join(', '), dark };
}
