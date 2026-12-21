/**
 * 原生 PPTX 深度解析器与页面角色/槽位分类器（纯 Node.js，零外部二进制依赖）。
 * 解析 16:9 PPTX 的每一页（含形状、渐变、阴影、虚线、连接线、组合、图片、表格、原生图表），
 * 为每个元素绑定 ooxmlId 与 ooxmlOrigin，识别重复 Logo/装饰与可替换内容槽位。
 */
import path from 'node:path';
import JSZip from 'jszip';
import type {
  ChartElement,
  ChartSeries,
  ElementRole,
  GradientFill,
  ImageElement,
  NativeTemplateSlide,
  OoxmlOrigin,
  ShadowSpec,
  ShapeElement,
  ShapeKind,
  Slide,
  SlideElement,
  TableElement,
  TemplateMediaAsset,
  TemplateSlot,
  TextElement,
  TextStyle,
  Theme,
} from '@pptw/core';
import { SLIDE_H, SLIDE_W, newId } from '@pptw/core';
import { assertZipSafe } from '../refs/zipGuard';
import { imageSize } from '../export/imageSize';
import { extractThemeFromPptx } from './pptxTheme';
import {
  attr,
  childByLocal,
  childrenByLocal,
  descendantsByLocal,
  extractSchemeMap,
  localName,
  parseRels,
  parseXmlSafe,
  relsPathFor,
  resolveColorNode,
  resolveZipPath,
  simpleHash,
  type Element,
} from './ooxmlUtils';

const SAFE_MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

export type ParseNativeResult =
  | {
      kind: 'native';
      name: string;
      theme: Theme;
      slideSize: { w: number; h: number; cx: number; cy: number };
      nativeSlides: NativeTemplateSlide[];
      mediaFiles: { filename: string; data: Buffer; width?: number; height?: number }[];
      mediaAssets: TemplateMediaAsset[];
    }
  | {
      kind: 'theme-only-fallback';
      reason: string;
      name: string;
      theme: Theme;
      slideSize?: { cx: number; cy: number };
    };

interface Transform {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

interface ParseCtx {
  zip: JSZip;
  templateId: string;
  schemeMap: Record<string, string>;
  theme: Theme;
  scaleX: number;
  scaleY: number;
  mediaUrlMap: Map<string, string>; // zip path -> /assets/tpl-<id>/<filename>
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function mapPresetShape(prst: string | undefined): ShapeKind {
  switch (prst) {
    case 'rect':
      return 'rect';
    case 'roundRect':
    case 'snip1Rect':
    case 'snip2SameRect':
    case 'round1Rect':
    case 'round2SameRect':
      return 'roundRect';
    case 'ellipse':
    case 'donut':
    case 'arc':
      return 'ellipse';
    case 'triangle':
    case 'rtTriangle':
      return 'triangle';
    case 'line':
    case 'straightConnector1':
      return 'line';
    case 'chevron':
    case 'homePlate':
    case 'rightArrow':
      return 'chevron';
    case 'parallelogram':
    case 'trapezoid':
      return 'parallelogram';
    default:
      return prst ? 'custom' : 'rect';
  }
}

function parseGradient(gradEl: Element | null | undefined, schemeMap: Record<string, string>): GradientFill | null {
  if (!gradEl) return null;
  const gsLst = childByLocal(gradEl, 'gsLst');
  if (!gsLst) return null;
  const stops = childrenByLocal(gsLst, 'gs')
    .map((gs) => {
      const pos = Math.max(0, Math.min(1, (Number(attr(gs, 'pos')) || 0) / 100000));
      const clr = resolveColorNode(gs, schemeMap);
      return clr ? { pos, color: clr.hex, opacity: clr.opacity } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => a.pos - b.pos);
  if (stops.length < 2) return null;
  const lin = childByLocal(gradEl, 'lin');
  // OOXML lin/@ang: 0 = left-to-right (CSS 90deg), 5400000 (90deg) = top-to-bottom (CSS 180deg)
  const ooxmlDeg = ((Number(attr(lin, 'ang')) || 0) / 60000) % 360;
  const cssAngle = (ooxmlDeg + 90) % 360;
  return { type: 'linear', angle: Math.round(cssAngle), stops };
}

function parseShadow(spPr: Element | null | undefined, schemeMap: Record<string, string>, scale: number): ShadowSpec | null {
  const eff = childByLocal(spPr, 'effectLst');
  const shdw = childByLocal(eff, 'outerShdw');
  if (!shdw) return null;
  const clr = resolveColorNode(shdw, schemeMap);
  const blur = Math.max(1, round1((Number(attr(shdw, 'blurRad')) || 50800) * scale));
  const dist = (Number(attr(shdw, 'dist')) || 25400) * scale;
  const dirRad = (((Number(attr(shdw, 'dir')) || 5400000) / 60000) * Math.PI) / 180;
  return {
    color: clr?.hex ?? '000000',
    opacity: clr?.opacity ?? 0.2,
    blur: Math.min(40, blur),
    offsetX: round1(Math.cos(dirRad) * dist),
    offsetY: round1(Math.sin(dirRad) * dist),
  };
}

function parseDash(ln: Element | null | undefined): 'solid' | 'dash' | 'dot' | 'dashDot' | undefined {
  const d = attr(childByLocal(ln, 'prstDash'), 'val');
  if (!d || d === 'solid') return undefined;
  if (d.includes('Dot') && d.includes('Dash')) return 'dashDot';
  if (d.includes('dot') || d.includes('Dot')) return 'dot';
  return 'dash';
}

function parseXfrm(spPr: Element | null | undefined, tf: Transform, scaleX: number, scaleY: number) {
  const xfrm = childByLocal(spPr, 'xfrm');
  const off = childByLocal(xfrm, 'off');
  const ext = childByLocal(xfrm, 'ext');
  if (!off || !ext) return null;
  const rawX = Number(attr(off, 'x')) || 0;
  const rawY = Number(attr(off, 'y')) || 0;
  const rawCx = Number(attr(ext, 'cx')) || 0;
  const rawCy = Number(attr(ext, 'cy')) || 0;
  const x = round1((tf.tx + rawX * tf.sx) * scaleX);
  const y = round1((tf.ty + rawY * tf.sy) * scaleY);
  const w = Math.max(1, round1(rawCx * tf.sx * scaleX));
  const h = Math.max(0, round1(rawCy * tf.sy * scaleY));
  const rotRaw = Number(attr(xfrm, 'rot'));
  const rotation = Number.isFinite(rotRaw) && rotRaw !== 0 ? Math.round(rotRaw / 60000) : undefined;
  const flipH = attr(xfrm, 'flipH') === '1';
  const flipV = attr(xfrm, 'flipV') === '1';
  return { x, y, w, h, rotation, flipH, flipV };
}

function parseTextBody(txBody: Element | null | undefined, schemeMap: Record<string, string>, theme: Theme): { text: string; style: TextStyle; bullets?: boolean } | null {
  if (!txBody) return null;
  const bodyPr = childByLocal(txBody, 'bodyPr');
  const anchor = attr(bodyPr, 'anchor');
  const valign: TextStyle['valign'] = anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top';

  const ps = childrenByLocal(txBody, 'p');
  const lines: string[] = [];
  let fontSize: number | undefined;
  let bold = false;
  let italic = false;
  let underline = false;
  let color: string | undefined;
  let fontFamily: string | undefined;
  let align: TextStyle['align'] | undefined;
  let lineHeight: number | undefined;
  let bullets = false;

  for (const p of ps) {
    const pPr = childByLocal(p, 'pPr');
    if (pPr) {
      if (!align) {
        const a = attr(pPr, 'algn');
        if (a === 'ctr') align = 'center';
        else if (a === 'r') align = 'right';
        else if (a === 'just') align = 'justify';
        else if (a === 'l') align = 'left';
      }
      if (childByLocal(pPr, 'buChar') || childByLocal(pPr, 'buAutoNum')) bullets = true;
      const lnSpc = childByLocal(pPr, 'lnSpc');
      const spcPct = childByLocal(lnSpc, 'spcPct');
      if (spcPct && !lineHeight) {
        const pct = Number(attr(spcPct, 'val')) / 100000;
        if (pct >= 0.8 && pct <= 3) lineHeight = round1(pct);
      }
    }

    let line = '';
    for (let i = 0; i < p.childNodes.length; i++) {
      const ch = p.childNodes[i];
      if (ch.nodeType !== 1) continue;
      const ln = localName(ch);
      if (ln === 'r' || ln === 'fld') {
        const rPr = childByLocal(ch, 'rPr');
        const t = childByLocal(ch, 't');
        const txt = t?.textContent ?? '';
        if (txt && rPr) {
          if (fontSize === undefined) {
            const sz = Number(attr(rPr, 'sz'));
            if (Number.isFinite(sz) && sz > 0) fontSize = round1(sz / 100);
          }
          if (!bold && attr(rPr, 'b') === '1') bold = true;
          if (!italic && attr(rPr, 'i') === '1') italic = true;
          if (!underline && attr(rPr, 'u') && attr(rPr, 'u') !== 'none') underline = true;
          if (!color) {
            const sf = childByLocal(rPr, 'solidFill');
            const c = resolveColorNode(sf, schemeMap);
            if (c) color = c.hex;
          }
          if (!fontFamily) {
            const ea = attr(childByLocal(rPr, 'ea'), 'typeface');
            const lat = attr(childByLocal(rPr, 'latin'), 'typeface');
            const pick = ea || lat;
            if (pick && !pick.startsWith('+')) fontFamily = pick;
          }
        }
        line += txt;
      } else if (ln === 'br') {
        line += '\n';
      }
    }
    lines.push(line);
  }

  const text = lines.join('\n').replace(/\n+$/, '');
  if (!text.trim()) return null;

  const style: TextStyle = {
    fontFamily: fontFamily || theme.fonts.body,
    fontSize: Math.max(6, Math.min(200, fontSize ?? 14)),
    color: color ?? theme.colors.text,
    bold: bold || undefined,
    italic: italic || undefined,
    underline: underline || undefined,
    align: align ?? 'left',
    valign,
    lineHeight: lineHeight ?? 1.25,
  };
  return { text, style, bullets: bullets || undefined };
}

function makeOrigin(el: SlideElement): OoxmlOrigin {
  const base: OoxmlOrigin = { x: el.x, y: el.y, w: el.w, h: el.h, rotation: el.rotation };
  if (el.type === 'text') {
    base.text = el.text;
    base.fontSize = el.style.fontSize;
    base.fontFamily = el.style.fontFamily;
    base.bold = !!el.style.bold;
    base.italic = !!el.style.italic;
    base.underline = !!el.style.underline;
    base.color = el.style.color;
    base.align = el.style.align;
    base.valign = el.style.valign;
    base.lineHeight = el.style.lineHeight;
    base.paraSpace = el.style.paraSpace;
    base.bullets = !!el.bullets;
    base.padding = el.padding ? { ...el.padding } : undefined;
    base.fill = el.fill ?? null;
  } else if (el.type === 'shape') {
    base.text = el.text;
    base.fill = el.fill ?? null;
    base.fillOpacity = el.fillOpacity;
    base.strokeColor = el.stroke?.color ?? null;
    base.strokeWidth = el.stroke?.width;
    base.strokeDash = el.stroke?.dash;
    base.gradientHash = el.gradient ? simpleHash(JSON.stringify(el.gradient)) : undefined;
    base.shadowHash = el.shadow ? simpleHash(JSON.stringify(el.shadow)) : undefined;
    base.padding = el.padding ? { ...el.padding } : undefined;
    if (el.style) {
      base.fontSize = el.style.fontSize;
      base.fontFamily = el.style.fontFamily;
      base.bold = !!el.style.bold;
      base.italic = !!el.style.italic;
      base.underline = !!el.style.underline;
      base.color = el.style.color;
      base.align = el.style.align;
      base.valign = el.style.valign;
      base.lineHeight = el.style.lineHeight;
      base.paraSpace = el.style.paraSpace;
    }
  } else if (el.type === 'image') {
    base.src = el.src;
    base.shadowHash = el.shadow ? simpleHash(JSON.stringify(el.shadow)) : undefined;
  } else if (el.type === 'table') {
    base.rowsHash = simpleHash(JSON.stringify(el.rows));
    base.tableStyleHash = simpleHash(JSON.stringify(el.style));
  } else if (el.type === 'chart') {
    base.chartHash = simpleHash(JSON.stringify({ title: el.title, categories: el.categories, series: el.series }));
  }
  return base;
}

async function parseChartPart(zip: JSZip, chartPath: string, schemeMap: Record<string, string>): Promise<Pick<ChartElement, 'chartKind' | 'title' | 'categories' | 'series'> | null> {
  const file = zip.file(chartPath);
  if (!file) return null;
  const xml = await file.async('string');
  const doc = parseXmlSafe(xml);

  const plotArea = descendantsByLocal(doc, 'plotArea')[0];
  if (!plotArea) return null;

  let chartKind: ChartElement['chartKind'] = 'other';
  let chartEl: Element | null = null;
  if ((chartEl = childByLocal(plotArea, 'barChart') ?? childByLocal(plotArea, 'bar3DChart'))) {
    const dir = attr(childByLocal(chartEl, 'barDir'), 'val');
    chartKind = dir === 'bar' ? 'bar' : 'column';
  } else if ((chartEl = childByLocal(plotArea, 'lineChart') ?? childByLocal(plotArea, 'line3DChart'))) {
    chartKind = 'line';
  } else if ((chartEl = childByLocal(plotArea, 'pieChart') ?? childByLocal(plotArea, 'pie3DChart') ?? childByLocal(plotArea, 'doughnutChart'))) {
    chartKind = 'pie';
  } else {
    chartEl = plotArea;
  }

  const titleNode = descendantsByLocal(doc, 'title')[0];
  const title = titleNode
    ? descendantsByLocal(titleNode, 't')
        .map((t) => t.textContent ?? '')
        .join('')
        .trim() || undefined
    : undefined;

  const categories: string[] = [];
  const series: ChartSeries[] = [];
  const serNodes = childrenByLocal(chartEl, 'ser');

  for (const [si, ser] of serNodes.entries()) {
    const tx = childByLocal(ser, 'tx');
    const serName =
      descendantsByLocal(tx, 'v')[0]?.textContent?.trim() ||
      descendantsByLocal(tx, 't')[0]?.textContent?.trim() ||
      `系列 ${si + 1}`;
    const spPr = childByLocal(ser, 'spPr');
    const clr = resolveColorNode(childByLocal(spPr, 'solidFill'), schemeMap)?.hex;

    if (!categories.length) {
      const cat = childByLocal(ser, 'cat');
      const pts = descendantsByLocal(cat, 'pt');
      for (const pt of pts) {
        const idx = Number(attr(pt, 'idx') ?? categories.length);
        const v = childByLocal(pt, 'v')?.textContent ?? '';
        categories[idx] = v;
      }
    }

    const val = childByLocal(ser, 'val');
    const values: number[] = [];
    for (const pt of descendantsByLocal(val, 'pt')) {
      const idx = Number(attr(pt, 'idx') ?? values.length);
      const n = Number(childByLocal(pt, 'v')?.textContent ?? '0');
      values[idx] = Number.isFinite(n) ? n : 0;
    }
    series.push({ name: serName, values, color: clr });
  }

  // Fill gaps in sparse arrays
  const maxLen = Math.max(categories.length, ...series.map((s) => s.values.length), 0);
  for (let i = 0; i < maxLen; i++) {
    if (categories[i] === undefined) categories[i] = `${i + 1}`;
    for (const s of series) if (s.values[i] === undefined) s.values[i] = 0;
  }
  return { chartKind, title, categories, series };
}

async function parseBackground(
  cSld: Element | null | undefined,
  partPath: string,
  rels: Map<string, { type: string; target: string }>,
  ctx: ParseCtx,
): Promise<Slide['background'] | undefined> {
  const bg = childByLocal(cSld, 'bg');
  if (!bg) return undefined;
  const bgPr = childByLocal(bg, 'bgPr');
  if (bgPr) {
    const blipFill = childByLocal(bgPr, 'blipFill');
    if (blipFill) {
      const blip = childByLocal(blipFill, 'blip');
      const rId = attr(blip, 'r:embed') ?? attr(blip, 'embed');
      const rel = rId ? rels.get(rId) : undefined;
      if (rel) {
        const mediaPath = resolveZipPath(partPath, rel.target);
        const url = ctx.mediaUrlMap.get(mediaPath);
        if (url) return { image: url };
      }
    }
    const grad = parseGradient(childByLocal(bgPr, 'gradFill'), ctx.schemeMap);
    if (grad) return { gradient: grad, color: grad.stops[0].color };
    const solid = resolveColorNode(childByLocal(bgPr, 'solidFill'), ctx.schemeMap);
    if (solid) return { color: solid.hex };
  }
  const bgRef = childByLocal(bg, 'bgRef');
  if (bgRef) {
    const c = resolveColorNode(bgRef, ctx.schemeMap);
    if (c) return { color: c.hex };
  }
  return undefined;
}

async function parseSpTree(
  spTree: Element | null | undefined,
  partPath: string,
  rels: Map<string, { type: string; target: string }>,
  ctx: ParseCtx,
  tf: Transform,
  idPrefix: string,
  skipPlaceholders = false,
): Promise<SlideElement[]> {
  if (!spTree) return [];
  const out: SlideElement[] = [];

  for (let i = 0; i < spTree.childNodes.length; i++) {
    const node = spTree.childNodes[i];
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    const tag = localName(el);

    if (tag === 'grpSp') {
      const nv = childByLocal(el, 'nvGrpSpPr');
      const grpId = attr(childByLocal(nv, 'cNvPr'), 'id') ?? `g${i}`;
      const grpSpPr = childByLocal(el, 'grpSpPr');
      const xfrm = childByLocal(grpSpPr, 'xfrm');
      const off = childByLocal(xfrm, 'off');
      const ext = childByLocal(xfrm, 'ext');
      const chOff = childByLocal(xfrm, 'chOff');
      const chExt = childByLocal(xfrm, 'chExt');
      const gx = Number(attr(off, 'x')) || 0;
      const gy = Number(attr(off, 'y')) || 0;
      const gcx = Number(attr(ext, 'cx')) || 1;
      const gcy = Number(attr(ext, 'cy')) || 1;
      const cox = Number(attr(chOff, 'x')) || 0;
      const coy = Number(attr(chOff, 'y')) || 0;
      const ccx = Number(attr(chExt, 'cx')) || gcx;
      const ccy = Number(attr(chExt, 'cy')) || gcy;
      const sx = gcx / (ccx || 1);
      const sy = gcy / (ccy || 1);
      const childTf: Transform = {
        tx: tf.tx + (gx - cox * sx) * tf.sx,
        ty: tf.ty + (gy - coy * sy) * tf.sy,
        sx: tf.sx * sx,
        sy: tf.sy * sy,
      };
      const nestedPrefix = idPrefix ? `${idPrefix}/${grpId}` : grpId;
      out.push(...(await parseSpTree(el, partPath, rels, ctx, childTf, nestedPrefix, skipPlaceholders)));
      continue;
    }

    if (tag === 'sp') {
      const nvSpPr = childByLocal(el, 'nvSpPr');
      if (skipPlaceholders && descendantsByLocal(nvSpPr, 'ph').length > 0) continue;
      const cNvPr = childByLocal(nvSpPr, 'cNvPr');
      const rawId = attr(cNvPr, 'id') ?? `sp${i}`;
      const ooxmlId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
      const name = attr(cNvPr, 'name') || undefined;
      const spPr = childByLocal(el, 'spPr');
      const box = parseXfrm(spPr, tf, ctx.scaleX, ctx.scaleY);
      if (!box) continue;

      const prst = attr(childByLocal(spPr, 'prstGeom'), 'prst');
      const solidFill = resolveColorNode(childByLocal(spPr, 'solidFill'), ctx.schemeMap);
      const gradFill = parseGradient(childByLocal(spPr, 'gradFill'), ctx.schemeMap);
      const ln = childByLocal(spPr, 'ln');
      const noLn = !!childByLocal(ln, 'noFill');
      const lnColor = !noLn ? resolveColorNode(childByLocal(ln, 'solidFill'), ctx.schemeMap) : null;
      const lnWidth = ln && lnColor ? Math.max(0.5, round1((Number(attr(ln, 'w')) || 12700) / 12700)) : 0;
      const dash = parseDash(ln);
      const shadow = parseShadow(spPr, ctx.schemeMap, ctx.scaleX);
      const tx = parseTextBody(childByLocal(el, 'txBody'), ctx.schemeMap, ctx.theme);

      const hasVisualShape = !!(solidFill || gradFill || lnColor || shadow || (prst && prst !== 'rect' && !tx));
      if (!hasVisualShape && tx) {
        const te: TextElement = {
          id: newId('e'),
          type: 'text',
          name,
          ooxmlId,
          x: box.x,
          y: box.y,
          w: Math.max(8, box.w),
          h: Math.max(8, box.h),
          rotation: box.rotation,
          text: tx.text,
          style: tx.style,
          bullets: tx.bullets,
        };
        te.ooxmlOrigin = makeOrigin(te);
        out.push(te);
      } else if (hasVisualShape || tx) {
        const shape = mapPresetShape(prst);
        const avLst = childByLocal(childByLocal(spPr, 'prstGeom'), 'avLst');
        let radius: number | undefined;
        if (shape === 'roundRect') {
          const gd = childrenByLocal(avLst, 'gd')[0];
          const fmla = attr(gd, 'fmla');
          const m = fmla?.match(/val\s+(\d+)/);
          const frac = m ? Number(m[1]) / 100000 : 0.16;
          radius = Math.round(Math.min(box.w, box.h) * Math.min(0.5, frac));
        }
        const se: ShapeElement = {
          id: newId('e'),
          type: 'shape',
          shape,
          name,
          ooxmlId,
          x: box.x,
          y: box.y,
          w: Math.max(2, box.w),
          h: shape === 'line' ? box.h : Math.max(2, box.h),
          rotation: box.rotation,
          fill: solidFill ? solidFill.hex : gradFill ? gradFill.stops[0].color : null,
          fillOpacity: solidFill?.opacity,
          gradient: gradFill ?? undefined,
          stroke: lnColor ? { color: lnColor.hex, width: lnWidth, dash } : null,
          shadow: shadow ?? undefined,
          radius,
          text: tx?.text,
          style: tx?.style,
        };
        se.ooxmlOrigin = makeOrigin(se);
        out.push(se);
      }
      continue;
    }

    if (tag === 'cxnSp') {
      const nv = childByLocal(el, 'nvCxnSpPr');
      const cNvPr = childByLocal(nv, 'cNvPr');
      const rawId = attr(cNvPr, 'id') ?? `cxn${i}`;
      const ooxmlId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
      const name = attr(cNvPr, 'name') || '连接线';
      const spPr = childByLocal(el, 'spPr');
      const box = parseXfrm(spPr, tf, ctx.scaleX, ctx.scaleY);
      if (!box) continue;
      const ln = childByLocal(spPr, 'ln');
      const lnColor = resolveColorNode(childByLocal(ln, 'solidFill'), ctx.schemeMap);
      const lnWidth = Math.max(0.75, round1((Number(attr(ln, 'w')) || 12700) / 12700));
      const headEnd = attr(childByLocal(ln, 'headEnd'), 'type');
      const tailEnd = attr(childByLocal(ln, 'tailEnd'), 'type');
      const se: ShapeElement = {
        id: newId('e'),
        type: 'shape',
        shape: 'connector',
        role: 'decoration',
        locked: true,
        name,
        ooxmlId,
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        rotation: box.rotation,
        fill: null,
        stroke: { color: lnColor?.hex ?? ctx.theme.colors.line, width: lnWidth, dash: parseDash(ln) },
        connector: {
          flipH: box.flipH || undefined,
          flipV: box.flipV || undefined,
          headEnd: headEnd && headEnd !== 'none' ? 'arrow' : 'none',
          tailEnd: tailEnd && tailEnd !== 'none' ? 'arrow' : 'none',
        },
      };
      se.ooxmlOrigin = makeOrigin(se);
      out.push(se);
      continue;
    }

    if (tag === 'pic') {
      const nv = childByLocal(el, 'nvPicPr');
      const cNvPr = childByLocal(nv, 'cNvPr');
      const rawId = attr(cNvPr, 'id') ?? `pic${i}`;
      const ooxmlId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
      const name = attr(cNvPr, 'name') || '图片';
      const blipFill = childByLocal(el, 'blipFill');
      const blip = childByLocal(blipFill, 'blip');
      const rId = attr(blip, 'r:embed') ?? attr(blip, 'embed');
      const rel = rId ? rels.get(rId) : undefined;
      if (!rel) continue;
      const mediaPath = resolveZipPath(partPath, rel.target);
      const url = ctx.mediaUrlMap.get(mediaPath);
      if (!url) continue;

      const spPr = childByLocal(el, 'spPr');
      const box = parseXfrm(spPr, tf, ctx.scaleX, ctx.scaleY);
      if (!box) continue;
      const prst = attr(childByLocal(spPr, 'prstGeom'), 'prst');
      const clipShape: ImageElement['clipShape'] = prst === 'ellipse' ? 'ellipse' : prst === 'roundRect' ? 'roundRect' : undefined;
      const srcRect = childByLocal(blipFill, 'srcRect');
      const fit: ImageElement['fit'] = srcRect && (attr(srcRect, 'l') || attr(srcRect, 't') || attr(srcRect, 'r') || attr(srcRect, 'b')) ? 'cover' : 'stretch';
      const shadow = parseShadow(spPr, ctx.schemeMap, ctx.scaleX);
      const ie: ImageElement = {
        id: newId('e'),
        type: 'image',
        role: 'image',
        name,
        ooxmlId,
        x: box.x,
        y: box.y,
        w: Math.max(4, box.w),
        h: Math.max(4, box.h),
        rotation: box.rotation,
        src: url,
        fit,
        clipShape,
        shadow: shadow ?? undefined,
      };
      ie.ooxmlOrigin = makeOrigin(ie);
      out.push(ie);
      continue;
    }

    if (tag === 'graphicFrame') {
      const nv = childByLocal(el, 'nvGraphicFramePr');
      const cNvPr = childByLocal(nv, 'cNvPr');
      const rawId = attr(cNvPr, 'id') ?? `gf${i}`;
      const ooxmlId = idPrefix ? `${idPrefix}/${rawId}` : rawId;
      const name = attr(cNvPr, 'name') || undefined;
      const box = parseXfrm(el, tf, ctx.scaleX, ctx.scaleY);
      if (!box) continue;

      const tbl = descendantsByLocal(el, 'tbl')[0];
      if (tbl) {
        const rows = childrenByLocal(tbl, 'tr').map((tr) =>
          childrenByLocal(tr, 'tc').map((tc) =>
            descendantsByLocal(tc, 't')
              .map((t) => t.textContent ?? '')
              .join('')
              .trim(),
          ),
        );
        if (rows.length) {
          const te: TableElement = {
            id: newId('e'),
            type: 'table',
            name: name ?? '表格',
            ooxmlId,
            x: box.x,
            y: box.y,
            w: Math.max(40, box.w),
            h: Math.max(30, box.h),
            rows,
            style: { fontFamily: ctx.theme.fonts.body, fontSize: 12, color: ctx.theme.colors.text, align: 'left', valign: 'middle' },
          };
          te.ooxmlOrigin = makeOrigin(te);
          out.push(te);
        }
        continue;
      }

      const chartRef = descendantsByLocal(el, 'chart')[0];
      if (chartRef) {
        const rId = attr(chartRef, 'r:id') ?? attr(chartRef, 'id');
        const rel = rId ? rels.get(rId) : undefined;
        if (rel) {
          const chartPath = resolveZipPath(partPath, rel.target);
          const parsedChart = await parseChartPart(ctx.zip, chartPath, ctx.schemeMap);
          if (parsedChart) {
            const ce: ChartElement = {
              id: newId('e'),
              type: 'chart',
              name: name ?? parsedChart.title ?? '图表',
              ooxmlId,
              x: box.x,
              y: box.y,
              w: Math.max(80, box.w),
              h: Math.max(60, box.h),
              chartPartPath: chartPath,
              ...parsedChart,
            };
            ce.ooxmlOrigin = makeOrigin(ce);
            out.push(ce);
          }
        }
      }
    }
  }
  return out;
}

const DECORATIVE_TEXT_RE = /^(?:0?\d{1,2}|step\s*0?\d|part\s*\w+|section|contents?|agenda|thank\s*you|0?\d\s*\/\s*\d{1,2}|•|·|→|—|-|\||\/\/|L\d)$/i;

function isDecorativeText(txt: string): boolean {
  const s = txt.trim();
  if (!s) return true;
  if (DECORATIVE_TEXT_RE.test(s)) return true;
  if (/^[A-Z0-9\s·|/&-]{2,26}$/.test(s) && !/[a-z]/.test(s) && s.split(/\s+/).length <= 4) {
    // Pure uppercase English kicker badge like "DIGITAL INNOVATION" or "WORKFLOW · ..."
    return true;
  }
  return false;
}

function classifyArchetype(slide: Slide, index: number, total: number, allTexts: string): string {
  const joined = allTexts.toLowerCase();
  if (index === 0) return 'cover';
  if (slide.elements.some((e) => e.type === 'chart')) return 'chart';
  if (slide.elements.some((e) => e.type === 'table')) return 'table';
  if (index === total - 1 && (/(感谢|谢谢|敬请指导|thank\s*you|q&a)/i.test(joined) || slide.elements.filter((e) => e.type === 'text' || (e.type === 'shape' && e.text)).length <= 6)) {
    return 'closing';
  }
  if (/(目录|contents|agenda)/i.test(joined) && index <= 2) return 'toc';

  const textBearing = slide.elements.filter((e) => (e.type === 'text' && e.text.trim()) || (e.type === 'shape' && e.text?.trim()));
  if (textBearing.length <= 4 && (/(section|part|chapter|章节|0[1-6])/i.test(joined) || index <= 3)) return 'section';
  if (slide.elements.length >= 45 && /(架构|分层|底座|引擎|层|平台体系|architecture)/i.test(joined)) return 'architecture';
  if (/(流程|步骤|路径|阶段|闭环|路线|演进|roadmap|workflow|step)/i.test(joined)) return 'workflow';
  if (/(对比|现状|瓶颈|痛点|挑战|差异|vs)/i.test(joined)) return 'comparison';
  const contentImages = slide.elements.filter((e) => e.type === 'image' && !e.locked);
  if (contentImages.length >= 2) return 'image-text';
  if (/(价值|成效|收益|指标|kpi|%|倍)/i.test(joined)) return 'kpi';
  return 'cards';
}

const ARCHETYPE_LABEL: Record<string, string> = {
  cover: '封面',
  toc: '目录',
  section: '章节过渡',
  architecture: '分层架构',
  workflow: '流程/路径',
  comparison: '对比/痛点',
  chart: '数据图表',
  table: '结构化表格',
  'image-text': '图文展示',
  kpi: '量化价值',
  cards: '卡片矩阵',
  closing: '结束页',
  general: '通用内容',
};

export async function parseNativePptxTemplate(buf: Buffer, templateId: string): Promise<ParseNativeResult> {
  let zip: JSZip;
  try {
    assertZipSafe(buf);
    zip = await JSZip.loadAsync(buf);
  } catch (e) {
    throw new Error(`无法解析模板: ${(e as Error).message}`);
  }

  // Validate theme XML safety & extract theme
  const themeEntry = zip.file('ppt/theme/theme1.xml') ?? zip.file(/^ppt\/theme\/theme\d+\.xml$/)[0];
  if (!themeEntry) throw new Error('无法解析模板: 未找到主题文件');
  const themeXml = await themeEntry.async('string');
  const schemeMap = extractSchemeMap(themeXml);
  const extracted = await extractThemeFromPptx(buf);
  const theme: Theme = { name: extracted.name, colors: extracted.colors, fonts: extracted.fonts };

  // Find ordered slide paths from presentation.xml + presentation.xml.rels
  const presXml = await zip.file('ppt/presentation.xml')?.async('string');
  if (!presXml) throw new Error('无法解析模板: 未找到 ppt/presentation.xml');
  const presDoc = parseXmlSafe(presXml);
  const presRels = parseRels(await zip.file('ppt/_rels/presentation.xml.rels')?.async('string'));

  const slidePaths: string[] = [];
  for (const sldId of descendantsByLocal(presDoc, 'sldId')) {
    const rId = attr(sldId, 'r:id') ?? attr(sldId, 'id');
    const rel = rId ? presRels.get(rId) : undefined;
    if (rel) {
      const p = resolveZipPath('ppt/presentation.xml', rel.target);
      if (zip.file(p)) slidePaths.push(p);
    }
  }
  if (!slidePaths.length) {
    // Fallback scan for ppt/slides/slideN.xml
    const found = Object.keys(zip.files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]));
    slidePaths.push(...found);
  }

  // 0-slide .potx / .pptx graceful fallback
  if (slidePaths.length === 0) {
    return {
      kind: 'theme-only-fallback',
      reason: '该模板文件不包含示例幻灯片页面（0 页 .potx），已自动切换为「主题色与字体」导入模式。',
      name: extracted.name,
      theme,
      slideSize: extracted.slideSize,
    };
  }

  // Validate 16:9 aspect ratio
  const cx = extracted.slideSize?.cx ?? 12192000;
  const cy = extracted.slideSize?.cy ?? 6858000;
  const ratio = cx / cy;
  if (ratio < 1.7 || ratio > 1.85) {
    throw new Error(`一期原生底包模式仅支持 16:9 宽屏 PPTX（当前画幅比例为 ${ratio.toFixed(2)}），可改选「仅提取主题色与字体」模式导入。`);
  }

  // Extract safe media files
  const mediaFiles: { filename: string; data: Buffer; width?: number; height?: number }[] = [];
  const mediaAssets: TemplateMediaAsset[] = [];
  const mediaUrlMap = new Map<string, string>();
  const usedNames = new Set<string>();

  for (const entryPath of Object.keys(zip.files).sort()) {
    if (!entryPath.startsWith('ppt/media/') || zip.files[entryPath].dir) continue;
    const ext = path.extname(entryPath).toLowerCase();
    if (!SAFE_MEDIA_EXT.has(ext)) continue;
    const rawBase = path.basename(entryPath).replace(/[^A-Za-z0-9_.-]/g, '_');
    let filename = rawBase;
    let k = 1;
    while (usedNames.has(filename)) filename = `${path.basename(rawBase, ext)}_${k++}${ext}`;
    usedNames.add(filename);
    const data = await zip.file(entryPath)!.async('nodebuffer');
    const dim = ext === '.svg' ? null : imageSize(data);
    const url = `/assets/tpl-${templateId}/${filename}`;
    mediaFiles.push({ filename, data, width: dim?.w, height: dim?.h });
    mediaAssets.push({ name: filename, url, width: dim?.w, height: dim?.h });
    mediaUrlMap.set(entryPath, url);
  }

  const ctx: ParseCtx = {
    zip,
    templateId,
    schemeMap,
    theme,
    scaleX: SLIDE_W / cx,
    scaleY: SLIDE_H / cy,
    mediaUrlMap,
  };
  const identityTf: Transform = { tx: 0, ty: 0, sx: 1, sy: 1 };

  // Parse all slides
  const rawSlides: { index: number; slide: Slide }[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const sp = slidePaths[i];
    const sXml = await zip.file(sp)!.async('string');
    const sDoc = parseXmlSafe(sXml);
    const sRels = parseRels(await zip.file(relsPathFor(sp))?.async('string'));
    const cSld = descendantsByLocal(sDoc, 'cSld')[0];

    // Layout & Master inheritance (read-only masterElements + background fallback)
    let background = await parseBackground(cSld, sp, sRels, ctx);
    const masterElements: SlideElement[] = [];
    const showMasterSp = attr(sDoc.documentElement, 'showMasterSp') !== '0';

    const layoutRel = [...sRels.values()].find((r) => r.type.endsWith('/slideLayout'));
    if (layoutRel) {
      const lp = resolveZipPath(sp, layoutRel.target);
      const lXml = await zip.file(lp)?.async('string');
      if (lXml) {
        const lDoc = parseXmlSafe(lXml);
        const lRels = parseRels(await zip.file(relsPathFor(lp))?.async('string'));
        const lCSld = descendantsByLocal(lDoc, 'cSld')[0];
        if (!background) background = await parseBackground(lCSld, lp, lRels, ctx);
        const masterRel = [...lRels.values()].find((r) => r.type.endsWith('/slideMaster'));
        if (masterRel) {
          const mp = resolveZipPath(lp, masterRel.target);
          const mXml = await zip.file(mp)?.async('string');
          if (mXml) {
            const mDoc = parseXmlSafe(mXml);
            const mRels = parseRels(await zip.file(relsPathFor(mp))?.async('string'));
            const mCSld = descendantsByLocal(mDoc, 'cSld')[0];
            if (!background) background = await parseBackground(mCSld, mp, mRels, ctx);
            if (showMasterSp) {
              masterElements.push(...(await parseSpTree(childByLocal(mCSld, 'spTree'), mp, mRels, ctx, identityTf, 'm', true)));
            }
          }
        }
        if (showMasterSp) {
          masterElements.push(...(await parseSpTree(childByLocal(lCSld, 'spTree'), lp, lRels, ctx, identityTf, 'l', true)));
        }
      }
    }

    const elements = await parseSpTree(childByLocal(cSld, 'spTree'), sp, sRels, ctx, identityTf, '', false);
    const resolvedBg = background ?? { color: theme.colors.background };
    const slide: Slide = {
      id: newId('s'),
      sourceTemplateId: templateId,
      sourceSlideIndex: i,
      parsedOoxmlIds: elements.map((e) => e.ooxmlId).filter((x): x is string => !!x),
      ooxmlBgColor: resolvedBg.color ?? null,
      background: resolvedBg,
      masterElements: masterElements.length ? masterElements : undefined,
      elements,
      showMaster: showMasterSp,
    };
    rawSlides.push({ index: i, slide });
  }

  // Cross-slide repeated element detection (Logo / persistent footer / background graphics)
  const repeatCounts = new Map<string, number>();
  const sigOf = (e: SlideElement): string | null => {
    const bx = Math.round(e.x / 24);
    const by = Math.round(e.y / 24);
    if (e.type === 'image') return `img:${e.src}:${bx}:${by}`;
    if ((e.type === 'text' || e.type === 'shape') && e.text && e.text.trim().length <= 40) {
      return `txt:${e.text.trim()}:${bx}:${by}`;
    }
    return null;
  };
  for (const { slide } of rawSlides) {
    const seenOnSlide = new Set<string>();
    for (const e of slide.elements) {
      const sig = sigOf(e);
      if (sig && !seenOnSlide.has(sig)) {
        seenOnSlide.add(sig);
        repeatCounts.set(sig, (repeatCounts.get(sig) ?? 0) + 1);
      }
    }
  }
  const repeatThreshold = rawSlides.length >= 3 ? 3 : 99;

  // Build NativeTemplateSlide list with slots & archetypes
  const nativeSlides: NativeTemplateSlide[] = rawSlides.map(({ index, slide }) => {
    const slots: TemplateSlot[] = [];
    let slotSeq = 1;
    let hasMainTitle = false;
    const allTexts: string[] = [];

    // Sort candidate text elements for title detection
    for (const e of slide.elements) {
      const sig = sigOf(e);
      const isRepeated = !!sig && (repeatCounts.get(sig) ?? 0) >= repeatThreshold;
      const areaRatio = (e.w * e.h) / (SLIDE_W * SLIDE_H);

      if (e.type === 'image') {
        if (isRepeated || areaRatio > 0.45) {
          e.role = 'decoration';
          e.locked = true;
        } else if (e.w >= 110 && e.h >= 90) {
          const slotId = `s${index + 1}_img${slotSeq++}`;
          e.slotId = slotId;
          slots.push({ slotId, ooxmlId: e.ooxmlId!, kind: 'image', role: 'image', maxChars: 0 });
        } else {
          // Small icon decoration
          e.role = 'decoration';
          e.locked = true;
        }
        continue;
      }

      if (e.type === 'table') {
        const slotId = `s${index + 1}_tbl${slotSeq++}`;
        e.slotId = slotId;
        slots.push({
          slotId,
          ooxmlId: e.ooxmlId!,
          kind: 'table',
          role: 'body',
          sampleText: e.rows.map((r) => r.join(' | ')).join('\n').slice(0, 120),
          maxChars: 200,
        });
        allTexts.push(e.rows.flat().join(' '));
        continue;
      }

      if (e.type === 'chart') {
        const slotId = `s${index + 1}_ch${slotSeq++}`;
        e.slotId = slotId;
        slots.push({
          slotId,
          ooxmlId: e.ooxmlId!,
          kind: 'chart',
          role: 'kpi-value',
          sampleText: `${e.title ?? '图表'} (${e.categories.join('/')})`,
          maxChars: 120,
        });
        if (e.title) allTexts.push(e.title);
        continue;
      }

      const txt = e.type === 'text' ? e.text : e.text ?? '';
      if (!txt.trim()) {
        // Pure visual shape decoration
        e.role = 'decoration';
        e.locked = true;
        continue;
      }
      allTexts.push(txt);

      if (isRepeated || isDecorativeText(txt) || (e.y > SLIDE_H * 0.9 && (e.style?.fontSize ?? 12) <= 11)) {
        e.role = e.y > SLIDE_H * 0.88 ? 'footer' : 'decoration';
        e.locked = true;
        continue;
      }

      const fs = e.style?.fontSize ?? 14;
      let role: ElementRole = 'body';
      if (!hasMainTitle && e.y < SLIDE_H * 0.55 && fs >= 20) {
        role = 'title';
        hasMainTitle = true;
      } else if (hasMainTitle && e.y < SLIDE_H * 0.62 && fs >= 13 && fs < 22 && txt.length <= 60 && slots.length <= 2) {
        role = 'subtitle';
      } else if (/^\+?\d+(?:\.\d+)?[%xX倍万亿个类项]?$/.test(txt.trim())) {
        role = 'kpi-value';
      } else if (e.style?.bold && txt.length <= 26) {
        role = 'item-title';
      } else if (e.y > SLIDE_H * 0.78) {
        role = 'caption';
      } else {
        role = 'item-body';
      }
      e.role = role;

      const fsPx = fs * (96 / 72);
      const geomCap = Math.max(6, Math.floor(e.w / fsPx) * Math.max(1, Math.floor(e.h / (fsPx * 1.25))));
      const sampleLen = [...txt.trim()].length;
      const maxChars = Math.max(Math.ceil(sampleLen * 1.3), Math.min(geomCap, Math.ceil(sampleLen * 1.8) + 10));
      const slotId = `s${index + 1}_t${slotSeq++}`;
      e.slotId = slotId;
      e.maxChars = maxChars;
      const colBucket = Math.min(4, Math.max(1, Math.ceil(((e.x + e.w / 2) / SLIDE_W) * 4)));
      slots.push({
        slotId,
        ooxmlId: e.ooxmlId!,
        kind: 'text',
        role,
        sampleText: txt.trim().slice(0, 80),
        maxChars,
        group: role === 'title' || role === 'subtitle' ? '页头' : `区域 ${colBucket}`,
      });
    }

    const archetype = classifyArchetype(slide, index, rawSlides.length, allTexts.join(' '));
    slide.archetype = archetype;
    const titleSlot = slots.find((s) => s.role === 'title') ?? slots[0];
    const shortTitle = titleSlot?.sampleText?.replace(/\s+/g, ' ').slice(0, 18) || ARCHETYPE_LABEL[archetype] || `页面 ${index + 1}`;
    const name = `${String(index + 1).padStart(2, '0')} · ${shortTitle}`;
    const description = `${ARCHETYPE_LABEL[archetype] ?? archetype}：含 ${slots.filter((s) => s.kind === 'text').length} 个文本槽位${slots.some((s) => s.kind === 'chart') ? '、原生图表' : ''}${slots.some((s) => s.kind === 'table') ? '、表格' : ''}${slots.some((s) => s.kind === 'image') ? '、配图位' : ''}`;

    return {
      index,
      name,
      archetype,
      description,
      slide,
      slots,
      repeatable: archetype !== 'cover' && archetype !== 'toc' && archetype !== 'closing',
    };
  });

  return {
    kind: 'native',
    name: extracted.name,
    theme,
    slideSize: { w: SLIDE_W, h: SLIDE_H, cx, cy },
    nativeSlides,
    mediaFiles,
    mediaAssets,
  };
}
