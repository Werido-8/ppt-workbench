/**
 * 浏览器端 1280×720 HTML 幻灯片 DOM → 标准可编辑 Deck 矢量转换引擎：
 * - 在隐藏 1280×720 iframe 中精确测量每页 DOM 元素的真实渲染盒模型与计算样式；
 * - 背景色/线性渐变 → Slide.background / 底层渐变 Shape（完整保留渐变停靠点透明度）；
 * - 卡片/胶囊/分隔线容器 → ShapeElement（保留圆角、填充、渐变、描边透明度与柔和阴影，自动跳过 background-clip:text 假框与被父级 overflow:hidden 裁切的装饰环）；
 * - 带有 CSS mask-image / opacity / transform 或超出版心的 <img> → 在离屏 Canvas 1:1 烘焙遮罩/透明/裁剪后的高清透明 PNG，彻底避免 WPS 中露出被遮罩的底图文字；
 * - 独立内联 <svg> 矢量插图 & Font Awesome <i> 图标（使用 iframe 自身 document 创建 Canvas 确保 FA 字体就绪）→ 2x/3x 高清透明 PNG ImageElement；
 * - 所有 HTML 文本块（h1-h6/p/li/span 等）→ 100% 可编辑原生 TextElement（扣除内边距、支持渐变文字取色与半透明混色、单行防折行安全余量与居中对齐）；
 * - <table> → 原生 TableElement；
 * - 贴边出血的色块与 SVG 保留真实坐标和尺寸（允许为负或超出画布），由 PPTX 放映时按页面边界裁切，不能夹到画布内，否则会移位或变形；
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

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '');
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return [r, g, b].map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 将半透明颜色与白色底混合为等效不透明 HEX（用于 PPTX 文本等不支持单独透明度的属性） */
function blendOverWhite(hex: string, alpha: number): string {
  if (alpha >= 0.99) return hex;
  const [r, g, b] = parseHexToRgb(hex);
  const a = clamp(alpha, 0, 1);
  return rgbToHex(r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a));
}

function rgbToHexAndAlpha(colorStr: string): { hex: string; alpha: number } | null {
  if (!colorStr || colorStr === 'transparent' || colorStr === 'none') return null;
  const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
  if (!m) {
    const hm = colorStr.trim().match(/^#([0-9a-f]{6})$/i);
    if (hm) return { hex: hm[1].toUpperCase(), alpha: 1 };
    const hm3 = colorStr.trim().match(/^#([0-9a-f]{3})$/i);
    if (hm3) {
      const s = hm3[1];
      return { hex: `${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toUpperCase(), alpha: 1 };
    }
    return null;
  }
  const r = clamp(Math.round(Number(m[1])), 0, 255);
  const g = clamp(Math.round(Number(m[2])), 0, 255);
  const b = clamp(Math.round(Number(m[3])), 0, 255);
  const a = m[4] !== undefined ? clamp(Number(m[4]), 0, 1) : 1;
  if (a <= 0.015) return null;
  return { hex: rgbToHex(r, g, b), alpha: a };
}

function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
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
  return parts;
}

function extractParenInner(src: string, fnName: string): string | null {
  const token = `${fnName}(`;
  const start = src.indexOf(token);
  if (start < 0) return null;
  let depth = 0;
  let inner = '';
  for (let i = start + token.length; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) break;
      depth--;
    }
    inner += ch;
  }
  return inner || null;
}

function parseLinearGradient(bgImg: string): (GradientFill & { maxAlpha: number }) | null {
  if (!bgImg || !bgImg.includes('linear-gradient(')) return null;
  const inner = extractParenInner(bgImg, 'linear-gradient');
  if (!inner) return null;

  const parts = splitTopLevelCommas(inner);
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
  const stops: { pos: number; color: string; opacity?: number }[] = [];
  let maxAlpha = 0;
  rawStops.forEach((s, idx) => {
    const colMatch = s.match(/rgba?\([^)]+\)|#[0-9a-f]{3,6}|\btransparent\b/i);
    if (!colMatch) return;
    const isTransp = colMatch[0].toLowerCase() === 'transparent';
    const parsed = isTransp ? { hex: 'FFFFFF', alpha: 0 } : rgbToHexAndAlpha(colMatch[0]);
    if (!parsed) return;
    if (parsed.alpha > maxAlpha) maxAlpha = parsed.alpha;
    const pctMatch = s.slice(colMatch.index! + colMatch[0].length).match(/([\d.]+)%/);
    const pos = pctMatch ? clamp(Number(pctMatch[1]) / 100, 0, 1) : rawStops.length > 1 ? idx / (rawStops.length - 1) : 0;
    stops.push({
      pos: Math.round(pos * 100) / 100,
      color: parsed.hex,
      ...(parsed.alpha < 0.99 ? { opacity: Math.round(parsed.alpha * 100) / 100 } : {}),
    });
  });

  if (stops.length < 2) return null;
  return { type: 'linear', angle, stops, maxAlpha };
}

function parseBoxShadow(shadowStr: string): ShadowSpec | undefined {
  if (!shadowStr || shadowStr === 'none') return undefined;
  // 跳过纯 inset 内阴影，避免被 pptxgenjs 渲染为外阴影
  const layers = splitTopLevelCommas(shadowStr).filter((l) => !/\binset\b/i.test(l));
  const firstLayer = layers[0];
  if (!firstLayer) return undefined;
  const colMatch = firstLayer.match(/rgba?\([^)]+\)/i);
  const col = colMatch ? rgbToHexAndAlpha(colMatch[0]) : { hex: '0F172A', alpha: 0.1 };
  const rest = firstLayer.replace(/rgba?\([^)]+\)/gi, '').trim();
  const nums = rest.match(/-?[\d.]+px/g)?.map((n) => parseFloat(n)) ?? [];
  if (nums.length < 2) return undefined;
  const offsetX = clamp(Math.round(nums[0] ?? 0), -20, 20);
  const offsetY = clamp(Math.round(nums[1] ?? 4), -20, 20);
  const blur = clamp(Math.round(nums[2] ?? 12), 0, 40);
  return {
    color: col?.hex ?? '0F172A',
    opacity: clamp(Math.round((col?.alpha ?? 0.1) * 100) / 100, 0.03, 0.35),
    blur,
    offsetX,
    offsetY,
  };
}

function parseCssMaskAlpha(token: string): number {
  const t = token.trim().toLowerCase();
  if (t === 'transparent') return 0;
  if (t === 'black' || t === 'white' || /^#[0-9a-f]{3,6}$/i.test(t)) return 1;
  const m = t.match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
  if (m) return m[1] !== undefined ? clamp(Number(m[1]), 0, 1) : 1;
  return 1;
}

/** 在 Canvas 上应用 CSS mask-image（linear-gradient / radial-gradient），使用 destination-in 裁出精确透明通道 */
function applyCssMaskToCanvas(
  ctx: CanvasRenderingContext2D,
  maskStr: string,
  elOriginX: number,
  elOriginY: number,
  elW: number,
  elH: number,
) {
  if (!maskStr || maskStr === 'none') return;
  if (maskStr.includes('linear-gradient(')) {
    const inner = extractParenInner(maskStr, 'linear-gradient');
    if (!inner) return;
    const parts = splitTopLevelCommas(inner);
    if (parts.length < 2) return;
    let angle = 180;
    let stopIdx = 0;
    const first = parts[0].toLowerCase();
    if (first.endsWith('deg')) {
      angle = parseFloat(first) || 180;
      stopIdx = 1;
    } else if (first.startsWith('to ')) {
      if (first.includes('right') && first.includes('bottom')) angle = 135;
      else if (first.includes('right')) angle = 90;
      else if (first.includes('left')) angle = 270;
      else if (first.includes('top')) angle = 0;
      else angle = 180;
      stopIdx = 1;
    }
    const rad = ((angle - 90) * Math.PI) / 180;
    const cx = elOriginX + elW / 2;
    const cy = elOriginY + elH / 2;
    const halfLen = (Math.abs(elW * Math.cos(rad)) + Math.abs(elH * Math.sin(rad))) / 2;
    const grad = ctx.createLinearGradient(
      cx - Math.cos(rad) * halfLen,
      cy - Math.sin(rad) * halfLen,
      cx + Math.cos(rad) * halfLen,
      cy + Math.sin(rad) * halfLen,
    );
    const rawStops = parts.slice(stopIdx);
    rawStops.forEach((s, idx) => {
      const colMatch = s.match(/rgba?\([^)]+\)|#[0-9a-f]{3,6}|\b(?:transparent|black|white)\b/i);
      if (!colMatch) return;
      const alpha = parseCssMaskAlpha(colMatch[0]);
      const pctMatch = s.slice(colMatch.index! + colMatch[0].length).match(/([\d.]+)%/);
      const pos = pctMatch ? clamp(Number(pctMatch[1]) / 100, 0, 1) : rawStops.length > 1 ? idx / (rawStops.length - 1) : 0;
      grad.addColorStop(pos, `rgba(0,0,0,${alpha})`);
    });
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = grad;
    ctx.fillRect(elOriginX - 4, elOriginY - 4, elW + 8, elH + 8);
    ctx.restore();
    return;
  }

  if (maskStr.includes('radial-gradient(')) {
    const inner = extractParenInner(maskStr, 'radial-gradient');
    if (!inner) return;
    const parts = splitTopLevelCommas(inner);
    if (parts.length < 2) return;
    let cx = elOriginX + elW / 2;
    let cy = elOriginY + elH / 2;
    let stopIdx = 0;
    const shape = parts[0].toLowerCase();
    const hasShape = /circle|ellipse|closest-|farthest-|\bat\b/.test(shape);
    if (hasShape) {
      const atM = parts[0].match(/at\s+([\d.]+)%\s+([\d.]+)%/i);
      if (atM) {
        cx = elOriginX + (elW * Number(atM[1])) / 100;
        cy = elOriginY + (elH * Number(atM[2])) / 100;
      }
      stopIdx = 1;
    }
    // 与浏览器一致：默认是 farthest-corner 椭圆，两轴半径不同；此前按正圆近似会让横图上下边缘不渐隐、露出矩形边
    const sideX = [cx - elOriginX, elOriginX + elW - cx];
    const sideY = [cy - elOriginY, elOriginY + elH - cy];
    const pick = shape.includes('closest') && hasShape ? Math.min : Math.max;
    let rx = pick(...sideX);
    let ry = pick(...sideY);
    if (/\bcircle\b/.test(shape) && hasShape) {
      rx = ry = shape.includes('-side') ? pick(rx, ry) : Math.hypot(rx, ry);
    } else if (!shape.includes('-side')) {
      rx *= Math.SQRT2;
      ry *= Math.SQRT2;
    }
    rx = Math.max(1, rx);
    ry = Math.max(1, ry);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    const rawStops = parts.slice(stopIdx);
    rawStops.forEach((s, idx) => {
      const colMatch = s.match(/rgba?\([^)]+\)|#[0-9a-f]{3,6}|\b(?:transparent|black|white)\b/i);
      if (!colMatch) return;
      const alpha = parseCssMaskAlpha(colMatch[0]);
      const pctMatch = s.slice(colMatch.index! + colMatch[0].length).match(/([\d.]+)%/);
      const pos = pctMatch ? clamp(Number(pctMatch[1]) / 100, 0, 1) : rawStops.length > 1 ? idx / (rawStops.length - 1) : 0;
      grad.addColorStop(pos, `rgba(0,0,0,${alpha})`);
    });
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = grad;
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.fillRect((elOriginX - 4 - cx) / rx, (elOriginY - 4 - cy) / ry, (elW + 8) / rx, (elH + 8) / ry);
    ctx.restore();
  }
}

/**
 * 将带有 CSS mask-image / opacity / transform 或超出 1280×720 画布裁剪的 <img>
 * 烘焙为精确透明 PNG，保证 WPS / PowerPoint 1:1 还原遮罩渐隐效果且不泄露被遮挡原图文字。
 */
function bakeStyledImageToPng(
  imgEl: HTMLImageElement,
  cs: CSSStyleDeclaration,
  slideRect: DOMRect,
  doc: Document,
): { src: string; x: number; y: number; w: number; h: number } | null {
  try {
    if (!imgEl.complete || imgEl.naturalWidth <= 0 || imgEl.naturalHeight <= 0) return null;
    const r = imgEl.getBoundingClientRect();
    const rx = r.left - slideRect.left;
    const ry = r.top - slideRect.top;
    const rw = r.width;
    const rh = r.height;

    const clipX = Math.max(0, Math.floor(rx));
    const clipY = Math.max(0, Math.floor(ry));
    const clipR = Math.min(SLIDE_W, Math.ceil(rx + rw));
    const clipB = Math.min(SLIDE_H, Math.ceil(ry + rh));
    const clipW = clipR - clipX;
    const clipH = clipB - clipY;
    if (clipW < 4 || clipH < 4) return null;

    const scale = clipW * clipH > 600_000 ? 1.5 : 2;
    const canvas = doc.createElement('canvas');
    canvas.width = Math.min(2048, Math.round(clipW * scale));
    canvas.height = Math.min(1280, Math.round(clipH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const sx = canvas.width / clipW;
    const sy = canvas.height / clipH;
    ctx.scale(sx, sy);

    // 1) 将图片按元素自身布局盒（layoutW × layoutH）+ object-fit + mask 绘制到临时离屏画布
    const layoutW = Math.max(4, imgEl.offsetWidth || rw);
    const layoutH = Math.max(4, imgEl.offsetHeight || rh);
    const temp = doc.createElement('canvas');
    temp.width = Math.min(2048, Math.round(layoutW * scale));
    temp.height = Math.min(1280, Math.round(layoutH * scale));
    const tctx = temp.getContext('2d');
    if (!tctx) return null;
    tctx.scale(temp.width / layoutW, temp.height / layoutH);

    const natW = imgEl.naturalWidth;
    const natH = imgEl.naturalHeight;
    const fit = cs.objectFit || 'fill';
    let dx = 0;
    let dy = 0;
    let dw = layoutW;
    let dh = layoutH;
    if (fit === 'cover') {
      const ratio = Math.max(layoutW / natW, layoutH / natH);
      dw = natW * ratio;
      dh = natH * ratio;
      dx = (layoutW - dw) / 2;
      dy = (layoutH - dh) / 2;
    } else if (fit === 'contain') {
      const ratio = Math.min(layoutW / natW, layoutH / natH);
      dw = natW * ratio;
      dh = natH * ratio;
      dx = (layoutW - dw) / 2;
      dy = (layoutH - dh) / 2;
    }

    tctx.drawImage(imgEl, dx, dy, dw, dh);

    const maskStr = (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage || cs.maskImage || '';
    if (maskStr && maskStr !== 'none') {
      applyCssMaskToCanvas(tctx, maskStr, 0, 0, layoutW, layoutH);
    }

    // 2) 将带遮罩的临时画布按 opacity + CSS transform 合成到目标裁剪区
    const opacity = clamp(parseFloat(cs.opacity) || 1, 0, 1);
    ctx.save();
    ctx.globalAlpha = opacity;
    const centerInClipX = rx + rw / 2 - clipX;
    const centerInClipY = ry + rh / 2 - clipY;
    ctx.translate(centerInClipX, centerInClipY);
    if (cs.transform && cs.transform !== 'none' && typeof DOMMatrix !== 'undefined') {
      const mat = new DOMMatrix(cs.transform);
      ctx.transform(mat.a, mat.b, mat.c, mat.d, 0, 0);
    }
    ctx.drawImage(temp, -layoutW / 2, -layoutH / 2, layoutW, layoutH);
    ctx.restore();

    return {
      src: canvas.toDataURL('image/png'),
      x: clipX,
      y: clipY,
      w: clipW,
      h: clipH,
    };
  } catch {
    return null;
  }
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
    // 页面里的定位不能带进独立图片，否则内容会按 left/top 再偏移一次，画面缺角甚至整张空白
    Object.assign(clone.style, { position: 'static', inset: 'auto', margin: '0', width: `${safeW}px`, height: `${safeH}px` });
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
      // 宽高用同一个倍率缩到上限内；各自截断会改变宽高比，大图会被压扁
      const scale = Math.min(2, 2560 / Math.max(safeW, safeH));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(safeW * scale);
      canvas.height = Math.round(safeH * scale);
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

/** 将 Font Awesome <i> 图标按 iframe 文档内已加载字体 3× 栅格化为透明 PNG，彻底消除 WPS 缺字豆腐块 ☒ */
export function rasterizeIconElement(el: HTMLElement, win: Window, doc: Document, w: number, h: number): string | null {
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
    // 关键：必须用 iframe 自身的 doc.createElement('canvas')，因为 Font Awesome 字体只加载在 iframe 文档内
    const canvas = doc.createElement('canvas');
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

/** 圆角像素值。计算样式里百分比会原样返回（如 "50%"），直接取数字会把大圆导成圆角方块 */
function cornerRadius(cs: CSSStyleDeclaration, w: number, h: number): number {
  const v = parseFloat(cs.borderTopLeftRadius) || 0;
  return cs.borderTopLeftRadius.trim().split(' ')[0].endsWith('%') ? (v / 100) * Math.min(w, h) : v;
}

function isLeafTextContainer(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'IMG' || tag === 'TABLE' || tag === 'I') return false;
  const text = (el.innerText ?? el.textContent ?? '').trim();
  if (!text) return false;
  if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6' || tag === 'P' || tag === 'LI') {
    return true;
  }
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

function isClippedOutsideParent(node: HTMLElement, slideEl: HTMLElement, win: Window): boolean {
  const nr = node.getBoundingClientRect();
  let p = node.parentElement;
  while (p && p !== slideEl) {
    const pcs = win.getComputedStyle(p);
    if (pcs.overflow === 'hidden' || pcs.overflowX === 'hidden' || pcs.overflowY === 'hidden') {
      const pr = p.getBoundingClientRect();
      if (nr.left < pr.left - 3 || nr.top < pr.top - 3 || nr.right > pr.right + 3 || nr.bottom > pr.bottom + 3) {
        return true;
      }
    }
    p = p.parentElement;
  }
  return false;
}

/** 将 HTML 幻灯片转换为 100% 标准可编辑 Deck JSON（保留精确排版、遮罩背景烘焙与 2x/3x SVG/图标 PNG） */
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
      setTimeout(done, 2500);
    });

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (!win || !doc) throw new Error('无法初始化浏览器测量上下文');

    // 等待 Font Awesome 字体与所有 <img> 完整加载，避免导出出现 ☒ 或缺失背景图
    try {
      const fontSet = (doc as Document & { fonts?: FontFaceSet }).fonts;
      const waitFonts = fontSet
        ? Promise.allSettled([
            fontSet.ready,
            fontSet.load('900 16px "Font Awesome 6 Free"'),
            fontSet.load('400 16px "Font Awesome 6 Free"'),
          ])
        : Promise.resolve();
      const imgs = Array.from(doc.querySelectorAll('img')) as HTMLImageElement[];
      const waitImgs = Promise.allSettled(
        imgs.map((im) =>
          im.complete && im.naturalWidth > 0
            ? Promise.resolve()
            : new Promise<void>((res) => {
                im.addEventListener('load', () => res(), { once: true });
                im.addEventListener('error', () => res(), { once: true });
              }),
        ),
      );
      await Promise.race([Promise.all([waitFonts, waitImgs]), new Promise((r) => setTimeout(r, 2600))]);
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
          gradient: { type: 'linear', angle: bgGrad.angle, stops: bgGrad.stops },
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
              // 出血图形按装饰处理，工作台检查不会误报“超出页面边界”
              role: x < -1 || y < -1 || x + w > SLIDE_W + 1 || y + h > SLIDE_H + 1 ? 'decoration' : 'image',
              name: 'SVG 矢量插图',
              x,
              y,
              w: Math.max(w, 8),
              h: Math.max(h, 8),
              src: dataUri,
              fit: 'contain',
            };
            elements.push(imgEl);
          }
          return;
        }

        // 2) Font Awesome 图标 -> 3x 透明 PNG（使用 iframe 内 doc 创建 Canvas，保证字体 100% 生效）
        if (tag === 'I' && /fa-/.test(node.className || '')) {
          const dataUri = rasterizeIconElement(node, win, doc, w, h);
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

        // 3) <img>：若包含 CSS mask-image / opacity / transform 或超出版心裁剪，则烘焙为精确透明 PNG
        if (tag === 'IMG') {
          const rawSrc = node.getAttribute('src') || '';
          const maskStr = (cs as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage || cs.maskImage || '';
          const opacity = parseFloat(cs.opacity);
          const needsBake =
            (maskStr && maskStr !== 'none') ||
            (Number.isFinite(opacity) && opacity < 0.99) ||
            (cs.transform && cs.transform !== 'none') ||
            x < -2 ||
            y < -2 ||
            x + w > SLIDE_W + 2 ||
            y + h > SLIDE_H + 2;

          if (needsBake) {
            const baked = bakeStyledImageToPng(node as HTMLImageElement, cs, slideRect, doc);
            if (baked) {
              elements.push({
                id: newId('e'),
                type: 'image',
                role: 'image',
                name: node.getAttribute('alt') || '图片',
                x: baked.x,
                y: baked.y,
                w: baked.w,
                h: baked.h,
                src: baked.src,
                fit: 'stretch',
              });
              return;
            }
          }

          if (rawSrc && (rawSrc.startsWith('/assets/') || rawSrc.startsWith('data:image/'))) {
            const rad = cornerRadius(cs, w, h);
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
              src: rawSrc,
              fit: cs.objectFit === 'contain' ? 'contain' : 'cover',
              clipShape,
            };
            elements.push(imgEl);
          }
          return;
        }

        // 4) <table>
        if (tag === 'TABLE') {
          const rows = Array.from(node.querySelectorAll('tr'))
            .map((tr) => Array.from(tr.querySelectorAll('th, td')).map((cell) => (cell.textContent || '').replace(/\s+/g, ' ').trim()))
            .filter((row) => row.length > 0);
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

        const bgClip = cs.backgroundClip || (cs as CSSStyleDeclaration & { webkitBackgroundClip?: string }).webkitBackgroundClip || '';
        const isClipText = bgClip === 'text';

        // 5) 可见视觉容器（卡片/胶囊/分隔线/渐变条）→ ShapeElement
        if (node !== slideEl && !isClipText) {
          const bg = rgbToHexAndAlpha(cs.backgroundColor);
          const grad = parseLinearGradient(cs.backgroundImage);
          const bwTop = parseFloat(cs.borderTopWidth) || 0;
          const bwBottom = parseFloat(cs.borderBottomWidth) || 0;
          const bwLeft = parseFloat(cs.borderLeftWidth) || 0;
          const bwRight = parseFloat(cs.borderRightWidth) || 0;
          const hasUniformBorder = bwTop > 0 && bwBottom > 0 && bwLeft > 0 && bwRight > 0;
          const borderCol = rgbToHexAndAlpha(cs.borderTopColor || cs.borderBottomColor);
          const shadow = parseBoxShadow(cs.boxShadow);
          const rad = cornerRadius(cs, w, h);
          const isPointerNoneDecor = cs.pointerEvents === 'none' && node.children.length === 0 && !(node.textContent || '').trim();

          // 跳过被父级 overflow:hidden 裁切的纯装饰粗描边圆环（PPTX 不支持子形状按父圆角裁剪，直接导出会溢出遮挡标题）
          const skipOverflowDecorRing =
            isPointerNoneDecor &&
            hasUniformBorder &&
            bwTop >= 4 &&
            ((borderCol?.alpha ?? 1) < 0.3 || isClippedOutsideParent(node, slideEl, win));

          // 跳过极淡的全屏/大面积纯装饰渐隐白纱层，避免在 WPS 中偏白发灰盖住底图
          const skipFaintOverlay =
            isPointerNoneDecor && !hasUniformBorder && grad && grad.maxAlpha < 0.36 && w * h > 200_000;

          if (!skipOverflowDecorRing && !skipFaintOverlay && (bg || grad || hasUniformBorder || shadow)) {
            const isCircle = (Math.abs(w - h) <= 4 && rad >= w * 0.42) || /^(?:[5-9]\d|100)(?:\.\d+)?%/.test(cs.borderTopLeftRadius);
            const isParallelogram = /polygon\(/i.test(cs.clipPath || '');
            const shapeKind: ShapeElement['shape'] = isParallelogram
              ? 'parallelogram'
              : isCircle
                ? 'ellipse'
                : rad >= 2
                  ? 'roundRect'
                  : 'rect';
            const borderDash =
              cs.borderTopStyle === 'dashed' ? 'dash' : cs.borderTopStyle === 'dotted' ? 'dot' : undefined;
            const shapeEl: ShapeElement = {
              id: newId('e'),
              type: 'shape',
              shape: shapeKind,
              role: 'decoration',
              name: w <= 8 || h <= 8 ? '分隔线' : '容器卡片',
              x,
              y,
              w: Math.max(w, 1),
              h: Math.max(h, 1),
              fill: grad ? null : bg ? bg.hex : null,
              ...(bg && bg.alpha < 0.99 ? { fillOpacity: Math.round(bg.alpha * 100) / 100 } : {}),
              ...(grad ? { gradient: { type: 'linear', angle: grad.angle, stops: grad.stops } } : {}),
              stroke:
                hasUniformBorder && borderCol
                  ? {
                      color: borderCol.hex,
                      width: Math.max(0.5, Math.round(bwTop * 0.75 * 10) / 10),
                      ...(borderDash ? { dash: borderDash } : {}),
                      ...(borderCol.alpha < 0.99 ? { opacity: Math.round(borderCol.alpha * 100) / 100 } : {}),
                    }
                  : null,
              ...(shapeKind === 'roundRect' ? { radius: Math.min(Math.round(rad), Math.round(Math.min(w, h) / 2)) } : {}),
              ...(shadow ? { shadow } : {}),
            };
            elements.push(shapeEl);
          } else if (bwBottom > 0 && !bwTop && !bwLeft && !bwRight) {
            const bCol = rgbToHexAndAlpha(cs.borderBottomColor);
            if (bCol) {
              elements.push({
                id: newId('e'),
                type: 'shape',
                shape: 'rect',
                role: 'decoration',
                name: '底部分隔线',
                x,
                y: y + h - bwBottom,
                w: Math.max(w, 2),
                h: Math.max(1, Math.round(bwBottom)),
                fill: bCol.hex,
                ...(bCol.alpha < 0.99 ? { fillOpacity: Math.round(bCol.alpha * 100) / 100 } : {}),
                stroke: null,
              });
            }
          } else if (bwTop > 0 && !bwBottom && !bwLeft && !bwRight) {
            const tCol = rgbToHexAndAlpha(cs.borderTopColor);
            if (tCol) {
              elements.push({
                id: newId('e'),
                type: 'shape',
                shape: 'rect',
                role: 'decoration',
                name: '顶部分隔线',
                x,
                y,
                w: Math.max(w, 2),
                h: Math.max(1, Math.round(bwTop)),
                fill: tCol.hex,
                ...(tCol.alpha < 0.99 ? { fillOpacity: Math.round(tCol.alpha * 100) / 100 } : {}),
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

            // 渐变文字（background-clip: text）从线性渐变首色取色；半透明文字（如 01/02/03 水印编号）与白底混色
            let colHex = '0F172A';
            if (isClipText) {
              const txtGrad = parseLinearGradient(cs.backgroundImage);
              if (txtGrad?.stops[0]?.color) colHex = txtGrad.stops[0].color;
            } else {
              const parsedCol = rgbToHexAndAlpha(cs.color);
              if (parsedCol) {
                const effAlpha = parsedCol.alpha * clamp(parseFloat(cs.opacity) || 1, 0, 1);
                colHex = blendOverWhite(parsedCol.hex, effAlpha);
              }
            }

            const align = cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' || cs.textAlign === 'end' ? 'right' : 'left';
            const role: SlideElement['role'] =
              tag === 'H1' ? 'title' : tag === 'H2' || tag === 'H3' ? 'subtitle' : ptSize <= 10.5 ? 'caption' : 'body';

            // 扣除 CSS 内边距，保证胶囊/按钮内的文字准确居中而不是顶在左上角边框上
            const padL = parseFloat(cs.paddingLeft) || 0;
            const padR = parseFloat(cs.paddingRight) || 0;
            const padT = parseFloat(cs.paddingTop) || 0;
            const padB = parseFloat(cs.paddingBottom) || 0;
            const innerX = x + padL;
            const innerY = y + padT;
            const innerW = Math.max(8, w - padL - padR);
            const innerH = Math.max(12, h - padT - padB);

            const isSingleLine = !text.includes('\n') && innerH <= pxSize * lineHeight * 1.48;
            const extraW = isSingleLine
              ? Math.max(16, Math.ceil(innerW * 0.08 + pxSize * 0.5))
              : Math.max(10, Math.ceil(pxSize * 0.35));
            const adjX = align === 'right' ? innerX - extraW : align === 'center' ? innerX - extraW / 2 : innerX;
            const finalX = clamp(adjX, 0, SLIDE_W - 12);
            const finalW = clamp(innerW + extraW, 24, SLIDE_W - finalX);

            const textEl: TextElement = {
              id: newId('e'),
              type: 'text',
              role,
              name: role === 'title' ? '主标题' : '文本框',
              x: finalX,
              y: clamp(innerY, 0, SLIDE_H - 12),
              w: finalW,
              h: clamp(innerH + 4, 16, SLIDE_H - Math.max(0, innerY)),
              text,
              style: {
                fontFamily: normalizeFontFamily(cs.fontFamily),
                fontSize: ptSize,
                color: colHex,
                bold,
                italic,
                align,
                valign: isSingleLine && (padT >= 2 || padB >= 2) ? 'middle' : 'top',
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
