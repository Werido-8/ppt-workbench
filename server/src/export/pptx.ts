/**
 * Deck(JSON) → 原生可编辑 PPTX（pptxgenjs）
 * 与浏览器渲染器共享同一坐标映射：px / 96 = inch；字号 pt 直接透传；文本框内边距统一为 0。
 * 每个对象的 objectName 写入元素 id，便于在 PowerPoint 选择窗格中追溯来源。
 */
import PptxGenJS from 'pptxgenjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Deck, ShapeElement, Slide, SlideElement, TableElement, TextElement, TextStyle, Theme } from '@pptw/core';
import { pxToIn, resolveColor, resolveFont } from '@pptw/core';
import { imageSize } from './imageSize';

const SHAPE_MAP: Record<ShapeElement['shape'], string> = {
  rect: 'rect',
  roundRect: 'roundRect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  line: 'line',
  chevron: 'chevron',
  parallelogram: 'parallelogram',
};

export interface ExportOptions {
  /** 把 /assets/... 解析为本地文件路径 */
  resolveAsset: (src: string) => string | null;
}

function textOpts(style: TextStyle, theme: Theme, role?: SlideElement['role']) {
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
    margin: 0,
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
        ...textOpts(t.style, theme, t.role),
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
      const line = s.stroke ? { color: resolveColor(s.stroke.color, theme), width: s.stroke.width } : { type: 'none' as const };
      const shapeName = SHAPE_MAP[s.shape] as PptxGenJS.ShapeType;
      const common = {
        ...geom(s),
        fill: s.shape === 'line' ? undefined : fill,
        line: s.shape === 'line' ? { color: resolveColor(s.stroke?.color ?? 'theme:line', theme), width: s.stroke?.width ?? 1 } : line,
        rectRadius: s.shape === 'roundRect' ? pxToIn(Math.min(s.radius ?? 12, Math.min(s.w, s.h) / 2)) : undefined,
        objectName,
      };
      if (s.text && s.style) {
        slide.addText(paragraphs({ text: s.text }, s.style) as PptxGenJS.TextProps[], { ...common, ...textOpts(s.style, theme), shape: shapeName });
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
      const base = { objectName, altText: el.alt, rotate: el.rotation || undefined };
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
  return out;
}
