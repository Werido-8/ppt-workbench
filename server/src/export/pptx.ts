/**
 * Deck(JSON) → 原生可编辑 PPTX（pptxgenjs）
 * 与浏览器渲染器共享同一坐标映射：px / 96 = inch；字号 pt 直接透传；文本框内边距统一为 0。
 * 每个对象的 objectName 写入元素 id，便于在 PowerPoint 选择窗格中追溯来源。
 */
import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Deck, ShadowSpec, ShapeElement, Slide, SlideElement, TableElement, TextElement, TextPadding, TextStyle, Theme } from '@pptw/core';
import { pxToIn, resolveColor, resolveFont } from '@pptw/core';
import { imageSize } from './imageSize';
import { attr, childByLocal, descendantsByLocal, parseXmlSafe, serializeXml } from '../templates/ooxmlUtils';
import { patchGradientFill, patchSlideTransition } from './ooxmlPatcher';

const SHAPE_MAP: Record<ShapeElement['shape'], string> = {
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

export interface ExportOptions {
  /** 把 /assets/... 解析为本地文件路径 */
  resolveAsset: (src: string) => string | null;
}

function paddingToPt(padding?: TextPadding): number | [number, number, number, number] {
  if (!padding) return 0;
  const toPt = (px: number) => Math.round(((px * 72) / 96) * 10) / 10;
  return [toPt(padding.top), toPt(padding.right), toPt(padding.bottom), toPt(padding.left)];
}

function toPptxShadow(sh: ShadowSpec | null | undefined, theme: Theme): PptxGenJS.ShadowProps | undefined {
  if (!sh) return undefined;
  const offsetPx = Math.hypot(sh.offsetX, sh.offsetY);
  const angle = Math.round(((Math.atan2(sh.offsetY, sh.offsetX) * 180) / Math.PI + 360) % 360);
  return {
    type: 'outer',
    color: resolveColor(sh.color, theme, '000000'),
    opacity: Math.max(0, Math.min(1, sh.opacity)),
    blur: Math.round(((sh.blur * 72) / 96) * 10) / 10,
    offset: Math.round(((offsetPx * 72) / 96) * 10) / 10,
    angle,
  };
}

const DASH_MAP: Record<string, PptxGenJS.ShapeLineProps['dashType']> = {
  solid: 'solid',
  dash: 'dash',
  dot: 'sysDot',
  dashDot: 'dashDot',
};

function textOpts(style: TextStyle, theme: Theme, role?: SlideElement['role'], padding?: TextPadding) {
  return {
    fontFace: resolveFont(style, theme, role),
    fontSize: style.fontSize,
    color: resolveColor(style.color, theme),
    bold: !!style.bold,
    italic: !!style.italic,
    underline: style.underline ? { style: 'sng' as const } : undefined,
    align: style.align ?? 'left',
    valign: style.valign ?? 'top',
    // 用固定行距（磅）而不是倍数：行高与字体度量无关，浏览器 CSS line-height 可精确对齐
    lineSpacing: Math.round(style.fontSize * (style.lineHeight ?? 1.2) * 10) / 10,
    margin: paddingToPt(padding),
  };
}

function paragraphs(el: { text?: string; bullets?: boolean }, style: TextStyle) {
  const paras = (el.text ?? '').split('\n');
  return paras.map((p, i) => ({
    text: p,
    options: {
      breakLine: i < paras.length - 1,
      bullet: el.bullets && p.trim() ? { indent: Math.round(style.fontSize * 1.2) } : false,
      paraSpaceAfter: i < paras.length - 1 ? (style.paraSpace ?? 0) : 0,
    },
  }));
}

const geom = (e: SlideElement) => ({ x: pxToIn(e.x), y: pxToIn(e.y), w: pxToIn(e.w), h: pxToIn(e.h), rotate: e.rotation || undefined });

async function addElement(pptx: PptxGenJS, slide: PptxGenJS.Slide, el: SlideElement, theme: Theme, opts: ExportOptions) {
  const objectName = `${el.id}${el.name ? ' ' + el.name : ''}`;
  switch (el.type) {
    case 'text': {
      const t = el as TextElement;
      slide.addText(paragraphs(t, t.style) as PptxGenJS.TextProps[], {
        ...geom(t),
        ...textOpts(t.style, theme, t.role, t.padding),
        fill: t.fill ? { color: resolveColor(t.fill, theme) } : undefined,
        objectName,
        fit: 'none',
        wrap: true,
      });
      break;
    }
    case 'shape': {
      const s = el as ShapeElement;
      const fill = s.fill ? { color: resolveColor(s.fill, theme), transparency: s.fillOpacity != null ? Math.round((1 - s.fillOpacity) * 100) : 0 } : { type: 'none' as const };
      const dashType = s.stroke?.dash ? DASH_MAP[s.stroke.dash] : undefined;
      const strokeTransp = s.stroke?.opacity != null ? Math.round((1 - Math.max(0, Math.min(1, s.stroke.opacity))) * 100) : undefined;
      const line = s.stroke
        ? { color: resolveColor(s.stroke.color, theme), width: s.stroke.width, dashType, ...(strokeTransp ? { transparency: strokeTransp } : {}) }
        : { type: 'none' as const };
      const shapeName = SHAPE_MAP[s.shape] as PptxGenJS.ShapeType;
      const shadow = toPptxShadow(s.shadow, theme);
      const common = {
        ...geom(s),
        fill: s.shape === 'line' ? undefined : fill,
        line: s.shape === 'line' ? { color: resolveColor(s.stroke?.color ?? 'theme:line', theme), width: s.stroke?.width ?? 1, dashType } : line,
        rectRadius: s.shape === 'roundRect' ? pxToIn(Math.min(s.radius ?? 12, Math.min(s.w, s.h) / 2)) : undefined,
        shadow,
        objectName,
      };
      if (s.text && s.style) {
        slide.addText(paragraphs({ text: s.text }, s.style) as PptxGenJS.TextProps[], { ...common, ...textOpts(s.style, theme, s.role, s.padding), shape: shapeName });
      } else {
        slide.addShape(shapeName, common as PptxGenJS.ShapeProps);
      }
      break;
    }
    case 'image': {
      // 与网页 object-fit 一致：contain = 等比完整显示（居中留白），cover = 等比填满（裁剪溢出部分）
      const src = el.src;
      let data: Buffer | null = null;
      let mime = 'image/png';
      if (src.startsWith('data:')) {
        const m = src.match(/^data:(image\/[a-z+]+);base64,(.*)$/);
        if (!m) break;
        mime = m[1];
        data = Buffer.from(m[2], 'base64');
      } else {
        const p = opts.resolveAsset(src);
        if (!p) break;
        try {
          data = await fs.readFile(p);
        } catch {
          break;
        }
        const ext = path.extname(p).toLowerCase().slice(1);
        mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      }
      const dataUri = `data:${mime};base64,${data.toString('base64')}`;
      const nat = mime === 'image/svg+xml' ? null : imageSize(data);
      const base = { objectName, altText: el.alt, rotate: el.rotation || undefined, shadow: toPptxShadow(el.shadow, theme) };
      if (!nat || el.fit === 'stretch') {
        slide.addImage({ ...base, data: dataUri, x: pxToIn(el.x), y: pxToIn(el.y), w: pxToIn(el.w), h: pxToIn(el.h) });
      } else if (el.fit === 'contain') {
        const r = Math.min(el.w / nat.w, el.h / nat.h);
        const w = nat.w * r;
        const h = nat.h * r;
        slide.addImage({ ...base, data: dataUri, x: pxToIn(el.x + (el.w - w) / 2), y: pxToIn(el.y + (el.h - h) / 2), w: pxToIn(w), h: pxToIn(h) });
      } else {
        // cover：pptxgenjs 以 w/h 作为图片原始尺寸、sizing.w/h 作为目标框，计算 srcRect 裁剪
        const r = Math.max(el.w / nat.w, el.h / nat.h);
        slide.addImage({ ...base, data: dataUri, x: pxToIn(el.x), y: pxToIn(el.y), w: pxToIn(nat.w * r), h: pxToIn(nat.h * r), sizing: { type: 'cover', w: pxToIn(el.w), h: pxToIn(el.h) } });
      }
      break;
    }
    case 'table': {
      const t = el as TableElement;
      const o = textOpts(t.style, theme);
      const ncol = Math.max(...t.rows.map((r) => r.length), 1);
      const rows = t.rows.map((r, ri) =>
        r.map((cell) => ({
          text: cell,
          options:
            ri === 0
              ? { bold: true, fill: { color: resolveColor(t.headerFill ?? 'theme:primary', theme) }, color: resolveColor(t.headerColor ?? 'FFFFFF', theme) }
              : { fill: { color: ri % 2 === 0 ? resolveColor('theme:surface', theme) : 'FFFFFF' } },
        })),
      );
      slide.addTable(rows as PptxGenJS.TableRow[], {
        x: pxToIn(t.x),
        y: pxToIn(t.y),
        w: pxToIn(t.w),
        colW: Array(ncol).fill(pxToIn(t.w / ncol)),
        rowH: pxToIn(t.h / Math.max(t.rows.length, 1)),
        fontFace: o.fontFace,
        fontSize: o.fontSize,
        color: o.color,
        valign: o.valign,
        align: o.align,
        margin: [0, pxToIn(10), 0, pxToIn(10)],
        border: { type: 'solid', pt: 0.75, color: resolveColor(t.borderColor ?? 'theme:line', theme) },
        objectName,
      } as PptxGenJS.TableProps);
      break;
    }
    case 'chart': {
      // pptxgenjs 降级路径：以数据表呈现图表内容，保证不丢数据不报错
      const ch = el as import('@pptw/core').ChartElement;
      const all = [[ch.title || '指标', ...ch.categories], ...ch.series.map((s) => [s.name, ...s.values.map((v) => String(v))])];
      const ncol = Math.max(...all.map((r) => r.length), 1);
      const rows = all.map((r, ri) =>
        r.map((cell) => ({
          text: cell,
          options:
            ri === 0
              ? { bold: true, fill: { color: resolveColor('theme:primary', theme) }, color: 'FFFFFF' }
              : { fill: { color: ri % 2 === 0 ? resolveColor('theme:surface', theme) : 'FFFFFF' } },
        })),
      );
      slide.addTable(rows as PptxGenJS.TableRow[], {
        x: pxToIn(ch.x),
        y: pxToIn(ch.y),
        w: pxToIn(ch.w),
        colW: Array(ncol).fill(pxToIn(ch.w / ncol)),
        rowH: pxToIn(ch.h / Math.max(all.length, 1)),
        fontFace: resolveFont(undefined, theme),
        fontSize: 11,
        color: resolveColor('theme:text', theme),
        valign: 'middle',
        align: 'center',
        border: { type: 'solid', pt: 0.75, color: resolveColor('theme:line', theme) },
        objectName,
      } as PptxGenJS.TableProps);
      break;
    }
  }
}

export async function exportPptx(deck: Deck, opts: ExportOptions): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'W16x9', width: 13.333, height: 7.5 });
  pptx.layout = 'W16x9';
  pptx.title = deck.title;
  pptx.company = 'PPT Workbench';
  pptx.theme = { headFontFace: deck.theme.fonts.heading, bodyFontFace: deck.theme.fonts.body };
  const theme = deck.theme;
  const bg = resolveColor('theme:background', theme, 'FFFFFF');

  // 母版：内容页装饰进入母版（PowerPoint 里不会被误选误删）；封面/章节页用空白母版
  const masterObjects: PptxGenJS.SlideMasterProps['objects'] = [];
  for (const e of deck.master?.elements ?? []) {
    if (e.type === 'shape' && !e.text) {
      masterObjects.push({
        rect: {
          ...geom(e),
          fill: e.fill ? { color: resolveColor(e.fill, theme) } : { type: 'none' },
          line: e.stroke ? { color: resolveColor(e.stroke.color, theme), width: e.stroke.width } : undefined,
        },
      } as never);
    } else if (e.type === 'text') {
      masterObjects.push({ text: { text: e.text, options: { ...geom(e), ...textOpts(e.style, theme, e.role) } } } as never);
    } else if (e.type === 'image') {
      const p = e.src.startsWith('data:') ? null : opts.resolveAsset(e.src);
      if (!e.src.startsWith('data:') && !p) continue; // 无法解析的母版图片直接跳过，避免导出失败
      masterObjects.push({ image: { ...geom(e), ...(e.src.startsWith('data:') ? { data: e.src } : { path: p! }) } } as never);
    }
  }
  const sn = deck.master?.slideNumber;
  pptx.defineSlideMaster({
    title: 'CONTENT',
    background: { color: bg },
    objects: masterObjects,
    slideNumber: sn
      ? { x: pxToIn(sn.x), y: pxToIn(sn.y), w: pxToIn(sn.w), h: pxToIn(sn.h), fontFace: resolveFont(sn.style, theme), fontSize: sn.style.fontSize, color: resolveColor(sn.style.color, theme), align: sn.style.align ?? 'right' } as never
      : undefined,
  });
  pptx.defineSlideMaster({ title: 'PLAIN', background: { color: bg }, objects: [] });

  for (const s of deck.slides as Slide[]) {
    const slide = pptx.addSlide({ masterName: s.showMaster === false ? 'PLAIN' : 'CONTENT' });
    if (s.background?.image) {
      const p = opts.resolveAsset(s.background.image);
      if (p) slide.background = { path: p };
    } else if (s.background?.color) slide.background = { color: resolveColor(s.background.color, theme) };
    for (const el of s.elements) await addElement(pptx, slide, el, theme, opts);
    if (s.notes) slide.addNotes(s.notes);
  }
  const out = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;

  // 轻量 OOXML 后处理：补齐 pptxgenjs 不原生支持的 <p:transition> 与形状线性渐变 <a:gradFill>，实现与原生引擎 1:1 导出一致
  const needPostPass = deck.slides.some((s) => !!s.transition || s.elements.some((e) => e.type === 'shape' && !!e.gradient));
  if (!needPostPass) return out;

  const zip = await JSZip.loadAsync(out);
  for (let i = 0; i < deck.slides.length; i++) {
    const s = deck.slides[i];
    const gradShapes = s.elements.filter((e): e is ShapeElement => e.type === 'shape' && !!e.gradient);
    if (!s.transition && !gradShapes.length) continue;
    const slidePath = `ppt/slides/slide${i + 1}.xml`;
    const xml = await zip.file(slidePath)?.async('string');
    if (!xml) continue;
    const doc = parseXmlSafe(xml);
    if (s.transition) patchSlideTransition(doc, s.transition);
    if (gradShapes.length) {
      const gradById = new Map(gradShapes.map((g) => [g.id, g.gradient!]));
      for (const sp of descendantsByLocal(doc, 'sp')) {
        const name = attr(childByLocal(childByLocal(sp, 'nvSpPr'), 'cNvPr'), 'name') ?? '';
        const idToken = name.split(' ')[0];
        const grad = gradById.get(idToken);
        const spPr = childByLocal(sp, 'spPr');
        if (grad && spPr) patchGradientFill(spPr, grad, theme);
      }
    }
    zip.file(slidePath, serializeXml(doc));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export interface DeckExportOptions extends ExportOptions {
  getNativePptx?: (templateId: string) => Promise<{ buf: Buffer; slideSize: { cx: number; cy: number } } | null>;
}

/** 统一导出入口：原生模板项目优先走 OOXML 克隆差量回写，底包缺失时降级 pptxgenjs 并返回告警 */
export async function exportDeckPptx(deck: Deck, opts: DeckExportOptions): Promise<{ buffer: Buffer; warning?: string }> {
  if (deck.nativeTemplateId && opts.getNativePptx) {
    const src = await opts.getNativePptx(deck.nativeTemplateId);
    if (src) {
      const { exportNativePptx } = await import('./ooxmlPatcher');
      return { buffer: await exportNativePptx(deck, src.buf, src.slideSize, opts) };
    }
    const buffer = await exportPptx(deck, opts);
    return { buffer, warning: '原 PPTX 模板底包已不存在，已自动降级为标准引擎导出（部分原模板高级特效可能无法保留）。' };
  }
  return { buffer: await exportPptx(deck, opts) };
}
