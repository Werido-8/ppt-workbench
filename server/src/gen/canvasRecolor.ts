/**
 * 「主色换成蓝色」这类纯换色指令在本地完成：只旋转主色色相，保留明度、饱和度与警示色，不调用模型。
 * 只识别句式明确的换色要求；带其他修改内容的一律返回 null，交给模型处理。
 */
const HUES: Record<string, number> = { 红: 2, 橙: 26, 绿: 152, 青: 180, 蓝: 217, 紫: 266 };
const SCOPE = '(?:所有页面统一修改|重新生成整份幻灯片|第\\s*(?:\\d+|[一二两三四五六七八九十])\\s*页(?:重新生成)?)[：:，,]?\\s*';
const RECOLOR_RE = new RegExp(
  `^(?:${SCOPE})?(?:请|麻烦|帮我)?(?:把|将)?(?:整套|整份|所有页面?|全部页面?|每一?页|各页|本页|当前页|这一?页|第\\s*(?:\\d+|[一二两三四五六七八九十])\\s*页|封面|首页)?(?:PPT|幻灯片)?的?(?:整体)?(?:主色调?|主题色|配色|色调)(?:都|统一|全部)*(?:从[^，。]{1,4}色?)?(?:换|改|调|变|调整|更换|修改)(?:成|为|到)?(#[0-9a-f]{6}|[红橙绿青蓝紫])(?:色|色系|系|色调)?(?:吧|一下)?[。！!]?$`,
  'i',
);

type Hsl = [number, number, number];

function rgbToHsl(r: number, g: number, b: number): Hsl {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const h = max === R ? ((G - B) / d + 6) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

function hslToRgb([h, s, l]: Hsl): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const parseHex = (hex: string): [number, number, number] => {
  const h = hex.length === 4 ? hex.slice(1).replace(/./g, '$&$&') : hex.slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};
const toHex = (rgb: number[]) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const hueGap = (a: number, b: number) => ((b - a + 540) % 360) - 180;

// 跳过 url(#id) 与 href="#id"，避免改坏 SVG 渐变引用
const COLOR_RE = /(url\(\s*["']?|href=["'])?(#[0-9a-f]{6}\b|#[0-9a-f]{3}\b)|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi;
/** 只处理标签内部，正文里出现的「#123」不受影响 */
const inTags = (html: string, fn: (s: string) => string) => html.replace(/<[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi, fn);

/** 识别纯换色指令，返回目标色（色名或十六进制） */
export function parseRecolorTarget(prompt: string): string | null {
  return prompt.trim().match(RECOLOR_RE)?.[1] ?? null;
}

/** 按目标色替换主色系；找不到明确主色或无需变化时返回 null */
export function recolorHtml(slides: string[], css: string, target: string): { slides: string[]; css: string } | null {
  const targetHue = target.startsWith('#') ? rgbToHsl(...parseHex(target)) : null;
  if (targetHue && targetHue[1] < 0.15) return null; // 黑白灰没有色相，交给模型
  const toHue = targetHue ? targetHue[0] : HUES[target];

  const counts = new Map<string, number>();
  const count = (s: string) => {
    for (const m of s.matchAll(COLOR_RE)) {
      if (m[1]) continue;
      const rgb = m[2] ? parseHex(m[2]) : ([+m[3], +m[4], +m[5]] as [number, number, number]);
      if (Math.max(...rgb) - Math.min(...rgb) >= 60) counts.set(toHex(rgb), (counts.get(toHex(rgb)) ?? 0) + 1);
    }
    return s;
  };
  slides.forEach((s) => inTags(s, count));
  count(css);
  const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!main) return null;
  const fromHue = rgbToHsl(...parseHex(main))[0];
  const shift = hueGap(fromHue, toHue);
  if (Math.abs(shift) < 6 && !targetHue) return null;

  const convert = (rgb: [number, number, number]): [number, number, number] | null => {
    if (targetHue && toHex(rgb) === main) return parseHex(target);
    if (Math.max(...rgb) - Math.min(...rgb) < 6) return null;
    const [h, s, l] = rgbToHsl(...rgb);
    return Math.abs(hueGap(fromHue, h)) <= 35 ? hslToRgb([(h + shift + 360) % 360, s, l]) : null;
  };
  let changed = 0;
  const apply = (s: string) =>
    s.replace(COLOR_RE, (all: string, ref: string | undefined, hex: string | undefined, r: string, g: string, b: string) => {
      if (ref) return all;
      const next = convert(hex ? parseHex(hex) : [+r, +g, +b]);
      if (!next) return all;
      changed++;
      return hex ? toHex(next) : `${all.slice(0, all.indexOf('(') + 1)}${next.join(',')}`;
    });
  const out = { slides: slides.map((s) => inTags(s, apply)), css: apply(css) };
  return changed ? out : null;
}
