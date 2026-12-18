/**
 * 确定性渲染检查（规则来自工作区 Skill「slide-design-review」第七项"完成度与细节"
 * 与「reference-driven-pptx」的 pitfalls 清单）。不依赖模型，结果可复现。
 */
import type { Deck, Slide, SlideElement, TextElement } from './model';
import { SLIDE_H, SLIDE_W, resolveColor } from './model';
import { measureOverflow } from './layouts';

export interface Issue {
  slideId: string;
  slideIndex: number;
  elementId?: string;
  severity: 'high' | 'medium' | 'low';
  code: 'overflow' | 'orphan' | 'out-of-bounds' | 'overlap' | 'small-font' | 'low-contrast' | 'empty' | 'placeholder';
  message: string;
}

function lum(hex: string): number {
  const n = parseInt(hex.slice(0, 6), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

const inside = (a: SlideElement, b: SlideElement) => a.x >= b.x - 2 && a.y >= b.y - 2 && a.x + a.w <= b.x + b.w + 2 && a.y + a.h <= b.y + b.h + 2;

function intersect(a: SlideElement, b: SlideElement): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** 找到文本下方的底色：最上层的、包含该文本的有填充形状，否则页面背景 */
function backdrop(deck: Deck, slide: Slide, el: SlideElement, idx: number): string {
  for (let i = idx - 1; i >= 0; i--) {
    const s = slide.elements[i];
    if (s.type === 'shape' && s.fill && (s.fillOpacity ?? 1) > 0.5 && inside(el, s)) return resolveColor(s.fill, deck.theme);
    if (s.type === 'image' && inside(el, s)) return '';
  }
  return resolveColor(slide.background?.color ?? 'theme:background', deck.theme, 'FFFFFF');
}

export function checkSlide(deck: Deck, slide: Slide, slideIndex: number): Issue[] {
  const issues: Issue[] = [];
  const add = (i: Omit<Issue, 'slideId' | 'slideIndex'>) => issues.push({ slideId: slide.id, slideIndex, ...i });
  const texts = slide.elements.map((e, i) => [e, i] as const).filter(([e]) => e.type === 'text') as [TextElement, number][];
  if (!slide.elements.some((e) => e.type !== 'shape' || e.text)) add({ severity: 'high', code: 'empty', message: '页面没有内容' });

  for (const e of slide.elements) {
    if (e.x < -1 || e.y < -1 || e.x + e.w > SLIDE_W + 1 || e.y + e.h > SLIDE_H + 1) {
      if (e.role !== 'decoration') add({ elementId: e.id, severity: 'high', code: 'out-of-bounds', message: `「${e.name ?? e.id}」超出页面边界` });
    }
  }
  for (const [e, idx] of texts) {
    if (!e.text.trim()) {
      add({ elementId: e.id, severity: 'medium', code: 'empty', message: `「${e.name ?? e.id}」为空文本` });
      continue;
    }
    if (/(待补充|占位|lorem ipsum|xxx)/i.test(e.text)) add({ elementId: e.id, severity: 'high', code: 'placeholder', message: `「${e.name ?? e.id}」残留占位文字` });
    const m = measureOverflow(e);
    if (m.overflow) add({ elementId: e.id, severity: 'high', code: 'overflow', message: `「${e.name ?? e.id}」文字可能溢出（约 ${Math.round(m.ratio * 100)}% 高度）` });
    if (m.orphanLines) add({ elementId: e.id, severity: 'medium', code: 'orphan', message: `「${e.name ?? e.id}」有单字/标点独占一行的风险` });
    if (e.style.fontSize < 10) add({ elementId: e.id, severity: 'medium', code: 'small-font', message: `「${e.name ?? e.id}」字号 ${e.style.fontSize}pt 过小` });
    const bg = e.fill ? resolveColor(e.fill, deck.theme) : backdrop(deck, slide, e, idx);
    if (bg) {
      const cr = contrastRatio(resolveColor(e.style.color, deck.theme), bg);
      if (cr < 3) add({ elementId: e.id, severity: 'high', code: 'low-contrast', message: `「${e.name ?? e.id}」文字与背景对比度过低（${cr.toFixed(1)}:1）` });
    }
  }
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const [a] = texts[i];
      const [b] = texts[j];
      const ov = intersect(a, b);
      if (ov > Math.min(a.w * a.h, b.w * b.h) * 0.15)
        add({ elementId: b.id, severity: 'high', code: 'overlap', message: `「${a.name ?? a.id}」与「${b.name ?? b.id}」重叠` });
    }
  return issues;
}

export function checkDeck(deck: Deck): Issue[] {
  return deck.slides.flatMap((s, i) => checkSlide(deck, s, i));
}
