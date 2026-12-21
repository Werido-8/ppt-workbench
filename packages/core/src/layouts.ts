/**
 * 版式引擎：LLM 只负责"内容 + 版式选择"，几何由引擎按模板计算。
 * 好处：排版稳定、网页与 PPTX 一致、AI 不会产出越界或重叠的坐标。
 */
import type { Deck, ShapeElement, Slide, SlideElement, TextElement, TextStyle } from './model';
import { SLIDE_H, SLIDE_W } from './model';
import { newId } from './id';
import type { LayoutId, Outline, SlideContent, Template } from './template';
import { fitFontSize, measureText } from './text';

const M = 64; // 左右边距
const CONTENT_W = SLIDE_W - M * 2;
const BOTTOM = 650;

type TextOpts = Partial<TextStyle> & { bullets?: boolean; fill?: string; name?: string };

function text(role: TextElement['role'], x: number, y: number, w: number, h: number, value: string, o: TextOpts = {}): TextElement {
  const { bullets, fill, name, ...style } = o;
  return {
    id: newId('e'),
    type: 'text',
    source: 'layout',
    role,
    name,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    text: value,
    bullets,
    fill,
    style: { fontSize: 16, color: 'theme:text', lineHeight: 1.25, valign: 'top', align: 'left', ...style },
  };
}

function shape(kind: ShapeElement['shape'], x: number, y: number, w: number, h: number, o: Partial<ShapeElement> = {}): ShapeElement {
  return {
    id: newId('e'),
    type: 'shape',
    source: 'layout',
    shape: kind,
    role: 'decoration',
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    fill: 'theme:primary',
    stroke: null,
    ...o,
  };
}

function fitted(role: TextElement['role'], x: number, y: number, w: number, h: number, value: string, max: number, min: number, o: TextOpts = {}): TextElement {
  const { fontSize } = fitFontSize(value, w, h, max, min, { lineHeight: o.lineHeight ?? 1.25, bold: o.bold, bullets: o.bullets, paraSpace: o.paraSpace });
  return text(role, x, y, w, h, value, { ...o, fontSize });
}

/** 多个文本共用一个字号（同组元素字号一致更专业） */
function sharedFont(values: string[], w: number, h: number, max: number, min: number, o: { bold?: boolean; lineHeight?: number; bullets?: boolean } = {}): number {
  let fs = max;
  for (const v of values) fs = Math.min(fs, fitFontSize(v, w, h, max, min, { lineHeight: o.lineHeight ?? 1.25, ...o }).fontSize);
  return fs;
}

function titleBlock(t: Template, c: SlideContent): { els: SlideElement[]; top: number } {
  const els: SlideElement[] = [];
  const st = t.style;
  const color = st.titleColor === 'primary' ? 'theme:primary' : 'theme:text';
  let tx = M;
  if (st.titleAccent === 'bar') els.push(shape('rect', M - 18, 48, 6, 36, { name: '标题强调条' }));
  if (st.titleAccent === 'slant') els.push(shape('parallelogram', M - 4, 50, 22, 32, { name: '标题强调块' }));
  if (st.titleAccent === 'dot') els.push(shape('ellipse', M, 58, 14, 14, { name: '标题强调点' }));
  if (st.titleAccent === 'slant') tx = M + 30;
  if (st.titleAccent === 'dot') tx = M + 26;
  els.push(fitted('title', tx, 40, SLIDE_W - M - tx, 52, c.title, 28, 20, { bold: true, color, fontFamily: 'theme:heading', valign: 'middle', lineHeight: 1.1, name: '标题' }));
  let top = 122;
  if (c.subtitle) {
    els.push(fitted('subtitle', tx, 96, SLIDE_W - M - tx, 30, c.subtitle, 15, 12, { color: 'theme:textMuted', valign: 'top', name: '导语' }));
    top = 146;
  }
  return { els, top };
}

function card(t: Template, x: number, y: number, w: number, h: number): ShapeElement {
  const outline = t.style.cardStyle === 'outline';
  return shape(t.style.cardRadius > 0 ? 'roundRect' : 'rect', x, y, w, h, {
    fill: outline ? 'FFFFFF' : 'theme:surface',
    stroke: outline ? { color: 'theme:line', width: 1 } : null,
    radius: t.style.cardRadius,
    name: '卡片',
  });
}

const bulletsText = (b?: string[]) => (b ?? []).filter(Boolean).join('\n');

// ---------------- 各版式 ----------------

function cover(t: Template, c: SlideContent, deckTitle: string): Slide {
  const els: SlideElement[] = [];
  const title = c.title || deckTitle;
  let bg: string | undefined;
  switch (t.style.coverStyle) {
    case 'split': {
      els.push(shape('rect', 800, 0, 480, SLIDE_H, { name: '封面色块' }));
      els.push(shape('rect', 800, 560, 480, 160, { fill: 'theme:secondary', name: '封面色块2' }));
      els.push(shape('rect', M, 250, 64, 6, { fill: 'theme:accent', name: '强调线' }));
      els.push(fitted('title', M, 276, 680, 150, title, 44, 28, { bold: true, color: 'theme:text', fontFamily: 'theme:heading', lineHeight: 1.15, name: '主标题' }));
      if (c.subtitle) els.push(fitted('subtitle', M, 436, 680, 60, c.subtitle, 20, 14, { color: 'theme:textMuted', name: '副标题' }));
      if (c.meta) els.push(text('caption', M, 600, 680, 40, c.meta, { fontSize: 14, color: 'theme:textMuted', name: '汇报信息' }));
      break;
    }
    case 'band': {
      bg = 'theme:primary';
      els.push(shape('rect', 0, 540, SLIDE_W, 180, { fill: 'theme:secondary', name: '底部色带' }));
      els.push(shape('rect', M, 200, 80, 6, { fill: 'theme:accent', name: '强调线' }));
      els.push(fitted('title', M, 226, CONTENT_W - 120, 160, title, 46, 28, { bold: true, color: 'FFFFFF', fontFamily: 'theme:heading', lineHeight: 1.15, name: '主标题' }));
      if (c.subtitle) els.push(fitted('subtitle', M, 400, CONTENT_W - 120, 60, c.subtitle, 20, 14, { color: 'FFFFFF', name: '副标题' }));
      if (c.meta) els.push(text('caption', M, 600, CONTENT_W, 40, c.meta, { fontSize: 14, color: 'FFFFFF', valign: 'middle', name: '汇报信息' }));
      break;
    }
    case 'full': {
      bg = 'theme:text';
      els.push(shape('ellipse', 860, -160, 620, 620, { fill: 'theme:primary', fillOpacity: 0.85, name: '装饰圆' }));
      els.push(shape('ellipse', 1060, 380, 360, 360, { fill: 'theme:accent', fillOpacity: 0.6, name: '装饰圆2' }));
      els.push(fitted('title', M, 250, 760, 160, title, 46, 28, { bold: true, color: 'FFFFFF', fontFamily: 'theme:heading', lineHeight: 1.15, name: '主标题' }));
      if (c.subtitle) els.push(fitted('subtitle', M, 420, 760, 60, c.subtitle, 20, 14, { color: 'D9DEE5', name: '副标题' }));
      if (c.meta) els.push(text('caption', M, 600, 760, 40, c.meta, { fontSize: 14, color: 'D9DEE5', name: '汇报信息' }));
      break;
    }
    default: {
      // minimal
      els.push(shape('rect', M, 230, 6, 200, { name: '强调竖线' }));
      els.push(fitted('title', M + 30, 230, 900, 140, title, 44, 28, { bold: true, color: 'theme:text', fontFamily: 'theme:heading', lineHeight: 1.15, name: '主标题' }));
      if (c.subtitle) els.push(fitted('subtitle', M + 30, 376, 900, 54, c.subtitle, 20, 14, { color: 'theme:textMuted', name: '副标题' }));
      if (c.meta) els.push(text('caption', M + 30, 600, 900, 40, c.meta, { fontSize: 14, color: 'theme:textMuted', name: '汇报信息' }));
    }
  }
  for (const d of t.coverDecorations ?? []) els.push({ ...structuredClone(d), id: newId('e'), source: 'layout' });
  return { id: newId('s'), layout: 'cover', showMaster: false, background: bg ? { color: bg } : undefined, elements: els };
}

function section(t: Template, c: SlideContent, index: number): Slide {
  const els: SlideElement[] = [];
  const style = t.style.sectionStyle;
  const fg = style === 'primary' ? 'FFFFFF' : 'theme:text';
  const num = String(index).padStart(2, '0');
  els.push(text('kpi-value', M, 220, 300, 120, num, { fontSize: 72, bold: true, color: style === 'primary' ? 'FFFFFF' : 'theme:primary', fontFamily: 'theme:heading', valign: 'bottom', lineHeight: 1, name: '章节编号' }));
  els.push(shape('rect', M, 352, 80, 5, { fill: style === 'primary' ? 'FFFFFF' : 'theme:accent', name: '强调线' }));
  els.push(fitted('title', M, 376, 1000, 90, c.title, 38, 24, { bold: true, color: fg, fontFamily: 'theme:heading', lineHeight: 1.15, name: '章节标题' }));
  if (c.subtitle) els.push(fitted('subtitle', M, 470, 1000, 60, c.subtitle, 18, 13, { color: style === 'primary' ? 'E6ECF2' : 'theme:textMuted', name: '章节说明' }));
  const bg = style === 'primary' ? 'theme:primary' : style === 'tint' ? 'theme:surface' : undefined;
  return { id: newId('s'), layout: 'section', showMaster: false, background: bg ? { color: bg } : undefined, elements: els };
}

function agenda(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, { ...c, subtitle: undefined });
  const items = (c.items?.length ? c.items : (c.bullets ?? []).map((b) => ({ title: b }))).slice(0, 8);
  const cols = items.length > 4 ? 2 : 1;
  const rows = Math.ceil(items.length / cols);
  const colW = cols === 2 ? (CONTENT_W - 60) / 2 : 760;
  const rowH = Math.min(100, (BOTTOM - top - 20) / Math.max(rows, 1));
  const fs = sharedFont(items.map((i) => i.title), colW - 110, rowH * 0.6, 22, 14, { bold: true });
  items.forEach((it, i) => {
    const col = cols === 2 ? Math.floor(i / rows) : 0;
    const row = cols === 2 ? i % rows : i;
    const x = M + col * (colW + 60) + (cols === 1 ? 120 : 0);
    const y = top + 20 + row * rowH;
    els.push(text('kpi-value', x, y, 90, rowH - 16, String(i + 1).padStart(2, '0'), { fontSize: 30, bold: true, color: 'theme:primary', fontFamily: 'theme:heading', valign: 'middle', name: `序号${i + 1}` }));
    els.push(text('item-title', x + 100, y, colW - 110, rowH - 16, it.title, { fontSize: fs, bold: true, valign: 'middle', name: `目录项${i + 1}` }));
    els.push(shape('line', x, y + rowH - 8, colW, 0, { fill: null, stroke: { color: 'theme:line', width: 1 }, name: '分隔线' }));
  });
  return { id: newId('s'), layout: 'agenda', elements: els };
}

function bullets(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const list = (c.bullets ?? []).filter(Boolean);
  const h = BOTTOM - top - 10;
  if (list.length > 6) {
    const half = Math.ceil(list.length / 2);
    const w = (CONTENT_W - 48) / 2;
    const a = bulletsText(list.slice(0, half));
    const b = bulletsText(list.slice(half));
    const fs = sharedFont([a, b], w, h, 20, 12, { bullets: true, lineHeight: 1.35 });
    els.push(text('body', M, top + 10, w, h, a, { fontSize: fs, bullets: true, lineHeight: 1.35, paraSpace: 8, name: '正文左' }));
    els.push(text('body', M + w + 48, top + 10, w, h, b, { fontSize: fs, bullets: true, lineHeight: 1.35, paraSpace: 8, name: '正文右' }));
  } else {
    els.push(fitted('body', M, top + 10, CONTENT_W, h, bulletsText(list), 22, 12, { bullets: true, lineHeight: 1.4, paraSpace: 10, name: '正文' }));
  }
  return { id: newId('s'), layout: 'bullets', elements: els };
}

function twoColumn(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const L = c.left ?? { heading: '', bullets: [] };
  const R = c.right ?? { heading: '', bullets: [] };
  const w = (CONTENT_W - 40) / 2;
  const maxH = BOTTOM - top - 10;
  const fs = sharedFont([bulletsText(L.bullets), bulletsText(R.bullets)], w - 48, maxH - 90, 18, 12, { bullets: true, lineHeight: 1.35 });
  const need = Math.max(...[L, R].map((c) => measureText(bulletsText(c.bullets), w - 48, { fontSize: fs, bullets: true, lineHeight: 1.35, paraSpace: 6 }).heightPx));
  const h = Math.min(maxH, Math.max(280, need + 130));
  const y = top + Math.max(0, (maxH - h) * 0.4);
  [L, R].forEach((col, i) => {
    const x = M + i * (w + 40);
    els.push(card(t, x, y + 10, w, h));
    els.push(shape('rect', x, y + 10, w, 6, { fill: i === 0 ? 'theme:secondary' : 'theme:primary', name: '列强调条' }));
    els.push(fitted('item-title', x + 24, y + 34, w - 48, 40, col.heading, 22, 15, { bold: true, color: i === 0 ? 'theme:secondary' : 'theme:primary', valign: 'middle', name: i === 0 ? '左栏标题' : '右栏标题' }));
    els.push(text('item-body', x + 24, y + 86, w - 48, h - 96, bulletsText(col.bullets), { fontSize: fs, bullets: true, lineHeight: 1.35, paraSpace: 6, name: i === 0 ? '左栏正文' : '右栏正文' }));
  });
  return { id: newId('s'), layout: 'two-column', elements: els };
}

function cards(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const items = (c.items ?? []).slice(0, 6);
  const n = Math.max(items.length, 1);
  const cols = n <= 3 ? n : n === 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const gap = 24;
  const cw = (CONTENT_W - gap * (cols - 1)) / cols;
  const maxCh = (BOTTOM - top - 10 - gap * (rows - 1)) / rows;
  const titleFs = sharedFont(items.map((i) => i.title), cw - 48, 34, 20, 14, { bold: true });
  const bodyFs = sharedFont(items.map((i) => i.body ?? ''), cw - 48, maxCh - 112, 16, 11, { lineHeight: 1.4 });
  const need = Math.max(...items.map((i) => measureText(i.body ?? '', cw - 48, { fontSize: bodyFs, lineHeight: 1.4 }).heightPx));
  const ch = Math.min(maxCh, Math.max(rows === 1 ? 260 : 180, need + 140));
  const offY = Math.max(0, (BOTTOM - top - 10 - (ch * rows + gap * (rows - 1))) * 0.4);
  items.forEach((it, i) => {
    const x = M + (i % cols) * (cw + gap);
    const y = top + 10 + offY + Math.floor(i / cols) * (ch + gap);
    els.push(card(t, x, y, cw, ch));
    els.push(text('kpi-value', x + 24, y + 20, 60, 36, String(i + 1).padStart(2, '0'), { fontSize: 20, bold: true, color: 'theme:primary', fontFamily: 'theme:heading', valign: 'middle', name: `编号${i + 1}` }));
    els.push(text('item-title', x + 24, y + 60, cw - 48, 34, it.title, { fontSize: titleFs, bold: true, valign: 'middle', name: `卡片标题${i + 1}` }));
    if (it.body) els.push(text('item-body', x + 24, y + 100, cw - 48, ch - 112, it.body, { fontSize: bodyFs, color: 'theme:textMuted', lineHeight: 1.4, name: `卡片说明${i + 1}` }));
  });
  return { id: newId('s'), layout: 'cards', elements: els };
}

function process(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const items = (c.items ?? []).slice(0, 6);
  const n = Math.max(items.length, 1);
  const gap = 16;
  const w = (CONTENT_W - gap * (n - 1)) / n;
  let y0 = top + 40;
  const titleFs = sharedFont(items.map((i) => i.title), w - 16, 56, 20, 13, { bold: true });
  const maxBodyH = BOTTOM - (y0 + 150) - 10;
  const bodyFs = sharedFont(items.map((i) => i.body ?? ''), w - 32, maxBodyH - 30, 15, 11, { lineHeight: 1.4 });
  const need = Math.max(...items.map((i) => measureText(i.body ?? '', w - 32, { fontSize: bodyFs, lineHeight: 1.4 }).heightPx));
  const bodyH = Math.min(maxBodyH, Math.max(150, need + 50));
  y0 += Math.max(0, (maxBodyH - bodyH) * 0.4);
  els.push(shape('line', M + w / 2, y0 + 28, CONTENT_W - w, 0, { fill: null, stroke: { color: 'theme:line', width: 2 }, name: '流程连线' }));
  items.forEach((it, i) => {
    const x = M + i * (w + gap);
    const cx = x + w / 2;
    els.push(shape('ellipse', cx - 28, y0, 56, 56, { fill: i === n - 1 ? 'theme:accent' : 'theme:primary', name: `步骤圆${i + 1}`, text: String(i + 1), style: { fontSize: 20, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' } }));
    els.push(text('item-title', x + 8, y0 + 74, w - 16, 56, it.title, { fontSize: titleFs, bold: true, align: 'center', valign: 'middle', name: `步骤标题${i + 1}` }));
    if (it.body) {
      els.push(card(t, x, y0 + 150, w, bodyH));
      els.push(text('item-body', x + 16, y0 + 166, w - 32, bodyH - 30, it.body, { fontSize: bodyFs, color: 'theme:textMuted', lineHeight: 1.4, name: `步骤说明${i + 1}` }));
    }
  });
  return { id: newId('s'), layout: 'process', elements: els };
}

function kpi(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const items = (c.items ?? []).slice(0, 4);
  const n = Math.max(items.length, 1);
  const gap = 28;
  const w = (CONTENT_W - gap * (n - 1)) / n;
  const hasBody = items.some((i) => i.body);
  const h = hasBody ? Math.min(BOTTOM - top - 10, 340) : 260;
  const y = top + 10 + Math.max(0, (BOTTOM - top - 10 - h) / 2 - 20);
  const valFs = sharedFont(items.map((i) => i.value ?? i.title), w - 40, 80, 54, 28, { bold: true, lineHeight: 1 });
  const bodyFs = sharedFont(items.map((i) => i.body ?? ''), w - 48, h - 210, 15, 11);
  items.forEach((it, i) => {
    const x = M + i * (w + gap);
    els.push(card(t, x, y, w, h));
    els.push(text('kpi-value', x + 20, y + 36, w - 40, 84, it.value ?? '', { fontSize: valFs, bold: true, color: 'theme:primary', fontFamily: 'theme:heading', align: 'center', valign: 'middle', lineHeight: 1, name: `指标值${i + 1}` }));
    els.push(fitted('kpi-label', x + 20, y + 128, w - 40, 44, it.title, 18, 12, { bold: true, align: 'center', valign: 'middle', name: `指标名${i + 1}` }));
    if (it.body) els.push(text('item-body', x + 24, y + 190, w - 48, h - 210, it.body, { fontSize: bodyFs, color: 'theme:textMuted', align: 'center', lineHeight: 1.4, name: `指标说明${i + 1}` }));
  });
  return { id: newId('s'), layout: 'kpi', elements: els };
}

function imageText(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const h = BOTTOM - top - 10;
  const imgW = 560;
  if (c.image?.src) {
    els.push({ id: newId('e'), type: 'image', source: 'layout', role: 'image', name: '配图', x: M, y: top + 10, w: imgW, h, src: c.image.src, fit: 'cover', alt: c.image.caption });
  } else {
    els.push(shape(t.style.cardRadius ? 'roundRect' : 'rect', M, top + 10, imgW, h, {
      role: 'image',
      fill: 'theme:surface',
      stroke: { color: 'theme:line', width: 1 },
      radius: t.style.cardRadius,
      name: '图片占位',
      text: `图片占位（可替换）\n${c.image?.caption ?? ''}`.trim(),
      style: { fontSize: 14, color: 'theme:textMuted', align: 'center', valign: 'middle' },
    }));
  }
  els.push(fitted('body', M + imgW + 40, top + 10, CONTENT_W - imgW - 40, h, bulletsText(c.bullets), 20, 12, { bullets: true, lineHeight: 1.4, paraSpace: 10, name: '正文' }));
  return { id: newId('s'), layout: 'image-text', elements: els };
}

function table(t: Template, c: SlideContent): Slide {
  const { els, top } = titleBlock(t, c);
  const rows = (c.table ?? [['列1', '列2'], ['', '']]).slice(0, 8);
  const ncol = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => Array.from({ length: ncol }, (_, i) => r[i] ?? ''));
  const rowH = Math.min(64, (BOTTOM - top - 10) / norm.length);
  const colW = CONTENT_W / ncol;
  let fs = 16;
  for (const r of norm) for (const cell of r) fs = Math.min(fs, fitFontSize(cell, colW - 20, rowH - 10, 16, 10).fontSize);
  els.push({
    id: newId('e'),
    type: 'table',
    source: 'layout',
    role: 'body',
    name: '表格',
    x: M,
    y: top + 10,
    w: CONTENT_W,
    h: Math.round(rowH * norm.length),
    rows: norm,
    style: { fontSize: fs, color: 'theme:text', valign: 'middle', align: 'left', lineHeight: 1.2 },
    headerFill: 'theme:primary',
    headerColor: 'FFFFFF',
    borderColor: 'theme:line',
  });
  return { id: newId('s'), layout: 'table', elements: els };
}

function quote(t: Template, c: SlideContent): Slide {
  const els: SlideElement[] = [];
  els.push(shape('rect', M, 250, 8, 200, { name: '强调竖线' }));
  els.push(fitted('title', M + 40, 230, CONTENT_W - 80, 200, c.title, 36, 22, { bold: true, color: 'theme:text', fontFamily: 'theme:heading', valign: 'middle', lineHeight: 1.3, name: '核心结论' }));
  const sub = c.subtitle || bulletsText(c.bullets);
  if (sub) els.push(fitted('subtitle', M + 40, 450, CONTENT_W - 80, 120, sub, 18, 12, { color: 'theme:textMuted', lineHeight: 1.4, name: '补充说明' }));
  return { id: newId('s'), layout: 'quote', elements: els };
}

function closing(t: Template, c: SlideContent): Slide {
  const els: SlideElement[] = [];
  const dark = t.style.coverStyle === 'band' || t.style.coverStyle === 'full';
  const fg = dark ? 'FFFFFF' : 'theme:text';
  if (!dark) els.push(shape('rect', SLIDE_W / 2 - 40, 250, 80, 6, { fill: 'theme:accent', name: '强调线' }));
  els.push(fitted('title', M, 280, CONTENT_W, 100, c.title || '谢谢', 48, 28, { bold: true, color: fg, align: 'center', valign: 'middle', fontFamily: 'theme:heading', name: '结束语' }));
  const sub = c.subtitle || c.meta || bulletsText(c.bullets);
  if (sub) els.push(fitted('subtitle', M, 400, CONTENT_W, 80, sub, 18, 12, { color: dark ? 'E6ECF2' : 'theme:textMuted', align: 'center', name: '联系方式' }));
  return { id: newId('s'), layout: 'closing', showMaster: false, background: dark ? { color: t.style.coverStyle === 'full' ? 'theme:text' : 'theme:primary' } : undefined, elements: els };
}

export function layoutSlide(t: Template, c: SlideContent, ctx: { deckTitle: string; sectionIndex: number }): Slide {
  const allowed = t.layouts?.length ? t.layouts : null;
  let layout: LayoutId = c.layout;
  if (allowed && !allowed.includes(layout)) layout = 'bullets';
  // 内容与版式不匹配时降级，保证不出空页
  if ((layout === 'cards' || layout === 'process' || layout === 'kpi') && !(c.items?.length)) layout = 'bullets';
  if (layout === 'two-column' && !(c.left && c.right)) layout = 'bullets';
  if (layout === 'table' && !(c.table?.length)) layout = 'bullets';
  let s: Slide;
  switch (layout) {
    case 'cover': s = cover(t, c, ctx.deckTitle); break;
    case 'section': s = section(t, c, ctx.sectionIndex); break;
    case 'agenda': s = agenda(t, c); break;
    case 'two-column': s = twoColumn(t, c); break;
    case 'cards': s = cards(t, c); break;
    case 'process': s = process(t, c); break;
    case 'kpi': s = kpi(t, c); break;
    case 'image-text': s = imageText(t, c); break;
    case 'table': s = table(t, c); break;
    case 'quote': s = quote(t, c); break;
    case 'closing': s = closing(t, c); break;
    default: s = bullets(t, c);
  }
  if (c.notes) s.notes = c.notes;
  return s;
}

export function buildDeckFromOutline(t: Template, outline: Outline, id: string): Deck {
  let sectionIndex = 0;
  const slides = outline.slides.map((c) => {
    if (c.layout === 'section') sectionIndex++;
    return layoutSlide(t, c, { deckTitle: outline.title, sectionIndex });
  });
  return {
    id,
    title: outline.title,
    theme: structuredClone(t.theme),
    templateId: t.id,
    master: structuredClone(t.master),
    slides,
    meta: { outline },
  };
}

/** 套用新模板：保留每页内容，按新模板重新排版（整份"统一设计规范"） */
export function contentFromSlide(s: Slide): SlideContent | null {
  // 只从版式生成的元素中提取内容；用户自行添加的元素由 userElements() 原样保留
  const pool = s.elements.some((e) => e.source === 'layout') ? s.elements.filter((e) => e.source === 'layout') : s.elements;
  const byRole = (r: string) => pool.filter((e) => e.role === r) as TextElement[];
  const title = byRole('title')[0]?.text ?? '';
  const subtitle = byRole('subtitle')[0]?.text;
  const layout = (s.layout as LayoutId) ?? 'bullets';
  const bodies = byRole('body').map((e) => e.text).join('\n');
  const itemTitles = byRole('item-title').map((e) => e.text);
  const itemBodies = byRole('item-body').map((e) => e.text);
  const values = byRole('kpi-value').map((e) => e.text);
  const labels = byRole('kpi-label').map((e) => e.text);
  const c: SlideContent = { layout, title, subtitle };
  if (layout === 'kpi') c.items = labels.map((l, i) => ({ title: l, value: values[i], body: itemBodies[i] }));
  else if (layout === 'two-column') {
    c.left = { heading: itemTitles[0] ?? '', bullets: (itemBodies[0] ?? '').split('\n') };
    c.right = { heading: itemTitles[1] ?? '', bullets: (itemBodies[1] ?? '').split('\n') };
  } else if (layout === 'cards' || layout === 'process' || layout === 'agenda') c.items = itemTitles.map((tt, i) => ({ title: tt, body: itemBodies[i] }));
  else if (layout === 'table') c.table = (pool.find((e) => e.type === 'table') as { rows: string[][] } | undefined)?.rows;
  else if (layout === 'cover' || layout === 'closing') c.meta = byRole('caption')[0]?.text;
  if (bodies) c.bullets = bodies.split('\n');
  const img = pool.find((e) => e.type === 'image') as { src: string } | undefined;
  if (img) c.image = { src: img.src };
  c.notes = s.notes;
  return c;
}

export function measureOverflow(el: TextElement): { overflow: boolean; ratio: number; orphanLines: number } {
  const st = el.style ?? { fontSize: 14, color: 'theme:text' };
  const m = measureText(el.text ?? '', el.w, { fontSize: st.fontSize ?? 14, lineHeight: st.lineHeight ?? 1.2, bold: st.bold, bullets: el.bullets, paraSpace: st.paraSpace });
  return { overflow: m.heightPx > el.h * 1.02, ratio: m.heightPx / Math.max(1, el.h), orphanLines: m.orphanLines };
}

/** 用户自行添加的元素（重新排版/套用模板时原样保留，叠加在新版式之上） */
export function userElements(s: Slide): SlideElement[] {
  if (!s.elements.some((e) => e.source === 'layout')) return [];
  return s.elements.filter((e) => e.source !== 'layout');
}
