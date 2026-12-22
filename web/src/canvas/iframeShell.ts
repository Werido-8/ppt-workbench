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

/** 清理单页 HTML 中残留的代码块围栏、未闭合注释/截断标签，避免污染后续 DOM */
function sanitizeSingleSlideHtml(raw: string): string {
  let s = raw.replace(/```(?:html|xml)?/gi, '').trim();
  // 去掉末尾被截断的未闭合标签（例如 `<polyline points="890,120 854,12`）
  const lastLt = s.lastIndexOf('<');
  const lastGt = s.lastIndexOf('>');
  if (lastLt > lastGt) {
    s = s.slice(0, lastLt).trim();
  }
  // 闭合未结束的 HTML 注释
  const lastCommentOpen = s.lastIndexOf('<!--');
  const lastCommentClose = s.lastIndexOf('-->');
  if (lastCommentOpen > lastCommentClose) {
    s += ' -->';
  }
  return s;
}

/** 前端按 .slide-container 拆分每页 HTML，用于左侧缩略图导航与页面复制/调序/删除 */
export function splitClientSlides(slidesHtml: string): string[] {
  const cleaned = slidesHtml.replace(/```(?:html|xml)?/gi, '').trim();
  if (!cleaned) return [];
  // 先按 .slide-container 起始位置分段，防止第 N 页未闭合的 <svg>/<polyline 属性吞掉第 N+1 页
  const re = /<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["'][^>]*>/gi;
  const starts: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) starts.push(m.index);
  if (starts.length > 0) {
    return starts.map((st, idx) => {
      const seg = cleaned.slice(st, idx + 1 < starts.length ? starts[idx + 1] : cleaned.length);
      return sanitizeSingleSlideHtml(seg);
    });
  }
  if (typeof document === 'undefined') return [sanitizeSingleSlideHtml(cleaned)];
  const tpl = document.createElement('template');
  tpl.innerHTML = sanitizeSingleSlideHtml(cleaned);
  const nodes = Array.from(tpl.content.querySelectorAll('.slide-container'));
  if (!nodes.length) return [sanitizeSingleSlideHtml(cleaned)];
  return nodes.map((n) => n.outerHTML);
}

/** 将 JSON 安全嵌入 <script>，防止其中任何 `</script>` 或 `<!--` 破坏宿主脚本 */
function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeHeadCss(css: string): string {
  return (css || '').replace(/<\/?(?:style|script)\b[^>]*>/gi, '');
}

/** 为左侧单页缩略图构造轻量化零脚本 iframe srcDoc */
export function buildSlideThumbDoc(singleSlideHtml: string, headCss = ''): string {
  const safeSlide = sanitizeSingleSlideHtml(singleSlideHtml);
  const safeCss = sanitizeHeadCss(headCss);
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />${FA_CDN_LINK}<style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:"PingFang SC","Microsoft YaHei","Noto Sans SC",-apple-system,sans-serif}.slide-container{width:1280px;height:720px;position:relative;overflow:hidden}${safeCss}</style></head><body tabindex="-1">${safeSlide}</body></html>`;
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 零内联 <script> 的纯 HTML+CSS 沙箱骨架（100% 兼容严格 CSP `script-src 'self'`）：
 * 幻灯片挂载与所有交互逻辑由父级同源模块 `attachIframeRuntime` 直接驱动 `iframe.contentDocument`。
 */
export function buildScriptlessIframeDoc(
  headCss = '',
  opts: { darkBackdrop?: boolean } = {},
): string {
  const darkClass = opts.darkBackdrop ? 'dark' : '';
  const safeCss = sanitizeHeadCss(headCss);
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
      flex-shrink: 0;
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.10), 0 1px 4px rgba(15, 23, 42, 0.06);
      background: #ffffff;
    }
    html.dark #slideshow-wrapper {
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    html.present, html.present body {
      background: #0b0f17;
      user-select: none;
    }
    html.present #slideshow-holder {
      padding: 0 !important;
    }
    html.present #slideshow-wrapper {
      border-radius: 0 !important;
      box-shadow: none !important;
      cursor: pointer;
    }
    html.present #pptw-hover-box,
    html.present #pptw-select-box,
    html.present #pptw-hover-tag {
      display: none !important;
    }
    html.present[data-motion="fade"] .slide-container.active {
      animation: pptwSlideFade 0.42s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html.present[data-motion="slide"] .slide-container.active {
      animation: pptwSlidePush 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html.present[data-motion="zoom"] .slide-container.active {
      animation: pptwSlideZoom 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    @keyframes pptwSlideFade {
      from { opacity: 0; transform: scale(0.988); }
      to { opacity: 1; transform: scale(1); }
    }
    @keyframes pptwSlidePush {
      from { opacity: 0; transform: translateX(48px); }
      to { opacity: 1; transform: translateX(0); }
    }
    @keyframes pptwSlideZoom {
      from { opacity: 0; transform: scale(0.94); }
      to { opacity: 1; transform: scale(1); }
    }
    html.present[data-motion="stagger"] .slide-container.active .pptw-rev {
      opacity: 0;
      transform: translateY(16px);
      animation: pptwRevealUp 0.56s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      animation-delay: var(--rev-delay, 0ms);
    }
    @keyframes pptwRevealUp {
      from { opacity: 0; transform: translateY(16px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @media (prefers-reduced-motion: reduce) {
      html.present .slide-container.active,
      html.present .slide-container.active .pptw-rev {
        animation: none !important; opacity: 1 !important; transform: none !important;
      }
    }
    html.present [data-pptw-modal],
    html.present [data-pptw-detail],
    html.present [data-pptw-tab],
    html.present [data-pptw-focus] {
      cursor: pointer !important;
      transition: transform 0.18s ease, box-shadow 0.18s ease, opacity 0.22s ease, filter 0.22s ease;
    }
    html.present [data-pptw-modal]:hover,
    html.present [data-pptw-detail]:hover {
      transform: translateY(-2px);
      box-shadow: 0 12px 30px rgba(37, 99, 235, 0.18) !important;
    }
    html.present .pptw-focus-dim { opacity: 0.32 !important; filter: saturate(0.5); }
    html.present .pptw-focus-active { transform: translateY(-3px) scale(1.015); box-shadow: 0 16px 36px rgba(37, 99, 235, 0.22) !important; }
    html.present .pptw-tab-hidden { display: none !important; }
    html.present [data-pptw-tab].pptw-tab-active {
      background: #2563eb !important; color: #ffffff !important; border-color: #2563eb !important;
    }
    #pptw-present-modal {
      position: fixed; inset: 0; z-index: 12000; display: none; align-items: center; justify-content: center;
      background: rgba(2, 6, 23, 0.62); backdrop-filter: blur(8px); padding: 24px;
    }
    #pptw-present-modal.open { display: flex; }
    #pptw-present-card {
      width: min(560px, 100%); max-height: 78vh; display: flex; flex-direction: column;
      border-radius: 16px; background: #ffffff; color: #0f172a;
      box-shadow: 0 28px 72px rgba(0, 0, 0, 0.45); overflow: hidden;
    }
    #pptw-present-card .pm-hd {
      display: flex; align-items: center; justify-content: space-between; padding: 15px 20px;
      border-bottom: 1px solid #e2e8f0;
    }
    #pptw-present-card .pm-hd h3 { margin: 0; font-size: 16px; font-weight: 750; color: #0f172a; }
    #pptw-present-card .pm-close {
      width: 28px; height: 28px; border: 0; border-radius: 999px; background: #f1f5f9;
      color: #475569; cursor: pointer; font-size: 14px;
    }
    #pptw-present-card .pm-bd {
      padding: 18px 20px 22px; font-size: 14px; line-height: 1.7; color: #334155;
      overflow-y: auto; white-space: pre-wrap; user-select: text;
    }
    .slide-container {
      width: 1280px;
      height: 720px;
      position: relative;
      overflow: hidden;
    }
    html.pptw-ready .slide-container:not(.active) {
      display: none !important;
    }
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
      transition: none;
    }
    #pptw-select-box.editing-text {
      border-style: dashed;
      border-color: #059669;
      background: rgba(5, 150, 105, 0.03);
      box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.14);
    }
    #pptw-select-box.editing-text .pptw-drag-grip { background: #059669; }
    #pptw-select-box.editing-text .pptw-handle { display: none; }
    .pptw-handle {
      position: absolute;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #ffffff;
      border: 2px solid #2563eb;
      pointer-events: auto;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.2);
    }
    .pptw-handle.nw { top: -5px; left: -5px; cursor: nwse-resize; }
    .pptw-handle.ne { top: -5px; right: -5px; cursor: nesw-resize; }
    .pptw-handle.sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
    .pptw-handle.se { bottom: -5px; right: -5px; cursor: nwse-resize; }
    .pptw-drag-grip {
      position: absolute;
      top: -22px;
      left: 50%;
      transform: translateX(-50%);
      height: 18px;
      padding: 0 8px;
      border-radius: 999px;
      background: #2563eb;
      color: #ffffff;
      font-size: 10px;
      font-weight: 600;
      line-height: 18px;
      white-space: nowrap;
      cursor: grab;
      pointer-events: auto;
      user-select: none;
      box-shadow: 0 2px 8px rgba(37, 99, 235, 0.35);
    }
    .pptw-drag-grip:active { cursor: grabbing; }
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
    [contenteditable="true"]:focus { outline: none !important; }
    ${safeCss}
  </style>
</head>
<body tabindex="-1">
  <div id="slideshow-holder">
    <div id="slideshow-wrapper"></div>
  </div>
  <div id="pptw-hover-box"></div>
  <div id="pptw-select-box">
    <span class="pptw-drag-grip" data-pptw-drag="1" title="按住拖动移动位置">⋮⋮ 拖动</span>
    <span class="pptw-handle nw" data-pptw-resize="nw" title="缩放"></span>
    <span class="pptw-handle ne" data-pptw-resize="ne" title="缩放"></span>
    <span class="pptw-handle sw" data-pptw-resize="sw" title="缩放"></span>
    <span class="pptw-handle se" data-pptw-resize="se" title="缩放"></span>
  </div>
  <div id="pptw-hover-tag"></div>
  <div id="pptw-present-modal">
    <div id="pptw-present-card" role="dialog" aria-modal="true">
      <div class="pm-hd">
        <h3 id="pptw-pm-title">详细说明</h3>
        <button type="button" class="pm-close" id="pptw-pm-close" aria-label="关闭">✕</button>
      </div>
      <div class="pm-bd" id="pptw-pm-body"></div>
    </div>
  </div>
</body>
</html>`;
}

export function buildInteractiveIframeDoc(
  slidesHtml: string,
  headCss = '',
  opts: { activeIndex?: number; darkBackdrop?: boolean } = {},
): string {
  const initIdx = Math.max(0, opts.activeIndex ?? 0);
  const darkClass = opts.darkBackdrop ? 'dark' : '';
  const slidesList = splitClientSlides(slidesHtml);
  const safeSlidesJson = safeJsonForScript(slidesList);
  const safeCss = sanitizeHeadCss(headCss);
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
      flex-shrink: 0;
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 12px 36px rgba(15, 23, 42, 0.10), 0 1px 4px rgba(15, 23, 42, 0.06);
      background: #ffffff;
    }
    html.dark #slideshow-wrapper {
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    html.present, html.present body {
      background: #0b0f17;
      user-select: none;
    }
    html.present #slideshow-holder {
      padding: 0 !important;
    }
    html.present #slideshow-wrapper {
      border-radius: 0 !important;
      box-shadow: none !important;
      cursor: pointer;
    }
    html.present #pptw-hover-box,
    html.present #pptw-select-box,
    html.present #pptw-hover-tag {
      display: none !important;
    }
    /* 演示模式零 Token 宿主级入场动效（淡入 / 错峰浮现 / 横向推入 / 景深聚焦） */
    html.present[data-motion="fade"] .slide-container.active {
      animation: pptwSlideFade 0.42s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html.present[data-motion="slide"] .slide-container.active {
      animation: pptwSlidePush 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html.present[data-motion="zoom"] .slide-container.active {
      animation: pptwSlideZoom 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    @keyframes pptwSlideFade {
      from { opacity: 0; transform: scale(0.988); }
      to { opacity: 1; transform: scale(1); }
    }
    @keyframes pptwSlidePush {
      from { opacity: 0; transform: translateX(48px); }
      to { opacity: 1; transform: translateX(0); }
    }
    @keyframes pptwSlideZoom {
      from { opacity: 0; transform: scale(0.94); }
      to { opacity: 1; transform: scale(1); }
    }
    html.present[data-motion="stagger"] .slide-container.active .pptw-rev {
      opacity: 0;
      transform: translateY(16px);
      animation: pptwRevealUp 0.56s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      animation-delay: var(--rev-delay, 0ms);
    }
    @keyframes pptwRevealUp {
      from { opacity: 0; transform: translateY(16px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @media (prefers-reduced-motion: reduce) {
      html.present .slide-container.active,
      html.present .slide-container.active .pptw-rev {
        animation: none !important; opacity: 1 !important; transform: none !important;
      }
    }
    /* 演示模式声明式 Web 微交互（点击弹窗 / Tab 切换 / 节点聚焦；编辑态不拦截） */
    html.present [data-pptw-modal],
    html.present [data-pptw-detail],
    html.present [data-pptw-tab],
    html.present [data-pptw-focus] {
      cursor: pointer !important;
      transition: transform 0.18s ease, box-shadow 0.18s ease, opacity 0.22s ease, filter 0.22s ease;
    }
    html.present [data-pptw-modal]:hover,
    html.present [data-pptw-detail]:hover {
      transform: translateY(-2px);
      box-shadow: 0 12px 30px rgba(37, 99, 235, 0.18) !important;
    }
    html.present .pptw-focus-dim { opacity: 0.32 !important; filter: saturate(0.5); }
    html.present .pptw-focus-active { transform: translateY(-3px) scale(1.015); box-shadow: 0 16px 36px rgba(37, 99, 235, 0.22) !important; }
    html.present .pptw-tab-hidden { display: none !important; }
    html.present [data-pptw-tab].pptw-tab-active {
      background: #2563eb !important; color: #ffffff !important; border-color: #2563eb !important;
    }
    #pptw-present-modal {
      position: fixed; inset: 0; z-index: 12000; display: none; align-items: center; justify-content: center;
      background: rgba(2, 6, 23, 0.62); backdrop-filter: blur(8px); padding: 24px;
    }
    #pptw-present-modal.open { display: flex; }
    #pptw-present-card {
      width: min(560px, 100%); max-height: 78vh; display: flex; flex-direction: column;
      border-radius: 16px; background: #ffffff; color: #0f172a;
      box-shadow: 0 28px 72px rgba(0, 0, 0, 0.45); overflow: hidden;
    }
    #pptw-present-card .pm-hd {
      display: flex; align-items: center; justify-content: space-between; padding: 15px 20px;
      border-bottom: 1px solid #e2e8f0;
    }
    #pptw-present-card .pm-hd h3 { margin: 0; font-size: 16px; font-weight: 750; color: #0f172a; }
    #pptw-present-card .pm-close {
      width: 28px; height: 28px; border: 0; border-radius: 999px; background: #f1f5f9;
      color: #475569; cursor: pointer; font-size: 14px;
    }
    #pptw-present-card .pm-bd {
      padding: 18px 20px 22px; font-size: 14px; line-height: 1.7; color: #334155;
      overflow-y: auto; white-space: pre-wrap; user-select: text;
    }
    .slide-container {
      width: 1280px;
      height: 720px;
      position: relative;
      overflow: hidden;
    }
    html.pptw-ready .slide-container:not(.active) {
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
      transition: none;
    }
    #pptw-select-box.editing-text {
      border-style: dashed;
      border-color: #059669;
      background: rgba(5, 150, 105, 0.03);
      box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.14);
    }
    #pptw-select-box.editing-text .pptw-drag-grip {
      background: #059669;
    }
    #pptw-select-box.editing-text .pptw-handle {
      display: none;
    }
    .pptw-handle {
      position: absolute;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #ffffff;
      border: 2px solid #2563eb;
      pointer-events: auto;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.2);
    }
    .pptw-handle.nw { top: -5px; left: -5px; cursor: nwse-resize; }
    .pptw-handle.ne { top: -5px; right: -5px; cursor: nesw-resize; }
    .pptw-handle.sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
    .pptw-handle.se { bottom: -5px; right: -5px; cursor: nwse-resize; }
    .pptw-drag-grip {
      position: absolute;
      top: -22px;
      left: 50%;
      transform: translateX(-50%);
      height: 18px;
      padding: 0 8px;
      border-radius: 999px;
      background: #2563eb;
      color: #ffffff;
      font-size: 10px;
      font-weight: 600;
      line-height: 18px;
      white-space: nowrap;
      cursor: grab;
      pointer-events: auto;
      user-select: none;
      box-shadow: 0 2px 8px rgba(37, 99, 235, 0.35);
    }
    .pptw-drag-grip:active { cursor: grabbing; }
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
    ${safeCss}
  </style>
</head>
<body tabindex="-1">
  <div id="slideshow-holder">
    <div id="slideshow-wrapper"></div>
  </div>
  <div id="pptw-hover-box"></div>
  <div id="pptw-select-box">
    <span class="pptw-drag-grip" data-pptw-drag="1" title="按住拖动移动位置">⋮⋮ 拖动</span>
    <span class="pptw-handle nw" data-pptw-resize="nw" title="缩放"></span>
    <span class="pptw-handle ne" data-pptw-resize="ne" title="缩放"></span>
    <span class="pptw-handle sw" data-pptw-resize="sw" title="缩放"></span>
    <span class="pptw-handle se" data-pptw-resize="se" title="缩放"></span>
  </div>
  <div id="pptw-hover-tag"></div>
  <div id="pptw-present-modal">
    <div id="pptw-present-card" role="dialog" aria-modal="true">
      <div class="pm-hd">
        <h3 id="pptw-pm-title">详细说明</h3>
        <button type="button" class="pm-close" id="pptw-pm-close" aria-label="关闭">✕</button>
      </div>
      <div class="pm-bd" id="pptw-pm-body"></div>
    </div>
  </div>

  <script>
  (function () {
    const wrapper = document.getElementById('slideshow-wrapper');
    const holder = document.getElementById('slideshow-holder');
    const hoverBox = document.getElementById('pptw-hover-box');
    const selectBox = document.getElementById('pptw-select-box');
    const hoverTag = document.getElementById('pptw-hover-tag');
    const presentModal = document.getElementById('pptw-present-modal');
    const pmTitle = document.getElementById('pptw-pm-title');
    const pmBody = document.getElementById('pptw-pm-body');
    const pmClose = document.getElementById('pptw-pm-close');

    // 每页在独立 <template> 中解析挂载，彻底隔离任意单页的未闭合标签/SVG/注释，绝不污染其他页或破坏宿主脚本
    const initialSlides = ${safeSlidesJson};
    initialSlides.forEach((sHtml, idx) => {
      try {
        const tpl = document.createElement('template');
        tpl.innerHTML = String(sHtml || '');
        let node = tpl.content.querySelector('.slide-container');
        if (!node) {
          const wrap = document.createElement('div');
          wrap.className = 'slide-container';
          wrap.id = 'slide' + (idx + 1);
          wrap.style.cssText = 'width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;background:#ffffff;';
          wrap.appendChild(tpl.content.cloneNode(true));
          node = wrap;
        }
        wrapper.appendChild(node);
      } catch {}
    });
    function openPresentModal(t, b) {
      if (!presentModal) return;
      pmTitle.textContent = t || '详细说明';
      pmBody.textContent = b || '';
      presentModal.classList.add('open');
    }
    function closePresentModal() {
      presentModal && presentModal.classList.remove('open');
    }
    pmClose && pmClose.addEventListener('click', closePresentModal);
    presentModal && presentModal.addEventListener('click', (e) => { if (e.target === presentModal) closePresentModal(); });

    let currentSlide = ${initIdx};
    let selectedEl = null;
    let editingEl = null;
    let currentZoom = 1;
    let presentMode = false;
    let presentMotion = 'stagger';
    const dragGrip = selectBox.querySelector('.pptw-drag-grip');

    function isEditableTextEl(el) {
      if (!el || el.closest('svg')) return false;
      if (el.getAttribute('data-pptw-editable') === '1') return true;
      return TEXT_TAGS.has(el.tagName.toUpperCase());
    }

    function enterTextEdit(el) {
      if (!el || !isEditableTextEl(el)) return;
      if (editingEl && editingEl !== el) exitTextEdit();
      editingEl = el;
      el.setAttribute('contenteditable', 'true');
      selectBox.classList.add('editing-text');
      if (dragGrip) dragGrip.textContent = '编辑文字 · Esc 退出';
      el.focus();
      // 光标移到末尾
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = window.getSelection();
        sel && sel.removeAllRanges();
        sel && sel.addRange(range);
      } catch {}
    }

    function exitTextEdit(keepFocusOnCanvas) {
      if (!editingEl) return;
      const prev = editingEl;
      editingEl = null;
      prev.removeAttribute('contenteditable');
      selectBox.classList.remove('editing-text');
      if (dragGrip) dragGrip.textContent = '⋮⋮ 拖动';
      try { prev.blur(); } catch {}
      if (keepFocusOnCanvas) {
        try { window.focus(); document.body.focus(); } catch {}
      }
    }
    let manualZoom = null;
    let idSeq = 1;
    let inputTimer = null;
    let dragState = null;
    let resizeState = null;
    let justDragged = false;
    let clipboardHtml = null;

    function getTranslateXY(el) {
      const m = (el.style.transform || '').match(/translate\\(\\s*(-?[\\d.]+)px\\s*,\\s*(-?[\\d.]+)px\\s*\\)/i);
      if (m) return { x: parseFloat(m[1]) || 0, y: parseFloat(m[2]) || 0 };
      return { x: 0, y: 0 };
    }

    function setTranslateXY(el, x, y) {
      const base = (el.style.transform || '').replace(/translate\\([^)]*\\)/gi, '').trim();
      const t = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px)';
      el.style.transform = base ? (t + ' ' + base) : t;
      if (getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      if (!el.style.zIndex) {
        el.style.zIndex = '25';
      }
    }

    function moveElementBy(el, dx, dy) {
      if (!el || el.classList.contains('slide-container')) return;
      const cs = getComputedStyle(el);
      if (cs.position === 'absolute') {
        const curL = parseFloat(el.style.left);
        const curT = parseFloat(el.style.top);
        const baseL = Number.isFinite(curL) ? curL : (parseFloat(cs.left) || 0);
        const baseT = Number.isFinite(curT) ? curT : (parseFloat(cs.top) || 0);
        el.style.left = Math.round(baseL + dx) + 'px';
        el.style.top = Math.round(baseT + dy) + 'px';
      } else {
        const cur = getTranslateXY(el);
        setTranslateXY(el, cur.x + dx, cur.y + dy);
      }
    }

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
          // 双态模型：单击仅选中元素本身（支持直接拖动与快捷键），双击才进入 contentEditable 编辑文字
          const tag = el.tagName.toUpperCase();
          const wasEditable = el.getAttribute('contenteditable') === 'true';
          if (wasEditable || ((tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'P' || tag === 'LI') && !el.closest('svg'))) {
            el.setAttribute('data-pptw-editable', '1');
            if (el !== editingEl) {
              el.removeAttribute('contenteditable');
            }
          }
        });
      });
    }

    function getCleanSlidesHtml() {
      const clone = wrapper.cloneNode(true);
      clone.querySelectorAll('[data-pptw-editable="1"]').forEach((el) => {
        el.setAttribute('contenteditable', 'true');
        el.removeAttribute('data-pptw-editable');
      });
      clone.querySelectorAll('[data-pptw-el]').forEach((el) => el.removeAttribute('data-pptw-el'));
      clone.querySelectorAll('[data-orig-display]').forEach((el) => el.removeAttribute('data-orig-display'));
      return clone.innerHTML.trim();
    }

    function getCleanNodeHtml(el) {
      const clone = el.cloneNode(true);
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
        exitTextEdit(false);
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

    function applyPresentMotion(slide) {
      if (!slide) return;
      slide.querySelectorAll('.pptw-rev').forEach((el) => {
        el.classList.remove('pptw-rev');
        el.style.removeProperty('--rev-delay');
      });
      if (!presentMode || presentMotion !== 'stagger') return;
      const targets = [];
      const walk = (root, depth) => {
        for (const ch of Array.from(root.children)) {
          const st = getComputedStyle(ch);
          if (st.pointerEvents === 'none' || (st.position === 'absolute' && ch.tagName === 'IMG')) continue;
          if (depth === 0 && ch.children.length >= 2 && ch.children.length <= 6 && ch.getBoundingClientRect().height > 460) {
            walk(ch, depth + 1);
          } else {
            targets.push(ch);
          }
          if (targets.length >= 12) return;
        }
      };
      walk(slide, 0);
      targets.forEach((el, i) => {
        el.style.setProperty('--rev-delay', (i * 75) + 'ms');
        el.classList.add('pptw-rev');
      });
    }

    function syncPresentBackdrop(slide) {
      if (!presentMode) {
        document.documentElement.style.background = '';
        document.body.style.background = '';
        holder.style.background = '';
        return;
      }
      if (!slide) return;
      try {
        const cs = getComputedStyle(slide);
        const bgColor = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent'
          ? cs.backgroundColor
          : '#ffffff';
        const bgImg = cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : '';
        document.documentElement.style.backgroundColor = bgColor;
        document.body.style.backgroundColor = bgColor;
        holder.style.backgroundColor = bgColor;
        holder.style.backgroundImage = bgImg;
        holder.style.backgroundSize = bgImg ? 'cover' : '';
      } catch {}
    }

    function updateUi() {
      const slides = getSlides();
      if (!slides.length) return;
      currentSlide = Math.max(0, Math.min(slides.length - 1, currentSlide));
      slides.forEach((s, i) => s.classList.toggle('active', i === currentSlide));
      document.documentElement.classList.add('pptw-ready');
      syncPresentBackdrop(slides[currentSlide]);
      if (presentMode) applyPresentMotion(slides[currentSlide]);
      if (selectedEl && !slides[currentSlide].contains(selectedEl)) {
        notifySelection(null);
      }
      window.parent.postMessage({ type: 'pptw:slide-state', currentSlide, totalSlides: slides.length }, '*');
    }

    function updateScale() {
      const hs = getComputedStyle(holder);
      const padX = (parseFloat(hs.paddingLeft) || 0) + (parseFloat(hs.paddingRight) || 0);
      const padY = (parseFloat(hs.paddingTop) || 0) + (parseFloat(hs.paddingBottom) || 0);
      const availW = Math.max(200, (holder.clientWidth || window.innerWidth || 960) - padX);
      const availH = Math.max(120, (holder.clientHeight || window.innerHeight || 540) - padY);
      const fitScale = presentMode
        ? Math.min(availW / 1280, availH / 720)
        : Math.min(availW / 1280, availH / 720, 1.25);
      currentZoom = presentMode ? fitScale : (manualZoom !== null ? manualZoom : fitScale);
      if (!Number.isFinite(currentZoom) || currentZoom <= 0.05) currentZoom = 0.75;
      // 使用 transform: scale 替代 CSS zoom，避免 Chromium 在小数 zoom + GPU 图层合成时丢失 img 的 -webkit-mask-image
      wrapper.style.zoom = '';
      wrapper.style.transform = 'scale(' + currentZoom + ')';
      wrapper.style.transformOrigin = 'center center';
      if (selectedEl) {
        const rect = updateSelectBox();
        if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
      }
    }

    wrapper.addEventListener('mousemove', (e) => {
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
      hoverTag.style.left = Math.max(6, rect.left) + 'px';
      hoverTag.style.top = Math.max(6, rect.top - 24) + 'px';
      hoverTag.style.display = 'block';
    });

    wrapper.addEventListener('mouseleave', () => {
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
    });

    // 自由拖拽移动（通过顶部拖动手柄，或直接拖拽非编辑中的元素）与四角等比/自由缩放
    document.addEventListener('mousedown', (e) => {
      if (presentMode || e.button !== 0) return;
      const raw = e.target;
      if (!(raw instanceof Element)) return;

      // 1) 四角缩放手柄
      const resizeCorner = raw.getAttribute('data-pptw-resize');
      if (resizeCorner && selectedEl) {
        e.preventDefault();
        e.stopPropagation();
        const r = selectedEl.getBoundingClientRect();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : (currentZoom || 1);
        const startW = Math.max(20, r.width / scale);
        const startH = Math.max(16, r.height / scale);
        const cs = getComputedStyle(selectedEl);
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
          startL: isAbs ? (parseFloat(selectedEl.style.left) || parseFloat(cs.left) || 0) : 0,
          startT: isAbs ? (parseFloat(selectedEl.style.top) || parseFloat(cs.top) || 0) : 0,
          moved: false,
        };
        return;
      }

      // 2) 选中框顶部的「⋮⋮ 拖动」手柄
      if (raw.getAttribute('data-pptw-drag') && selectedEl) {
        e.preventDefault();
        e.stopPropagation();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : (currentZoom || 1);
        const cs = getComputedStyle(selectedEl);
        const isAbs = cs.position === 'absolute';
        const tr = getTranslateXY(selectedEl);
        dragState = {
          el: selectedEl,
          startX: e.clientX,
          startY: e.clientY,
          scale,
          isAbs,
          startL: isAbs ? (parseFloat(selectedEl.style.left) || parseFloat(cs.left) || 0) : tr.x,
          startT: isAbs ? (parseFloat(selectedEl.style.top) || parseFloat(cs.top) || 0) : tr.y,
          moved: false,
          fromGrip: true,
        };
        return;
      }

      // 3) 直接拖拽画布上任意未处于文字输入态的元素（含标题、段落、图片、SVG、卡片）
      const target = resolvePickTarget(raw);
      if (target && target !== editingEl && !editingEl?.contains(raw)) {
        e.preventDefault();
        const wr = wrapper.getBoundingClientRect();
        const scale = wr.width > 0 ? wr.width / 1280 : (currentZoom || 1);
        const cs = getComputedStyle(target);
        const isAbs = cs.position === 'absolute';
        const tr = getTranslateXY(target);
        dragState = {
          el: target,
          startX: e.clientX,
          startY: e.clientY,
          scale,
          isAbs,
          startL: isAbs ? (parseFloat(target.style.left) || parseFloat(cs.left) || 0) : tr.x,
          startT: isAbs ? (parseFloat(target.style.top) || parseFloat(cs.top) || 0) : tr.y,
          moved: false,
          fromGrip: false,
        };
      }
    }, true);

    window.addEventListener('mousemove', (e) => {
      if (dragState) {
        const dxPx = (e.clientX - dragState.startX) / dragState.scale;
        const dyPx = (e.clientY - dragState.startY) / dragState.scale;
        if (!dragState.moved && Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) < 4) return;
        dragState.moved = true;
        if (selectedEl !== dragState.el) selectedEl = dragState.el;
        if (dragState.isAbs) {
          dragState.el.style.left = Math.round(dragState.startL + dxPx) + 'px';
          dragState.el.style.top = Math.round(dragState.startT + dyPx) + 'px';
        } else {
          setTranslateXY(dragState.el, dragState.startL + dxPx, dragState.startT + dyPx);
        }
        const rect = updateSelectBox();
        if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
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
        resizeState.el.style.width = nw + 'px';
        resizeState.el.style.height = nh + 'px';
        if (resizeState.isAbs) {
          if (c.includes('w')) resizeState.el.style.left = Math.round(resizeState.startL + (resizeState.startW - nw)) + 'px';
          if (c.includes('n')) resizeState.el.style.top = Math.round(resizeState.startT + (resizeState.startH - nh)) + 'px';
        }
        const rect = updateSelectBox();
        if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
      }
    });

    window.addEventListener('mouseup', () => {
      if (dragState) {
        const finished = dragState;
        dragState = null;
        if (finished.moved) {
          justDragged = true;
          setTimeout(() => { justDragged = false; }, 60);
          notifySelection(finished.el);
          emitHtmlChanged('style');
        }
      }
      if (resizeState) {
        const finished = resizeState;
        resizeState = null;
        if (finished.moved) {
          justDragged = true;
          setTimeout(() => { justDragged = false; }, 60);
          notifySelection(finished.el);
          emitHtmlChanged('style');
        }
      }
    });

    document.addEventListener('click', (e) => {
      if (justDragged) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const raw = e.target;
      if (raw instanceof Element && (raw.closest('#pptw-select-box'))) return;
      if (editingEl && raw instanceof Node && editingEl.contains(raw)) return;
      exitTextEdit(false);
      const target = resolvePickTarget(raw);
      hoverBox.style.display = 'none';
      hoverTag.style.display = 'none';
      if (presentMode) {
        e.preventDefault();
        e.stopPropagation();
        const tabEl = raw.closest('[data-pptw-tab]');
        if (tabEl) {
          const grp = tabEl.closest('[data-pptw-tab-group]') || getSlides()[currentSlide];
          const key = tabEl.getAttribute('data-pptw-tab');
          grp && grp.querySelectorAll('[data-pptw-tab]').forEach((t) => t.classList.toggle('pptw-tab-active', t.getAttribute('data-pptw-tab') === key));
          grp && grp.querySelectorAll('[data-pptw-panel]').forEach((p) => p.classList.toggle('pptw-tab-hidden', p.getAttribute('data-pptw-panel') !== key));
          return;
        }
        const focusEl = raw.closest('[data-pptw-focus]');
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
        const modalEl = raw.closest('[data-pptw-modal], [data-pptw-detail]');
        if (modalEl) {
          const txt = modalEl.getAttribute('data-pptw-modal') || modalEl.getAttribute('data-pptw-detail') || '';
          const ttl = modalEl.getAttribute('data-pptw-modal-title') || (modalEl.querySelector('h1,h2,h3,h4')?.textContent || '详细说明').trim();
          if (txt) { openPresentModal(ttl, txt); return; }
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
      // 单击选中时主动聚焦画布文档，确保 Delete / Ctrl+C / Ctrl+V / 方向键立即生效
      try { window.focus(); document.body.focus(); } catch {}
    }, true);

    document.addEventListener('contextmenu', (e) => {
      if (!presentMode) return;
      e.preventDefault();
      if (currentSlide > 0) {
        currentSlide--;
        updateUi();
      }
    });

    document.addEventListener('dblclick', (e) => {
      if (presentMode) return;
      const raw = e.target;
      if (!(raw instanceof Element)) return;
      if (raw.closest('#pptw-select-box')) return;
      const target = resolvePickTarget(raw);
      if (target && isEditableTextEl(target)) {
        e.preventDefault();
        e.stopPropagation();
        notifySelection(target);
        enterTextEdit(target);
      }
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
      const isMod = e.ctrlKey || e.metaKey;
      const editing = !!editingEl || (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'));

      if (e.key === 'Escape') {
        if (presentMode) {
          if (presentModal && presentModal.classList.contains('open')) {
            closePresentModal();
            return;
          }
          window.parent.postMessage({ type: 'pptw:exit-present' }, '*');
          return;
        }
        if (editingEl) {
          exitTextEdit(true);
          return;
        }
        if (editing && el.blur) {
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

      // 选中文本元素后按 Enter 快速进入编辑文字态
      if (!editing && !isMod && e.key === 'Enter' && selectedEl && isEditableTextEl(selectedEl)) {
        e.preventDefault();
        enterTextEdit(selectedEl);
        return;
      }

      // 撤销 / 重做（即使焦点在画布内也通知外层工作台）
      if (isMod && !editing && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        window.parent.postMessage({ type: e.shiftKey ? 'pptw:redo' : 'pptw:undo' }, '*');
        return;
      }
      if (isMod && !editing && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        window.parent.postMessage({ type: 'pptw:redo' }, '*');
        return;
      }

      // 选中元素时的富文本快捷键 Ctrl+B / I / U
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

      // 选中元素快捷键：复制 Ctrl+C / 粘贴 Ctrl+V / 快速复刻 Ctrl+D / 删除 Del
      if (isMod && e.key.toLowerCase() === 'c' && selectedEl && !selectedEl.classList.contains('slide-container')) {
        e.preventDefault();
        clipboardHtml = getCleanNodeHtml(selectedEl);
        return;
      }
      if (isMod && e.key.toLowerCase() === 'v' && clipboardHtml) {
        const slides = getSlides();
        const activeSlide = slides[currentSlide];
        if (activeSlide) {
          e.preventDefault();
          const tpl = document.createElement('template');
          tpl.innerHTML = clipboardHtml;
          const pasted = tpl.content.firstElementChild;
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
        const clone = selectedEl.cloneNode(true);
        clone.removeAttribute('data-pptw-el');
        clone.querySelectorAll && clone.querySelectorAll('[data-pptw-el]').forEach((n) => n.removeAttribute('data-pptw-el'));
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

      // 方向键：有选中元素时微调移动（Shift 为 10px 步长），无选中元素时左右翻页
      if (selectedEl && !selectedEl.classList.contains('slide-container')) {
        const step = e.shiftKey ? 10 : 2;
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          moveElementBy(selectedEl, dx, dy);
          const rect = updateSelectBox();
          if (rect) window.parent.postMessage({ type: 'pptw:rect', rect }, '*');
          clearTimeout(inputTimer);
          inputTimer = setTimeout(() => emitHtmlChanged('style'), 260);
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

    // 画布内鼠标滚轮上下翻页（带 280ms 节流防连跳，Ctrl/Meta 滚轮与文字编辑态不拦截）
    let lastWheelAt = 0;
    document.addEventListener('wheel', (e) => {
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
    }, { passive: false });

    window.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pptw:set-slide' && typeof msg.index === 'number') {
        currentSlide = msg.index;
        updateUi();
      } else if (msg.type === 'pptw:set-dark') {
        document.documentElement.classList.toggle('dark', !!msg.dark);
      } else if (msg.type === 'pptw:set-present') {
        presentMode = !!msg.active;
        if (typeof msg.motion === 'string') presentMotion = msg.motion;
        document.documentElement.setAttribute('data-motion', presentMotion);
        document.documentElement.classList.toggle('present', presentMode);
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
        requestAnimationFrame(updateScale);
        setTimeout(updateScale, 120);
        try { window.focus(); document.body.focus(); } catch {}
      } else if (msg.type === 'pptw:set-motion' && typeof msg.motion === 'string') {
        presentMotion = msg.motion;
        document.documentElement.setAttribute('data-motion', presentMotion);
        if (presentMode) {
          const slides = getSlides();
          applyPresentMotion(slides[currentSlide]);
        }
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

    try { preserveOrigDisplays(); } catch {}
    try { assignElementIds(); } catch {}
    updateUi();
    updateScale();
    window.parent.postMessage({ type: 'pptw:iframe-ready', totalSlides: getSlides().length }, '*');
    requestAnimationFrame(() => { updateUi(); updateScale(); });
    window.addEventListener('load', () => { updateUi(); updateScale(); });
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
<body tabindex="-1">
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
