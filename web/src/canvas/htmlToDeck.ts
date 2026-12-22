/**
 * 浏览器端 1280×720 HTML 幻灯片 DOM → 标准可编辑 Deck 矢量转换引擎：
 * - 在隐藏 1280×720 iframe 中精确测量每页 DOM 元素的真实渲染盒模型与计算样式；
 * - 背景色/线性渐变 → Slide.background；
 * - 卡片/胶囊/分隔线容器 → ShapeElement（保留圆角、填充、渐变、描边与柔和阴影）；
 * - 独立内联 <svg> 矢量插图 & Font Awesome <i> 图标 → 2x/3x 高清透明 PNG ImageElement；
 * - 所有 HTML 文本块（h1-h6/p/li/span 等）→ 100% 可编辑原生 TextElement（px→pt 精确换算）；
 * - <table> → 原生 TableElement；
 * - 产出标准 Deck JSON，可直接用于「导出可编辑 PPTX」与「一键转入三栏工作台精编」。
 */
import type {
  Deck,
  GradientFill,
  ImageElement,
  ShadowSpec,
  ShapeElement,
  Slide,
  SlideElement,
  TableElement,
  TextElement,
  Theme,
} from '@pptw/core';
import { SLIDE_H, SLIDE_W, newId } from '@pptw/core';
import { FA_CDN_LINK } from './iframeShell';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rgbToHexAndAlpha(colorStr: string): { hex: string; alpha: number } | null {
  if (!colorStr || colorStr === 'transparent' || colorStr === 'none') return null;
  const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
  if (!m) {
    const hm = colorStr.trim().match(/^#([0-9a-f]{6})$/i);
    if (hm) return { hex: hm[1].toUpperCase(), alpha: 1 };
    return null;
  }
  const r = clamp(Math.round(Number(m[1])), 0, 255);
  const g = clamp(Math.round(Number(m[2])), 0, 255);
  const b = clamp(Math.round(Number(m[3])), 0, 255);
  const a = m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1;
  if (a <= 0.015) return null;
  const hex = [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  return { hex, alpha: a };
}

function parseLinearGradient(bgImg: string): GradientFill | null {
  if (!bgImg || !bgImg.includes('linear-gradient(')) return null;
  const start = bgImg.indexOf('linear-gradient(');
  if (start < 0) return null;
  // 提取匹配括号内容
  let depth = 0;
  let inner = '';
  for (let i = start + 'linear-gradient('.length; i < bgImg.length; i++) {
    const ch = bgImg[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) break;
      depth--;
    }
    inner += ch;
  }
  if (!inner) return null;

  // 按顶层逗号分割
  const parts: string[] = [];
  let cur = '';
  depth = 0;
  for (const ch of inner) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length < 2) return null;

  let angle = 135;
  let stopIdx = 0;
  const first = parts[0].toLowerCase();
  if (first.endsWith('deg')) {
    const n = parseFloat(first);
    if (Number.isFinite(n)) angle = ((n % 360) + 360) % 360;
    stopIdx = 1;
  } else if (first.startsWith('to ')) {
    if (first.includes('right') && first.includes('bottom')) angle = 135;
    else if (first.includes('right')) angle = 90;
    else if (first.includes('left')) angle = 270;
    else if (first.includes('top')) angle = 0;
    else angle = 180;
    stopIdx = 1;
  }

  const rawStops = parts.slice(stopIdx);
  const stops: { pos: number; color: string }[] = [];
  rawStops.forEach((s, idx) => {
    const colMatch = s.match(/rgba?\([^)]+\)|#[0-9a-f]{6}/i);
    if (!colMatch) return;
    const parsed = rgbToHexAndAlpha(colMatch[0]);
    if (!parsed) return;
    const pctMatch = s.slice(colMatch.index! + colMatch[0].length).match(/([\d.]+)%/);
    const pos = pctMatch ? clamp(Number(pctMatch[1]) / 100, 0, 1) : rawStops.length > 1 ? idx / (rawStops.length - 1) : 0;
    stops.push({ pos: Math.round(pos * 100) / 100, color: parsed.hex });
  });

  if (stops.length < 2) return null;
  return { type: 'linear', angle, stops };
}

function parseBoxShadow(shadowStr: string): ShadowSpec | undefined {
  if (!shadowStr || shadowStr === 'none') return undefined;
  const colMatch = shadowStr.match(/rgba?\([^)]+\)/i);
  const col = colMatch ? rgbToHexAndAlpha(colMatch[0]) : { hex: '0F172A', alpha: 0.12 };
  const rest = shadowStr.replace(/rgba?\([^)]+\)/gi, '').trim();
  const nums = rest.match(/-?[\d.]+px/g)?.map((n) => parseFloat(n)) ?? [];
  if (nums.length < 2) return undefined;
  const offsetX = clamp(Math.round(nums[0] ?? 0), -20, 20);
  const offsetY = clamp(Math.round(nums[1] ?? 4), -20, 20);
  const blur = clamp(Math.round(nums[2] ?? 12), 0, 40);
  return {
    color: col?.hex ?? '0F172A',
    opacity: clamp(Math.round((col?.alpha ?? 0.12) * 100) / 100, 0.03, 0.5),
    blur,
    offsetX,
    offsetY,
  };
}

/** 将内联 <svg> 2× 高清栅格化为透明 PNG DataURL */
async function rasterizeSvgElement(svgEl: SVGElement, w: number, h: number): Promise<string | null> {
  try {
    const clone = svgEl.cloneNode(true) as SVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const safeW = Math.max(8, Math.round(w));
    const safeH = Math.max(8, Math.round(h));
    clone.setAttribute('width', String(safeW));
    clone.setAttribute('height', String(safeH));
    if (!clone.getAttribute('viewBox')) {
      const vbW = svgEl.getAttribute('width') || String(safeW);
      const vbH = svgEl.getAttribute('height') || String(safeH);
      clone.setAttribute('viewBox', `0 0 ${parseFloat(vbW) || safeW} ${parseFloat(vbH) || safeH}`);
    }
    const serialized = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('svg load failed'));
        im.src = url;
      });
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(2048, safeW * scale);
      canvas.height = Math.min(2048, safeH * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.scale(canvas.width / safeW, canvas.height / safeH);
      ctx.drawImage(img, 0, 0, safeW, safeH);
      return canvas.toDataURL('image/png');
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** 将 Font Awesome <i> 图标按计算字体字形 3× 栅格化为透明 PNG，确保 WPS/PowerPoint 无字体也 1:1 显示 */
function rasterizeIconElement(el: HTMLElement, win: Window, w: number, h: number): string | null {
  try {
    const before = win.getComputedStyle(el, '::before');
    const rawContent = before.content;
    if (!rawContent || rawContent === 'none' || rawContent === 'normal' || rawContent === '""') return null;
    const glyph = rawContent.replace(/^["']|["']$/g, '');
    if (!glyph) return null;
    const cs = win.getComputedStyle(el);
    const fontSize = parseFloat(cs.fontSize) || 16;
    const fontWeight = before.fontWeight || cs.fontWeight || '900';
    const fontFamily = before.fontFamily || cs.fontFamily;
    const color = cs.color || '#0f172a';

    const boxW = Math.max(16, Math.ceil(Math.max(w, fontSize * 1.25)));
    const boxH = Math.max(16, Math.ceil(Math.max(h, fontSize * 1.25)));
    const scale = 3;
    const canvas = document.createElement('canvas');
    canvas.width = boxW * scale;
    canvas.height = boxH * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(scale, scale);
    ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, boxW / 2, boxH / 2 + 0.5);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function normalizeFontFamily(raw: string): string {
  const first = (raw.split(',')[0] || '').replace(/["']/g, '').trim();
  if (!first || /system-ui|-apple-system|sans-serif|pingfang|noto/i.test(first)) return 'Microsoft YaHei';
  return first;
}

function isLeafTextContainer(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'IMG' || tag === 'TABLE' || tag === 'I') return false;
  const text = (el.innerText ?? el.textContent ?? '').trim();
  if (!text) return false;
  if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6' || tag === 'P' || tag === 'LI') {
    return true;
  }
  // 对于 div/span，仅当不包含子块级元素且包含直接非空文本节点时才视为叶子文本
  const hasBlockChild = Array.from(el.children).some((c) => {
    const ct = c.tagName.toUpperCase();
    return ct !== 'STRONG' && ct !== 'B' && ct !== 'EM' && ct !== 'SPAN' && ct !== 'BR' && ct !== 'MARK' && ct !== 'SUB' && ct !== 'SUP';
  });
  if (hasBlockChild) return false;
  const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0);
  return hasDirectText;
}

function inferPrimaryColor(elements: SlideElement[], fallbackBgHex: string): Theme {
  const counts = new Map<string, number>();
  for (const el of elements) {
    if (el.type === 'shape' && el.fill && !el.fill.startsWith('theme:')) {
      const hex = el.fill.toUpperCase();
      if (hex !== 'FFFFFF' && hex !== 'F8FAFC' && hex !== 'F1F5F9' && hex !== '0F172A' && hex !== '000000') {
        counts.set(hex, (counts.get(hex) ?? 0) + 1);
      }
    }
  }
  const primary = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '047857';
  return {
    name: 'AI 直出主题',
    colors: {
      primary,
      secondary: '0EA5E9',
      accent: primary,
      background: fallbackBgHex || 'FFFFFF',
      surface: 'F8FAFC',
      text: '0F172A',
      textMuted: '64748B',
      line: 'E2E8F0',
    },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
  };
}

/** 将 HTML 幻灯片转换为 100% 标准可编辑 Deck JSON（保留精确排版与 2x SVG 透明 PNG 贴图） */
export async function convertHtmlSlidesToDeck(
  slidesHtml: string,
  headCss: string | undefined,
  opts: { projectId: string; title: string; notes?: string[] },
): Promise<Deck> {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.left = '-99999px';
  iframe.style.top = '0';
  iframe.style.width = `${SLIDE_W}px`;
  iframe.style.height = `${SLIDE_H}px`;
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  try {
    const docHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${FA_CDN_LINK}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; background: #ffffff;
      font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .slide-container {
      width: 1280px !important;
      height: 720px !important;
      position: relative;
      overflow: hidden;
    }
    ${headCss || ''}
  </style>
</head>
<body>${slidesHtml}</body>
</html>`;

    await new Promise<void>((resolve) => {
      const done = () => resolve();
      iframe.onload = done;
      iframe.srcdoc = docHtml;
      setTimeout(done, 1800);
    });

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (!win || !doc) throw new Error('无法初始化浏览器测量上下文');

    // 等待字体（含 Font Awesome）就绪，最多等待 1.2s
    try {
      await Promise.race([
        (doc as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready ?? Promise.resolve(),
        new Promise((r) => setTimeout(r, 1200)),
      ]);
    } catch {
      /* ignore */
    }

    const slideNodes = Array.from(doc.querySelectorAll('.slide-container')) as HTMLElement[];
    const targets = slideNodes.length ? slideNodes : [doc.body];

    const slides: Slide[] = [];
    let firstBgHex = 'FFFFFF';

    for (let si = 0; si < targets.length; si++) {
      const slideEl = targets[si];
      const slideRect = slideEl.getBoundingClientRect();
      const slideCs = win.getComputedStyle(slideEl);

      const bgGrad = parseLinearGradient(slideCs.backgroundImage);
      const bgSolid = rgbToHexAndAlpha(slideCs.backgroundColor);
      if (si === 0 && bgSolid?.hex) firstBgHex = bgSolid.hex;

      const elements: SlideElement[] = [];

      // 若背景是渐变，添加一层底层全屏渐变 Shape（保证导出 PPTX 和工作台完全一致）
      if (bgGrad) {
        elements.push({
          id: newId('e'),
          type: 'shape',
          shape: 'rect',
          role: 'decoration',
          name: '背景渐变',
          x: 0,
          y: 0,
          w: SLIDE_W,
          h: SLIDE_H,
          fill: null,
          gradient: bgGrad,
          stroke: null,
        });
      }

      const walk = async (node: HTMLElement): Promise<void> => {
        const tag = node.tagName.toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE') return;
        const cs = win.getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0.02) return;

        const r = node.getBoundingClientRect();
        const x = Math.round((r.left - slideRect.left) * 10) / 10;
        const y = Math.round((r.top - slideRect.top) * 10) / 10;
        const w = Math.round(r.width * 10) / 10;
        const h = Math.round(r.height * 10) / 10;

        if (w < 0.5 && h < 0.5) return;
        if (x > SLIDE_W + 40 || y > SLIDE_H + 40 || x + w < -40 || y + h < -40) return;

        // 1) 内联 <svg> -> 2x 高清透明 PNG
        if (tag === 'SVG') {
          const dataUri = await rasterizeSvgElement(node as unknown as SVGElement, w, h);
          if (dataUri) {
            const imgEl: ImageElement = {
              id: newId('e'),
              type: 'image',
              role: 'image',
              name: 'SVG 矢量插图',
              x: clamp(x, 0, SLIDE_W - 8),
              y: clamp(y, 0, SLIDE_H - 8),
              w: clamp(w, 8, SLIDE_W),
              h: clamp(h, 8, SLIDE_H),
              src: dataUri,
              fit: 'contain',
            };
            elements.push(imgEl);
          }
          return;
        }

        // 2) Font Awesome 图标 -> 3x 透明 PNG
        if (tag === 'I' && /fa-/.test(node.className || '')) {
          const dataUri = rasterizeIconElement(node, win, w, h);
          if (dataUri) {
            const sz = Math.max(14, Math.round(Math.max(w, h)));
            const cx = x + w / 2;
            const cy = y + h / 2;
            const imgEl: ImageElement = {
              id: newId('e'),
              type: 'image',
              role: 'decoration',
              name: '图标',
              x: clamp(Math.round(cx - sz / 2), 0, SLIDE_W - 8),
              y: clamp(Math.round(cy - sz / 2), 0, SLIDE_H - 8),
              w: sz,
              h: sz,
              src: dataUri,
              fit: 'contain',
            };
            elements.push(imgEl);
          }
          return;
        }

        // 3) <img>
        if (tag === 'IMG') {
          const src = node.getAttribute('src') || '';
          if (src && (src.startsWith('/assets/') || src.startsWith('data:image/'))) {
            const rad = parseFloat(cs.borderTopLeftRadius) || 0;
            const clipShape = rad >= Math.min(w, h) * 0.45 ? 'ellipse' : rad >= 4 ? 'roundRect' : 'rect';
            const imgEl: ImageElement = {
              id: newId('e'),
              type: 'image',
              role: 'image',
              name: node.getAttribute('alt') || '图片',
              x: clamp(x, 0, SLIDE_W - 8),
              y: clamp(y, 0, SLIDE_H - 8),
              w: clamp(w, 8, SLIDE_W),
              h: clamp(h, 8, SLIDE_H),
              src,
              fit: cs.objectFit === 'contain' ? 'contain' : 'cover',
              clipShape,
            };
            elements.push(imgEl);
          }
          return;
        }

        // 4) <table>
        if (tag === 'TABLE') {
          const rows = Array.from(node.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((cell) => (cell.textContent || '').replace(/\s+/g, ' ').trim()),
          ).filter((row) => row.length > 0);
          if (rows.length >= 1) {
            const maxCols = Math.max(...rows.map((row) => row.length));
            const normRows = rows.map((row) => Array.from({ length: maxCols }, (_, ci) => row[ci] ?? ''));
            const tblEl: TableElement = {
              id: newId('e'),
              type: 'table',
              role: 'body',
              name: '数据表格',
              x: clamp(x, 0, SLIDE_W - 40),
              y: clamp(y, 0, SLIDE_H - 40),
              w: clamp(w, 120, SLIDE_W),
              h: clamp(h, 60, SLIDE_H),
              rows: normRows,
              style: { fontSize: 11, color: '0F172A' },
              headerFill: 'theme:primary',
              headerColor: 'FFFFFF',
            };
            elements.push(tblEl);
          }
          return;
        }

        // 5) 可见视觉容器（卡片/胶囊/分隔线/渐变条）→ ShapeElement
        if (node !== slideEl) {
          const bg = rgbToHexAndAlpha(cs.backgroundColor);
          const grad = parseLinearGradient(cs.backgroundImage);
          const bwTop = parseFloat(cs.borderTopWidth) || 0;
          const bwBottom = parseFloat(cs.borderBottomWidth) || 0;
          const bwLeft = parseFloat(cs.borderLeftWidth) || 0;
          const bwRight = parseFloat(cs.borderRightWidth) || 0;
          const hasUniformBorder = bwTop > 0 && bwBottom > 0 && bwLeft > 0 && bwRight > 0;
          const borderCol = rgbToHexAndAlpha(cs.borderTopColor || cs.borderBottomColor);
          const shadow = parseBoxShadow(cs.boxShadow);
          const rad = parseFloat(cs.borderTopLeftRadius) || 0;

          if (bg || grad || hasUniformBorder || shadow) {
            const isCircle = Math.abs(w - h) <= 4 && rad >= w * 0.42;
            const isParallelogram = /polygon\(/i.test(cs.clipPath || '');
            const shapeKind: ShapeElement['shape'] = isParallelogram
              ? 'parallelogram'
              : isCircle
                ? 'ellipse'
                : rad >= 2
                  ? 'roundRect'
                  : 'rect';
            const shapeEl: ShapeElement = {
              id: newId('e'),
              type: 'shape',
              shape: shapeKind,
              role: 'decoration',
              name: w <= 8 || h <= 8 ? '分隔线' : '容器卡片',
              x: clamp(x, 0, SLIDE_W - 1),
              y: clamp(y, 0, SLIDE_H - 1),
              w: clamp(w, 1, SLIDE_W),
              h: clamp(h, 1, SLIDE_H),
              fill: grad ? null : bg ? bg.hex : null,
              ...(bg && bg.alpha < 0.99 ? { fillOpacity: Math.round(bg.alpha * 100) / 100 } : {}),
              ...(grad ? { gradient: grad } : {}),
              stroke: hasUniformBorder && borderCol ? { color: borderCol.hex, width: Math.max(0.5, Math.round(bwTop * 10) / 10) } : null,
              ...(shapeKind === 'roundRect' ? { radius: Math.min(Math.round(rad), Math.round(Math.min(w, h) / 2)) } : {}),
              ...(shadow ? { shadow } : {}),
            };
            elements.push(shapeEl);
          } else if (bwBottom > 0 && !bwTop && !bwLeft && !bwRight) {
            // 单底边分隔线
            const bCol = rgbToHexAndAlpha(cs.borderBottomColor);
            if (bCol) {
              elements.push({
                id: newId('e'),
                type: 'shape',
                shape: 'rect',
                role: 'decoration',
                name: '底部分隔线',
                x: clamp(x, 0, SLIDE_W - 1),
                y: clamp(y + h - bwBottom, 0, SLIDE_H - 1),
                w: clamp(w, 2, SLIDE_W),
                h: Math.max(1, Math.round(bwBottom)),
                fill: bCol.hex,
                stroke: null,
              });
            }
          }
        }

        // 6) 叶子文本块 -> 原生可编辑 TextElement
        if (node !== slideEl && isLeafTextContainer(node)) {
          const text = (node.innerText ?? node.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
          if (text) {
            const pxSize = parseFloat(cs.fontSize) || 14;
            const ptSize = Math.max(8, Math.round(pxSize * 0.75 * 10) / 10);
            const lhRaw = parseFloat(cs.lineHeight);
            const lineHeight = Number.isFinite(lhRaw) && pxSize > 0 ? clamp(Math.round((lhRaw / pxSize) * 100) / 100, 1.0, 2.2) : 1.3;
            const weight = parseInt(cs.fontWeight, 10);
            const bold = cs.fontWeight === 'bold' || (Number.isFinite(weight) && weight >= 600);
            const italic = cs.fontStyle === 'italic';
            const col = rgbToHexAndAlpha(cs.color)?.hex ?? '0F172A';
            const align = cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' || cs.textAlign === 'end' ? 'right' : 'left';
            const role: SlideElement['role'] =
              tag === 'H1' ? 'title' : tag === 'H2' || tag === 'H3' ? 'subtitle' : ptSize <= 10.5 ? 'caption' : 'body';

            // 略微放宽 4px 宽容度避免不同系统字形宽度差异引发意外折行
            const textEl: TextElement = {
              id: newId('e'),
              type: 'text',
              role,
              name: role === 'title' ? '主标题' : '文本框',
              x: clamp(x, 0, SLIDE_W - 12),
              y: clamp(y, 0, SLIDE_H - 12),
              w: clamp(w + 8, 24, SLIDE_W - Math.max(0, x)),
              h: clamp(h + 4, 16, SLIDE_H - Math.max(0, y)),
              text,
              style: {
                fontFamily: normalizeFontFamily(cs.fontFamily),
                fontSize: ptSize,
                color: col,
                bold,
                italic,
                align,
                valign: 'top',
                lineHeight,
              },
            };
            elements.push(textEl);
          }
          return;
        }

        for (const child of Array.from(node.children)) {
          await walk(child as HTMLElement);
        }
      };

      await walk(slideEl);

      slides.push({
        id: newId('s'),
        layout: si === 0 ? 'cover' : 'cards',
        showMaster: false,
        background: { color: bgSolid?.hex ?? 'FFFFFF' },
        elements,
        ...(opts.notes?.[si]?.trim() ? { notes: opts.notes[si].trim() } : {}),
      });
    }

    const theme = inferPrimaryColor(slides[0]?.elements ?? [], firstBgHex);
    return {
      id: opts.projectId,
      title: opts.title || 'AI 直出幻灯片',
      theme,
      templateId: 'html-canvas',
      slides,
      meta: {
        designMode: 'html-canvas',
        convertedAt: new Date().toISOString(),
      },
    };
  } finally {
    iframe.remove();
  }
}
