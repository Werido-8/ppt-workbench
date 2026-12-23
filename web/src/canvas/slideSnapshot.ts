/**
 * 把当前页真实 DOM 截成 1280×720 的 JPEG，供 AI 评审看图：
 * 用 SVG foreignObject 在浏览器本地渲染，图片与 Font Awesome 图标先内嵌（foreignObject 不会加载外部资源）。
 */
import { rasterizeIconElement } from './htmlToDeck';

const W = 1280;
const H = 720;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('页面截图失败'));
    im.src = src;
  });
}

/** 大图先缩到页面尺寸再内嵌，避免生成几十 MB 的 SVG */
function inlineImage(img: HTMLImageElement): string | null {
  if (!img.complete || !img.naturalWidth) return null;
  const scale = Math.min(1, W / img.naturalWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  try {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null; // 跨域图片无法读取像素
  }
}

async function cssUrlToData(css: string, base: string): Promise<string> {
  const urls = [...new Set([...css.matchAll(/url\(\s*["']?(\/assets\/[^"')]+)["']?\s*\)/g)].map((m) => m[1]))];
  let out = css;
  for (const u of urls) {
    try {
      const data = inlineImage(await loadImage(new URL(u, base).href));
      if (data) out = out.split(u).join(data);
    } catch {
      /* 单张背景图失败不影响整页截图 */
    }
  }
  return out;
}

export async function snapshotSlide(slide: HTMLElement): Promise<string> {
  const doc = slide.ownerDocument;
  const win = doc.defaultView!;
  const clone = slide.cloneNode(true) as HTMLElement;
  const live = [slide, ...slide.querySelectorAll<HTMLElement>('*')];
  const copy = [clone, ...clone.querySelectorAll<HTMLElement>('*')];

  live.forEach((el, i) => {
    const target = copy[i];
    if (el.tagName === 'IMG') {
      const data = inlineImage(el as unknown as HTMLImageElement);
      target.removeAttribute('srcset');
      if (data) target.setAttribute('src', data);
      else target.style.visibility = 'hidden';
    } else if (el.tagName === 'I' && /\bfa[srlbd]?\b|\bfa-/.test(el.className)) {
      const png = rasterizeIconElement(el, win, doc, el.offsetWidth, el.offsetHeight);
      if (!png) return;
      const cs = win.getComputedStyle(el);
      const size = parseFloat(cs.fontSize) || 16;
      const icon = doc.createElement('img');
      icon.setAttribute('src', png);
      const w = Math.max(16, Math.ceil(Math.max(el.offsetWidth, size * 1.25)));
      const h = Math.max(16, Math.ceil(Math.max(el.offsetHeight, size * 1.25)));
      // 栅格图比字形略大，用负边距抵消，保持原占位
      const mx = (el.offsetWidth - w) / 2;
      const my = (el.offsetHeight - h) / 2;
      icon.style.cssText = `width:${w}px;height:${h}px;max-width:none;margin:${my}px ${mx}px;flex:none;vertical-align:middle;`;
      target.className = '';
      target.replaceChildren(icon);
    }
  });

  const rootCs = win.getComputedStyle(slide);
  Object.assign(clone.style, { display: rootCs.display === 'none' ? 'block' : rootCs.display, opacity: '1', visibility: 'visible', transform: 'none' });

  const styles = [...doc.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n').replace(/@import[^;]+;/g, '');
  const host = document.implementation.createHTMLDocument('').createElement('div');
  host.setAttribute('style', `width:${W}px;height:${H}px;overflow:hidden;font-family:${rootCs.fontFamily.replace(/"/g, "'")};color:${rootCs.color};`);
  const style = host.ownerDocument.createElement('style');
  style.textContent = `${await cssUrlToData(styles, doc.baseURI === 'about:srcdoc' ? location.href : doc.baseURI)}\n*,*::before,*::after{animation:none!important;transition:none!important}`;
  host.append(style, host.ownerDocument.importNode(clone, true));
  for (const el of host.querySelectorAll<HTMLElement>('[style*="/assets/"]')) {
    el.setAttribute('style', await cssUrlToData(el.getAttribute('style') ?? '', location.href));
  }

  const xhtml = new XMLSerializer().serializeToString(host);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%">${xhtml}</foreignObject></svg>`;
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('页面截图失败');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0, W, H);
  return canvas.toDataURL('image/jpeg', 0.88);
}
