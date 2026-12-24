/**
 * 在线只读 Web 演示页生成器（/s/:token）：
 * - 零外部构建依赖、开箱即用：拿到链接即可在电脑、会议室大屏、平板或手机直接全屏演示；
 * - 支持 16:9 满屏等比缩放、单击/滚轮/键盘/触屏滑动翻页、顶部极细进度条、演讲者备注提词面板；
 * - 内置零 Token 宿主级入场动效引擎（关闭 / 轻盈淡入 / 错峰浮现），自动尊重 prefers-reduced-motion；
 * - 预留并内置声明式 Web 微交互（data-pptw-modal / data-pptw-tab / data-pptw-focus），导出 PPTX 时互不干扰。
 */
import type { HtmlDeckState, PresentMotion } from '../db';

const FA_CDN_LINK =
  '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" crossorigin="anonymous" referrerpolicy="no-referrer" />';

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** veil：首页去掉内容后的背景文档，见 shareVeil.ts */
export function renderSharePasscodePage(title: string, token: string, veil: string, nonce: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(title)} · 访问验证</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; overflow: hidden;
      font-family: "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif;
      background: #dfe4ea; color: #17181a; padding: 20px;
    }
    #veil {
      position: fixed; left: 50%; top: 50%; width: 1280px; height: 720px; border: 0; pointer-events: none;
      transform: translate(-50%, -50%) scale(var(--cover, 1.6)); filter: blur(16px) saturate(1.15);
    }
    .gate {
      position: relative; width: min(400px, 100%); padding: 32px 30px 30px; border-radius: 20px;
      background: rgba(255, 255, 255, 0.76); border: 1px solid rgba(255, 255, 255, 0.7);
      box-shadow: 0 24px 70px rgba(16, 24, 40, 0.24); -webkit-backdrop-filter: blur(28px); backdrop-filter: blur(28px);
    }
    h1 { margin: 0 0 8px; font-size: 21px; font-weight: 700; line-height: 1.4; text-wrap: balance; overflow-wrap: anywhere; }
    p { margin: 0 0 22px; font-size: 13.5px; color: #4b5260; line-height: 1.6; }
    input {
      width: 100%; height: 44px; padding: 0 14px; border-radius: 10px; margin-bottom: 12px;
      border: 1px solid rgba(23, 24, 26, 0.2); background: rgba(255, 255, 255, 0.85); color: #17181a; font-size: 15px; outline: none;
    }
    input::placeholder { color: #6b7280; }
    input:focus { border-color: #17181a; box-shadow: 0 0 0 3px rgba(23, 24, 26, 0.12); }
    button {
      width: 100%; height: 44px; border: 0; border-radius: 10px;
      background: #17181a; color: #fff; font-size: 14.5px; font-weight: 600; cursor: pointer;
    }
    button:hover { background: #2c2e33; }
    button:focus-visible { outline: 3px solid rgba(23, 24, 26, 0.3); outline-offset: 2px; }
    button:disabled { opacity: 0.6; cursor: default; }
    .err { margin: -2px 0 12px; font-size: 13px; color: #b42318; }
  </style>
</head>
<body>
  <iframe id="veil" sandbox="" tabindex="-1" aria-hidden="true" title="" srcdoc="${escHtml(veil)}"></iframe>
  <form class="gate" id="gate-form">
    <h1>${escHtml(title)}</h1>
    <p>这份演示需要口令才能观看。</p>
    <input type="password" id="gate-pass" name="passcode" placeholder="输入访问口令" aria-label="访问口令" autofocus required />
    <div class="err" id="gate-err" role="alert" style="display:none"></div>
    <button type="submit" id="gate-btn">进入演示</button>
  </form>
  <script nonce="${nonce}">
    // 铺满窗口并多放大一点，避免模糊后边缘发虚
    const fit = () => document.documentElement.style.setProperty('--cover', Math.max(innerWidth / 1280, innerHeight / 720) * 1.08);
    fit();
    addEventListener('resize', fit);
    document.getElementById('gate-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      const err = document.getElementById('gate-err');
      const btn = document.getElementById('gate-btn');
      const passcode = document.getElementById('gate-pass').value;
      err.style.display = 'none';
      btn.disabled = true;
      try {
        const res = await fetch('/s/${encodeURIComponent(token)}/unlock', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ passcode }),
        });
        if (res.ok) { location.reload(); return; }
        const data = await res.json().catch(() => ({}));
        err.textContent = data.error || '访问口令不正确，请重试';
        err.style.display = 'block';
      } catch {
        err.textContent = '网络异常，请稍后重试';
        err.style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

/** 稿件里引用的本地素材地址；前面是域名的外链不算 */
const LOCAL_ASSET = /(?<![\w.:/-])\/assets\/([A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+)/g;

/** 分享页只放行稿件实际用到的素材 */
export function shareUsesAsset(deck: HtmlDeckState, rel: string): boolean {
  return [deck.html ?? '', deck.headCss ?? ''].some((s) => [...s.matchAll(LOCAL_ASSET)].some((m) => m[1] === rel));
}

export function renderSharePresentationPage(opts: {
  /** 图片地址前缀：/assets/ 要登录才能看，外部观众改从分享链接下取图 */
  assetBase: string;
  /** 页面自带脚本的一次性标记，见 sendSharePage */
  nonce: string;
  title: string;
  htmlDeck: HtmlDeckState;
  defaultMotion?: PresentMotion;
}): string {
  const viaShare = (s: string) => s.replace(LOCAL_ASSET, `${opts.assetBase}$1`);
  const safeHtml = viaShare(opts.htmlDeck.html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\scontenteditable=["'][^"']*["']/gi, '');
  const headCss = viaShare(opts.htmlDeck.headCss || '').replace(/<\/style>/gi, '');
  // 没开启时讲稿不写进页面，查看源码也看不到
  const notes = opts.htmlDeck.shareNotes ? opts.htmlDeck.notes ?? [] : [];
  const hasNotes = notes.some((n) => n?.trim());
  const notesJson = JSON.stringify(notes).replace(/</g, '\\u003c');
  const initMotion: PresentMotion = opts.defaultMotion ?? opts.htmlDeck.presentMotion ?? 'stagger';

  return `<!DOCTYPE html>
<html lang="zh-CN" data-motion="${initMotion}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>${escHtml(opts.title)} · 在线演示</title>
  ${FA_CDN_LINK}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
      background: #0b0f17; color: #f8fafc; user-select: none;
      font-family: "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    #progress-bar {
      position: fixed; top: 0; left: 0; height: 3px; width: 0%; z-index: 900;
      background: linear-gradient(90deg, #2563eb 0%, #0ea5e9 55%, #10b981 100%);
      transition: width 0.35s cubic-bezier(0.16, 1, 0.3, 1);
      pointer-events: none;
    }
    #stage-holder {
      width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
      overflow: hidden; position: relative; transition: background 0.35s ease;
    }
    #slideshow-wrapper {
      position: relative; width: 1280px; height: 720px; flex-shrink: 0;
      overflow: hidden; background: #ffffff; cursor: pointer;
    }
    .slide-container {
      width: 1280px; height: 720px; position: relative; overflow: hidden;
    }
    .slide-container:not(.active) { display: none !important; }

    /* 零 Token 宿主级演示入场动效（淡入 / 错峰浮现 / 横向推入 / 景深聚焦） */
    html[data-motion="fade"] .slide-container.active {
      animation: pptwSlideFade 0.42s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html[data-motion="slide"] .slide-container.active {
      animation: pptwSlidePush 0.45s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    html[data-motion="zoom"] .slide-container.active {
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
    html[data-motion="stagger"] .slide-container.active .pptw-rev {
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
      .slide-container.active, .slide-container.active .pptw-rev {
        animation: none !important; opacity: 1 !important; transform: none !important;
      }
    }

    /* 声明式 Web 微交互样式 */
    [data-pptw-modal], [data-pptw-detail], [data-pptw-tab], [data-pptw-focus] {
      cursor: pointer !important;
      transition: transform 0.18s ease, box-shadow 0.18s ease, opacity 0.22s ease, filter 0.22s ease;
    }
    [data-pptw-modal]:hover, [data-pptw-detail]:hover {
      transform: translateY(-2px);
      box-shadow: 0 12px 30px rgba(37, 99, 235, 0.18) !important;
    }
    .pptw-focus-dim { opacity: 0.32 !important; filter: saturate(0.5); }
    .pptw-focus-active { transform: translateY(-3px) scale(1.015); box-shadow: 0 16px 36px rgba(37, 99, 235, 0.22) !important; }
    .pptw-tab-hidden { display: none !important; }
    [data-pptw-tab].pptw-tab-active {
      background: #2563eb !important; color: #ffffff !important; border-color: #2563eb !important;
    }

    /* 底部自动隐藏悬浮 HUD（静止时完全隐身不遮挡画面，移动鼠标优雅浮现） */
    #hud {
      position: fixed; bottom: 16px; left: 50%; transform: translate(-50%, 10px); z-index: 950;
      display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px;
      background: rgba(15, 23, 42, 0.78); border: 1px solid rgba(148, 163, 184, 0.22);
      backdrop-filter: blur(14px); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
      opacity: 0; pointer-events: none;
      transition: opacity 0.24s ease, transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
    }
    #hud:hover, #hud.awake { opacity: 1; pointer-events: auto; transform: translate(-50%, 0); }
    .hud-btn {
      height: 30px; padding: 0 10px; border: 0; border-radius: 999px; background: transparent;
      color: #e2e8f0; font-size: 12px; font-weight: 550; cursor: pointer;
      display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
      transition: background 0.15s, color 0.15s;
    }
    .hud-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.12); color: #ffffff; }
    .hud-btn.active { background: rgba(56, 189, 248, 0.2); color: #38bdf8; }
    .hud-btn:disabled { opacity: 0.3; cursor: default; }
    .hud-counter { font-size: 12px; font-variant-numeric: tabular-nums; color: #cbd5e1; padding: 0 6px; }
    .hud-sep { width: 1px; height: 16px; background: rgba(148, 163, 184, 0.24); margin: 0 2px; }

    /* 讲稿抽屉 */
    #notes-drawer {
      position: fixed; right: 20px; bottom: 68px; width: min(380px, calc(100vw - 40px)); max-height: 40vh;
      z-index: 960; display: none; flex-direction: column; border-radius: 14px;
      background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(148, 163, 184, 0.24);
      backdrop-filter: blur(16px); box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45); overflow: hidden;
    }
    #notes-drawer.open { display: flex; }
    .notes-hd {
      display: flex; align-items: center; justify-content: space-between; padding: 10px 14px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.18); font-size: 12px; font-weight: 650; color: #38bdf8;
    }
    .notes-bd {
      padding: 12px 14px; font-size: 13.5px; line-height: 1.65; color: #e2e8f0;
      overflow-y: auto; white-space: pre-wrap; user-select: text;
    }

    /* Web 交互详情弹窗 */
    #pptw-detail-backdrop {
      position: fixed; inset: 0; z-index: 1100; display: none; align-items: center; justify-content: center;
      background: rgba(2, 6, 23, 0.62); backdrop-filter: blur(8px); padding: 20px;
    }
    #pptw-detail-backdrop.open { display: flex; }
    #pptw-detail-card {
      width: min(560px, 100%); max-height: 78vh; display: flex; flex-direction: column;
      border-radius: 16px; background: #ffffff; color: #0f172a;
      box-shadow: 0 28px 72px rgba(0, 0, 0, 0.45); overflow: hidden;
      animation: pptwSlideFade 0.24s cubic-bezier(0.16, 1, 0.3, 1);
    }
    .detail-hd {
      display: flex; align-items: center; justify-content: space-between; padding: 16px 20px;
      border-bottom: 1px solid #e2e8f0;
    }
    .detail-hd h3 { margin: 0; font-size: 16px; font-weight: 750; color: #0f172a; }
    .detail-close {
      width: 28px; height: 28px; border: 0; border-radius: 999px; background: #f1f5f9;
      color: #475569; cursor: pointer; font-size: 14px;
    }
    .detail-close:hover { background: #e2e8f0; color: #0f172a; }
    .detail-bd {
      padding: 18px 20px 22px; font-size: 14px; line-height: 1.7; color: #334155;
      overflow-y: auto; white-space: pre-wrap; user-select: text;
    }
    ${headCss}
  </style>
</head>
<body>
  <div id="progress-bar"></div>
  <div id="stage-holder">
    <div id="slideshow-wrapper">${safeHtml}</div>
  </div>

  <div id="notes-drawer" role="region" aria-label="讲稿">
    <div class="notes-hd">
      <span id="notes-title">讲稿</span>
      <button type="button" class="hud-btn" id="notes-close" style="height:22px;padding:0 6px;">✕</button>
    </div>
    <div class="notes-bd" id="notes-body"></div>
  </div>

  <nav id="hud" aria-label="演示控制栏">
    <button type="button" class="hud-btn" id="btn-prev" title="上一页 (← / ↑)">
      <i class="fa-solid fa-chevron-left"></i>
    </button>
    <span class="hud-counter" id="slide-counter">1 / 1</span>
    <button type="button" class="hud-btn" id="btn-next" title="下一页 (→ / ↓ / 点击画面)">
      <i class="fa-solid fa-chevron-right"></i>
    </button>
    <span class="hud-sep"></span>
    <button type="button" class="hud-btn" id="btn-motion" title="切换入场动效（关闭 / 淡入 / 错峰浮现）">
      <i class="fa-solid fa-wand-magic-sparkles"></i>
      <span id="motion-label">错峰</span>
    </button>
    <button type="button" class="hud-btn" id="btn-notes" title="显示/隐藏讲稿 (N)"${hasNotes ? '' : ' style="display:none"'}>
      <i class="fa-regular fa-note-sticky"></i>
      <span>讲稿</span>
    </button>
    <button type="button" class="hud-btn" id="btn-fs" title="全屏放映 (F)">
      <i class="fa-solid fa-expand"></i>
    </button>
  </nav>

  <div id="pptw-detail-backdrop">
    <div id="pptw-detail-card" role="dialog" aria-modal="true">
      <div class="detail-hd">
        <h3 id="detail-title">详情</h3>
        <button type="button" class="detail-close" id="detail-close" aria-label="关闭">✕</button>
      </div>
      <div class="detail-bd" id="detail-body"></div>
    </div>
  </div>

  <script nonce="${opts.nonce}">
  (function () {
    const NOTES = ${notesJson};
    const wrapper = document.getElementById('slideshow-wrapper');
    const holder = document.getElementById('stage-holder');
    const slides = Array.from(wrapper.querySelectorAll('.slide-container'));
    const counter = document.getElementById('slide-counter');
    const progressBar = document.getElementById('progress-bar');
    const btnPrev = document.getElementById('btn-prev');
    const btnNext = document.getElementById('btn-next');
    const btnMotion = document.getElementById('btn-motion');
    const motionLabel = document.getElementById('motion-label');
    const btnNotes = document.getElementById('btn-notes');
    const btnFs = document.getElementById('btn-fs');
    const notesDrawer = document.getElementById('notes-drawer');
    const notesTitle = document.getElementById('notes-title');
    const notesBody = document.getElementById('notes-body');
    const notesClose = document.getElementById('notes-close');
    const hud = document.getElementById('hud');
    const detailBackdrop = document.getElementById('pptw-detail-backdrop');
    const detailTitle = document.getElementById('detail-title');
    const detailBody = document.getElementById('detail-body');
    const detailClose = document.getElementById('detail-close');

    const MOTIONS = ['stagger', 'fade', 'slide', 'zoom', 'none'];
    const MOTION_TEXT = { stagger: '错峰', fade: '淡入', slide: '推入', zoom: '聚焦', none: '无动效' };
    let motion = document.documentElement.getAttribute('data-motion') || 'stagger';
    let current = 0;

    function updateMotionUi() {
      document.documentElement.setAttribute('data-motion', motion);
      motionLabel.textContent = MOTION_TEXT[motion] || '错峰';
    }

    function applyStaggerToSlide(slide) {
      if (!slide) return;
      slide.querySelectorAll('.pptw-rev').forEach((el) => {
        el.classList.remove('pptw-rev');
        el.style.removeProperty('--rev-delay');
      });
      if (motion !== 'stagger') return;
      const targets = [];
      const walk = (root, depth) => {
        for (const ch of Array.from(root.children)) {
          const st = getComputedStyle(ch);
          if (st.pointerEvents === 'none' || st.position === 'absolute' && ch.tagName === 'IMG') continue;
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

    function initInteractiveGroups(slide) {
      if (!slide) return;
      slide.querySelectorAll('[data-pptw-tab-group]').forEach((grp) => {
        const tabs = Array.from(grp.querySelectorAll('[data-pptw-tab]'));
        const panels = Array.from(grp.querySelectorAll('[data-pptw-panel]'));
        if (!tabs.length || !panels.length) return;
        const activeKey = tabs.find((t) => t.classList.contains('pptw-tab-active'))?.getAttribute('data-pptw-tab') || tabs[0].getAttribute('data-pptw-tab');
        tabs.forEach((t) => t.classList.toggle('pptw-tab-active', t.getAttribute('data-pptw-tab') === activeKey));
        panels.forEach((p) => p.classList.toggle('pptw-tab-hidden', p.getAttribute('data-pptw-panel') !== activeKey));
      });
    }

    function syncStageBackdrop(slide) {
      if (!slide) return;
      const cs = getComputedStyle(slide);
      const bgImg = cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : '';
      const bgCol = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent'
        ? cs.backgroundColor
        : '#ffffff';
      document.documentElement.style.background = bgCol;
      document.body.style.background = bgCol;
      holder.style.backgroundColor = bgCol;
      holder.style.backgroundImage = bgImg;
    }

    function updateUi() {
      if (!slides.length) return;
      current = Math.max(0, Math.min(slides.length - 1, current));
      slides.forEach((s, i) => s.classList.toggle('active', i === current));
      const activeSlide = slides[current];
      syncStageBackdrop(activeSlide);
      initInteractiveGroups(activeSlide);
      applyStaggerToSlide(activeSlide);
      counter.textContent = (current + 1) + ' / ' + slides.length;
      progressBar.style.width = (((current + 1) / slides.length) * 100) + '%';
      btnPrev.disabled = current <= 0;
      btnNext.disabled = current >= slides.length - 1;
      const note = (NOTES[current] || '').trim();
      notesTitle.textContent = '第 ' + (current + 1) + ' 页讲稿';
      notesBody.textContent = note || '本页暂无讲稿。';
      btnNotes.style.opacity = note ? '' : '0.6';
    }

    function updateScale() {
      const availW = Math.max(200, holder.clientWidth);
      const availH = Math.max(120, holder.clientHeight);
      const scale = Math.min(availW / 1280, availH / 720);
      wrapper.style.transform = 'scale(' + scale + ')';
      wrapper.style.transformOrigin = 'center center';
    }

    function next() { if (current < slides.length - 1) { current++; updateUi(); } }
    function prev() { if (current > 0) { current--; updateUi(); } }

    function openDetail(title, text) {
      detailTitle.textContent = title || '详细说明';
      detailBody.textContent = text || '';
      detailBackdrop.classList.add('open');
    }
    function closeDetail() { detailBackdrop.classList.remove('open'); }
    detailClose.addEventListener('click', closeDetail);
    detailBackdrop.addEventListener('click', (e) => { if (e.target === detailBackdrop) closeDetail(); });

    // 点击画布：优先响应声明式 Web 微交互（弹窗 / Tab / 节点聚焦），否则切换下一页
    wrapper.addEventListener('click', (e) => {
      const raw = e.target;
      if (!(raw instanceof Element)) return;

      const tabEl = raw.closest('[data-pptw-tab]');
      if (tabEl) {
        e.stopPropagation();
        const grp = tabEl.closest('[data-pptw-tab-group]') || slides[current];
        const key = tabEl.getAttribute('data-pptw-tab');
        grp.querySelectorAll('[data-pptw-tab]').forEach((t) => t.classList.toggle('pptw-tab-active', t.getAttribute('data-pptw-tab') === key));
        grp.querySelectorAll('[data-pptw-panel]').forEach((p) => p.classList.toggle('pptw-tab-hidden', p.getAttribute('data-pptw-panel') !== key));
        return;
      }

      const focusEl = raw.closest('[data-pptw-focus]');
      if (focusEl) {
        e.stopPropagation();
        const grp = focusEl.closest('[data-pptw-focus-group]') || slides[current];
        const items = Array.from(grp.querySelectorAll('[data-pptw-focus]'));
        const already = focusEl.classList.contains('pptw-focus-active');
        items.forEach((it) => {
          it.classList.remove('pptw-focus-active', 'pptw-focus-dim');
          if (!already) it.classList.add(it === focusEl ? 'pptw-focus-active' : 'pptw-focus-dim');
        });
        return;
      }

      const modalEl = raw.closest('[data-pptw-modal], [data-pptw-detail]');
      if (modalEl) {
        e.stopPropagation();
        const txt = modalEl.getAttribute('data-pptw-modal') || modalEl.getAttribute('data-pptw-detail') || '';
        const ttl = modalEl.getAttribute('data-pptw-modal-title') || (modalEl.querySelector('h1,h2,h3,h4')?.textContent || '详细说明').trim();
        if (txt) { openDetail(ttl, txt); return; }
      }

      next();
    });

    wrapper.addEventListener('contextmenu', (e) => { e.preventDefault(); prev(); });

    let lastWheel = 0;
    document.addEventListener('wheel', (e) => {
      if (detailBackdrop.classList.contains('open') || e.target.closest('#notes-drawer')) return;
      if (Math.abs(e.deltaY) < 18) return;
      const now = Date.now();
      if (now - lastWheel < 280) { e.preventDefault(); return; }
      e.preventDefault();
      lastWheel = now;
      if (e.deltaY > 0) next(); else prev();
    }, { passive: false });

    // 触屏左右滑动翻页
    let touchX = null;
    document.addEventListener('touchstart', (e) => { touchX = e.touches[0]?.clientX ?? null; }, { passive: true });
    document.addEventListener('touchend', (e) => {
      if (touchX === null) return;
      const dx = (e.changedTouches[0]?.clientX ?? touchX) - touchX;
      touchX = null;
      if (Math.abs(dx) > 48) { if (dx < 0) next(); else prev(); }
    }, { passive: true });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (detailBackdrop.classList.contains('open')) { closeDetail(); return; }
        if (notesDrawer.classList.contains('open')) { notesDrawer.classList.remove('open'); btnNotes.classList.remove('active'); return; }
      }
      if (detailBackdrop.classList.contains('open')) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault(); next();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Backspace') {
        e.preventDefault(); prev();
      } else if (e.key === 'Home') { current = 0; updateUi(); }
      else if (e.key === 'End') { current = slides.length - 1; updateUi(); }
      else if (e.key.toLowerCase() === 'n') { toggleNotes(); }
      else if (e.key.toLowerCase() === 'f') { toggleFs(); }
    });

    btnPrev.addEventListener('click', (e) => { e.stopPropagation(); prev(); });
    btnNext.addEventListener('click', (e) => { e.stopPropagation(); next(); });
    btnMotion.addEventListener('click', (e) => {
      e.stopPropagation();
      motion = MOTIONS[(MOTIONS.indexOf(motion) + 1) % MOTIONS.length];
      updateMotionUi();
      applyStaggerToSlide(slides[current]);
    });
    function toggleNotes() {
      if (!NOTES.some((n) => (n || '').trim())) return;
      const open = notesDrawer.classList.toggle('open');
      btnNotes.classList.toggle('active', open);
    }
    btnNotes.addEventListener('click', (e) => { e.stopPropagation(); toggleNotes(); });
    notesClose.addEventListener('click', () => { notesDrawer.classList.remove('open'); btnNotes.classList.remove('active'); });
    function toggleFs() {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    }
    btnFs.addEventListener('click', (e) => { e.stopPropagation(); toggleFs(); });

    let wakeTimer;
    document.addEventListener('mousemove', () => {
      hud.classList.add('awake');
      clearTimeout(wakeTimer);
      wakeTimer = setTimeout(() => hud.classList.remove('awake'), 1800);
    });

    // 打开即尝试静默进入原生全屏（受浏览器安全策略拦截时自动忽略，可通过点击全屏图标或按 F 进入）
    try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch {}

    updateMotionUi();
    updateUi();
    updateScale();
    window.addEventListener('resize', updateScale);
  })();
  </script>
</body>
</html>`;
}
