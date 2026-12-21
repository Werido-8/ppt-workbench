/**
 * 确定性渲染检查（规则来自工作区 Skill「slide-design-review」第七项"完成度与细节"
 * 与「reference-driven-pptx」的 pitfalls 清单）。不依赖模型，结果可复现。
 */
import type { Deck, Slide, SlideElement, TextElement } from './model';
import { SLIDE_H, SLIDE_W, resolveColor } from './model';
import { measureOverflow } from './layouts';

export interface IssueFix {
  before: string;
  after: string;
}

export interface Issue {
  slideId: string;
  slideIndex: number;
  elementId?: string;
  severity: 'high' | 'medium' | 'low';
  code:
    | 'overflow'
    | 'orphan'
    | 'out-of-bounds'
    | 'small-font'
    | 'low-contrast'
    | 'empty'
    | 'placeholder'
    | 'typo'
    | 'consistency'
    | 'readability'
    | 'missing-notes';
  message: string;
  fix?: IssueFix;
}

const COMMON_TYPOS: [string, string][] = [
  ['帐号', '账号'],
  ['帐户', '账户'],
  ['按排', '安排'],
  ['布署', '部署'],
  ['震憾', '震撼'],
  ['零晨', '凌晨'],
  ['以经', '已经'],
  ['因该', '应该'],
  ['再接再励', '再接再厉'],
  ['一如即往', '一如既往'],
  ['实事求事', '实事求是'],
  ['迫不急待', '迫不及待'],
  ['截止目前', '截至目前'],
  ['其它', '其他'],
  ['必需品', '必需品'],
  ['必需要', '必须要'],
  ['作好准备', '做好准备'],
  ['反应问题', '反映问题'],
  ['汇报总结合', '汇报总结'],
  ['试运形', '试运行'],
  ['配电往', '配电网'],
];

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

function scanTypoAndPunctuation(
  text: string,
  name: string,
  elementId: string,
  add: (i: Omit<Issue, 'slideId' | 'slideIndex'>) => void,
) {
  for (const [bad, good] of COMMON_TYPOS) {
    if (bad === good) continue;
    if (text.includes(bad)) {
      add({
        elementId,
        severity: 'high',
        code: 'typo',
        message: `「${name}」疑似错别字：「${bad}」→「${good}」`,
        fix: { before: bad, after: good },
      });
    }
  }
  const dupPunct = text.match(/([，。、；：！？]){2,}/);
  if (dupPunct) {
    add({
      elementId,
      severity: 'medium',
      code: 'typo',
      message: `「${name}」存在重复标点「${dupPunct[0]}」`,
      fix: { before: dupPunct[0], after: dupPunct[1] },
    });
  }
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
    if (e.type === 'shape' && e.text?.trim()) {
      const label = e.name ?? e.id;
      if (e.name === '图片占位' || e.text.startsWith('图片占位（可替换）')) {
        add({ elementId: e.id, severity: 'medium', code: 'placeholder', message: `「${label}」尚未替换为真实图片` });
      } else if (/(待补充|待填写|占位|lorem ipsum|TBD|xxx)/i.test(e.text)) {
        add({ elementId: e.id, severity: 'high', code: 'placeholder', message: `「${label}」残留占位文字` });
      }
      scanTypoAndPunctuation(e.text, label, e.id, add);
    }
  }
  for (const [e, idx] of texts) {
    const label = e.name ?? e.id;
    const st = e.style ?? { fontSize: 14, color: 'theme:text' };
    if (!e.text.trim()) {
      add({ elementId: e.id, severity: 'medium', code: 'empty', message: `「${label}」为空文本` });
      continue;
    }
    if (/(待补充|待填写|占位|lorem ipsum|TBD|xxx)/i.test(e.text)) add({ elementId: e.id, severity: 'high', code: 'placeholder', message: `「${label}」残留占位文字` });
    scanTypoAndPunctuation(e.text, label, e.id, add);
    const m = measureOverflow(e);
    if (m.overflow) add({ elementId: e.id, severity: 'high', code: 'overflow', message: `「${label}」文字可能溢出（约 ${Math.round(m.ratio * 100)}% 高度）` });
    if (m.orphanLines) add({ elementId: e.id, severity: 'medium', code: 'orphan', message: `「${label}」有单字/标点独占一行的风险` });
    const fontSize = st.fontSize ?? 14;
    const isCaptionZone = e.role === 'footer' || e.role === 'caption' || e.y >= SLIDE_H - 65 || e.y <= 60;
    if (!isCaptionZone && fontSize < 9) {
      add({ elementId: e.id, severity: 'medium', code: 'small-font', message: `「${label}」正文/标签字号 ${fontSize}pt 过小` });
    }
    const bg = e.fill ? resolveColor(e.fill, deck.theme) : backdrop(deck, slide, e, idx);
    if (bg) {
      const cr = contrastRatio(resolveColor(st.color ?? 'theme:text', deck.theme), bg);
      if (cr < 3) add({ elementId: e.id, severity: 'high', code: 'low-contrast', message: `「${label}」文字与背景对比度过低（${cr.toFixed(1)}:1）` });
    }
  }
  if (!['cover', 'closing', 'section'].includes(slide.layout ?? '') && texts.length >= 2 && !slide.notes?.trim()) {
    add({ severity: 'low', code: 'missing-notes', message: '本页尚未填写演讲者备注/讲稿' });
  }
  return issues;
}

export function checkDeck(deck: Deck): Issue[] {
  return deck.slides.flatMap((s, i) => checkSlide(deck, s, i));
}
