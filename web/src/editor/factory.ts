/** 新建页面 / 元素的工厂函数（复用 core 的版式引擎，保证新页面与模板一致） */
import type { ChartElement, Deck, ImageElement, LayoutId, ShapeElement, Slide, SlideContent, SlideElement, TableElement, Template, TextElement } from '@pptw/core';
import { layoutSlide, newId } from '@pptw/core';

export const SAMPLE_CONTENT: Record<LayoutId, SlideContent> = {
  cover: { layout: 'cover', title: '演示文稿标题', subtitle: '副标题', meta: '汇报人 ｜ 日期' },
  agenda: { layout: 'agenda', title: '目录', items: [{ title: '第一部分' }, { title: '第二部分' }, { title: '第三部分' }] },
  section: { layout: 'section', title: '章节标题', subtitle: '一句话说明本章节内容' },
  bullets: { layout: 'bullets', title: '页面标题', bullets: ['要点一', '要点二', '要点三'] },
  'two-column': { layout: 'two-column', title: '对比标题', left: { heading: '现状', bullets: ['要点一', '要点二'] }, right: { heading: '目标', bullets: ['要点一', '要点二'] } },
  cards: { layout: 'cards', title: '页面标题', items: [{ title: '小标题', body: '说明文字' }, { title: '小标题', body: '说明文字' }, { title: '小标题', body: '说明文字' }] },
  process: { layout: 'process', title: '实施步骤', items: [{ title: '步骤一', body: '说明' }, { title: '步骤二', body: '说明' }, { title: '步骤三', body: '说明' }] },
  kpi: { layout: 'kpi', title: '关键指标', items: [{ value: '0', title: '指标一' }, { value: '0', title: '指标二' }, { value: '0', title: '指标三' }] },
  'image-text': { layout: 'image-text', title: '图文页标题', bullets: ['要点一', '要点二', '要点三'], image: { caption: '在右侧属性面板替换图片' } },
  table: { layout: 'table', title: '表格标题', table: [['列一', '列二', '列三'], ['', '', ''], ['', '', '']] },
  quote: { layout: 'quote', title: '一句话核心结论', subtitle: '补充说明' },
  closing: { layout: 'closing', title: '谢谢', subtitle: '欢迎交流指正' },
};

/** 没有模板信息时，用 deck 主题构造一个可用于版式引擎的模板 */
export function templateFor(deck: Deck, t: Template | null): Template {
  const style = t?.style ?? { titleAccent: 'bar', titleColor: 'text', coverStyle: 'minimal', cardStyle: 'filled', cardRadius: 6, sectionStyle: 'tint' };
  return {
    id: t?.id ?? 'custom',
    name: t?.name ?? '当前主题',
    category: '',
    description: '',
    scenarios: [],
    tags: [],
    version: 1,
    ...(t ?? {}),
    theme: deck.theme,
    style,
    master: deck.master ?? t?.master ?? { elements: [] },
  } as Template;
}

export function newSlide(deck: Deck, t: Template | null, layout: LayoutId): Slide {
  return layoutSlide(templateFor(deck, t), structuredClone(SAMPLE_CONTENT[layout]), { deckTitle: deck.title, sectionIndex: deck.slides.filter((s) => s.layout === 'section').length + 1 });
}

export function newNativeSlide(t: Template, slideIndex: number): Slide {
  const proto = t.nativeSlides![slideIndex];
  const s = structuredClone(proto.slide);
  s.id = newId('s');
  s.elements = s.elements.map((e) => ({ ...e, id: newId('e') }));
  return s;
}

export function cloneSlide(s: Slide): Slide {
  return { ...structuredClone(s), id: newId('s'), elements: s.elements.map((e) => ({ ...structuredClone(e), id: newId('e') })) };
}

export function newText(): TextElement {
  return { id: newId('e'), type: 'text', role: 'body', name: '文本框', x: 440, y: 300, w: 400, h: 60, text: '双击编辑文字', style: { fontSize: 20, color: 'theme:text', lineHeight: 1.3 } };
}

export function newShape(kind: ShapeElement['shape']): ShapeElement {
  if (kind === 'line') return { id: newId('e'), type: 'shape', shape: 'line', role: 'decoration', name: '线条', x: 440, y: 360, w: 400, h: 0, fill: null, stroke: { color: 'theme:primary', width: 2 } };
  if (kind === 'connector') {
    return {
      id: newId('e'),
      type: 'shape',
      shape: 'connector',
      role: 'decoration',
      name: '箭头连接线',
      x: 440,
      y: 340,
      w: 360,
      h: 40,
      fill: null,
      stroke: { color: 'theme:primary', width: 2 },
      connector: { headEnd: 'none', tailEnd: 'arrow' },
    };
  }
  return {
    id: newId('e'),
    type: 'shape',
    shape: kind,
    role: 'other',
    name: ({ rect: '矩形', roundRect: '圆角矩形', ellipse: '圆形', triangle: '三角形', chevron: '箭头', parallelogram: '平行四边形', connector: '连接线', custom: '图形' } as Record<string, string>)[kind] ?? '图形',
    x: 540,
    y: 260,
    w: kind === 'ellipse' ? 200 : 240,
    h: 200,
    fill: 'theme:primary',
    stroke: null,
    radius: kind === 'roundRect' ? 16 : undefined,
  };
}

export function newImage(src: string, natW: number, natH: number, alt: string): ImageElement {
  const maxW = 640;
  const maxH = 420;
  const r = Math.min(maxW / natW, maxH / natH, 1);
  const w = Math.round(natW * r);
  const h = Math.round(natH * r);
  return { id: newId('e'), type: 'image', role: 'image', name: alt || '图片', x: Math.round((1280 - w) / 2), y: Math.round((720 - h) / 2), w, h, src, fit: 'contain', alt };
}

export function newTable(rows = 3, cols = 3): TableElement {
  const r = Math.max(2, Math.min(10, rows));
  const c = Math.max(1, Math.min(8, cols));
  const data: string[][] = [
    Array.from({ length: c }, (_, i) => `列${i + 1}`),
    ...Array.from({ length: r - 1 }, () => Array.from({ length: c }, () => '')),
  ];
  const h = Math.min(440, Math.max(120, r * 48));
  return {
    id: newId('e'),
    type: 'table',
    role: 'body',
    name: `${r}×${c} 表格`,
    x: 160,
    y: Math.round((720 - h) / 2),
    w: 960,
    h,
    rows: data,
    style: { fontSize: 14, color: 'theme:text', valign: 'middle' },
    headerFill: 'theme:primary',
    headerColor: 'FFFFFF',
    borderColor: 'theme:line',
  };
}

export function newChart(kind: 'column' | 'line' | 'pie' = 'column'): ChartElement {
  const names = { column: '柱状图', line: '折线图', pie: '饼图' };
  return {
    id: newId('e'),
    type: 'chart',
    chartKind: kind,
    role: 'body',
    name: names[kind],
    x: 240,
    y: 160,
    w: 800,
    h: 400,
    title: '核心指标趋势',
    categories: ['Q1', 'Q2', 'Q3', 'Q4'],
    series:
      kind === 'pie'
        ? [{ name: '占比', values: [35, 28, 22, 15], color: 'theme:primary' }]
        : [
            { name: '实际值', values: [42, 58, 74, 92], color: 'theme:primary' },
            { name: '目标值', values: [40, 55, 70, 85], color: 'theme:accent' },
          ],
  };
}

export function cloneElement(e: SlideElement, offset = 20): SlideElement {
  const copy = structuredClone(e);
  delete copy.ooxmlId;
  delete copy.ooxmlOrigin;
  delete copy.slotId;
  return { ...copy, id: newId('e'), x: e.x + offset, y: e.y + offset };
}
