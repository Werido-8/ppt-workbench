/**
 * OOXML 克隆与差量回写导出引擎（纯 Node.js：jszip + @xmldom/xmldom）。
 * 策略：
 *  1. 以原模板 .pptx 为底包，原样保留 slideMasters / slideLayouts / theme / media；
 *  2. 按 Deck.slides 顺序克隆对应原页 XML 与 .rels（复用含图表的页时自动独立复制 chart XML）；
 *  3. 基于 ooxmlId 与 ooxmlOrigin 做元素级差量比对：未改动元素一字节不动，改动元素精准 DOM 回写，
 *     删除元素从 spTree 移除，自由新增元素与空白页以合法 OOXML 节点写入；
 *  4. 重建 presentation.xml (<p:sldIdLst>)、presentation.xml.rels 与 [Content_Types].xml，确保 0 损坏告警。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type {
  ChartElement,
  Deck,
  GradientFill,
  ImageElement,
  ShadowSpec,
  ShapeElement,
  Slide,
  SlideElement,
  SlideTransition,
  TableElement,
  TextElement,
  TextPadding,
  TextStyle,
  Theme,
} from '@pptw/core';
import { SLIDE_H, SLIDE_W, resolveColor, resolveFont } from '@pptw/core';
import type { ExportOptions } from './pptx';
import {
  attr,
  childByLocal,
  childrenByLocal,
  descendantsByLocal,
  localName,
  parseRels,
  parseXmlSafe,
  relsPathFor,
  resolveZipPath,
  serializeXml,
  simpleHash,
  type Document,
  type Element,
} from '../templates/ooxmlUtils';

const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';

const REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const REL_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const REL_CHART = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
const REL_NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';

const CT_SLIDE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const CT_NOTES = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml';

const MEDIA_CT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const PRST_MAP: Record<ShapeElement['shape'], string> = {
  rect: 'rect',
  roundRect: 'roundRect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  line: 'line',
  chevron: 'chevron',
  parallelogram: 'parallelogram',
  connector: 'line',
  custom: 'rect',
};

async function loadImageBytes(src: string, opts: ExportOptions): Promise<{ data: Buffer; ext: string } | null> {
  if (src.startsWith('data:')) {
    const m = src.match(/^data:image\/([a-z+]+);base64,(.*)$/);
    if (!m) return null;
    const rawExt = m[1] === 'jpeg' ? 'jpg' : m[1] === 'svg+xml' ? 'svg' : m[1];
    return { data: Buffer.from(m[2], 'base64'), ext: rawExt };
  }
  const p = opts.resolveAsset(src);
  if (!p) return null;
  try {
    const data = await fs.readFile(p);
    const ext = path.extname(p).toLowerCase().slice(1) || 'png';
    return { data, ext };
  } catch {
    return null;
  }
}

function nextRelId(relsDoc: Document): string {
  let max = 0;
  for (const r of descendantsByLocal(relsDoc, 'Relationship')) {
    const m = (attr(r, 'Id') ?? '').match(/^rId(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `rId${max + 1}`;
}

function appendRel(relsDoc: Document, id: string, type: string, target: string): void {
  const rel = relsDoc.createElementNS(NS_REL, 'Relationship');
  rel.setAttribute('Id', id);
  rel.setAttribute('Type', type);
  rel.setAttribute('Target', target);
  relsDoc.documentElement!.appendChild(rel);
}

function ensureContentTypeDefault(ctDoc: Document, ext: string): void {
  const lower = ext.toLowerCase();
  const ct = MEDIA_CT[lower];
  if (!ct) return;
  for (const d of descendantsByLocal(ctDoc, 'Default')) {
    if ((attr(d, 'Extension') ?? '').toLowerCase() === lower) return;
  }
  const el = ctDoc.createElementNS(NS_CT, 'Default');
  el.setAttribute('Extension', lower);
  el.setAttribute('ContentType', ct);
  ctDoc.documentElement!.appendChild(el);
}

function setContentTypeOverride(ctDoc: Document, partName: string, contentType: string): void {
  const norm = partName.startsWith('/') ? partName : `/${partName}`;
  for (const o of descendantsByLocal(ctDoc, 'Override')) {
    if (attr(o, 'PartName') === norm) {
      o.setAttribute('ContentType', contentType);
      return;
    }
  }
  const el = ctDoc.createElementNS(NS_CT, 'Override');
  el.setAttribute('PartName', norm);
  el.setAttribute('ContentType', contentType);
  ctDoc.documentElement!.appendChild(el);
}

function maxShapeId(spTree: Element): number {
  let max = 1;
  for (const c of descendantsByLocal(spTree, 'cNvPr')) {
    const n = Number(attr(c, 'id'));
    if (Number.isFinite(n)) max = Math.max(max, n);
  }
  return max;
}

const ALL_FILL_TAGS = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'] as const;
const RPR_AFTER_FILL = new Set(['effectLst', 'effectDag', 'highlight', 'uLnTx', 'uLn', 'uFillTx', 'uFill', 'latin', 'ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst']);
const RPR_AFTER_FONTS = new Set(['cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst']);
const SPPR_AFTER_FILL = new Set(['ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst']);
const SPPR_AFTER_LN = new Set(['effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst']);
const SPPR_AFTER_EFFECT = new Set(['scene3d', 'sp3d', 'extLst']);
const PPR_AFTER_LNSPC = new Set(['spcBef', 'spcAft', 'buClrTx', 'buClr', 'buSzTx', 'buSzPct', 'buSzPts', 'buFontTx', 'buFont', 'buNone', 'buAutoNum', 'buChar', 'buBlip', 'tabLst', 'defRPr', 'extLst']);
const PPR_AFTER_SPCAFT = new Set(['buClrTx', 'buClr', 'buSzTx', 'buSzPct', 'buSzPts', 'buFontTx', 'buFont', 'buNone', 'buAutoNum', 'buChar', 'buBlip', 'tabLst', 'defRPr', 'extLst']);
const PPR_AFTER_BULLET = new Set(['tabLst', 'defRPr', 'extLst']);
const SLD_AFTER_TRANSITION = new Set(['timing', 'extLst']);
const NS_P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';

function insertBeforeFirstMatching(parent: Element, node: Element, afterTags: Set<string>): void {
  for (let i = 0; i < parent.childNodes.length; i++) {
    const ch = parent.childNodes[i];
    if (ch.nodeType === 1 && afterTags.has(localName(ch))) {
      parent.insertBefore(node, ch);
      return;
    }
  }
  parent.appendChild(node);
}

interface EmuTransform {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

function setXfrm(
  elNode: Element,
  box: { x: number; y: number; w: number; h: number; rotation?: number },
  emuX: number,
  emuY: number,
  groupTf?: EmuTransform,
): void {
  const tag = localName(elNode);
  const holder = tag === 'graphicFrame' ? elNode : childByLocal(elNode, 'spPr');
  if (!holder) return;
  let xfrm = childByLocal(holder, 'xfrm');
  const doc = elNode.ownerDocument!;
  if (!xfrm) {
    xfrm = doc.createElementNS(tag === 'graphicFrame' ? NS_P : NS_A, tag === 'graphicFrame' ? 'p:xfrm' : 'a:xfrm');
    holder.insertBefore(xfrm, holder.firstChild);
  }
  if (box.rotation !== undefined && box.rotation !== 0) {
    xfrm.setAttribute('rot', String(Math.round(box.rotation * 60000)));
  } else {
    xfrm.removeAttribute('rot');
  }
  let off = childByLocal(xfrm, 'off');
  if (!off) {
    off = doc.createElementNS(NS_A, 'a:off');
    xfrm.appendChild(off);
  }
  const slideX = box.x * emuX;
  const slideY = box.y * emuY;
  const slideW = box.w * emuX;
  const slideH = box.h * emuY;
  const localX = groupTf ? (slideX - groupTf.tx) / (groupTf.sx || 1) : slideX;
  const localY = groupTf ? (slideY - groupTf.ty) / (groupTf.sy || 1) : slideY;
  const localW = groupTf ? slideW / (groupTf.sx || 1) : slideW;
  const localH = groupTf ? slideH / (groupTf.sy || 1) : slideH;
  off.setAttribute('x', String(Math.round(localX)));
  off.setAttribute('y', String(Math.round(localY)));

  let ext = childByLocal(xfrm, 'ext');
  if (!ext) {
    ext = doc.createElementNS(NS_A, 'a:ext');
    xfrm.appendChild(ext);
  }
  ext.setAttribute('cx', String(Math.max(1, Math.round(localW))));
  ext.setAttribute('cy', String(Math.max(0, Math.round(localH))));
}

interface TxBodyPatchOpts {
  bullets?: boolean;
  bulletsDirty?: boolean;
  padding?: TextPadding;
  paddingDirty?: boolean;
  emuX?: number;
  emuY?: number;
}

function patchTxBody(
  spNode: Element,
  newText: string,
  style: TextStyle | undefined,
  styleChanged: boolean,
  theme: Theme,
  role?: SlideElement['role'],
  txOpts?: TxBodyPatchOpts,
): void {
  const doc = spNode.ownerDocument!;
  let txBody = childByLocal(spNode, 'txBody');
  if (!txBody) {
    txBody = doc.createElementNS(NS_P, 'p:txBody');
    txBody.appendChild(doc.createElementNS(NS_A, 'a:bodyPr'));
    txBody.appendChild(doc.createElementNS(NS_A, 'a:lstStyle'));
    spNode.appendChild(txBody);
  }

  let bodyPr = childByLocal(txBody, 'bodyPr');
  if (!bodyPr) {
    bodyPr = doc.createElementNS(NS_A, 'a:bodyPr');
    txBody.insertBefore(bodyPr, txBody.firstChild);
  }
  if (styleChanged && style?.valign) {
    const vmap: Record<string, string> = { top: 't', middle: 'ctr', bottom: 'b' };
    bodyPr.setAttribute('anchor', vmap[style.valign] ?? 't');
  }
  if (txOpts?.paddingDirty && txOpts.padding) {
    const ex = txOpts.emuX ?? 9525;
    const ey = txOpts.emuY ?? 9525;
    bodyPr.setAttribute('lIns', String(Math.round(txOpts.padding.left * ex)));
    bodyPr.setAttribute('tIns', String(Math.round(txOpts.padding.top * ey)));
    bodyPr.setAttribute('rIns', String(Math.round(txOpts.padding.right * ex)));
    bodyPr.setAttribute('bIns', String(Math.round(txOpts.padding.bottom * ey)));
  }

  // 捕获第一段的 pPr 与 rPr 作为样式模板，最大程度保留原排版样式
  const oldPs = childrenByLocal(txBody, 'p');
  let templatePPr: Element | null = null;
  let templateRPr: Element | null = null;
  for (const p of oldPs) {
    if (!templatePPr) {
      const pp = childByLocal(p, 'pPr');
      if (pp) templatePPr = pp.cloneNode(true) as Element;
    }
    if (!templateRPr) {
      for (const r of childrenByLocal(p, 'r')) {
        const rp = childByLocal(r, 'rPr');
        if (rp) {
          templateRPr = rp.cloneNode(true) as Element;
          break;
        }
      }
    }
  }
  for (const p of oldPs) txBody.removeChild(p);

  const lines = newText.split('\n');
  const needPPr =
    (styleChanged && !!(style?.align || style?.lineHeight !== undefined || style?.paraSpace !== undefined)) ||
    !!txOpts?.bulletsDirty;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const p = doc.createElementNS(NS_A, 'a:p');
    const pPr = templatePPr ? (templatePPr.cloneNode(true) as Element) : needPPr ? doc.createElementNS(NS_A, 'a:pPr') : null;
    if (pPr) {
      if (styleChanged && style?.align) {
        const map: Record<string, string> = { left: 'l', center: 'ctr', right: 'r', justify: 'just' };
        pPr.setAttribute('algn', map[style.align] ?? 'l');
      }
      if (styleChanged && style?.lineHeight !== undefined) {
        for (const old of childrenByLocal(pPr, 'lnSpc')) pPr.removeChild(old);
        const lnSpc = doc.createElementNS(NS_A, 'a:lnSpc');
        const spcPct = doc.createElementNS(NS_A, 'a:spcPct');
        spcPct.setAttribute('val', String(Math.round(style.lineHeight * 100000)));
        lnSpc.appendChild(spcPct);
        insertBeforeFirstMatching(pPr, lnSpc, PPR_AFTER_LNSPC);
      }
      if (styleChanged && style?.paraSpace !== undefined) {
        for (const old of childrenByLocal(pPr, 'spcAft')) pPr.removeChild(old);
        const spcAft = doc.createElementNS(NS_A, 'a:spcAft');
        const spcPts = doc.createElementNS(NS_A, 'a:spcPts');
        spcPts.setAttribute('val', String(Math.round(Math.max(0, style.paraSpace) * 100)));
        spcAft.appendChild(spcPts);
        insertBeforeFirstMatching(pPr, spcAft, PPR_AFTER_SPCAFT);
      }
      if (txOpts?.bulletsDirty) {
        for (const bt of ['buNone', 'buAutoNum', 'buChar', 'buBlip'] as const) {
          for (const old of childrenByLocal(pPr, bt)) pPr.removeChild(old);
        }
        if (txOpts.bullets && line.trim()) {
          const bu = doc.createElementNS(NS_A, 'a:buChar');
          bu.setAttribute('char', '•');
          insertBeforeFirstMatching(pPr, bu, PPR_AFTER_BULLET);
        } else {
          const bn = doc.createElementNS(NS_A, 'a:buNone');
          insertBeforeFirstMatching(pPr, bn, PPR_AFTER_BULLET);
        }
      }
      p.appendChild(pPr);
    }

    const r = doc.createElementNS(NS_A, 'a:r');
    const rPr = templateRPr ? (templateRPr.cloneNode(true) as Element) : doc.createElementNS(NS_A, 'a:rPr');
    if (!rPr.getAttribute('lang')) rPr.setAttribute('lang', 'zh-CN');
    if (styleChanged && style) {
      rPr.setAttribute('sz', String(Math.round(style.fontSize * 100)));
      if (style.bold) rPr.setAttribute('b', '1');
      else rPr.removeAttribute('b');
      if (style.italic) rPr.setAttribute('i', '1');
      else rPr.removeAttribute('i');
      if (style.underline) rPr.setAttribute('u', 'sng');
      else rPr.removeAttribute('u');
      // 替换文字填充色：先清除所有填充选择组元素，再按 CT_TextCharacterProperties 顺序插入（ln 之后、effect/latin/cs 之前）
      for (const ft of ALL_FILL_TAGS) {
        for (const oldFill of childrenByLocal(rPr, ft)) rPr.removeChild(oldFill);
      }
      const sf = doc.createElementNS(NS_A, 'a:solidFill');
      const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
      srgb.setAttribute('val', resolveColor(style.color, theme));
      sf.appendChild(srgb);
      insertBeforeFirstMatching(rPr, sf, RPR_AFTER_FILL);

      // 替换 latin / ea：按 schema 顺序放在 cs / sym / hlinkClick / extLst 之前
      const font = resolveFont(style, theme, role);
      for (const fnTag of ['latin', 'ea'] as const) {
        for (const oldFn of childrenByLocal(rPr, fnTag)) rPr.removeChild(oldFn);
      }
      const latinEl = doc.createElementNS(NS_A, 'a:latin');
      latinEl.setAttribute('typeface', font);
      const eaEl = doc.createElementNS(NS_A, 'a:ea');
      eaEl.setAttribute('typeface', font);
      insertBeforeFirstMatching(rPr, latinEl, RPR_AFTER_FONTS);
      insertBeforeFirstMatching(rPr, eaEl, RPR_AFTER_FONTS);
    }
    r.appendChild(rPr);

    const t = doc.createElementNS(NS_A, 'a:t');
    t.appendChild(doc.createTextNode(line));
    r.appendChild(t);
    p.appendChild(r);
    txBody.appendChild(p);
  }
}

function patchSolidFill(spPr: Element, colorHex: string | null, opacity?: number): void {
  const doc = spPr.ownerDocument!;
  for (const tag of ALL_FILL_TAGS) {
    for (const old of childrenByLocal(spPr, tag)) spPr.removeChild(old);
  }
  if (!colorHex) {
    const nf = doc.createElementNS(NS_A, 'a:noFill');
    insertBeforeFirstMatching(spPr, nf, SPPR_AFTER_FILL);
    return;
  }
  const sf = doc.createElementNS(NS_A, 'a:solidFill');
  const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
  srgb.setAttribute('val', colorHex);
  if (opacity !== undefined && opacity < 1) {
    const a = doc.createElementNS(NS_A, 'a:alpha');
    a.setAttribute('val', String(Math.round(opacity * 100000)));
    srgb.appendChild(a);
  }
  sf.appendChild(srgb);
  insertBeforeFirstMatching(spPr, sf, SPPR_AFTER_FILL);
}

/** 1:1 写入 OOXML 线性渐变填充（严格按 CT_ShapeProperties 顺序置于 ln/effectLst 之前） */
export function patchGradientFill(spPr: Element, gradient: GradientFill, theme: Theme): void {
  const doc = spPr.ownerDocument!;
  for (const tag of ALL_FILL_TAGS) {
    for (const old of childrenByLocal(spPr, tag)) spPr.removeChild(old);
  }
  const gradFill = doc.createElementNS(NS_A, 'a:gradFill');
  const gsLst = doc.createElementNS(NS_A, 'a:gsLst');
  const sorted = [...gradient.stops].sort((a, b) => a.pos - b.pos);
  for (const st of sorted) {
    const gs = doc.createElementNS(NS_A, 'a:gs');
    gs.setAttribute('pos', String(Math.round(Math.max(0, Math.min(1, st.pos)) * 100000)));
    const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
    srgb.setAttribute('val', resolveColor(st.color, theme));
    if (st.opacity !== undefined && st.opacity < 1) {
      const a = doc.createElementNS(NS_A, 'a:alpha');
      a.setAttribute('val', String(Math.round(st.opacity * 100000)));
      srgb.appendChild(a);
    }
    gs.appendChild(srgb);
    gsLst.appendChild(gs);
  }
  gradFill.appendChild(gsLst);
  const lin = doc.createElementNS(NS_A, 'a:lin');
  // 逆变换：CSS angle -> OOXML ang（CSS 90deg = OOXML 0deg 从左到右）
  const ooxmlDeg = ((gradient.angle - 90) % 360 + 360) % 360;
  lin.setAttribute('ang', String(Math.round(ooxmlDeg * 60000)));
  lin.setAttribute('scaled', '1');
  gradFill.appendChild(lin);
  insertBeforeFirstMatching(spPr, gradFill, SPPR_AFTER_FILL);
}

/** 1:1 写入 OOXML 外部投影 <a:effectLst><a:outerShdw>（置于 ln 之后、scene3d/extLst 之前） */
export function patchShadow(spPr: Element, shadow: ShadowSpec | null | undefined, theme: Theme, emuPerPx = 9525): void {
  const doc = spPr.ownerDocument!;
  for (const old of childrenByLocal(spPr, 'effectLst')) spPr.removeChild(old);
  if (!shadow) return;
  const eff = doc.createElementNS(NS_A, 'a:effectLst');
  const shdw = doc.createElementNS(NS_A, 'a:outerShdw');
  const distPx = Math.hypot(shadow.offsetX, shadow.offsetY);
  const dirDeg = ((Math.atan2(shadow.offsetY, shadow.offsetX) * 180) / Math.PI + 360) % 360;
  shdw.setAttribute('blurRad', String(Math.max(0, Math.round(shadow.blur * emuPerPx))));
  shdw.setAttribute('dist', String(Math.max(0, Math.round(distPx * emuPerPx))));
  shdw.setAttribute('dir', String(Math.round(dirDeg * 60000)));
  shdw.setAttribute('algn', 'tl');
  shdw.setAttribute('rotWithShape', '0');
  const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
  srgb.setAttribute('val', resolveColor(shadow.color, theme, '000000'));
  const alpha = doc.createElementNS(NS_A, 'a:alpha');
  alpha.setAttribute('val', String(Math.round(Math.max(0, Math.min(1, shadow.opacity)) * 100000)));
  srgb.appendChild(alpha);
  shdw.appendChild(srgb);
  eff.appendChild(shdw);
  insertBeforeFirstMatching(spPr, eff, SPPR_AFTER_EFFECT);
}

/** 1:1 写入幻灯片切换动画 <p:transition>（严格置于 cSld/clrMapOvr 之后、timing/extLst 之前） */
export function patchSlideTransition(sDoc: Document, transition: SlideTransition | undefined): void {
  const root = sDoc.documentElement;
  if (!root) return;
  for (const old of childrenByLocal(root, 'transition')) root.removeChild(old);
  if (!transition || transition.type === 'none') return;

  const tr = sDoc.createElementNS(NS_P, 'p:transition');
  const dur = Math.max(100, Math.min(10000, Math.round(transition.durationMs ?? 500)));
  tr.setAttribute('spd', dur <= 350 ? 'fast' : dur >= 850 ? 'slow' : 'med');
  tr.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:p14', NS_P14);
  tr.setAttributeNS(NS_P14, 'p14:dur', String(dur));

  const dir = transition.direction ?? 'l';
  let child: Element;
  switch (transition.type) {
    case 'fade':
      child = sDoc.createElementNS(NS_P, 'p:fade');
      break;
    case 'push':
      child = sDoc.createElementNS(NS_P, 'p:push');
      child.setAttribute('dir', dir);
      break;
    case 'wipe':
      child = sDoc.createElementNS(NS_P, 'p:wipe');
      child.setAttribute('dir', dir);
      break;
    case 'cut':
      child = sDoc.createElementNS(NS_P, 'p:cut');
      break;
    case 'split':
      child = sDoc.createElementNS(NS_P, 'p:split');
      child.setAttribute('orient', 'horz');
      child.setAttribute('dir', 'out');
      break;
    case 'blinds':
      child = sDoc.createElementNS(NS_P, 'p:blinds');
      child.setAttribute('dir', 'horz');
      break;
    case 'dissolve':
      child = sDoc.createElementNS(NS_P, 'p:dissolve');
      break;
    default:
      return;
  }
  tr.appendChild(child);
  insertBeforeFirstMatching(root, tr, SLD_AFTER_TRANSITION);
}

function patchStroke(spPr: Element, stroke: ShapeElement['stroke'], theme: Theme): void {
  const doc = spPr.ownerDocument!;
  for (const oldLn of childrenByLocal(spPr, 'ln')) spPr.removeChild(oldLn);
  const ln = doc.createElementNS(NS_A, 'a:ln');
  if (!stroke) {
    ln.appendChild(doc.createElementNS(NS_A, 'a:noFill'));
  } else {
    ln.setAttribute('w', String(Math.round(stroke.width * 12700)));
    const sf = doc.createElementNS(NS_A, 'a:solidFill');
    const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
    srgb.setAttribute('val', resolveColor(stroke.color, theme));
    sf.appendChild(srgb);
    ln.appendChild(sf);
    if (stroke.dash && stroke.dash !== 'solid') {
      const dash = doc.createElementNS(NS_A, 'a:prstDash');
      dash.setAttribute('val', stroke.dash);
      ln.appendChild(dash);
    }
  }
  insertBeforeFirstMatching(spPr, ln, SPPR_AFTER_LN);
}

function patchSlideBgColor(sDoc: Document, colorHex: string): void {
  const cSld = descendantsByLocal(sDoc, 'cSld')[0];
  if (!cSld) return;
  const oldBg = childByLocal(cSld, 'bg');
  if (oldBg) cSld.removeChild(oldBg);
  const bg = sDoc.createElementNS(NS_P, 'p:bg');
  const bgPr = sDoc.createElementNS(NS_P, 'p:bgPr');
  const sf = sDoc.createElementNS(NS_A, 'a:solidFill');
  const srgb = sDoc.createElementNS(NS_A, 'a:srgbClr');
  srgb.setAttribute('val', colorHex);
  sf.appendChild(srgb);
  bgPr.appendChild(sf);
  bg.appendChild(bgPr);
  const spTree = childByLocal(cSld, 'spTree');
  if (spTree) cSld.insertBefore(bg, spTree);
  else cSld.insertBefore(bg, cSld.firstChild);
}

function patchTableNode(gfNode: Element, el: TableElement, theme: Theme, styleDirty: boolean, emuX: number): void {
  const tbl = descendantsByLocal(gfNode, 'tbl')[0];
  if (!tbl) return;
  const doc = gfNode.ownerDocument!;
  const rows = el.rows;
  const ncol = Math.max(...rows.map((r) => r.length), 1);

  // 同步 tblGrid 列定义
  let grid = childByLocal(tbl, 'tblGrid');
  if (!grid) {
    grid = doc.createElementNS(NS_A, 'a:tblGrid');
    const firstTr = childByLocal(tbl, 'tr');
    if (firstTr) tbl.insertBefore(grid, firstTr);
    else tbl.appendChild(grid);
  }
  const existingCols = childrenByLocal(grid, 'gridCol');
  if (existingCols.length !== ncol) {
    for (const c of existingCols) grid.removeChild(c);
    const colW = Math.max(1, Math.round((el.w * emuX) / ncol));
    for (let ci = 0; ci < ncol; ci++) {
      const gc = doc.createElementNS(NS_A, 'a:gridCol');
      gc.setAttribute('w', String(colW));
      grid.appendChild(gc);
    }
  }

  const trNodes = childrenByLocal(tbl, 'tr');
  for (let ri = 0; ri < rows.length; ri++) {
    let tr = trNodes[ri];
    if (!tr && trNodes.length) {
      tr = trNodes[trNodes.length - 1].cloneNode(true) as Element;
      tbl.appendChild(tr);
    }
    if (!tr) continue;
    let tcNodes = childrenByLocal(tr, 'tc');
    // 增列：克隆最后一格
    while (tcNodes.length < ncol && tcNodes.length > 0) {
      const cloned = tcNodes[tcNodes.length - 1].cloneNode(true) as Element;
      tr.appendChild(cloned);
      tcNodes = childrenByLocal(tr, 'tc');
    }
    // 删列：移除多余格
    while (tcNodes.length > ncol) {
      tr.removeChild(tcNodes[tcNodes.length - 1]);
      tcNodes = childrenByLocal(tr, 'tc');
    }
    for (let ci = 0; ci < ncol; ci++) {
      const tc = tcNodes[ci];
      if (!tc) continue;
      let txBody = childByLocal(tc, 'txBody');
      if (!txBody) {
        txBody = doc.createElementNS(NS_A, 'a:txBody');
        txBody.appendChild(doc.createElementNS(NS_A, 'a:bodyPr'));
        txBody.appendChild(doc.createElementNS(NS_A, 'a:lstStyle'));
        tc.appendChild(txBody);
      }
      const oldPs = childrenByLocal(txBody, 'p');
      const firstRPr = oldPs[0] ? (descendantsByLocal(oldPs[0], 'rPr')[0]?.cloneNode(true) as Element | undefined) : undefined;
      for (const p of oldPs) txBody.removeChild(p);
      const p = doc.createElementNS(NS_A, 'a:p');
      const r = doc.createElementNS(NS_A, 'a:r');
      const rPr = firstRPr ?? doc.createElementNS(NS_A, 'a:rPr');
      if (styleDirty) {
        rPr.setAttribute('sz', String(Math.round(el.style.fontSize * 100)));
        for (const ft of ALL_FILL_TAGS) for (const oldF of childrenByLocal(rPr, ft)) rPr.removeChild(oldF);
        const sf = doc.createElementNS(NS_A, 'a:solidFill');
        const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
        srgb.setAttribute('val', resolveColor(el.style.color, theme));
        sf.appendChild(srgb);
        insertBeforeFirstMatching(rPr, sf, RPR_AFTER_FILL);
      }
      r.appendChild(rPr);
      const t = doc.createElementNS(NS_A, 'a:t');
      t.appendChild(doc.createTextNode(rows[ri][ci] ?? ''));
      r.appendChild(t);
      p.appendChild(r);
      txBody.appendChild(p);
    }
  }
  for (let ri = rows.length; ri < trNodes.length; ri++) {
    tbl.removeChild(trNodes[ri]);
  }
}

function patchChartXml(chartXml: string, el: ChartElement): string {
  const doc = parseXmlSafe(chartXml);

  // 移除过期 externalData 防止 PowerPoint 用旧内嵌 Excel 覆盖更新后的缓存
  for (const ext of descendantsByLocal(doc, 'externalData')) {
    ext.parentNode?.removeChild(ext);
  }

  // 更新标题（如果存在）
  if (el.title !== undefined) {
    const titleNode = descendantsByLocal(doc, 'title')[0];
    if (titleNode) {
      const ts = descendantsByLocal(titleNode, 't');
      if (ts.length) {
        ts[0].textContent = el.title;
        for (let i = 1; i < ts.length; i++) ts[i].textContent = '';
      }
    }
  }

  const plotArea = descendantsByLocal(doc, 'plotArea')[0];
  const chartNode =
    childByLocal(plotArea, 'barChart') ??
    childByLocal(plotArea, 'bar3DChart') ??
    childByLocal(plotArea, 'lineChart') ??
    childByLocal(plotArea, 'line3DChart') ??
    childByLocal(plotArea, 'pieChart') ??
    childByLocal(plotArea, 'pie3DChart') ??
    childByLocal(plotArea, 'doughnutChart') ??
    plotArea;

  if (!chartNode) return serializeXml(doc);
  const serNodes = childrenByLocal(chartNode, 'ser');

  const writeStrCache = (parent: Element, vals: string[]) => {
    const cache = descendantsByLocal(parent, 'strCache')[0] ?? descendantsByLocal(parent, 'numCache')[0];
    if (!cache) return;
    for (const pt of childrenByLocal(cache, 'pt')) cache.removeChild(pt);
    let ptCount = childByLocal(cache, 'ptCount');
    if (!ptCount) {
      ptCount = doc.createElementNS(NS_C, 'c:ptCount');
      cache.insertBefore(ptCount, cache.firstChild);
    }
    ptCount.setAttribute('val', String(vals.length));
    const extLst = childByLocal(cache, 'extLst');
    vals.forEach((v, idx) => {
      const pt = doc.createElementNS(NS_C, 'c:pt');
      pt.setAttribute('idx', String(idx));
      const vn = doc.createElementNS(NS_C, 'c:v');
      vn.appendChild(doc.createTextNode(v));
      pt.appendChild(vn);
      if (extLst) cache.insertBefore(pt, extLst);
      else cache.appendChild(pt);
    });
  };

  for (let si = 0; si < el.series.length; si++) {
    let ser = serNodes[si];
    if (!ser && serNodes.length) {
      ser = serNodes[serNodes.length - 1].cloneNode(true) as Element;
      const idxEl = childByLocal(ser, 'idx');
      const ordEl = childByLocal(ser, 'order');
      if (idxEl) idxEl.setAttribute('val', String(si));
      if (ordEl) ordEl.setAttribute('val', String(si));
      // Insert right after last existing <c:ser>
      const lastSer = childrenByLocal(chartNode, 'ser').slice(-1)[0];
      if (lastSer?.nextSibling) chartNode.insertBefore(ser, lastSer.nextSibling);
      else chartNode.appendChild(ser);
    }
    if (!ser) continue;

    // Series name
    const tx = childByLocal(ser, 'tx');
    if (tx) {
      const vs = descendantsByLocal(tx, 'v');
      if (vs.length) vs[0].textContent = el.series[si].name;
      else {
        const ts = descendantsByLocal(tx, 't');
        if (ts.length) ts[0].textContent = el.series[si].name;
      }
    }
    // Categories
    const cat = childByLocal(ser, 'cat');
    if (cat) writeStrCache(cat, el.categories);
    // Values
    const val = childByLocal(ser, 'val');
    if (val) writeStrCache(val, el.series[si].values.map((n) => String(n)));
  }

  for (let si = el.series.length; si < serNodes.length; si++) {
    chartNode.removeChild(serNodes[si]);
  }

  return serializeXml(doc);
}

function buildFreeElementNode(
  doc: Document,
  el: SlideElement,
  nextId: number,
  theme: Theme,
  emuX: number,
  emuY: number,
  imageRId?: string,
): Element | null {
  const x = Math.round(el.x * emuX);
  const y = Math.round(el.y * emuY);
  const cx = Math.max(1, Math.round(el.w * emuX));
  const cy = Math.max(0, Math.round(el.h * emuY));

  if (el.type === 'text') {
    const sp = doc.createElementNS(NS_P, 'p:sp');
    const nv = doc.createElementNS(NS_P, 'p:nvSpPr');
    const cNv = doc.createElementNS(NS_P, 'p:cNvPr');
    cNv.setAttribute('id', String(nextId));
    cNv.setAttribute('name', el.name || `TextBox ${nextId}`);
    const cNvSp = doc.createElementNS(NS_P, 'p:cNvSpPr');
    cNvSp.setAttribute('txBox', '1');
    nv.appendChild(cNv);
    nv.appendChild(cNvSp);
    nv.appendChild(doc.createElementNS(NS_P, 'p:nvPr'));
    sp.appendChild(nv);

    const spPr = doc.createElementNS(NS_P, 'p:spPr');
    const xfrm = doc.createElementNS(NS_A, 'a:xfrm');
    if (el.rotation) xfrm.setAttribute('rot', String(Math.round(el.rotation * 60000)));
    const off = doc.createElementNS(NS_A, 'a:off');
    off.setAttribute('x', String(x));
    off.setAttribute('y', String(y));
    const ext = doc.createElementNS(NS_A, 'a:ext');
    ext.setAttribute('cx', String(cx));
    ext.setAttribute('cy', String(cy));
    xfrm.appendChild(off);
    xfrm.appendChild(ext);
    spPr.appendChild(xfrm);
    const geom = doc.createElementNS(NS_A, 'a:prstGeom');
    geom.setAttribute('prst', 'rect');
    geom.appendChild(doc.createElementNS(NS_A, 'a:avLst'));
    spPr.appendChild(geom);
    if (el.fill) patchSolidFill(spPr, resolveColor(el.fill, theme));
    else spPr.appendChild(doc.createElementNS(NS_A, 'a:noFill'));
    sp.appendChild(spPr);

    patchTxBody(sp, el.text, el.style, true, theme, el.role, {
      bullets: el.bullets,
      bulletsDirty: !!el.bullets,
      padding: el.padding,
      paddingDirty: !!el.padding,
      emuX,
      emuY,
    });
    return sp;
  }

  if (el.type === 'shape') {
    const sp = doc.createElementNS(NS_P, 'p:sp');
    const nv = doc.createElementNS(NS_P, 'p:nvSpPr');
    const cNv = doc.createElementNS(NS_P, 'p:cNvPr');
    cNv.setAttribute('id', String(nextId));
    cNv.setAttribute('name', el.name || `Shape ${nextId}`);
    nv.appendChild(cNv);
    nv.appendChild(doc.createElementNS(NS_P, 'p:cNvSpPr'));
    nv.appendChild(doc.createElementNS(NS_P, 'p:nvPr'));
    sp.appendChild(nv);

    const spPr = doc.createElementNS(NS_P, 'p:spPr');
    const xfrm = doc.createElementNS(NS_A, 'a:xfrm');
    if (el.rotation) xfrm.setAttribute('rot', String(Math.round(el.rotation * 60000)));
    const off = doc.createElementNS(NS_A, 'a:off');
    off.setAttribute('x', String(x));
    off.setAttribute('y', String(y));
    const ext = doc.createElementNS(NS_A, 'a:ext');
    ext.setAttribute('cx', String(cx));
    ext.setAttribute('cy', String(cy));
    xfrm.appendChild(off);
    xfrm.appendChild(ext);
    spPr.appendChild(xfrm);

    const geom = doc.createElementNS(NS_A, 'a:prstGeom');
    geom.setAttribute('prst', PRST_MAP[el.shape] ?? 'rect');
    geom.appendChild(doc.createElementNS(NS_A, 'a:avLst'));
    spPr.appendChild(geom);

    if (el.gradient) patchGradientFill(spPr, el.gradient, theme);
    else patchSolidFill(spPr, el.fill ? resolveColor(el.fill, theme) : null, el.fillOpacity);

    patchStroke(spPr, el.stroke, theme);
    if (el.shadow) patchShadow(spPr, el.shadow, theme, emuX);
    sp.appendChild(spPr);

    if (el.text && el.style) {
      patchTxBody(sp, el.text, el.style, true, theme, el.role, {
        padding: el.padding,
        paddingDirty: !!el.padding,
        emuX,
        emuY,
      });
    }
    return sp;
  }

  if (el.type === 'image' && imageRId) {
    const pic = doc.createElementNS(NS_P, 'p:pic');
    const nv = doc.createElementNS(NS_P, 'p:nvPicPr');
    const cNv = doc.createElementNS(NS_P, 'p:cNvPr');
    cNv.setAttribute('id', String(nextId));
    cNv.setAttribute('name', el.name || `Picture ${nextId}`);
    nv.appendChild(cNv);
    nv.appendChild(doc.createElementNS(NS_P, 'p:cNvPicPr'));
    nv.appendChild(doc.createElementNS(NS_P, 'p:nvPr'));
    pic.appendChild(nv);

    const blipFill = doc.createElementNS(NS_P, 'p:blipFill');
    const blip = doc.createElementNS(NS_A, 'a:blip');
    blip.setAttributeNS(NS_R, 'r:embed', imageRId);
    blipFill.appendChild(blip);
    const stretch = doc.createElementNS(NS_A, 'a:stretch');
    stretch.appendChild(doc.createElementNS(NS_A, 'a:fillRect'));
    blipFill.appendChild(stretch);
    pic.appendChild(blipFill);

    const spPr = doc.createElementNS(NS_P, 'p:spPr');
    const xfrm = doc.createElementNS(NS_A, 'a:xfrm');
    if (el.rotation) xfrm.setAttribute('rot', String(Math.round(el.rotation * 60000)));
    const off = doc.createElementNS(NS_A, 'a:off');
    off.setAttribute('x', String(x));
    off.setAttribute('y', String(y));
    const ext = doc.createElementNS(NS_A, 'a:ext');
    ext.setAttribute('cx', String(cx));
    ext.setAttribute('cy', String(cy));
    xfrm.appendChild(off);
    xfrm.appendChild(ext);
    spPr.appendChild(xfrm);
    const geom = doc.createElementNS(NS_A, 'a:prstGeom');
    geom.setAttribute('prst', el.clipShape === 'ellipse' ? 'ellipse' : el.clipShape === 'roundRect' ? 'roundRect' : 'rect');
    geom.appendChild(doc.createElementNS(NS_A, 'a:avLst'));
    spPr.appendChild(geom);
    if (el.shadow) patchShadow(spPr, el.shadow, theme, emuX);
    pic.appendChild(spPr);
    return pic;
  }

  if (el.type === 'table') {
    const gf = doc.createElementNS(NS_P, 'p:graphicFrame');
    const nv = doc.createElementNS(NS_P, 'p:nvGraphicFramePr');
    const cNv = doc.createElementNS(NS_P, 'p:cNvPr');
    cNv.setAttribute('id', String(nextId));
    cNv.setAttribute('name', el.name || `Table ${nextId}`);
    nv.appendChild(cNv);
    nv.appendChild(doc.createElementNS(NS_P, 'p:cNvGraphicFramePr'));
    nv.appendChild(doc.createElementNS(NS_P, 'p:nvPr'));
    gf.appendChild(nv);

    const xfrm = doc.createElementNS(NS_P, 'p:xfrm');
    const off = doc.createElementNS(NS_A, 'a:off');
    off.setAttribute('x', String(x));
    off.setAttribute('y', String(y));
    const ext = doc.createElementNS(NS_A, 'a:ext');
    ext.setAttribute('cx', String(cx));
    ext.setAttribute('cy', String(cy));
    xfrm.appendChild(off);
    xfrm.appendChild(ext);
    gf.appendChild(xfrm);

    const graphic = doc.createElementNS(NS_A, 'a:graphic');
    const gd = doc.createElementNS(NS_A, 'a:graphicData');
    gd.setAttribute('uri', 'http://schemas.openxmlformats.org/drawingml/2006/table');
    const tbl = doc.createElementNS(NS_A, 'a:tbl');
    const ncol = Math.max(...el.rows.map((r) => r.length), 1);
    const colW = Math.round(cx / ncol);
    const rowH = Math.round(cy / Math.max(el.rows.length, 1));
    const grid = doc.createElementNS(NS_A, 'a:tblGrid');
    for (let c = 0; c < ncol; c++) {
      const gc = doc.createElementNS(NS_A, 'a:gridCol');
      gc.setAttribute('w', String(colW));
      grid.appendChild(gc);
    }
    tbl.appendChild(grid);
    for (const [ri, row] of el.rows.entries()) {
      const tr = doc.createElementNS(NS_A, 'a:tr');
      tr.setAttribute('h', String(rowH));
      for (let ci = 0; ci < ncol; ci++) {
        const tc = doc.createElementNS(NS_A, 'a:tc');
        const txBody = doc.createElementNS(NS_A, 'a:txBody');
        txBody.appendChild(doc.createElementNS(NS_A, 'a:bodyPr'));
        txBody.appendChild(doc.createElementNS(NS_A, 'a:lstStyle'));
        const p = doc.createElementNS(NS_A, 'a:p');
        const r = doc.createElementNS(NS_A, 'a:r');
        const rPr = doc.createElementNS(NS_A, 'a:rPr');
        rPr.setAttribute('lang', 'zh-CN');
        rPr.setAttribute('sz', String(Math.round((el.style.fontSize || 12) * 100)));
        if (ri === 0) rPr.setAttribute('b', '1');
        const sf = doc.createElementNS(NS_A, 'a:solidFill');
        const srgb = doc.createElementNS(NS_A, 'a:srgbClr');
        srgb.setAttribute('val', ri === 0 ? resolveColor(el.headerColor ?? 'FFFFFF', theme) : resolveColor(el.style.color, theme));
        sf.appendChild(srgb);
        rPr.appendChild(sf);
        r.appendChild(rPr);
        const t = doc.createElementNS(NS_A, 'a:t');
        t.appendChild(doc.createTextNode(row[ci] ?? ''));
        r.appendChild(t);
        p.appendChild(r);
        txBody.appendChild(p);
        tc.appendChild(txBody);
        const tcPr = doc.createElementNS(NS_A, 'a:tcPr');
        const fillHex = ri === 0 ? resolveColor(el.headerFill ?? 'theme:primary', theme) : ri % 2 === 0 ? resolveColor('theme:surface', theme) : 'FFFFFF';
        patchSolidFill(tcPr, fillHex);
        tc.appendChild(tcPr);
        tr.appendChild(tc);
      }
      tbl.appendChild(tr);
    }
    gd.appendChild(tbl);
    graphic.appendChild(gd);
    gf.appendChild(graphic);
    return gf;
  }

  return null;
}

function findBlankLayoutTarget(zip: JSZip): string {
  const layouts = Object.keys(zip.files)
    .filter((f) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/slideLayout(\d+)/)![1]) - Number(b.match(/slideLayout(\d+)/)![1]));
  return layouts[0] ? `../slideLayouts/${path.basename(layouts[0])}` : '../slideLayouts/slideLayout1.xml';
}

export async function exportNativePptx(
  deck: Deck,
  sourcePptxBuf: Buffer,
  slideSize: { cx: number; cy: number },
  opts: ExportOptions,
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(sourcePptxBuf);

  const ctXml = await zip.file('[Content_Types].xml')?.async('string');
  const presXml = await zip.file('ppt/presentation.xml')?.async('string');
  const presRelsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
  if (!ctXml || !presXml || !presRelsXml) throw new Error('原 PPTX 底包缺少必要清单文件');

  const ctDoc = parseXmlSafe(ctXml);
  const presDoc = parseXmlSafe(presXml);
  const presRelsDoc = parseXmlSafe(presRelsXml);
  const presRelsMap = parseRels(presRelsXml);

  // 直接从底包 presentation.xml 读取真实画幅尺寸（防止删模板 JSON 后按默认尺寸错误缩放非标准 16:9 模板）
  const sldSz = descendantsByLocal(presDoc, 'sldSz')[0];
  const realCx = Number(attr(sldSz, 'cx')) || slideSize.cx;
  const realCy = Number(attr(sldSz, 'cy')) || slideSize.cy;
  const emuX = realCx / SLIDE_W;
  const emuY = realCy / SLIDE_H;

  // 1. 快照原所有幻灯片及其 rels、chart XML
  const origSlidePaths: string[] = [];
  for (const sldId of descendantsByLocal(presDoc, 'sldId')) {
    const rId = attr(sldId, 'r:id') ?? attr(sldId, 'id');
    const rel = rId ? presRelsMap.get(rId) : undefined;
    if (rel) {
      const p = resolveZipPath('ppt/presentation.xml', rel.target);
      if (zip.file(p)) origSlidePaths.push(p);
    }
  }
  const origSlides = await Promise.all(
    origSlidePaths.map(async (p) => ({
      path: p,
      xml: await zip.file(p)!.async('string'),
      relsXml: (await zip.file(relsPathFor(p))?.async('string')) ?? null,
    })),
  );

  // 快照原 chart 文件及 chart rels
  const origCharts = new Map<string, { xml: string; relsXml: string | null }>();
  let maxChartNum = 0;
  for (const f of Object.keys(zip.files)) {
    const m = f.match(/^ppt\/charts\/chart(\d+)\.xml$/);
    if (m) {
      maxChartNum = Math.max(maxChartNum, Number(m[1]));
      origCharts.set(f, {
        xml: await zip.file(f)!.async('string'),
        relsXml: (await zip.file(relsPathFor(f))?.async('string')) ?? null,
      });
    }
  }

  // 2. 清理旧 slides / notesSlides
  for (const f of Object.keys(zip.files)) {
    if (/^ppt\/slides\/slide\d+\.xml$/.test(f) || /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(f) || /^ppt\/notesSlides\//.test(f)) {
      zip.remove(f);
    }
  }
  // 清理 [Content_Types].xml 中的旧 slide/notesSlide Override
  for (const ov of descendantsByLocal(ctDoc, 'Override')) {
    const pn = attr(ov, 'PartName') ?? '';
    if (/^\/ppt\/slides\/slide\d+\.xml$/.test(pn) || /^\/ppt\/notesSlides\/notesSlide\d+\.xml$/.test(pn)) {
      ov.parentNode?.removeChild(ov);
    }
  }
  // 清理 presentation.xml.rels 中的旧 slide 关系
  for (const rel of descendantsByLocal(presRelsDoc, 'Relationship')) {
    if (attr(rel, 'Type') === REL_SLIDE) rel.parentNode?.removeChild(rel);
  }
  // 清空 sldIdLst
  let sldIdLst = descendantsByLocal(presDoc, 'sldIdLst')[0];
  if (!sldIdLst) {
    sldIdLst = presDoc.createElementNS(NS_P, 'p:sldIdLst');
    presDoc.documentElement!.appendChild(sldIdLst);
  }
  while (sldIdLst.firstChild) sldIdLst.removeChild(sldIdLst.firstChild);

  const blankLayoutTarget = findBlankLayoutTarget(zip);
  const usedChartPaths = new Set<string>();
  let customMediaSeq = 1;

  // 3. 按 deck.slides 顺序重建每一页
  for (let i = 0; i < deck.slides.length; i++) {
    const slide = deck.slides[i];
    const slideNum = i + 1;
    const outSlidePath = `ppt/slides/slide${slideNum}.xml`;
    const outSlideRelsPath = `ppt/slides/_rels/slide${slideNum}.xml.rels`;

    const hasSource = slide.sourceSlideIndex !== undefined && origSlides[slide.sourceSlideIndex] !== undefined;

    let sDoc: Document;
    let sRelsDoc: Document;

    if (hasSource) {
      const src = origSlides[slide.sourceSlideIndex!];
      sDoc = parseXmlSafe(src.xml);
      sRelsDoc = parseXmlSafe(
        src.relsXml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"></Relationships>`,
      );
      // 移除原 notesSlide 关系（若有备注后文重建）
      for (const rel of descendantsByLocal(sRelsDoc, 'Relationship')) {
        if (attr(rel, 'Type') === REL_NOTES) rel.parentNode?.removeChild(rel);
      }

      if (slide.showMaster === false) sDoc.documentElement?.setAttribute('showMasterSp', '0');
      else sDoc.documentElement?.removeAttribute('showMasterSp');

      // 若用户修改了页面背景色，同步回写 <p:bg>
      if (slide.background?.color && slide.ooxmlBgColor !== undefined && slide.background.color !== slide.ooxmlBgColor) {
        patchSlideBgColor(sDoc, resolveColor(slide.background.color, deck.theme));
      }

      const spTree = descendantsByLocal(sDoc, 'spTree')[0];
      if (spTree) {
        const byOoxml = new Map<string, SlideElement>();
        for (const el of slide.elements) {
          if (el.ooxmlId) byOoxml.set(el.ooxmlId, el);
        }
        const parsedIdSet = slide.parsedOoxmlIds ? new Set(slide.parsedOoxmlIds) : null;

        // 递归处理 spTree（支持顶层元素与 grpSp 内子元素坐标逆变换）
        const patchContainer = async (container: Element, idPrefix: string, groupTf?: EmuTransform) => {
          const children: Element[] = [];
          for (let k = 0; k < container.childNodes.length; k++) {
            const cn = container.childNodes[k];
            if (cn.nodeType === 1) children.push(cn as Element);
          }

          for (const node of children) {
            const tag = localName(node);
            if (tag === 'nvGrpSpPr' || tag === 'grpSpPr') continue;
            if (tag === 'grpSp') {
              const nv = childByLocal(node, 'nvGrpSpPr');
              const gid = attr(childByLocal(nv, 'cNvPr'), 'id') ?? '';
              const nextPrefix = idPrefix ? `${idPrefix}/${gid}` : gid;
              const grpSpPr = childByLocal(node, 'grpSpPr');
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
              const parentTf: EmuTransform = groupTf ?? { tx: 0, ty: 0, sx: 1, sy: 1 };
              const nextTf: EmuTransform = {
                tx: parentTf.tx + (gx - cox * sx) * parentTf.sx,
                ty: parentTf.ty + (gy - coy * sy) * parentTf.sy,
                sx: parentTf.sx * sx,
                sy: parentTf.sy * sy,
              };
              await patchContainer(node, nextPrefix, nextTf);
              continue;
            }
            if (!['sp', 'pic', 'cxnSp', 'graphicFrame'].includes(tag)) continue;

            const nv =
              childByLocal(node, 'nvSpPr') ??
              childByLocal(node, 'nvPicPr') ??
              childByLocal(node, 'nvCxnSpPr') ??
              childByLocal(node, 'nvGraphicFramePr');
            const rawId = attr(childByLocal(nv, 'cNvPr'), 'id');
            if (!rawId) continue;
            const ooxmlId = idPrefix ? `${idPrefix}/${rawId}` : rawId;

            const el = byOoxml.get(ooxmlId);
            if (!el) {
              // 若该节点从未被解析器导入（如无 xfrm 的母版占位符、SmartArt、OLE、EMF/WMF），严禁误删
              if (parsedIdSet && !parsedIdSet.has(ooxmlId)) continue;
              if (tag === 'graphicFrame' && !descendantsByLocal(node, 'tbl').length && !descendantsByLocal(node, 'chart').length) {
                continue;
              }
              container.removeChild(node);
              continue;
            }

            const orig = el.ooxmlOrigin;
            const geomDirty =
              !orig ||
              Math.abs(el.x - orig.x) > 0.5 ||
              Math.abs(el.y - orig.y) > 0.5 ||
              Math.abs(el.w - orig.w) > 0.5 ||
              Math.abs(el.h - orig.h) > 0.5 ||
              (el.rotation ?? 0) !== (orig.rotation ?? 0);

            if (geomDirty) {
              setXfrm(node, el, emuX, emuY, groupTf);
            }

            if (el.type === 'text') {
              const textDirty = !orig || el.text !== orig.text;
              const styleDirty =
                !orig ||
                el.style.fontSize !== orig.fontSize ||
                el.style.fontFamily !== orig.fontFamily ||
                !!el.style.bold !== !!orig.bold ||
                !!el.style.italic !== !!orig.italic ||
                !!el.style.underline !== !!orig.underline ||
                el.style.color !== orig.color ||
                el.style.align !== orig.align ||
                el.style.valign !== orig.valign ||
                el.style.lineHeight !== orig.lineHeight ||
                el.style.paraSpace !== orig.paraSpace;
              const bulletsDirty = !!el.bullets !== !!orig?.bullets;
              const paddingDirty = JSON.stringify(el.padding ?? null) !== JSON.stringify(orig?.padding ?? null);
              const fillDirty = (el.fill ?? null) !== (orig?.fill ?? null);
              if (fillDirty) {
                const spPr = childByLocal(node, 'spPr');
                if (spPr) patchSolidFill(spPr, el.fill ? resolveColor(el.fill, deck.theme) : null);
              }
              if (textDirty || styleDirty || bulletsDirty || paddingDirty) {
                patchTxBody(node, el.text, el.style, styleDirty, deck.theme, el.role, {
                  bullets: el.bullets,
                  bulletsDirty,
                  padding: el.padding,
                  paddingDirty,
                  emuX,
                  emuY,
                });
              }
            } else if (el.type === 'shape') {
              const gradHash = el.gradient ? simpleHash(JSON.stringify(el.gradient)) : undefined;
              const gradDirty = gradHash !== orig?.gradientHash;
              const fillDirty = !orig || (el.fill ?? null) !== (orig.fill ?? null) || el.fillOpacity !== orig.fillOpacity || gradDirty;
              if (fillDirty) {
                const spPr = childByLocal(node, 'spPr');
                if (spPr) {
                  if (el.gradient) patchGradientFill(spPr, el.gradient, deck.theme);
                  else patchSolidFill(spPr, el.fill ? resolveColor(el.fill, deck.theme) : null, el.fillOpacity);
                }
              }
              const strokeDirty =
                !orig ||
                (el.stroke?.color ?? null) !== (orig.strokeColor ?? null) ||
                el.stroke?.width !== orig.strokeWidth ||
                el.stroke?.dash !== orig.strokeDash;
              if (strokeDirty) {
                const spPr = childByLocal(node, 'spPr');
                if (spPr) patchStroke(spPr, el.stroke, deck.theme);
              }
              const shadowHash = el.shadow ? simpleHash(JSON.stringify(el.shadow)) : undefined;
              if (shadowHash !== orig?.shadowHash) {
                const spPr = childByLocal(node, 'spPr');
                if (spPr) patchShadow(spPr, el.shadow, deck.theme, emuX);
              }
              const textDirty = !orig || (el.text ?? '') !== (orig.text ?? '');
              const styleDirty =
                !!el.style &&
                (!orig ||
                  el.style.fontSize !== orig.fontSize ||
                  el.style.fontFamily !== orig.fontFamily ||
                  !!el.style.bold !== !!orig.bold ||
                  !!el.style.italic !== !!orig.italic ||
                  !!el.style.underline !== !!orig.underline ||
                  el.style.color !== orig.color ||
                  el.style.align !== orig.align ||
                  el.style.valign !== orig.valign ||
                  el.style.lineHeight !== orig.lineHeight ||
                  el.style.paraSpace !== orig.paraSpace);
              const paddingDirty = JSON.stringify(el.padding ?? null) !== JSON.stringify(orig?.padding ?? null);
              if ((textDirty || styleDirty || paddingDirty) && el.text !== undefined) {
                patchTxBody(node, el.text, el.style, styleDirty, deck.theme, el.role, {
                  padding: el.padding,
                  paddingDirty,
                  emuX,
                  emuY,
                });
              }
            } else if (el.type === 'image') {
              const srcDirty = !orig || el.src !== orig.src;
              if (srcDirty) {
                const loaded = await loadImageBytes(el.src, opts);
                if (loaded) {
                  const mediaName = `custom_${customMediaSeq++}.${loaded.ext}`;
                  zip.file(`ppt/media/${mediaName}`, loaded.data);
                  ensureContentTypeDefault(ctDoc, loaded.ext);
                  const newRId = nextRelId(sRelsDoc);
                  appendRel(sRelsDoc, newRId, REL_IMAGE, `../media/${mediaName}`);
                  const blip = descendantsByLocal(node, 'blip')[0];
                  if (blip) blip.setAttributeNS(NS_R, 'r:embed', newRId);
                }
              }
              const shadowHash = el.shadow ? simpleHash(JSON.stringify(el.shadow)) : undefined;
              if (shadowHash !== orig?.shadowHash) {
                const spPr = childByLocal(node, 'spPr');
                if (spPr) patchShadow(spPr, el.shadow, deck.theme, emuX);
              }
            } else if (el.type === 'table') {
              const rowsDirty = !orig || simpleHash(JSON.stringify(el.rows)) !== orig.rowsHash;
              const styleDirty = !orig || simpleHash(JSON.stringify(el.style)) !== orig.tableStyleHash;
              if (rowsDirty || styleDirty) patchTableNode(node, el, deck.theme, styleDirty, emuX);
            } else if (el.type === 'chart') {
              const chartDirty = !orig || simpleHash(JSON.stringify({ title: el.title, categories: el.categories, series: el.series })) !== orig.chartHash;
              const chartRef = descendantsByLocal(node, 'chart')[0];
              const relId = attr(chartRef, 'r:id') ?? attr(chartRef, 'id');
              const relNode = descendantsByLocal(sRelsDoc, 'Relationship').find((r) => attr(r, 'Id') === relId);
              const oldTarget = attr(relNode, 'Target');
              if (relNode && oldTarget) {
                const origChartPath = resolveZipPath(outSlidePath, oldTarget);
                const snap = origCharts.get(origChartPath);
                if (snap) {
                  let targetChartPath = origChartPath;
                  if (usedChartPaths.has(origChartPath) || chartDirty) {
                    maxChartNum++;
                    targetChartPath = `ppt/charts/chart${maxChartNum}.xml`;
                    relNode.setAttribute('Target', `../charts/chart${maxChartNum}.xml`);
                    setContentTypeOverride(ctDoc, targetChartPath, CT_CHART);
                    if (snap.relsXml) {
                      if (!chartDirty) {
                        zip.file(relsPathFor(targetChartPath), snap.relsXml);
                      } else {
                        // 仅剔除 embeddings/package/oleObject 外链，保留 chartStyle / chartColorStyle / userShapes 关系
                        const chRelsDoc = parseXmlSafe(snap.relsXml);
                        for (const r of descendantsByLocal(chRelsDoc, 'Relationship')) {
                          const rt = attr(r, 'Type') ?? '';
                          const tgt = attr(r, 'Target') ?? '';
                          if (rt.endsWith('/package') || rt.endsWith('/oleObject') || rt.endsWith('/externalData') || tgt.includes('embeddings/')) {
                            r.parentNode?.removeChild(r);
                          }
                        }
                        if (descendantsByLocal(chRelsDoc, 'Relationship').length > 0) {
                          zip.file(relsPathFor(targetChartPath), serializeXml(chRelsDoc));
                        }
                      }
                    }
                  }
                  usedChartPaths.add(targetChartPath);
                  const finalChartXml = chartDirty ? patchChartXml(snap.xml, el) : snap.xml;
                  zip.file(targetChartPath, finalChartXml);
                }
              }
            }
          }
        };

        await patchContainer(spTree, '');

        // 追加用户在工作台自由新增的元素（无 ooxmlId）
        let nextId = maxShapeId(spTree) + 1;
        const freeNodes = new Map<string, Element>();
        for (const el of slide.elements) {
          if (el.ooxmlId) continue;
          let imgRId: string | undefined;
          if (el.type === 'image') {
            const loaded = await loadImageBytes(el.src, opts);
            if (!loaded) continue;
            const mediaName = `custom_${customMediaSeq++}.${loaded.ext}`;
            zip.file(`ppt/media/${mediaName}`, loaded.data);
            ensureContentTypeDefault(ctDoc, loaded.ext);
            imgRId = nextRelId(sRelsDoc);
            appendRel(sRelsDoc, imgRId, REL_IMAGE, `../media/${mediaName}`);
          }
          const node = buildFreeElementNode(sDoc, el, nextId++, deck.theme, emuX, emuY, imgRId);
          if (node) {
            spTree.appendChild(node);
            freeNodes.set(el.id, node);
          }
        }

        // 1:1 同步顶层元素 Z 轴顺序（置顶/置底/上移/下移）：仅当用户重排顶层元素时按 slide.elements 顺序重排 DOM
        const topNodeByKey = new Map<string, Element>();
        const currentTopOrder: string[] = [];
        for (let k = 0; k < spTree.childNodes.length; k++) {
          const cn = spTree.childNodes[k];
          if (cn.nodeType !== 1) continue;
          const node = cn as Element;
          const tag = localName(node);
          if (!['sp', 'pic', 'cxnSp', 'graphicFrame'].includes(tag)) continue;
          const nv =
            childByLocal(node, 'nvSpPr') ??
            childByLocal(node, 'nvPicPr') ??
            childByLocal(node, 'nvCxnSpPr') ??
            childByLocal(node, 'nvGraphicFramePr');
          const rawId = attr(childByLocal(nv, 'cNvPr'), 'id');
          if (rawId && byOoxml.has(rawId)) {
            topNodeByKey.set(`ooxml:${rawId}`, node);
            currentTopOrder.push(`ooxml:${rawId}`);
          } else {
            for (const [fid, fn] of freeNodes) {
              if (fn === node) {
                topNodeByKey.set(`free:${fid}`, node);
                currentTopOrder.push(`free:${fid}`);
                break;
              }
            }
          }
        }
        const desiredTopOrder: string[] = [];
        for (const el of slide.elements) {
          const key = el.ooxmlId ? `ooxml:${el.ooxmlId}` : `free:${el.id}`;
          if (topNodeByKey.has(key)) desiredTopOrder.push(key);
        }
        if (desiredTopOrder.length > 1 && desiredTopOrder.join('|') !== currentTopOrder.join('|')) {
          for (const key of desiredTopOrder) {
            const node = topNodeByKey.get(key);
            if (node) spTree.appendChild(node);
          }
        }
      }
    } else {
      // 情况 B：工作台自由新增的非模板页
      sDoc = parseXmlSafe(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="${NS_P}" xmlns:a="${NS_A}" xmlns:r="${NS_R}">
  <p:cSld>
    ${slide.background?.color ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${resolveColor(slide.background.color, deck.theme)}"/></a:solidFill></p:bgPr></p:bg>` : ''}
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
</p:sld>`,
      );
      sRelsDoc = parseXmlSafe(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${NS_REL}">
  <Relationship Id="rId1" Type="${REL_LAYOUT}" Target="${blankLayoutTarget}"/>
</Relationships>`,
      );
      const spTree = descendantsByLocal(sDoc, 'spTree')[0];
      let nextId = 2;
      for (const el of slide.elements) {
        let imgRId: string | undefined;
        if (el.type === 'image') {
          const loaded = await loadImageBytes(el.src, opts);
          if (!loaded) continue;
          const mediaName = `custom_${customMediaSeq++}.${loaded.ext}`;
          zip.file(`ppt/media/${mediaName}`, loaded.data);
          ensureContentTypeDefault(ctDoc, loaded.ext);
          imgRId = nextRelId(sRelsDoc);
          appendRel(sRelsDoc, imgRId, REL_IMAGE, `../media/${mediaName}`);
        }
        const node = buildFreeElementNode(sDoc, el, nextId++, deck.theme, emuX, emuY, imgRId);
        if (node) spTree.appendChild(node);
      }
    }

    // 幻灯片切换动画 <p:transition>
    if (slide.transition) {
      patchSlideTransition(sDoc, slide.transition);
    }

    // 演讲者备注
    if (slide.notes?.trim()) {
      const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      const notesDoc = parseXmlSafe(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="${NS_P}" xmlns:a="${NS_A}" xmlns:r="${NS_R}">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
      );
      const noteSp = descendantsByLocal(notesDoc, 'sp')[0];
      patchTxBody(noteSp, slide.notes, undefined, false, deck.theme);
      zip.file(notesPath, serializeXml(notesDoc));
      zip.file(
        relsPathFor(notesPath),
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${REL_SLIDE}" Target="../slides/slide${slideNum}.xml"/></Relationships>`,
      );
      appendRel(sRelsDoc, nextRelId(sRelsDoc), REL_NOTES, `../notesSlides/notesSlide${slideNum}.xml`);
      setContentTypeOverride(ctDoc, notesPath, CT_NOTES);
    }

    zip.file(outSlidePath, serializeXml(sDoc));
    zip.file(outSlideRelsPath, serializeXml(sRelsDoc));
    setContentTypeOverride(ctDoc, outSlidePath, CT_SLIDE);

    const presRId = nextRelId(presRelsDoc);
    appendRel(presRelsDoc, presRId, REL_SLIDE, `slides/slide${slideNum}.xml`);
    const sldIdNode = presDoc.createElementNS(NS_P, 'p:sldId');
    sldIdNode.setAttribute('id', String(256 + i));
    sldIdNode.setAttributeNS(NS_R, 'r:id', presRId);
    sldIdLst.appendChild(sldIdNode);
  }

  zip.file('ppt/presentation.xml', serializeXml(presDoc));
  zip.file('ppt/_rels/presentation.xml.rels', serializeXml(presRelsDoc));
  zip.file('[Content_Types].xml', serializeXml(ctDoc));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
