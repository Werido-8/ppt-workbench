/**
 * OOXML 安全解析、序列化、命名空间遍历与 DrawingML 颜色解析工具（纯 JS，基于 @xmldom/xmldom）。
 */
import { DOMParser, XMLSerializer, type Document, type Element, type Node } from '@xmldom/xmldom';
export type { Document, Element, Node };

const XXE_RE = /<!(?:DOCTYPE|ENTITY)\b/i;

export function assertXmlSafe(xml: string): void {
  if (XXE_RE.test(xml)) throw new Error('XML 安全校验失败：不允许包含 DOCTYPE 或 ENTITY 声明');
}

export function parseXmlSafe(xml: string): Document {
  assertXmlSafe(xml);
  const parser = new DOMParser({
    onError: (level, msg) => {
      if (level === 'fatalError') throw new Error(`XML 解析失败: ${msg}`);
    },
  });
  return parser.parseFromString(xml, 'text/xml');
}

export function serializeXml(node: Node): string {
  return new XMLSerializer().serializeToString(node);
}

export function localName(node: Node | null | undefined): string {
  if (!node || node.nodeType !== 1) return '';
  const el = node as Element;
  if (el.localName) return el.localName;
  const n = el.nodeName || '';
  const i = n.indexOf(':');
  return i >= 0 ? n.slice(i + 1) : n;
}

export function childrenByLocal(parent: Node | null | undefined, name: string): Element[] {
  if (!parent || !parent.childNodes) return [];
  const out: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const c = parent.childNodes[i];
    if (c.nodeType === 1 && localName(c) === name) out.push(c as Element);
  }
  return out;
}

export function childByLocal(parent: Node | null | undefined, name: string): Element | null {
  if (!parent || !parent.childNodes) return null;
  for (let i = 0; i < parent.childNodes.length; i++) {
    const c = parent.childNodes[i];
    if (c.nodeType === 1 && localName(c) === name) return c as Element;
  }
  return null;
}

export function descendantsByLocal(parent: Node | null | undefined, name: string): Element[] {
  const out: Element[] = [];
  if (!parent || !parent.childNodes) return out;
  const walk = (n: Node) => {
    for (let i = 0; i < n.childNodes.length; i++) {
      const c = n.childNodes[i];
      if (c.nodeType === 1) {
        if (localName(c) === name) out.push(c as Element);
        walk(c);
      }
    }
  };
  walk(parent);
  return out;
}

export function attr(el: Element | null | undefined, name: string): string | undefined {
  if (!el) return undefined;
  const direct = el.getAttribute(name);
  if (direct !== null && direct !== '') return direct;
  // fallback: match attribute by localName (e.g. r:embed -> embed)
  const target = name.includes(':') ? name.split(':')[1] : name;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    if (a.name === name || a.localName === target) return a.value;
  }
  return undefined;
}

export function parseRels(relsXml: string | undefined): Map<string, { type: string; target: string; targetMode?: string }> {
  const map = new Map<string, { type: string; target: string; targetMode?: string }>();
  if (!relsXml) return map;
  const doc = parseXmlSafe(relsXml);
  for (const rel of descendantsByLocal(doc, 'Relationship')) {
    const id = attr(rel, 'Id');
    const type = attr(rel, 'Type') ?? '';
    const target = attr(rel, 'Target') ?? '';
    const targetMode = attr(rel, 'TargetMode');
    if (id && target) map.set(id, { type, target, targetMode });
  }
  return map;
}

export function relsPathFor(partPath: string): string {
  const clean = partPath.replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  if (idx < 0) return `_rels/${clean}.rels`;
  return `${clean.slice(0, idx)}/_rels/${clean.slice(idx + 1)}.rels`;
}

export function resolveZipPath(partPath: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  const baseParts = partPath.replace(/^\/+/, '').split('/');
  baseParts.pop(); // remove filename
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

/** 颜色变换：支持 lumMod / lumOff / tint / shade / alpha */
type RGB = [number, number, number];
const toRgb = (hex: string): RGB => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const toHex = (rgb: RGB) => rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb([h, s, l]: [number, number, number]): RGB {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
}

export function extractSchemeMap(themeXml: string): Record<string, string> {
  const doc = parseXmlSafe(themeXml);
  const clrScheme = descendantsByLocal(doc, 'clrScheme')[0];
  const map: Record<string, string> = {
    dk1: '000000',
    lt1: 'FFFFFF',
    dk2: '1F4E79',
    lt2: 'F2F4F7',
    accent1: '2563EB',
    accent2: '06B6D4',
    accent3: '10B981',
    accent4: 'F59E0B',
    accent5: '8B5CF6',
    accent6: 'EF4444',
    hlink: '2563EB',
    folHlink: '7C3AED',
  };
  if (clrScheme) {
    for (let i = 0; i < clrScheme.childNodes.length; i++) {
      const ch = clrScheme.childNodes[i];
      if (ch.nodeType !== 1) continue;
      const key = localName(ch);
      const srgb = childByLocal(ch, 'srgbClr');
      const sys = childByLocal(ch, 'sysClr');
      const val = (attr(srgb, 'val') ?? attr(sys, 'lastClr'))?.toUpperCase();
      if (val && /^[0-9A-F]{6}$/.test(val)) map[key] = val;
    }
  }
  // OOXML aliases
  map.tx1 = map.dk1;
  map.bg1 = map.lt1;
  map.tx2 = map.dk2;
  map.bg2 = map.lt2;
  return map;
}

export function resolveColorNode(container: Element | null | undefined, schemeMap: Record<string, string>): { hex: string; opacity?: number; schemeKey?: string } | null {
  if (!container) return null;
  const srgb = childByLocal(container, 'srgbClr');
  const scheme = childByLocal(container, 'schemeClr');
  const sys = childByLocal(container, 'sysClr');
  const prst = childByLocal(container, 'prstClr');

  let baseHex: string | undefined;
  let colorEl: Element | null = null;
  let schemeKey: string | undefined;

  if (srgb) {
    baseHex = attr(srgb, 'val')?.toUpperCase();
    colorEl = srgb;
  } else if (scheme) {
    schemeKey = attr(scheme, 'val');
    baseHex = schemeKey ? schemeMap[schemeKey] : undefined;
    colorEl = scheme;
  } else if (sys) {
    baseHex = attr(sys, 'lastClr')?.toUpperCase();
    colorEl = sys;
  } else if (prst) {
    const pv = attr(prst, 'val');
    const PRST: Record<string, string> = { white: 'FFFFFF', black: '000000', red: 'FF0000', blue: '0000FF', green: '008000', gray: '808080', grey: '808080' };
    baseHex = pv ? PRST[pv.toLowerCase()] : undefined;
    colorEl = prst;
  }

  if (!baseHex || !/^[0-9A-F]{6}$/.test(baseHex) || !colorEl) return null;

  let rgb = toRgb(baseHex);
  let opacity: number | undefined;
  const alphaEl = childByLocal(colorEl, 'alpha');
  if (alphaEl) {
    const av = Number(attr(alphaEl, 'val'));
    if (Number.isFinite(av)) opacity = Math.max(0, Math.min(1, av / 100000));
  }
  const lumMod = childByLocal(colorEl, 'lumMod');
  const lumOff = childByLocal(colorEl, 'lumOff');
  if (lumMod || lumOff) {
    const [h, s, l0] = rgbToHsl(rgb);
    let l = l0;
    if (lumMod) l *= (Number(attr(lumMod, 'val')) || 100000) / 100000;
    if (lumOff) l += (Number(attr(lumOff, 'val')) || 0) / 100000;
    rgb = hslToRgb([h, s, Math.max(0, Math.min(1, l))]);
  }
  const tint = childByLocal(colorEl, 'tint');
  if (tint) {
    const t = (Number(attr(tint, 'val')) || 100000) / 100000;
    rgb = rgb.map((v) => v * t + 255 * (1 - t)) as RGB;
  }
  const shade = childByLocal(colorEl, 'shade');
  if (shade) {
    const s = (Number(attr(shade, 'val')) || 100000) / 100000;
    rgb = rgb.map((v) => v * s) as RGB;
  }
  return { hex: toHex(rgb), opacity, schemeKey };
}

export function simpleHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
