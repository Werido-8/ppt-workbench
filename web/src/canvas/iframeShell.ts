/**
 * Gemini 同款 HTML 幻灯片沙箱宿主文档与交互桥接生成器：
 * - 复刻 1280×720 `.slide-container` + `#slideshow-wrapper` CSS zoom 等比缩放；
 * - 内置 Font Awesome 6 图标库与中文字体栈；
 * - 注入轻量元素悬停探测、任意元素点选（文字/SVG/卡片/图片/表格）、contentEditable 原地改字、
 *   以及与外层 React 双向通信的 postMessage 桥接协议（支持「选外层卡片」与局部 HTML 热替换）。
 */

export const FA_CDN_LINK =
  '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" crossorigin="anonymous" referrerpolicy="no-referrer" />';

export interface HtmlSelectedStyle {
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  textAlign: 'left' | 'center' | 'right';
  lineHeight: number;
  backgroundColor: string;
  borderRadius: number;
  borderWidth: number;
  borderColor: string;
  opacity: number;
  hasShadow: boolean;
}

/** 前端按 .slide-container 拆分每页 HTML，用于左侧缩略图导航与页面复制/调序/删除 */
export function splitClientSlides(slidesHtml: string): string[] {
  const cleaned = slidesHtml.replace(/```(?:html|xml)?/gi, '').trim();
  if (!cleaned) return [];
  const tpl = document.createElement('template');
  tpl.innerHTML = cleaned;
  const nodes = Array.from(tpl.content.querySelectorAll('.slide-container'));
  if (!nodes.length) return [cleaned];
  return nodes.map((n) => n.outerHTML);
}

/** 为左侧单页缩略图构造轻量化零脚本 iframe srcDoc */
export function buildSlideThumbDoc(singleSlideHtml: string, headCss = ''): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />${FA_CDN_LINK}<style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:"PingFang SC","Microsoft YaHei","Noto Sans SC",-apple-system,sans-serif}.slide-container{width:1280px;height:720px;position:relative;overflow:hidden}${headCss || ''}</style></head><body>${singleSlideHtml}</body></html>`;
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildInteractiveIframeDoc(
  slidesHtml: string,
  headCss = '',
  opts: { activeIndex?: number; darkBackdrop?: boolean } = {},
): string {
  const initIdx = Math.max(0, opts.activeIndex ?? 0);
  const darkClass = opts.darkBackdrop ? 'dark' : '';
  return `<!DOCTYPE html>
<html lang="zh-CN" class="${darkClass}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${FA_CDN_LINK}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      font-family: "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #ffffff;
      transition: background-color 0.25s ease;
    }
    html.dark, html.dark body {
      background: #1a1b1e;
    }
    #slideshow-holder {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px 24px 24px;
      overflow: hidden;
    }
    #slideshow-wrapper {
      position: relative;
      width: 1280px;
      height: 720px;
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.10), 0 1px 4px rgba(15, 23, 42, 0.06);
      background: #ffffff;
    }
    html.dark #slideshow-wrapper {
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .slide-container {
      width: 1280px;
      height: 720px;
      position: relative;
      overflow: hidden;
    }
    .slide-container:not(.active) {
      display: none !important;
    }

    /* 交互高亮覆层（放在 slideshow-wrapper 之外，不污染导出 DOM） */
    #pptw-hover-box, #pptw-select-box {
      position: fixed;
      pointer-events: none;
      z-index: 9998;
      border-radius: 6px;
      display: none;
      transition: left 0.06s ease, top 0.06s ease, width 0.06s ease, height 0.06s ease;
    }
    #pptw-hover-box {
      border: 1.5px dashed rgba(37, 99, 235, 0.55);
      background: rgba(37, 99, 235, 0.035);
    }
    #pptw-select-box {
      z-index: 9999;
      border: 2px solid #2563eb;
      background: rgba(37, 99, 235, 0.04);
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
    }
    #pptw-hover-tag {
      position: fixed;
      pointer-events: none;
      z-index: 10000;
      display: none;
      padding: 2px 7px;
      border-radius: 5px;
      background: #1e293b;
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
      line-height: 1.3;
      white-space: nowrap;
      box-shadow: 0 3px 10px rgba(15, 23, 42, 0.2);
    }
    [contenteditable="true"]:focus {
      outline: none !important;
    }
    ${headCss || ''}
  </style>
</head>
<body>
  <div id="slideshow-holder">
    <div id="slideshow-wrapper">${slidesHtml}</div>
  </div>
  <div id="pptw-hover-box"></div>
  <div id="pptw-select-box"></div>
  <div id="pptw-hover-tag"></div>

  <script>
  (function () {
    const wrapper = document.getElementById('slideshow-wrapper');
    const holder = document.getElementById('slideshow-holder');
    const hoverBox = document.getElementById('pptw-hover-box');
    const selectBox = document.getElementById('pptw-select-box');
    const hoverTag = document.getElementById('pptw-hover-tag');

    let currentSlide = ${initIdx};
    let selectedEl = null;
    let currentZoom = 1;
    let manualZoom = null;
    let idSeq = 1;
    let inputTimer = null;

    function rgbToHex(c) {
      if (!c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)') return '';
      const m = c.match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
      if (!m) return c.startsWith('#') ? c : '';
      return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    }

    function readComputedStyle(el) {
      const cs = getComputedStyle(el);
      const fs = Math.round(parseFloat(cs.fontSize) || 14);
      const fw = parseInt(cs.fontWeight, 10);
      const lhPx = parseFloat(cs.lineHeight);
      const lh = Number.isFinite(lhPx) && fs > 0 ? Math.round((lhPx / fs) * 100) / 100 : 1.35;
      const align = cs.textAlign === 'center' ? 'center' : (cs.textAlign === 'right' || cs.textAlign === 'end') ? 'right' : 'left';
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
    }

    function emitHtmlChanged(reason) {
      window.parent.postMessage({
        type: 'pptw:html-changed',
        slidesHtml: getCleanSlidesHtml(),
        slideCount: getSlides().length,
        reason: reason || 'style',
      }, '*');
    }

    const TEXT_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'SPAN', 'A', 'TD', 'TH']);

    function getSlides() {
      return Array.from(wrapper.querySelectorAll('.slide-container'));
    }

    function preserveOrigDisplays() {
      getSlides().forEach((s) => {
        const d = (s.style && s.style.display || '').trim().toLowerCase();
        if (d === 'block' || d === 'grid') s.setAttribute('data-orig-display', d);
      });
    }

    function assignElementIds() {
      getSlides().forEach((slide) => {
        slide.querySelectorAll('*').forEach((el) => {
          if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
          if (!el.getAttribute('data-pptw-el')) {
            el.setAttribute('data-pptw-el', 'el-' + (idSeq++));
          }
          // 确保所有可读叶子文本支持原地 contentEditable
          const tag = el.tagName.toUpperCase();
          if ((tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'P' || tag === 'LI') && !el.closest('svg')) {
            if (!el.hasAttribute('contenteditable')) {
              el.setAttribute('contenteditable', 'true');
            }
          }
        });
      });
    }

    function getCleanSlidesHtml() {
      const clone = wrapper.cloneNode(true);
      clone.querySelectorAll('[data-pptw-el]').forEach((el) => el.removeAttribute('data-pptw-el'));
      clone.querySelectorAll('[data-orig-display]').forEach((el) => el.removeAttribute('data-orig-display'));
      return clone.innerHTML.trim();
    }

    function getCleanNodeHtml(el) {
      const clone = el.cloneNode(true);
      clone.removeAttribute('data-pptw-el');
      clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
      return clone.outerHTML;
    }

    function classifyElement(el) {
      const tag = el.tagName.toUpperCase();
      if (tag === 'SVG') return { label: 'SVG 矢量插图', isText: false };
      if (tag === 'IMG') return { label: '图片元素', isText: false };
      if (tag === 'TABLE') return { label: '表格', isText: false };
      if (tag === 'I' && /fa-/.test(el.className || '')) return { label: '图标', isText: false };
      if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') return { label: '标题文本', isText: true };
      if (tag === 'P' || tag === 'LI' || tag === 'SPAN' || tag === 'TD' || tag === 'TH') return { label: '文本内容', isText: true };
      if (el.isContentEditable) return { label: '文本内容', isText: true };
      return { label: '卡片 / 区块', isText: false };
    }

    function isMeaningfulBlock(el) {
      if (!el || el === wrapper || el.classList.contains('slide-container')) return false;
      const tag = el.tagName.toUpperCase();
      if (tag === 'SVG' || tag === 'IMG' || tag === 'TABLE') return true;
      if (tag === 'I' && /fa-/.test(el.className || '')) return true;
      if (TEXT_TAGS.has(tag) && (el.textContent || '').trim().length > 0) return true;
      const st = getComputedStyle(el);
      const hasBg = st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent';
      const hasGrad = st.backgroundImage && st.backgroundImage !== 'none';
      const hasBorder = parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderLeftWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
      const hasShadow = st.boxShadow && st.boxShadow !== 'none';
      if (hasBg || hasGrad || hasBorder || hasShadow) return true;
      // 布局分栏容器（宽高适中且包含子元素）
      const r = el.getBoundingClientRect();
      if (r.width >= 100 && r.height >= 40 && r.width < 1200 && r.height < 680 && el.children.length > 0) return true;
      return false;
    }

    function resolvePickTarget(raw) {
      if (!raw || !(raw instanceof Element)) return null;
      if (!wrapper.contains(raw) || raw === wrapper) return null;
      const svgParent = raw.closest('svg');
      if (svgParent && wrapper.contains(svgParent)) return svgParent;
      let cur = raw;
      // strong/em/b 向上落到所属 p/h/li
      if (cur.tagName === 'STRONG' || cur.tagName === 'B' || cur.tagName === 'EM' || cur.tagName === 'MARK') {
        if (cur.parentElement && TEXT_TAGS.has(cur.parentElement.tagName.toUpperCase())) {
          cur = cur.parentElement;
        }
      }
      while (cur && cur !== wrapper && !cur.classList.contains('slide-container')) {
        if (isMeaningfulBlock(cur)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    function findSelectableParent(el) {
      if (!el) return null;
      let cur = el.parentElement;
      while (cur && cur !== wrapper && !cur.classList.contains('slide-container')) {
        if (isMeaningfulBlock(cur)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    function getViewportRect(el) {
      const r = el.getBoundingClientRect();
      // Chromium CSS zoom 下的 getBoundingClientRect() 已含或不含缩放视版本而定，通过 wrapper 实测比值统一换算到 iframe 视口像素
      const wr = wrapper.getBoundingClientRect();
      const scale = wr.width > 0 ? wr.width / 1280 : currentZoom;
      // 检查 r 是否已在视觉坐标空间（如果 r.left 相对 wr.left 落在 [0, wr.width] 范围内即已缩放）
      const relLeft = r.left - wr.left;
      const relTop = r.top - wr.top;
      if (Math.abs(scale - 1) > 0.01 && r.width > 0 && r.width / scale <= 1285 && relLeft >= -20 && relLeft <= wr.width + 20) {
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
      return {
        left: wr.left + (r.left - wr.left) * scale,
        top: wr.top + (r.top - wr.top) * scale,
        width: r.width * scale,
        height: r.height * scale,
      };
    }

    function placeBox(boxEl, rect) {
      boxEl.style.left = Math.max(0, rect.left - 3) + 'px';
      boxEl.style.top = Math.max(0, rect.top - 3) + 'px';
      boxEl.style.width = (rect.width + 6) + 'px';
      boxEl.style.height = (rect.height + 6) + 'px';
      boxEl.style.display = 'block';
    }

    function updateSelectBox() {
      if (!selectedEl || !document.contains(selectedEl)) {
        selectBox.style.display = 'none';
        return null;
      }
      const rect = getViewportRect(selectedEl);
      placeBox(selectBox, rect);
      return rect;
    }

    function notifySelection(el) {
      if (!el) {
        selectedEl = null;
        selectBox.style.display = 'none';
        window.parent.postMessage({ type: 'pptw:clear' }, '*');
        return;
      }
      selectedEl = el;
      const rect = updateSelectBox();
      const info = classifyElement(el);
      const slide = el.closest('.slide-container');
      const slides = getSlides();
      const slideIdx = slide ? slides.indexOf(slide) : currentSlide;
      const parentCandidate = findSelectableParent(el);
      window.parent.postMessage({
        type: 'pptw:select',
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
      }, '*');
    }

    function updateUi() {
      const slides = getSlides();
      if (!slides.length) return;
      currentSlide = Math.max(0, Math.min(slides.length - 1, currentSlide));
      slides.forEach((s, i) => s.classList.toggle('active', i === currentSlide));
      if (selectedEl && !slides[currentSlide].contains(selectedEl)) {
        notifySelection(null);
      }
      window.parent.postMessage({ type: 'pptw:slide-state', currentSlide, totalSlides: slides.length }, '*');
    }

    function updateScale() {
      const hs = getComputedStyle(holder);
      const padX = parseFloat(hs.paddingLeft) + parseFloat(hs.paddingRight);
      const padY = parseFloat(hs.paddingTop) + parseFloat(hs.paddingBottom);
      const availW = Math.max(200, holder.clientWidth - padX);
      const availH = Math.max(120, holder.clientHeight - padY);
      const fitScale = Math.min(availW / 1280, availH / 720, 1.25);
      currentZoom = manualZoom !== null ? manualZoom : fitScale;
      wrapper.style.zoom = String(currentZoom);
      if (selectedEl) {
        const rect = updateSelectBox();
        if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
      }
    }

    wrapper.addEventListener('mousemove', (e) => {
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
      hoverTag.style.left = Math.max(6, rect.left) + 'px';
      hoverTag.style.top = Math.max(6, rect.top - 24) + 'px';
      hoverTag.style.display = 'block';
    });

    wrapper.addEventListener('mouseleave', () => {
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
    });

    document.addEventListener('click', (e) => {
      const target = resolvePickTarget(e.target);
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
      if (!target) {
        notifySelection(null);
        return;
      }
      notifySelection(target);
    }, true);

    wrapper.addEventListener('input', () => {
      if (selectedEl) {
        const rect = updateSelectBox();
        if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
      }
      clearTimeout(inputTimer);
      inputTimer = setTimeout(() => {
        window.parent.postMessage({
          type: 'pptw:html-changed',
          slidesHtml: getCleanSlidesHtml(),
          slideCount: getSlides().length,
          reason: 'inline',
        }, '*');
      }, 450);
    });

    document.addEventListener('keydown', (e) => {
      const el = e.target;
      const editing = el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
      if (e.key === 'Escape') {
        if (editing && el.blur) el.blur();
        notifySelection(null);
        return;
      }
      if (editing) return;
      if (e.key === 'ArrowRight') {
        const slides = getSlides();
        if (currentSlide < slides.length - 1) { currentSlide++; updateUi(); }
      } else if (e.key === 'ArrowLeft') {
        if (currentSlide > 0) { currentSlide--; updateUi(); }
      }
    });

    window.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pptw:set-slide' && typeof msg.index === 'number') {
        currentSlide = msg.index;
        updateUi();
      } else if (msg.type === 'pptw:set-dark') {
        document.documentElement.classList.toggle('dark', !!msg.dark);
      } else if (msg.type === 'pptw:clear-select') {
        notifySelection(null);
      } else if (msg.type === 'pptw:select-parent' && selectedEl) {
        const p = findSelectableParent(selectedEl);
        if (p) notifySelection(p);
      } else if (msg.type === 'pptw:apply-patch') {
        const slides = getSlides();
        const activeSlide = slides[currentSlide];
        if (!activeSlide) return;
        const tpl = document.createElement('template');
        tpl.innerHTML = String(msg.html || '').trim();
        const replacement = tpl.content.firstElementChild;
        if (!replacement) return;
        if (msg.mode === 'slide') {
          replacement.classList.add('slide-container', 'active');
          activeSlide.replaceWith(replacement);
        } else {
          const target = msg.elId ? wrapper.querySelector('[data-pptw-el="' + msg.elId + '"]') : selectedEl;
          if (target && wrapper.contains(target)) {
            target.replaceWith(replacement);
          }
        }
        preserveOrigDisplays();
        assignElementIds();
        updateUi();
        updateScale();
        notifySelection(null);
        window.parent.postMessage({
          type: 'pptw:html-changed',
          slidesHtml: getCleanSlidesHtml(),
          slideCount: getSlides().length,
          reason: 'patch',
        }, '*');
      } else if (msg.type === 'pptw:set-zoom') {
        manualZoom = typeof msg.zoom === 'number' ? Math.max(0.35, Math.min(1.6, msg.zoom)) : null;
        updateScale();
      } else if (msg.type === 'pptw:update-style' && selectedEl && msg.style && typeof msg.style === 'object') {
        Object.entries(msg.style).forEach(([k, v]) => {
          selectedEl.style[k] = v === null || v === undefined ? '' : String(v);
        });
        notifySelection(selectedEl);
        emitHtmlChanged('style');
      } else if (msg.type === 'pptw:delete-el' && selectedEl) {
        if (!selectedEl.classList.contains('slide-container')) {
          selectedEl.remove();
          notifySelection(null);
          emitHtmlChanged('style');
        }
      } else if (msg.type === 'pptw:duplicate-el' && selectedEl) {
        if (!selectedEl.classList.contains('slide-container') && selectedEl.parentElement) {
          const clone = selectedEl.cloneNode(true);
          clone.removeAttribute('data-pptw-el');
          clone.querySelectorAll && clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
          selectedEl.insertAdjacentElement('afterend', clone);
          assignElementIds();
          notifySelection(clone);
          emitHtmlChanged('style');
        }
      } else if (msg.type === 'pptw:insert-el') {
        const slides = getSlides();
        const activeSlide = slides[currentSlide];
        if (!activeSlide) return;
        let created = null;
        if (msg.kind === 'image' && msg.src) {
          const img = document.createElement('img');
          img.src = String(msg.src);
          img.alt = String(msg.alt || '插入图片');
          img.style.cssText = 'position:absolute;left:460px;top:220px;width:360px;height:240px;object-fit:contain;border-radius:10px;z-index:20;';
          activeSlide.appendChild(img);
          created = img;
        } else {
          const p = document.createElement('p');
          p.setAttribute('contenteditable', 'true');
          p.textContent = String(msg.text || '双击输入文本内容');
          p.style.cssText = 'position:absolute;left:440px;top:300px;min-width:240px;padding:8px 14px;background:rgba(255,255,255,0.92);border:1px solid #cbd5e1;border-radius:8px;font-size:18px;font-weight:600;color:#0f172a;margin:0;z-index:20;';
          activeSlide.appendChild(p);
          created = p;
        }
        assignElementIds();
        if (created) notifySelection(created);
        emitHtmlChanged('style');
      } else if (msg.type === 'pptw:replace-image' && selectedEl && msg.src) {
        const r = selectedEl.getBoundingClientRect();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : currentZoom;
        const wPx = Math.max(48, Math.round(r.width / (scale || 1)));
        const hPx = Math.max(48, Math.round(r.height / (scale || 1)));
        const img = document.createElement('img');
        img.src = String(msg.src);
        img.alt = '替换配图';
        img.style.cssText = 'width:' + wPx + 'px;height:' + hPx + 'px;object-fit:contain;border-radius:10px;display:block;';
        selectedEl.replaceWith(img);
        assignElementIds();
        notifySelection(img);
        emitHtmlChanged('patch');
      } else if (msg.type === 'pptw:request-html') {
        window.parent.postMessage({
          type: 'pptw:html-snapshot',
          requestId: msg.requestId,
          slidesHtml: getCleanSlidesHtml(),
          slideCount: getSlides().length,
        }, '*');
      }
    });

    preserveOrigDisplays();
    assignElementIds();
    updateUi();
    updateScale();
    window.addEventListener('resize', updateScale);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(updateScale).observe(holder);
    }
  })();
  </script>
</body>
</html>`;
}

/** 导出独立可演示 HTML（支持键盘翻页、明暗切换及 1:1 PDF 打印） */
export function buildStandaloneExportHtml(slidesHtml: string, headCss = '', title = '演示文稿', autoPrint = false): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlAttr(title)}</title>
  ${FA_CDN_LINK}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%;
      font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
      background: #f8fafc;
      display: flex; flex-direction: column; overflow: hidden;
    }
    html.dark, html.dark body { background: #1a1b1e; }
    #nav-controls {
      flex-shrink: 0; width: 100%; display: flex; align-items: center; justify-content: space-between;
      padding: 10px 28px; user-select: none;
    }
    .nav-pill {
      display: inline-flex; align-items: center; gap: 10px; height: 36px; padding: 2px 6px;
      border-radius: 999px; background: #ffffff; border: 1px solid rgba(15,23,42,0.08);
      box-shadow: 0 2px 8px rgba(15,23,42,0.05);
    }
    html.dark .nav-pill { background: #26272b; border-color: rgba(255,255,255,0.1); color: #e2e8f0; }
    .nav-pill button {
      width: 30px; height: 30px; border: none; background: transparent; cursor: pointer;
      border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: inherit;
    }
    .nav-pill button:disabled { opacity: 0.3; cursor: not-allowed; }
    #slide-counter { font-size: 14px; font-variant-numeric: tabular-nums; min-width: 52px; text-align: center; }
    #theme-toggle {
      width: 36px; height: 36px; border-radius: 50%; border: 1px solid rgba(15,23,42,0.08);
      background: #ffffff; cursor: pointer; box-shadow: 0 2px 8px rgba(15,23,42,0.06);
    }
    html.dark #theme-toggle { background: #26272b; color: #f8fafc; border-color: rgba(255,255,255,0.12); }
    #slideshow-holder {
      flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 12px 24px 24px;
    }
    #slideshow-wrapper {
      width: 1280px; height: 720px; border-radius: 12px; overflow: hidden;
      box-shadow: 0 14px 40px rgba(15,23,42,0.12); background: #ffffff;
    }
    .slide-container { width: 1280px; height: 720px; position: relative; overflow: hidden; }
    @media screen {
      .slide-container:not(.active) { display: none !important; }
    }
    @page { size: 1280px 720px; margin: 0; }
    @media print {
      html, body { background: #ffffff !important; height: auto !important; overflow: visible !important; display: block !important; }
      #nav-controls { display: none !important; }
      #slideshow-holder { display: block !important; padding: 0 !important; }
      #slideshow-wrapper { zoom: 1 !important; width: 1280px !important; height: auto !important; box-shadow: none !important; border-radius: 0 !important; overflow: visible !important; }
      .slide-container { page-break-after: always; break-after: page; }
      .slide-container:last-child { page-break-after: auto; break-after: auto; }
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    }
    ${headCss || ''}
  </style>
</head>
<body>
  <div id="nav-controls">
    <div class="nav-pill">
      <button id="prev-slide" title="上一页">‹</button>
      <span id="slide-counter">1 of 1</span>
      <button id="next-slide" title="下一页">›</button>
    </div>
    <button id="theme-toggle" title="切换明暗背景">◐</button>
  </div>
  <div id="slideshow-holder">
    <div id="slideshow-wrapper">${slidesHtml}</div>
  </div>
  <script>
    (function () {
      const slides = Array.from(document.querySelectorAll('.slide-container'));
      const prev = document.getElementById('prev-slide');
      const next = document.getElementById('next-slide');
      const counter = document.getElementById('slide-counter');
      const wrapper = document.getElementById('slideshow-wrapper');
      const holder = document.getElementById('slideshow-holder');
      let cur = 0;
      function updateUi() {
        slides.forEach((s, i) => s.classList.toggle('active', i === cur));
        prev.disabled = cur <= 0;
        next.disabled = cur >= slides.length - 1;
        counter.textContent = (cur + 1) + ' of ' + slides.length;
      }
      function updateScale() {
        const w = Math.max(200, holder.clientWidth - 48);
        const h = Math.max(120, holder.clientHeight - 36);
        wrapper.style.zoom = String(Math.min(w / 1280, h / 720, 1.25));
      }
      prev.onclick = () => { if (cur > 0) { cur--; updateUi(); } };
      next.onclick = () => { if (cur < slides.length - 1) { cur++; updateUi(); } };
      document.getElementById('theme-toggle').onclick = () => document.documentElement.classList.toggle('dark');
      document.addEventListener('keydown', (e) => {
        if (e.target && e.target.isContentEditable) return;
        if (e.key === 'ArrowRight' && cur < slides.length - 1) { cur++; updateUi(); }
        if (e.key === 'ArrowLeft' && cur > 0) { cur--; updateUi(); }
      });
      updateUi();
      updateScale();
      window.addEventListener('resize', updateScale);
      ${autoPrint ? 'window.addEventListener("load", () => setTimeout(() => window.print(), 450));' : ''}
    })();
  </script>
</body>
</html>`;
}
