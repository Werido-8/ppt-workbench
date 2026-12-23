/**
 * 零内联脚本（100% 免疫 CSP / 代理策略 / 畸形 HTML 截断）的画布 iframe 宿主交互控制器：
 * - iframe 的 srcDoc 仅包含纯 HTML 骨架与 CSS（零 <script> 标签），即使部署环境开启最严格的
 *   `Content-Security-Policy: script-src 'self'` 或被浏览器插件拦截内联脚本，画布渲染、切页、
 *   悬浮框、点选编辑、拖拽缩放、快捷键与全屏演示均 100% 正常工作；
 * - 每页幻灯片在独立 `<template>` 中解析挂载，彻底隔离任意单页的未闭合标签/SVG/注释；
 * - 直接通过同源 `iframe.contentDocument` 与父级 React 双向通信，不依赖易失效的内联脚本握手。
 */
import type { HtmlSelectedStyle } from './iframeShell';
import { auditSlide, type SlideIssue } from './slideAudit';
import { snapshotSlide } from './slideSnapshot';
import { collectReviewTargets, type ReviewBox, type ReviewTarget } from './reviewTargets';

export interface IframeSelectionPayload {
  slideIndex: number;
  elId: string;
  tag: string;
  label: string;
  isText: boolean;
  outerHtml: string;
  slideHtml: string;
  rect: { left: number; top: number; width: number; height: number };
  hasParent: boolean;
  computedStyle: HtmlSelectedStyle;
}

export interface IframeRuntimeCallbacks {
  onReviewMark?: (n: number) => void;
  onSlideState: (currentSlide: number, totalSlides: number) => void;
  onSelect: (payload: IframeSelectionPayload) => void;
  onRect: (rect: { left: number; top: number; width: number; height: number }) => void;
  onClear: () => void;
  onExitPresent: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onHtmlChanged: (slidesHtml: string, slideCount: number, reason: string) => void;
}

export interface IframeRuntimeController {
  setSlide: (index: number) => void;
  setDark: (dark: boolean) => void;
  setPresent: (active: boolean, motion?: string) => void;
  setMotion: (motion: string) => void;
  clearSelect: () => void;
  selectParent: () => void;
  applyPatch: (opts: { html: string; mode: 'element' | 'slide'; elId?: string }) => void;
  setZoom: (zoom: number | null) => void;
  updateStyle: (style: Record<string, string | number | null | undefined>) => void;
  deleteEl: () => void;
  duplicateEl: () => void;
  insertEl: (opts: { kind: 'text' | 'image'; src?: string; alt?: string; text?: string }) => void;
  replaceImage: (src: string) => void;
  getCleanSlidesHtml: () => { slidesHtml: string; slideCount: number };
  /** 对当前页做渲染后几何自检 */
  auditCurrentSlide: () => SlideIssue[];
  /** 当前页截图（1280×720 JPEG Data URL） */
  snapshotCurrentSlide: () => Promise<string>;
  /** 当前页可见元素清单，供评审按编号定位 */
  collectReviewTargets: () => ReviewTarget[];
  /** 在当前页上叠加评审标记（不进入幻灯片 HTML，不影响导出）；传 null 清除 */
  setReviewMarks: (state: ReviewMarksState | null) => void;
  destroy: () => void;
}

const TEXT_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'SPAN', 'A', 'TD', 'TH']);

function isDomElement(v: unknown): v is Element {
  return !!v && typeof v === 'object' && 'nodeType' in v && (v as Node).nodeType === 1;
}

export interface ReviewMarksState {
  /** 正在评审：显示扫描线 */
  scanning?: boolean;
  marks: { n: number; severity: 'high' | 'medium' | 'low' | 'redesign' | 'restyle' | 'polish' | 'image'; boxes: ReviewBox[]; muted?: boolean }[];
  /** 需要圈出范围的编号 */
  active: number | null;
}

const REVIEW_CSS = `
#pptw-review-layer{position:fixed;z-index:9990;pointer-events:none;overflow:visible}
#pptw-review-layer .rv{position:absolute;inset:0;--c:#2563eb}
#pptw-review-layer .rv.high{--c:#dc2626}
#pptw-review-layer .rv.medium{--c:#d97706}
#pptw-review-layer .rv.image,#pptw-review-layer .rv.polish,#pptw-review-layer .rv.redesign,#pptw-review-layer .rv.restyle{--c:#0f766e}
#pptw-review-layer .rv i{position:absolute;margin:-2px;border:1.5px solid var(--c);border-radius:5px;box-shadow:0 0 0 1px rgba(255,255,255,.85);background:color-mix(in srgb,var(--c) 7%,transparent);opacity:0;transition:opacity .15s;box-sizing:content-box;padding:.5px}
#pptw-review-layer .rv.on i{opacity:1}
#pptw-review-layer .rv button{position:absolute;margin:-7px 0 0 -31px;width:24px;height:24px;padding:0;border:2px solid #fff;border-radius:50%;background:var(--c);color:#fff;font:700 12px/1 system-ui,sans-serif;cursor:pointer;pointer-events:auto;box-shadow:0 2px 8px rgba(15,23,42,.28);transition:transform .15s}
#pptw-review-layer .rv.on{z-index:1}
#pptw-review-layer .rv.on button{transform:scale(1.18)}
#pptw-review-layer .rv.muted{--c:#64748b}
#pptw-review-layer .rv.muted.on{--c:#2563eb}
#pptw-review-layer.scan{overflow:hidden}
#pptw-review-layer.scan::after{content:'';position:absolute;left:0;right:0;top:0;height:28%;background:linear-gradient(to bottom,transparent,rgba(37,99,235,.13));border-bottom:2px solid rgba(37,99,235,.55);animation:pptwReviewScan 2.4s ease-in-out infinite}
@keyframes pptwReviewScan{from{transform:translateY(-100%)}to{transform:translateY(360%)}}
@media (prefers-reduced-motion:reduce){#pptw-review-layer.scan::after{animation:none;height:100%}}
html.present #pptw-review-layer{display:none}`;

export function attachIframeRuntime(
  iframe: HTMLIFrameElement,
  slidesList: string[],
  initOpts: {
    activeIndex?: number;
    darkBackdrop?: boolean;
    presentMode?: boolean;
    presentMotion?: string;
    manualZoom?: number | null;
  },
  cb: IframeRuntimeCallbacks,
): IframeRuntimeController | null {
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) return null;

  const wrapper = doc.getElementById('slideshow-wrapper');
  const holder = doc.getElementById('slideshow-holder');
  const hoverBox = doc.getElementById('pptw-hover-box');
  const selectBox = doc.getElementById('pptw-select-box');
  const hoverTag = doc.getElementById('pptw-hover-tag');
  const presentModal = doc.getElementById('pptw-present-modal');
  const pmTitle = doc.getElementById('pptw-pm-title');
  const pmBody = doc.getElementById('pptw-pm-body');
  const pmClose = doc.getElementById('pptw-pm-close');
  if (!wrapper || !holder || !hoverBox || !selectBox || !hoverTag) return null;

  const disposers: (() => void)[] = [];
  const on = <K extends keyof DocumentEventMap>(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    target.addEventListener(type, listener, options);
    disposers.push(() => target.removeEventListener(type, listener, options));
  };

  // 每页在独立 <template> 中解析挂载，彻底隔离任意单页的未闭合标签/SVG/注释
  wrapper.innerHTML = '';
  slidesList.forEach((sHtml, idx) => {
    try {
      const tpl = doc.createElement('template');
      tpl.innerHTML = String(sHtml || '');
      let node = tpl.content.querySelector('.slide-container') as HTMLElement | null;
      if (!node) {
        const wrap = doc.createElement('div');
        wrap.className = 'slide-container';
        wrap.id = `slide${idx + 1}`;
        wrap.style.cssText =
          'width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;background:#ffffff;';
        wrap.appendChild(tpl.content.cloneNode(true));
        node = wrap;
      }
      wrapper.appendChild(node);
    } catch {
      /* ignore malformed slide fragment */
    }
  });

  const openPresentModal = (t: string, b: string) => {
    if (!presentModal || !pmTitle || !pmBody) return;
    pmTitle.textContent = t || '详细说明';
    pmBody.textContent = b || '';
    presentModal.classList.add('open');
  };
  const closePresentModal = () => {
    presentModal?.classList.remove('open');
  };
  if (pmClose) on(pmClose, 'click', closePresentModal);
  if (presentModal) {
    on(presentModal, 'click', (e) => {
      if (e.target === presentModal) closePresentModal();
    });
  }

  let currentSlide = Number.isFinite(initOpts.activeIndex) ? Math.max(0, initOpts.activeIndex!) : 0;
  let selectedEl: HTMLElement | null = null;
  let editingEl: HTMLElement | null = null;
  let currentZoom = 1;
  let presentMode = !!initOpts.presentMode;
  let presentMotion = initOpts.presentMotion || 'stagger';
  let manualZoom: number | null = typeof initOpts.manualZoom === 'number' ? initOpts.manualZoom : null;
  let idSeq = 1;
  let inputTimer: number | null = null;
  let justDragged = false;
  let clipboardHtml: string | null = null;
  let lastWheelAt = 0;

  let dragState: {
    el: HTMLElement;
    startX: number;
    startY: number;
    scale: number;
    isAbs: boolean;
    startL: number;
    startT: number;
    moved: boolean;
    fromGrip: boolean;
  } | null = null;

  let resizeState: {
    el: HTMLElement;
    corner: string;
    startX: number;
    startY: number;
    startW: number;
    startH: number;
    ratio: number;
    scale: number;
    isAbs: boolean;
    startL: number;
    startT: number;
    moved: boolean;
  } | null = null;

  const dragGrip = selectBox.querySelector('.pptw-drag-grip');

  const getSlides = (): HTMLElement[] => Array.from(wrapper.querySelectorAll('.slide-container'));

  const isEditableTextEl = (el: Element | null): boolean => {
    if (!el || el.closest('svg')) return false;
    if (el.getAttribute('data-pptw-editable') === '1') return true;
    return TEXT_TAGS.has(el.tagName.toUpperCase());
  };

  const exitTextEdit = (keepFocusOnCanvas = false) => {
    if (!editingEl) return;
    const prev = editingEl;
    editingEl = null;
    prev.removeAttribute('contenteditable');
    selectBox.classList.remove('editing-text');
    if (dragGrip) dragGrip.textContent = '⋮⋮ 拖动';
    try {
      prev.blur();
    } catch {
      /* ignore */
    }
    if (keepFocusOnCanvas) {
      try {
        win.focus();
        doc.body.focus();
      } catch {
        /* ignore */
      }
    }
  };

  const enterTextEdit = (el: HTMLElement) => {
    if (!el || !isEditableTextEl(el)) return;
    if (editingEl && editingEl !== el) exitTextEdit(false);
    editingEl = el;
    el.setAttribute('contenteditable', 'true');
    selectBox.classList.add('editing-text');
    if (dragGrip) dragGrip.textContent = '编辑文字 · Esc 退出';
    el.focus();
    try {
      const range = doc.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = win.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      /* ignore */
    }
  };

  const getTranslateXY = (el: HTMLElement) => {
    const m = (el.style.transform || '').match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/i);
    if (m) return { x: parseFloat(m[1]) || 0, y: parseFloat(m[2]) || 0 };
    return { x: 0, y: 0 };
  };

  const setTranslateXY = (el: HTMLElement, x: number, y: number) => {
    const base = (el.style.transform || '').replace(/translate\([^)]*\)/gi, '').trim();
    const t = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    el.style.transform = base ? `${t} ${base}` : t;
    if (win.getComputedStyle(el).position === 'static') {
      el.style.position = 'relative';
    }
    if (!el.style.zIndex) {
      el.style.zIndex = '25';
    }
  };

  const moveElementBy = (el: HTMLElement, dx: number, dy: number) => {
    if (!el || el.classList.contains('slide-container')) return;
    const cs = win.getComputedStyle(el);
    if (cs.position === 'absolute') {
      const curL = parseFloat(el.style.left);
      const curT = parseFloat(el.style.top);
      const baseL = Number.isFinite(curL) ? curL : parseFloat(cs.left) || 0;
      const baseT = Number.isFinite(curT) ? curT : parseFloat(cs.top) || 0;
      el.style.left = `${Math.round(baseL + dx)}px`;
      el.style.top = `${Math.round(baseT + dy)}px`;
    } else {
      const cur = getTranslateXY(el);
      setTranslateXY(el, cur.x + dx, cur.y + dy);
    }
  };

  const rgbToHex = (c: string): string => {
    if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return '';
    const m = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return c.startsWith('#') ? c : '';
    return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
  };

  const readComputedStyle = (el: Element): HtmlSelectedStyle => {
    const cs = win.getComputedStyle(el);
    const fs = Math.round(parseFloat(cs.fontSize) || 14);
    const fw = parseInt(cs.fontWeight, 10);
    const lhPx = parseFloat(cs.lineHeight);
    const lh = Number.isFinite(lhPx) && fs > 0 ? Math.round((lhPx / fs) * 100) / 100 : 1.35;
    const align: 'left' | 'center' | 'right' =
      cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' || cs.textAlign === 'end' ? 'right' : 'left';
    return {
      fontSize: fs,
      bold: cs.fontWeight === 'bold' || (Number.isFinite(fw) && fw >= 600),
      italic: cs.fontStyle === 'italic',
      underline: (cs.textDecorationLine || cs.textDecoration || '').includes('underline'),
      color: rgbToHex(cs.color) || '#0f172a',
      textAlign: align,
      lineHeight: Math.max(1, Math.min(2.4, lh)),
      backgroundColor: rgbToHex(cs.backgroundColor),
      borderRadius: Math.round(parseFloat(cs.borderTopLeftRadius) || 0),
      borderWidth: Math.round((parseFloat(cs.borderTopWidth) || 0) * 10) / 10,
      borderColor: rgbToHex(cs.borderTopColor) || '#cbd5e1',
      opacity: Math.round((parseFloat(cs.opacity) || 1) * 100) / 100,
      hasShadow: !!(cs.boxShadow && cs.boxShadow !== 'none'),
    };
  };

  const getCleanSlidesHtml = (): string => {
    const clone = wrapper.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-pptw-editable="1"]').forEach((el) => {
      el.setAttribute('contenteditable', 'true');
      el.removeAttribute('data-pptw-editable');
    });
    clone.querySelectorAll('[data-pptw-el]').forEach((el) => el.removeAttribute('data-pptw-el'));
    clone.querySelectorAll('[data-orig-display]').forEach((el) => el.removeAttribute('data-orig-display'));
    return clone.innerHTML.trim();
  };

  const getCleanNodeHtml = (el: Element): string => {
    const clone = el.cloneNode(true) as HTMLElement;
    if (clone.getAttribute('data-pptw-editable') === '1') {
      clone.setAttribute('contenteditable', 'true');
      clone.removeAttribute('data-pptw-editable');
    }
    clone.querySelectorAll('[data-pptw-editable="1"]').forEach((n) => {
      n.setAttribute('contenteditable', 'true');
      n.removeAttribute('data-pptw-editable');
    });
    clone.removeAttribute('data-pptw-el');
    clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
    return clone.outerHTML;
  };

  const emitHtmlChanged = (reason = 'style') => {
    cb.onHtmlChanged(getCleanSlidesHtml(), getSlides().length, reason);
  };

  const preserveOrigDisplays = () => {
    getSlides().forEach((s) => {
      const d = (s.style?.display || '').trim().toLowerCase();
      if (d === 'block' || d === 'grid') s.setAttribute('data-orig-display', d);
    });
  };

  const assignElementIds = () => {
    getSlides().forEach((slide) => {
      slide.querySelectorAll('*').forEach((el) => {
        if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
        if (!el.getAttribute('data-pptw-el')) {
          el.setAttribute('data-pptw-el', `el-${idSeq++}`);
        }
        const tag = el.tagName.toUpperCase();
        const wasEditable = el.getAttribute('contenteditable') === 'true';
        if (
          wasEditable ||
          ((tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'P' || tag === 'LI') && !el.closest('svg'))
        ) {
          el.setAttribute('data-pptw-editable', '1');
          if (el !== editingEl) {
            el.removeAttribute('contenteditable');
          }
        }
      });
    });
  };

  const classifyElement = (el: Element) => {
    const tag = el.tagName.toUpperCase();
    if (tag === 'SVG') return { label: 'SVG 矢量插图', isText: false };
    if (tag === 'IMG') return { label: '图片元素', isText: false };
    if (tag === 'TABLE') return { label: '表格', isText: false };
    if (tag === 'I' && /fa-/.test(el.className || '')) return { label: '图标', isText: false };
    if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') return { label: '标题文本', isText: true };
    if (tag === 'P' || tag === 'LI' || tag === 'SPAN' || tag === 'TD' || tag === 'TH') return { label: '文本内容', isText: true };
    if ((el as HTMLElement).isContentEditable) return { label: '文本内容', isText: true };
    return { label: '卡片 / 区块', isText: false };
  };

  const isMeaningfulBlock = (el: Element | null): boolean => {
    if (!el || el === wrapper || el.classList.contains('slide-container')) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'SVG' || tag === 'IMG' || tag === 'TABLE') return true;
    if (tag === 'I' && /fa-/.test(el.className || '')) return true;
    if (TEXT_TAGS.has(tag) && (el.textContent || '').trim().length > 0) return true;
    const st = win.getComputedStyle(el);
    const hasBg = st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent';
    const hasGrad = st.backgroundImage && st.backgroundImage !== 'none';
    const hasBorder =
      parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderLeftWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
    const hasShadow = st.boxShadow && st.boxShadow !== 'none';
    if (hasBg || hasGrad || hasBorder || hasShadow) return true;
    const r = el.getBoundingClientRect();
    if (r.width >= 100 && r.height >= 40 && r.width < 1200 && r.height < 680 && el.children.length > 0) return true;
    return false;
  };

  const resolvePickTarget = (raw: EventTarget | null): HTMLElement | null => {
    if (!isDomElement(raw)) return null;
    const rawEl = raw;
    if (!wrapper.contains(rawEl) || rawEl === wrapper) return null;
    const svgParent = rawEl.closest('svg');
    if (svgParent && wrapper.contains(svgParent)) return svgParent as unknown as HTMLElement;
    let cur: Element | null = rawEl;
    if (cur.tagName === 'STRONG' || cur.tagName === 'B' || cur.tagName === 'EM' || cur.tagName === 'MARK') {
      if (cur.parentElement && TEXT_TAGS.has(cur.parentElement.tagName.toUpperCase())) {
        cur = cur.parentElement;
      }
    }
    while (cur && cur !== wrapper && !cur.classList.contains('slide-container')) {
      if (isMeaningfulBlock(cur)) return cur as HTMLElement;
      cur = cur.parentElement;
    }
    return null;
  };

  const findSelectableParent = (el: Element | null): HTMLElement | null => {
    if (!el) return null;
    let cur = el.parentElement;
    while (cur && cur !== wrapper && !cur.classList.contains('slide-container')) {
      if (isMeaningfulBlock(cur)) return cur as HTMLElement;
      cur = cur.parentElement;
    }
    return null;
  };

  const getViewportRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    const wr = wrapper.getBoundingClientRect();
    const scale = wr.width > 0 ? wr.width / 1280 : currentZoom;
    const relLeft = r.left - wr.left;
    if (
      Math.abs(scale - 1) > 0.01 &&
      r.width > 0 &&
      r.width / scale <= 1285 &&
      relLeft >= -20 &&
      relLeft <= wr.width + 20
    ) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return {
      left: wr.left + (r.left - wr.left) * scale,
      top: wr.top + (r.top - wr.top) * scale,
      width: r.width * scale,
      height: r.height * scale,
    };
  };

  const placeBox = (boxEl: HTMLElement, rect: { left: number; top: number; width: number; height: number }) => {
    boxEl.style.left = `${Math.max(0, rect.left - 3)}px`;
    boxEl.style.top = `${Math.max(0, rect.top - 3)}px`;
    boxEl.style.width = `${rect.width + 6}px`;
    boxEl.style.height = `${rect.height + 6}px`;
    boxEl.style.display = 'block';
  };

  const updateSelectBox = () => {
    if (!selectedEl || !doc.contains(selectedEl)) {
      selectBox.style.display = 'none';
      return null;
    }
    const rect = getViewportRect(selectedEl);
    placeBox(selectBox, rect);
    return rect;
  };

  const notifySelection = (el: HTMLElement | null) => {
    if (!el) {
      exitTextEdit(false);
      selectedEl = null;
      selectBox.style.display = 'none';
      cb.onClear();
      return;
    }
    selectedEl = el;
    const rect = updateSelectBox() ?? { left: 100, top: 100, width: 200, height: 40 };
    const info = classifyElement(el);
    const slide = el.closest('.slide-container');
    const slides = getSlides();
    const slideIdx = slide ? slides.indexOf(slide as HTMLElement) : currentSlide;
    const parentCandidate = findSelectableParent(el);
    cb.onSelect({
      slideIndex: Math.max(0, slideIdx),
      elId: el.getAttribute('data-pptw-el') || '',
      tag: el.tagName.toLowerCase(),
      label: info.label,
      isText: info.isText,
      outerHtml: getCleanNodeHtml(el),
      slideHtml: slide ? getCleanNodeHtml(slide) : '',
      rect,
      hasParent: !!parentCandidate,
      computedStyle: readComputedStyle(el),
    });
  };

  const applyPresentMotion = (slide: HTMLElement | undefined) => {
    if (!slide) return;
    slide.querySelectorAll('.pptw-rev').forEach((el) => {
      el.classList.remove('pptw-rev');
      (el as HTMLElement).style.removeProperty('--rev-delay');
    });
    if (!presentMode || presentMotion !== 'stagger') return;
    const targets: HTMLElement[] = [];
    const walk = (root: Element, depth: number) => {
      for (const ch of Array.from(root.children)) {
        const st = win.getComputedStyle(ch);
        if (st.pointerEvents === 'none' || (st.position === 'absolute' && ch.tagName === 'IMG')) continue;
        if (depth === 0 && ch.children.length >= 2 && ch.children.length <= 6 && ch.getBoundingClientRect().height > 460) {
          walk(ch, depth + 1);
        } else {
          targets.push(ch as HTMLElement);
        }
        if (targets.length >= 12) return;
      }
    };
    walk(slide, 0);
    targets.forEach((el, i) => {
      el.style.setProperty('--rev-delay', `${i * 75}ms`);
      el.classList.add('pptw-rev');
    });
  };

  const syncPresentBackdrop = (slide: HTMLElement | undefined) => {
    if (!presentMode) {
      doc.documentElement.style.background = '';
      doc.body.style.background = '';
      holder.style.background = '';
      return;
    }
    if (!slide) return;
    try {
      const cs = win.getComputedStyle(slide);
      const bgColor =
        cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent'
          ? cs.backgroundColor
          : '#ffffff';
      const bgImg = cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : '';
      doc.documentElement.style.backgroundColor = bgColor;
      doc.body.style.backgroundColor = bgColor;
      holder.style.backgroundColor = bgColor;
      holder.style.backgroundImage = bgImg;
      holder.style.backgroundSize = bgImg ? 'cover' : '';
    } catch {
      /* ignore */
    }
  };

  const updateUi = () => {
    const slides = getSlides();
    if (!slides.length) return;
    if (!Number.isFinite(currentSlide)) currentSlide = 0;
    currentSlide = Math.max(0, Math.min(slides.length - 1, currentSlide));
    slides.forEach((s, i) => s.classList.toggle('active', i === currentSlide));
    doc.documentElement.classList.add('pptw-ready');
    syncPresentBackdrop(slides[currentSlide]);
    if (presentMode) applyPresentMotion(slides[currentSlide]);
    if (selectedEl && !slides[currentSlide].contains(selectedEl)) {
      notifySelection(null);
    }
    cb.onSlideState(currentSlide, slides.length);
  };

  // 评审标记层：挂在 body 上、独立于幻灯片 DOM，因此不会被保存或导出
  let reviewLayer: HTMLElement | null = null;
  const placeReviewLayer = () => {
    const slide = getSlides()[currentSlide];
    if (!reviewLayer || !slide) return;
    const r = getViewportRect(slide);
    Object.assign(reviewLayer.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  const renderReviewMarks = (state: ReviewMarksState | null) => {
    reviewLayer?.remove();
    reviewLayer = null;
    if (!state) return;
    if (!doc.getElementById('pptw-review-css')) {
      const style = doc.createElement('style');
      style.id = 'pptw-review-css';
      style.textContent = REVIEW_CSS;
      doc.head.appendChild(style);
    }
    reviewLayer = doc.createElement('div');
    reviewLayer.id = 'pptw-review-layer';
    reviewLayer.classList.toggle('scan', Boolean(state.scanning));
    if (state.active !== null) {
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
    }
    const pins: { x: number; y: number }[] = [];
    for (const m of state.marks) {
      const el = doc.createElement('div');
      el.className = `rv ${m.severity}${m.muted ? ' muted' : ''}${state.active === m.n ? ' on' : ''}`;
      for (const [t, l, b, r] of m.boxes) {
        const frame = doc.createElement('i');
        frame.style.cssText = `left:${l / 10}%;top:${t / 10}%;width:${(r - l) / 10}%;height:${(b - t) / 10}%`;
        el.appendChild(frame);
      }
      // 编号放在第一处的左上角；与其他编号重叠时向右错开（26 ≈ 一个编号宽度的千分比）
      let [y, x] = m.boxes[0];
      while (pins.some((p) => Math.abs(p.x - x) < 24 && Math.abs(p.y - y) < 42)) x += 26;
      pins.push({ x, y });
      const pin = doc.createElement('button');
      pin.type = 'button';
      pin.textContent = String(m.n);
      pin.style.cssText = `left:${x / 10}%;top:${y / 10}%`;
      pin.setAttribute('aria-label', `查看第 ${m.n} 条评审意见`);
      pin.addEventListener('click', () => cb.onReviewMark?.(m.n));
      el.appendChild(pin);
      reviewLayer.appendChild(el);
    }
    doc.body.appendChild(reviewLayer);
    placeReviewLayer();
  };
  on(holder, 'scroll', placeReviewLayer, { passive: true });

  const updateScale = () => {
    const hs = win.getComputedStyle(holder);
    const padX = (parseFloat(hs.paddingLeft) || 0) + (parseFloat(hs.paddingRight) || 0);
    const padY = (parseFloat(hs.paddingTop) || 0) + (parseFloat(hs.paddingBottom) || 0);
    const availW = Math.max(200, (holder.clientWidth || win.innerWidth || 960) - padX);
    const availH = Math.max(120, (holder.clientHeight || win.innerHeight || 540) - padY);
    const fitScale = presentMode
      ? Math.min(availW / 1280, availH / 720)
      : Math.min(availW / 1280, availH / 720, 1.25);
    currentZoom = presentMode ? fitScale : manualZoom !== null ? manualZoom : fitScale;
    if (!Number.isFinite(currentZoom) || currentZoom <= 0.05) currentZoom = 0.75;
    wrapper.style.zoom = '';
    wrapper.style.transform = `scale(${currentZoom})`;
    wrapper.style.transformOrigin = 'center center';
    placeReviewLayer();
    if (selectedEl) {
      const rect = updateSelectBox();
      if (rect) cb.onRect(rect);
    }
  };

  on(wrapper, 'mousemove', (ev) => {
    const e = ev as MouseEvent;
    if (presentMode || dragState || resizeState) return;
    const target = resolvePickTarget(e.target);
    if (!target || target === selectedEl) {
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
      return;
    }
    const rect = getViewportRect(target);
    placeBox(hoverBox, rect);
    const info = classifyElement(target);
    hoverTag.textContent = info.label;
    hoverTag.style.left = `${Math.max(6, rect.left)}px`;
    hoverTag.style.top = `${Math.max(6, rect.top - 24)}px`;
    hoverTag.style.display = 'block';
  });

  on(doc.documentElement, 'mouseleave', () => {
    hoverBox.style.display = 'none';
    hoverTag.style.display = 'none';
  });

  on(wrapper, 'mouseleave', () => {
    hoverBox.style.display = 'none';
    hoverTag.style.display = 'none';
  });

  on(
    doc,
    'mousedown',
    (ev) => {
      const e = ev as MouseEvent;
      if (presentMode || e.button !== 0) return;
      const raw = e.target;
      if (!isDomElement(raw)) return;
      const rawEl = raw;

      const resizeCorner = rawEl.getAttribute('data-pptw-resize');
      if (resizeCorner && selectedEl) {
        e.preventDefault();
        e.stopPropagation();
        const r = selectedEl.getBoundingClientRect();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : currentZoom || 1;
        const startW = Math.max(20, r.width / scale);
        const startH = Math.max(16, r.height / scale);
        const cs = win.getComputedStyle(selectedEl);
        const isAbs = cs.position === 'absolute';
        resizeState = {
          el: selectedEl,
          corner: resizeCorner,
          startX: e.clientX,
          startY: e.clientY,
          startW,
          startH,
          ratio: startW / Math.max(1, startH),
          scale,
          isAbs,
          startL: isAbs ? parseFloat(selectedEl.style.left) || parseFloat(cs.left) || 0 : 0,
          startT: isAbs ? parseFloat(selectedEl.style.top) || parseFloat(cs.top) || 0 : 0,
          moved: false,
        };
        return;
      }

      if (rawEl.getAttribute('data-pptw-drag') && selectedEl) {
        e.preventDefault();
        e.stopPropagation();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : currentZoom || 1;
        const cs = win.getComputedStyle(selectedEl);
        const isAbs = cs.position === 'absolute';
        const tr = getTranslateXY(selectedEl);
        dragState = {
          el: selectedEl,
          startX: e.clientX,
          startY: e.clientY,
          scale,
          isAbs,
          startL: isAbs ? parseFloat(selectedEl.style.left) || parseFloat(cs.left) || 0 : tr.x,
          startT: isAbs ? parseFloat(selectedEl.style.top) || parseFloat(cs.top) || 0 : tr.y,
          moved: false,
          fromGrip: true,
        };
        return;
      }

      const target = resolvePickTarget(rawEl);
      if (target && target !== editingEl && !editingEl?.contains(rawEl)) {
        e.preventDefault();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : currentZoom || 1;
        const cs = win.getComputedStyle(target);
        const isAbs = cs.position === 'absolute';
        const tr = getTranslateXY(target);
        dragState = {
          el: target,
          startX: e.clientX,
          startY: e.clientY,
          scale,
          isAbs,
          startL: isAbs ? parseFloat(target.style.left) || parseFloat(cs.left) || 0 : tr.x,
          startT: isAbs ? parseFloat(target.style.top) || parseFloat(cs.top) || 0 : tr.y,
          moved: false,
          fromGrip: false,
        };
      }
    },
    true,
  );

  on(win, 'mousemove', (ev) => {
    const e = ev as MouseEvent;
    if (dragState) {
      const dxPx = (e.clientX - dragState.startX) / dragState.scale;
      const dyPx = (e.clientY - dragState.startY) / dragState.scale;
      if (!dragState.moved && Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) < 4) return;
      dragState.moved = true;
      if (selectedEl !== dragState.el) selectedEl = dragState.el;
      if (dragState.isAbs) {
        dragState.el.style.left = `${Math.round(dragState.startL + dxPx)}px`;
        dragState.el.style.top = `${Math.round(dragState.startT + dyPx)}px`;
      } else {
        setTranslateXY(dragState.el, dragState.startL + dxPx, dragState.startT + dyPx);
      }
      const rect = updateSelectBox();
      if (rect) cb.onRect(rect);
    } else if (resizeState) {
      const dx = (e.clientX - resizeState.startX) / resizeState.scale;
      const dy = (e.clientY - resizeState.startY) / resizeState.scale;
      resizeState.moved = true;
      const c = resizeState.corner;
      let nw = resizeState.startW + (c.includes('e') ? dx : -dx);
      let nh = resizeState.startH + (c.includes('s') ? dy : -dy);
      if (e.shiftKey || resizeState.el.tagName.toUpperCase() === 'IMG' || resizeState.el.tagName.toUpperCase() === 'SVG') {
        nh = nw / resizeState.ratio;
      }
      nw = Math.max(24, Math.round(nw));
      nh = Math.max(18, Math.round(nh));
      resizeState.el.style.width = `${nw}px`;
      resizeState.el.style.height = `${nh}px`;
      if (resizeState.isAbs) {
        if (c.includes('w')) resizeState.el.style.left = `${Math.round(resizeState.startL + (resizeState.startW - nw))}px`;
        if (c.includes('n')) resizeState.el.style.top = `${Math.round(resizeState.startT + (resizeState.startH - nh))}px`;
      }
      const rect = updateSelectBox();
      if (rect) cb.onRect(rect);
    }
  });

  on(win, 'mouseup', () => {
    if (dragState) {
      const finished = dragState;
      dragState = null;
      if (finished.moved) {
        justDragged = true;
        win.setTimeout(() => {
          justDragged = false;
        }, 60);
        notifySelection(finished.el);
        emitHtmlChanged('style');
      }
    }
    if (resizeState) {
      const finished = resizeState;
      resizeState = null;
      if (finished.moved) {
        justDragged = true;
        win.setTimeout(() => {
          justDragged = false;
        }, 60);
        notifySelection(finished.el);
        emitHtmlChanged('style');
      }
    }
  });

  on(
    doc,
    'click',
    (ev) => {
      const e = ev as MouseEvent;
      if (justDragged) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const raw = e.target;
      const rawEl = isDomElement(raw) ? raw : null;
      if (rawEl?.closest('#pptw-select-box')) return;
      if (editingEl && raw && editingEl.contains(raw as Node)) return;
      exitTextEdit(false);
      const target = resolvePickTarget(rawEl);
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
      if (presentMode) {
        e.preventDefault();
        e.stopPropagation();
        const tabEl = rawEl?.closest('[data-pptw-tab]');
        if (tabEl) {
          const grp = tabEl.closest('[data-pptw-tab-group]') || getSlides()[currentSlide];
          const key = tabEl.getAttribute('data-pptw-tab');
          grp?.querySelectorAll('[data-pptw-tab]').forEach((t) =>
            t.classList.toggle('pptw-tab-active', t.getAttribute('data-pptw-tab') === key),
          );
          grp?.querySelectorAll('[data-pptw-panel]').forEach((p) =>
            p.classList.toggle('pptw-tab-hidden', p.getAttribute('data-pptw-panel') !== key),
          );
          return;
        }
        const focusEl = rawEl?.closest('[data-pptw-focus]');
        if (focusEl) {
          const grp = focusEl.closest('[data-pptw-focus-group]') || getSlides()[currentSlide];
          const items = grp ? Array.from(grp.querySelectorAll('[data-pptw-focus]')) : [];
          const already = focusEl.classList.contains('pptw-focus-active');
          items.forEach((it) => {
            it.classList.remove('pptw-focus-active', 'pptw-focus-dim');
            if (!already) it.classList.add(it === focusEl ? 'pptw-focus-active' : 'pptw-focus-dim');
          });
          return;
        }
        const modalEl = rawEl?.closest('[data-pptw-modal], [data-pptw-detail]');
        if (modalEl) {
          const txt = modalEl.getAttribute('data-pptw-modal') || modalEl.getAttribute('data-pptw-detail') || '';
          const ttl =
            modalEl.getAttribute('data-pptw-modal-title') ||
            (modalEl.querySelector('h1,h2,h3,h4')?.textContent || '详细说明').trim();
          if (txt) {
            openPresentModal(ttl, txt);
            return;
          }
        }
        const slides = getSlides();
        if (currentSlide < slides.length - 1) {
          currentSlide++;
          updateUi();
        }
        return;
      }
      if (!target) {
        notifySelection(null);
        return;
      }
      notifySelection(target);
      try {
        win.focus();
        doc.body.focus();
      } catch {
        /* ignore */
      }
    },
    true,
  );

  on(doc, 'contextmenu', (ev) => {
    if (!presentMode) return;
    ev.preventDefault();
    if (currentSlide > 0) {
      currentSlide--;
      updateUi();
    }
  });

  on(
    doc,
    'dblclick',
    (ev) => {
      if (presentMode) return;
      const e = ev as MouseEvent;
      const raw = e.target;
      const rawEl = isDomElement(raw) ? raw : null;
      if (!rawEl || rawEl.closest('#pptw-select-box')) return;
      const target = resolvePickTarget(rawEl);
      if (target && isEditableTextEl(target)) {
        e.preventDefault();
        e.stopPropagation();
        notifySelection(target);
        enterTextEdit(target);
      }
    },
    true,
  );

  on(wrapper, 'input', () => {
    if (selectedEl) {
      const rect = updateSelectBox();
      if (rect) cb.onRect(rect);
    }
    if (inputTimer !== null) win.clearTimeout(inputTimer);
    inputTimer = win.setTimeout(() => emitHtmlChanged('inline'), 450);
  });

  on(doc, 'keydown', (ev) => {
    const e = ev as KeyboardEvent;
    const el = e.target as HTMLElement | null;
    const isMod = e.ctrlKey || e.metaKey;
    const editing = !!editingEl || !!(el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'));

    if (e.key === 'Escape') {
      if (presentMode) {
        if (presentModal?.classList.contains('open')) {
          closePresentModal();
          return;
        }
        cb.onExitPresent();
        return;
      }
      if (editingEl) {
        exitTextEdit(true);
        return;
      }
      if (editing && el?.blur) {
        el.blur();
        return;
      }
      notifySelection(null);
      return;
    }

    if (presentMode) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ' || e.key === 'Enter') {
        const slides = getSlides();
        if (currentSlide < slides.length - 1) {
          e.preventDefault();
          currentSlide++;
          updateUi();
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Backspace') {
        if (currentSlide > 0) {
          e.preventDefault();
          currentSlide--;
          updateUi();
        }
      }
      return;
    }

    if (!editing && !isMod && e.key === 'Enter' && selectedEl && isEditableTextEl(selectedEl)) {
      e.preventDefault();
      enterTextEdit(selectedEl);
      return;
    }

    if (isMod && !editing && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) cb.onRedo();
      else cb.onUndo();
      return;
    }
    if (isMod && !editing && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      cb.onRedo();
      return;
    }

    if (isMod && selectedEl && (e.key.toLowerCase() === 'b' || e.key.toLowerCase() === 'i' || e.key.toLowerCase() === 'u')) {
      e.preventDefault();
      const k = e.key.toLowerCase();
      const cs = readComputedStyle(selectedEl);
      if (k === 'b') selectedEl.style.fontWeight = cs.bold ? '400' : '700';
      else if (k === 'i') selectedEl.style.fontStyle = cs.italic ? 'normal' : 'italic';
      else if (k === 'u') selectedEl.style.textDecoration = cs.underline ? 'none' : 'underline';
      notifySelection(selectedEl);
      emitHtmlChanged('style');
      return;
    }

    if (editing) return;

    if (isMod && e.key.toLowerCase() === 'c' && selectedEl && !selectedEl.classList.contains('slide-container')) {
      e.preventDefault();
      clipboardHtml = getCleanNodeHtml(selectedEl);
      return;
    }
    if (isMod && e.key.toLowerCase() === 'v' && clipboardHtml) {
      const activeSlide = getSlides()[currentSlide];
      if (activeSlide) {
        e.preventDefault();
        const tpl = doc.createElement('template');
        tpl.innerHTML = clipboardHtml;
        const pasted = tpl.content.firstElementChild as HTMLElement | null;
        if (pasted) {
          if (selectedEl && selectedEl.parentElement && activeSlide.contains(selectedEl)) {
            selectedEl.insertAdjacentElement('afterend', pasted);
          } else {
            activeSlide.appendChild(pasted);
          }
          moveElementBy(pasted, 20, 20);
          assignElementIds();
          notifySelection(pasted);
          emitHtmlChanged('style');
        }
        return;
      }
    }
    if (isMod && e.key.toLowerCase() === 'd' && selectedEl && !selectedEl.classList.contains('slide-container') && selectedEl.parentElement) {
      e.preventDefault();
      const clone = selectedEl.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-pptw-el');
      clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
      selectedEl.insertAdjacentElement('afterend', clone);
      moveElementBy(clone, 20, 20);
      assignElementIds();
      notifySelection(clone);
      emitHtmlChanged('style');
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEl && !selectedEl.classList.contains('slide-container')) {
      e.preventDefault();
      selectedEl.remove();
      notifySelection(null);
      emitHtmlChanged('style');
      return;
    }

    if (selectedEl && !selectedEl.classList.contains('slide-container')) {
      const step = e.shiftKey ? 10 : 2;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        moveElementBy(selectedEl, dx, dy);
        const rect = updateSelectBox();
        if (rect) cb.onRect(rect);
        if (inputTimer !== null) win.clearTimeout(inputTimer);
        inputTimer = win.setTimeout(() => emitHtmlChanged('style'), 260);
        return;
      }
    }

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') {
      const slides = getSlides();
      if (currentSlide < slides.length - 1) {
        e.preventDefault();
        currentSlide++;
        updateUi();
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
      if (currentSlide > 0) {
        e.preventDefault();
        currentSlide--;
        updateUi();
      }
    }
  });

  on(
    doc,
    'wheel',
    (ev) => {
      const e = ev as WheelEvent;
      if (e.ctrlKey || e.metaKey || editingEl) return;
      if (Math.abs(e.deltaY) < 18 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const slides = getSlides();
      if (slides.length <= 1) return;
      const now = Date.now();
      if (now - lastWheelAt < 280) {
        e.preventDefault();
        return;
      }
      if (e.deltaY > 0 && currentSlide < slides.length - 1) {
        e.preventDefault();
        lastWheelAt = now;
        currentSlide++;
        updateUi();
      } else if (e.deltaY < 0 && currentSlide > 0) {
        e.preventDefault();
        lastWheelAt = now;
        currentSlide--;
        updateUi();
      }
    },
    { passive: false },
  );

  // 初始化状态与缩放
  doc.documentElement.classList.toggle('dark', !!initOpts.darkBackdrop);
  doc.documentElement.setAttribute('data-motion', presentMotion);
  doc.documentElement.classList.toggle('present', presentMode);
  try {
    preserveOrigDisplays();
  } catch {
    /* ignore */
  }
  try {
    assignElementIds();
  } catch {
    /* ignore */
  }
  updateUi();
  updateScale();
  const rafId = win.requestAnimationFrame(() => {
    updateUi();
    updateScale();
  });
  disposers.push(() => win.cancelAnimationFrame(rafId));
  on(win, 'resize', updateScale);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(updateScale);
    ro.observe(holder);
    disposers.push(() => ro?.disconnect());
  }

  return {
    setSlide(index: number) {
      currentSlide = index;
      updateUi();
    },
    setDark(dark: boolean) {
      doc.documentElement.classList.toggle('dark', dark);
    },
    setPresent(active: boolean, motion?: string) {
      presentMode = active;
      if (typeof motion === 'string') presentMotion = motion;
      doc.documentElement.setAttribute('data-motion', presentMotion);
      doc.documentElement.classList.toggle('present', presentMode);
      const slides = getSlides();
      syncPresentBackdrop(slides[currentSlide]);
      if (presentMode) {
        exitTextEdit(false);
        notifySelection(null);
        hoverBox.style.display = 'none';
        hoverTag.style.display = 'none';
        applyPresentMotion(slides[currentSlide]);
      }
      updateScale();
      win.requestAnimationFrame(updateScale);
      win.setTimeout(updateScale, 120);
      try {
        win.focus();
        doc.body.focus();
      } catch {
        /* ignore */
      }
    },
    setMotion(motion: string) {
      presentMotion = motion;
      doc.documentElement.setAttribute('data-motion', presentMotion);
      if (presentMode) {
        applyPresentMotion(getSlides()[currentSlide]);
      }
    },
    clearSelect() {
      notifySelection(null);
    },
    selectParent() {
      if (!selectedEl) return;
      const p = findSelectableParent(selectedEl);
      if (p) notifySelection(p);
    },
    applyPatch({ html, mode, elId }) {
      const activeSlide = getSlides()[currentSlide];
      if (!activeSlide) return;
      const tpl = doc.createElement('template');
      tpl.innerHTML = String(html || '').trim();
      const replacement = tpl.content.firstElementChild as HTMLElement | null;
      if (!replacement) return;
      if (mode === 'slide') {
        replacement.classList.add('slide-container', 'active');
        activeSlide.replaceWith(replacement);
      } else {
        const target = elId ? wrapper.querySelector(`[data-pptw-el="${elId}"]`) : selectedEl;
        if (target && wrapper.contains(target)) {
          target.replaceWith(replacement);
        }
      }
      try {
        preserveOrigDisplays();
      } catch {
        /* ignore */
      }
      try {
        assignElementIds();
      } catch {
        /* ignore */
      }
      updateUi();
      updateScale();
      notifySelection(null);
      emitHtmlChanged('patch');
    },
    setZoom(z: number | null) {
      manualZoom = typeof z === 'number' ? Math.max(0.35, Math.min(1.6, z)) : null;
      updateScale();
    },
    updateStyle(style) {
      if (!selectedEl) return;
      Object.entries(style).forEach(([k, v]) => {
        (selectedEl!.style as unknown as Record<string, string>)[k] = v === null || v === undefined ? '' : String(v);
      });
      notifySelection(selectedEl);
      emitHtmlChanged('style');
    },
    deleteEl() {
      if (!selectedEl || selectedEl.classList.contains('slide-container')) return;
      selectedEl.remove();
      notifySelection(null);
      emitHtmlChanged('style');
    },
    duplicateEl() {
      if (!selectedEl || selectedEl.classList.contains('slide-container') || !selectedEl.parentElement) return;
      const clone = selectedEl.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-pptw-el');
      clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
      selectedEl.insertAdjacentElement('afterend', clone);
      assignElementIds();
      notifySelection(clone);
      emitHtmlChanged('style');
    },
    insertEl({ kind, src, alt, text }) {
      const activeSlide = getSlides()[currentSlide];
      if (!activeSlide) return;
      let created: HTMLElement | null = null;
      if (kind === 'image' && src) {
        const img = doc.createElement('img');
        img.src = src;
        img.alt = alt || '插入图片';
        img.style.cssText =
          'position:absolute;left:460px;top:220px;width:360px;height:240px;object-fit:contain;border-radius:10px;z-index:20;';
        activeSlide.appendChild(img);
        created = img;
      } else {
        const p = doc.createElement('p');
        p.setAttribute('contenteditable', 'true');
        p.textContent = text || '双击输入文本内容';
        p.style.cssText =
          'position:absolute;left:440px;top:300px;min-width:240px;padding:8px 14px;background:rgba(255,255,255,0.92);border:1px solid #cbd5e1;border-radius:8px;font-size:18px;font-weight:600;color:#0f172a;margin:0;z-index:20;';
        activeSlide.appendChild(p);
        created = p;
      }
      assignElementIds();
      if (created) notifySelection(created);
      emitHtmlChanged('style');
    },
    replaceImage(src: string) {
      if (!selectedEl || !src) return;
      // 换图保留原 <img> 的定位、圆角与渐隐遮罩，否则主视觉会丢失布局并露出矩形边
      if (selectedEl.tagName.toUpperCase() === 'IMG') {
        selectedEl.setAttribute('src', src);
        notifySelection(selectedEl);
        emitHtmlChanged('patch');
        return;
      }
      const r = selectedEl.getBoundingClientRect();
      const wr = wrapper.getBoundingClientRect();
      const scale = wr.width > 0 ? wr.width / 1280 : currentZoom;
      const wPx = Math.max(48, Math.round(r.width / (scale || 1)));
      const hPx = Math.max(48, Math.round(r.height / (scale || 1)));
      const img = doc.createElement('img');
      img.src = src;
      img.alt = '替换配图';
      img.style.cssText = `width:${wPx}px;height:${hPx}px;object-fit:contain;border-radius:10px;display:block;`;
      selectedEl.replaceWith(img);
      assignElementIds();
      notifySelection(img);
      emitHtmlChanged('patch');
    },
    getCleanSlidesHtml() {
      return { slidesHtml: getCleanSlidesHtml(), slideCount: getSlides().length };
    },
    auditCurrentSlide() {
      const slide = getSlides()[currentSlide];
      return slide ? auditSlide(slide, win) : [];
    },
    async snapshotCurrentSlide() {
      const slide = getSlides()[currentSlide];
      if (!slide) throw new Error('当前页尚未生成');
      return snapshotSlide(slide);
    },
    collectReviewTargets() {
      const slide = getSlides()[currentSlide];
      return slide ? collectReviewTargets(slide) : [];
    },
    setReviewMarks: renderReviewMarks,
    destroy() {
      if (inputTimer !== null) win.clearTimeout(inputTimer);
      disposers.forEach((fn) => {
        try {
          fn();
        } catch {
          /* ignore */
        }
      });
    },
  };
}
