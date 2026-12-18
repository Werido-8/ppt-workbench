// 从 pptx 的 theme XML 中提取配色/字体/页面尺寸
import JSZip from 'jszip';
import { assertZipSafe } from '../refs/zipGuard';
import type { ThemeColors, ThemeFonts } from '@pptw/core';

const DEFAULT_FONT = 'Microsoft YaHei';

type RGB = [number, number, number];
const toRgb = (h: string): RGB => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const toHex = (c: RGB) => c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
/** 线性混合：t=0 → a，t=1 → b */
function mix(a: string, b: string, t: number): string {
  const x = toRgb(a), y = toRgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t) as RGB);
}
const lum = (h: string) => { const [r, g, b] = toRgb(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
const dist = (a: string, b: string) => { const x = toRgb(a), y = toRgb(b); return Math.hypot(...x.map((v, i) => v - y[i])) / 441.67; };

function colorOf(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`).exec(xml);
  if (!m) return undefined;
  const v = /<a:srgbClr[^>]*\sval="([0-9a-fA-F]{6})"/.exec(m[1]) ?? /<a:sysClr[^>]*\slastClr="([0-9a-fA-F]{6})"/.exec(m[1]);
  return v?.[1].toUpperCase();
}

function fontOf(xml: string, tag: 'majorFont' | 'minorFont'): string {
  const m = new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`).exec(xml);
  if (!m) return DEFAULT_FONT;
  const ea = /<a:ea\s+typeface="([^"]*)"/.exec(m[1])?.[1]?.trim();
  const latin = /<a:latin\s+typeface="([^"]*)"/.exec(m[1])?.[1]?.trim();
  const pick = ea || latin;
  // 以 "+mn-lt" 之类开头的是主题内部引用，不是真实字体名
  return pick && !pick.startsWith('+') ? pick : DEFAULT_FONT;
}

const xmlAttr = (xml: string, re: RegExp) => re.exec(xml)?.[1];

/** 通过第一个母版的 rels 找到 theme 路径，找不到则退回 theme1.xml */
async function findThemePath(zip: JSZip): Promise<string | undefined> {
  const rels = await zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels')?.async('string');
  const target = rels && /Target="([^"]*theme[^"]*\.xml)"/.exec(rels)?.[1];
  if (target) {
    const path = target.startsWith('/') ? target.slice(1) : 'ppt/' + target.replace(/^(\.\.\/)+/, '');
    if (zip.file(path)) return path;
  }
  return zip.file('ppt/theme/theme1.xml') ? 'ppt/theme/theme1.xml' : undefined;
}

export async function extractThemeFromPptx(buf: Buffer): Promise<{
  name: string; colors: ThemeColors; fonts: ThemeFonts; slideSize?: { cx: number; cy: number };
}> {
  let zip: JSZip;
  try { assertZipSafe(buf); zip = await JSZip.loadAsync(buf); } catch (e) { throw new Error(`无法解析模板: ${(e as Error).message}`); }
  const themePath = await findThemePath(zip);
  if (!themePath) throw new Error('无法解析模板: 未找到主题文件');
  const xml = await zip.file(themePath)!.async('string');

  const dk1 = colorOf(xml, 'dk1') ?? '000000';
  const lt1 = colorOf(xml, 'lt1') ?? 'FFFFFF';
  const dk2 = colorOf(xml, 'dk2');
  const lt2 = colorOf(xml, 'lt2');
  const accent = (n: number) => colorOf(xml, `accent${n}`);

  const primary = accent(1) ?? '1F4E79';
  const a2 = accent(2);
  // secondary：dk2 过浅或与 dk1 太接近时改用 accent2
  const secondary = dk2 && lum(dk2) < 0.75 && dist(dk2, dk1) > 0.08 ? dk2 : (a2 ?? dk2 ?? primary);
  // accent：accent2，若与 primary 相同则用 accent4
  const accentColor = a2 && a2 !== primary ? a2 : (accent(4) ?? a2 ?? primary);

  const colors: ThemeColors = {
    primary, secondary, accent: accentColor,
    background: lt1, text: dk1,
    surface: mix(lt2 ?? primary, 'FFFFFF', 0.92),
    textMuted: mix(dk1, lt1, 0.45),
    line: mix(dk1, lt1, 0.85),
  };
  const fonts: ThemeFonts = { heading: fontOf(xml, 'majorFont'), body: fontOf(xml, 'minorFont') };

  const name = xmlAttr(xml, /<a:clrScheme[^>]*\sname="([^"]*)"/) || xmlAttr(xml, /<a:theme[^>]*\sname="([^"]*)"/) || 'Imported Theme';

  let slideSize: { cx: number; cy: number } | undefined;
  const pres = await zip.file('ppt/presentation.xml')?.async('string');
  const sz = pres && /<p:sldSz[^>]*>/.exec(pres)?.[0];
  if (sz) {
    const cx = Number(/\scx="(\d+)"/.exec(sz)?.[1]), cy = Number(/\scy="(\d+)"/.exec(sz)?.[1]);
    if (cx && cy) slideSize = { cx, cy };
  }
  return { name, colors, fonts, slideSize };
}
