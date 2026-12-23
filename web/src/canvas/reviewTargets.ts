/**
 * 评审定位：把当前页可见元素编号并量出真实位置，交给模型引用编号，
 * 避免依赖模型目测坐标。坐标为相对整页的千分比 [上, 左, 下, 右]。
 */
export type ReviewBox = [number, number, number, number];
export interface ReviewTarget {
  id: string;
  kind: '文字' | '图片' | '图形' | '区块';
  text: string;
  box: ReviewBox;
  /** 字号字重颜色，或底色描边圆角，让模型按真实数值提建议 */
  style?: string;
}

const MAX_TARGETS = 90;

const hex = (c: string) => {
  const m = c.match(/[\d.]+/g)?.map(Number);
  if (!m || m[3] === 0) return '';
  return `#${m.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
};
const textStyle = (cs: CSSStyleDeclaration) => `${Math.round(parseFloat(cs.fontSize))}px ${cs.fontWeight} ${hex(cs.color)}`;
const blockStyle = (cs: CSSStyleDeclaration) =>
  [
    cs.backgroundImage !== 'none' ? '底:渐变' : hex(cs.backgroundColor) && `底:${hex(cs.backgroundColor)}`,
    parseFloat(cs.borderTopWidth) > 0 && `边:${hex(cs.borderTopColor)}`,
    parseFloat(cs.borderTopLeftRadius) > 0 && `圆角:${Math.round(parseFloat(cs.borderTopLeftRadius))}`,
    cs.boxShadow !== 'none' && '阴影',
  ]
    .filter(Boolean)
    .join(' ');

export function collectReviewTargets(slide: HTMLElement): ReviewTarget[] {
  const win = slide.ownerDocument.defaultView!;
  const root = slide.getBoundingClientRect();
  if (root.width < 10) return [];
  const toBox = (r: DOMRect): ReviewBox => {
    const px = (v: number, base: number, size: number) => Math.max(0, Math.min(1000, Math.round(((v - base) / size) * 1000)));
    return [px(r.top, root.top, root.height), px(r.left, root.left, root.width), px(r.bottom, root.top, root.height), px(r.right, root.left, root.width)];
  };
  const found: Omit<ReviewTarget, 'id'>[] = [];
  const textOwners = new Set<Element>();

  for (const el of slide.querySelectorAll<HTMLElement>('*')) {
    const tag = el.tagName.toLowerCase();
    if (el.parentElement?.closest('svg')) continue;
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.1) continue;
    const rect = el.getBoundingClientRect();
    const area = (rect.width * rect.height) / (root.width * root.height);
    if (rect.width < 4 || rect.height < 4) continue;

    if (tag === 'img' || tag === 'svg') {
      // 铺满整页的是背景，不作为可指认对象
      if (area > 0.0008 && area < 0.85) found.push({ kind: tag === 'img' ? '图片' : '图形', text: `${/\/ai-[\w-]+\.\w+$/.test(el.getAttribute('src') ?? '') ? 'AI配图 ' : ''}${el.getAttribute('alt') ?? ''}`.trim().slice(0, 24), box: toBox(rect) });
      continue;
    }
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
    if (ownText) {
      // 段落内的加粗、上标等行内片段归到所在段落
      if (el.parentElement && textOwners.has(el.parentElement) && cs.display.startsWith('inline')) {
        textOwners.add(el);
        continue;
      }
      textOwners.add(el);
      const range = slide.ownerDocument.createRange();
      range.selectNodeContents(el);
      const line = range.getBoundingClientRect();
      // 中文字体的行内容区比字形高约三成，上下各收一点，圈框才不会压到相邻行
      const trim = Math.min(line.height * 0.2, (parseFloat(cs.fontSize) || 16) * (root.width / 1280) * 0.14);
      const tight = new DOMRect(line.left, line.top + trim, line.width, line.height - trim * 2);
      found.push({ kind: '文字', text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 28), box: toBox(tight.width > 2 ? tight : rect), style: textStyle(cs) });
      continue;
    }
    const filled = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0;
    if (filled && el.childElementCount > 0 && area > 0.008 && area < 0.85) {
      found.push({ kind: '区块', text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 20), box: toBox(rect), style: blockStyle(cs) });
    }
  }
  return found
    .filter((x) => x.box[2] > x.box[0] && x.box[3] > x.box[1])
    .slice(0, MAX_TARGETS)
    .map((x, i) => ({ id: `E${i + 1}`, ...x }));
}

/** 元素编号换成真实位置；模型没有引用元素时才退回它目测的范围 */
export function resolveReviewBoxes(issue: { targets?: string[]; box?: ReviewBox }, targets: ReviewTarget[]): ReviewBox[] {
  const hit = (issue.targets ?? []).flatMap((id) => targets.find((t) => t.id === id)?.box ?? []) as number[];
  const boxes: ReviewBox[] = [];
  for (let i = 0; i < hit.length; i += 4) boxes.push(hit.slice(i, i + 4) as ReviewBox);
  if (!boxes.length) return issue.box ? [issue.box] : [];
  // 区块与其内部元素同时被引用时，只保留外层
  const inside = (a: ReviewBox, b: ReviewBox) => a !== b && a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
  return boxes.filter((b, i) => !boxes.some((o, j) => inside(b, o) && !(inside(o, b) && j > i)));
}
