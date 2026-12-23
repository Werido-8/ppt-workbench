/**
 * 渲染后零成本几何自检：直接测量当前页真实 DOM，找出溢出、压底、文字过密、卡片堆叠与字号过小。
 * 只查客观的可读性问题，与 canvasDesign.ts 的「版面底线」一致，不规定版式、字数和底栏位置。
 * 坐标统一换算回 1280×720 设计稿像素，不受画布缩放影响。
 */
export type SlideIssueKind = 'overflow' | 'clipped' | 'bottom' | 'text-heavy' | 'stacked-cards' | 'small-text';

export interface SlideIssue {
  kind: SlideIssueKind;
  /** 状态栏展示 */
  label: string;
  /** 交给模型的修复要求 */
  fix: string;
}

const SLIDE_W = 1280;
const SLIDE_H = 720;
/** 文字的下边界（页脚也不能越过，留 2px 测量误差）；底部 60px 视为页脚区，不计入字号检查 */
const BOTTOM_LIMIT = 702;
const FOOTER_TOP = 660;
/** 超过这个字数，16:9 单页即使铺满也难以在投影上看清 */
const MAX_CHARS = 700;
/** 同列堆叠到这个数量才提醒，五六行的清单、步骤属于正常版式 */
const MAX_STACK = 7;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function auditSlide(slide: HTMLElement, win: Window): SlideIssue[] {
  const root = slide.getBoundingClientRect();
  if (root.width < 10) return [];
  const scale = root.width / SLIDE_W;
  const toBox = (r: DOMRect): Box => ({
    left: (r.left - root.left) / scale,
    top: (r.top - root.top) / scale,
    right: (r.right - root.left) / scale,
    bottom: (r.bottom - root.top) / scale,
  });

  let maxBottom = 0;
  let overflow = 0;
  let clipped = 0;
  let chars = 0;
  let smallText = 0;
  let maxStack = 0;

  const all = Array.from(slide.querySelectorAll<HTMLElement>('*')).filter((el) => {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return false;
    const cs = win.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05;
  });

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    const cs = win.getComputedStyle(el);

    if (tag === 'img' || tag === 'svg') continue;

    const ownText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => (n.textContent ?? '').trim())
      .join('');
    if (ownText) {
      chars += ownText.replace(/\s/g, '').length;
      // 量文字自身的包围盒而不是元素盒，避免固定高度的空白容器被误报
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const b = toBox(range.getBoundingClientRect());
      if (b.bottom > SLIDE_H + 1 || b.right > SLIDE_W + 1 || b.left < -1 || b.top < -1) overflow++;
      else maxBottom = Math.max(maxBottom, b.bottom);
      if (parseFloat(cs.fontSize) < 12 && b.top < FOOTER_TOP && ownText.length >= 6) smallText++;

      for (let p: HTMLElement | null = el; p && p !== slide; p = p.parentElement) {
        if (win.getComputedStyle(p).overflowY === 'visible') continue;
        const pb = toBox(p.getBoundingClientRect());
        if (b.bottom > pb.bottom + 3 || b.right > pb.right + 3) {
          clipped++;
          break;
        }
      }
    }

    maxStack = Math.max(maxStack, countStackedCards(el, win, toBox));
  }

  const issues: SlideIssue[] = [];
  if (overflow > 0) {
    issues.push({ kind: 'overflow', label: `${overflow} 处文字超出画布`, fix: '有文字超出画布边界，请精简内容并重新分配各区高度' });
  }
  if (clipped > 0) {
    issues.push({ kind: 'clipped', label: `${clipped} 处文字被容器裁切`, fix: '有文字被所在容器裁切，请加高容器或精简文字' });
  }
  if (overflow === 0 && maxBottom > BOTTOM_LIMIT) {
    issues.push({ kind: 'bottom', label: '内容压到画布底边', fix: '文字贴近画布底边，请上移或精简：正文距底边不少于 36px，页码、页脚不小于 20px' });
  }
  if (chars > MAX_CHARS) {
    issues.push({ kind: 'text-heavy', label: `文字过密（${chars} 字）`, fix: '页面文字过密，请精简次要说明，保留关键结论和数据，现有版式不变' });
  }
  if (maxStack >= MAX_STACK) {
    issues.push({ kind: 'stacked-cards', label: `单列堆叠了 ${maxStack} 张卡片`, fix: `单列堆叠了 ${maxStack} 张卡片，请合并相近项，或改成两列、表格等更易读的形式` });
  }
  if (smallText >= 2) {
    issues.push({ kind: 'small-text', label: `${smallText} 处文字小于 12px`, fix: '正文字号不小于 15px，辅助说明不小于 12px' });
  }
  return issues;
}

/** 同一容器内左右对齐、自上而下排列、带底色或描边的同宽区块数量 */
function countStackedCards(parent: HTMLElement, win: Window, toBox: (r: DOMRect) => Box): number {
  if (parent.children.length < 5) return 0;
  const cards = Array.from(parent.children)
    .filter((c) => {
      const cs = win.getComputedStyle(c);
      const filled = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
      return filled || cs.backgroundImage !== 'none' || (parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderLeftWidth) > 0);
    })
    .map((c) => toBox(c.getBoundingClientRect()))
    .filter((b) => b.right - b.left >= 200 && b.bottom - b.top >= 36);
  let best = 0;
  for (const first of cards) {
    const column = cards.filter((b) => Math.abs(b.left - first.left) < 4 && Math.abs(b.right - first.right) < 4);
    best = Math.max(best, column.length);
  }
  return best;
}
