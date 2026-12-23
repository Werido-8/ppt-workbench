/**
 * 口令页的磨砂背景：取演示首页的版式和颜色，不带任何内容。
 * 没解锁的人能看到页面源码，所以文字换成占位字、图片缩成几十像素的色块、其余属性一律不输出，再由浏览器模糊。
 */
import fs from 'node:fs';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import type { HtmlDeckState } from '../db';
import { splitBalancedSlides } from './htmlSlideCanvas';

const TINY = 28;
const NO_IMAGE = 'linear-gradient(135deg, #c9d3df, #93a3b5)';
const TAGS = new Set(
  ('div section header footer main article aside figure figcaption span p h1 h2 h3 h4 h5 h6 b strong em i small sub sup br hr a ul ol li dl dt dd ' +
    'table thead tbody tfoot tr td th colgroup col img svg g defs path rect circle ellipse line polyline polygon text tspan ' +
    'lineargradient radialgradient stop clippath mask').split(' '),
);
const ATTRS = new Set(
  ('class style id viewbox d x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy width height points transform fill fill-opacity fill-rule stroke stroke-width ' +
    'stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin opacity offset stop-color stop-opacity gradientunits gradienttransform ' +
    'preserveaspectratio clip-path mask font-size font-weight text-anchor dominant-baseline colspan rowspan').split(' '),
);

const decode = (s: string) => s.replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 汉字换成同宽的字，其余字符换成 n，保留空白，模糊后仍像原来的文字块 */
const maskText = (s: string) =>
  s.replace(/&(?:#\w+|\w+);/g, 'n').replace(/[^\s]/gu, (c) => (c.codePointAt(0)! > 0x2e7f ? '国' : 'n'));

/** 图片缩成极小的 PNG；素材文件名不会复用，所以按路径缓存 */
const tinyCache = new Map<string, string | null>();
export function tinyImage(file: string): string | null {
  const hit = tinyCache.get(file);
  if (hit !== undefined) return hit;
  let out: string | null = null;
  try {
    const buf = fs.readFileSync(file);
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const isPng = buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47;
    if (isPng && buf.readUInt32BE(16) * buf.readUInt32BE(20) > 30e6) throw new Error('too large');
    const src = isJpeg
      ? jpeg.decode(buf, { useTArray: true, maxResolutionInMP: 30, maxMemoryUsageInMB: 384 })
      : isPng
        ? PNG.sync.read(buf)
        : null;
    if (src) {
      const w = Math.max(1, Math.round(src.width >= src.height ? TINY : (TINY * src.width) / src.height));
      const h = Math.max(1, Math.round(src.width >= src.height ? (TINY * src.height) / src.width : TINY));
      const png = new PNG({ width: w, height: h });
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          // 每个色块取区域内的平均色，透明像素不参与配色
          const sum = [0, 0, 0, 0];
          let n = 0;
          const x1 = Math.max(Math.floor(((x + 1) * src.width) / w), Math.floor((x * src.width) / w) + 1);
          const y1 = Math.max(Math.floor(((y + 1) * src.height) / h), Math.floor((y * src.height) / h) + 1);
          const step = Math.max(1, Math.floor(src.width / w / 12));
          for (let sy = Math.floor((y * src.height) / h); sy < y1; sy += step) {
            for (let sx = Math.floor((x * src.width) / w); sx < x1; sx += step) {
              const p = (sy * src.width + sx) * 4;
              const a = src.data[p + 3];
              for (let c = 0; c < 3; c++) sum[c] += src.data[p + c] * a;
              sum[3] += a;
              n++;
            }
          }
          const q = (y * w + x) * 4;
          for (let c = 0; c < 3; c++) png.data[q + c] = sum[3] ? Math.round(sum[c] / sum[3]) : 0;
          png.data[q + 3] = Math.round(sum[3] / n);
        }
      }
      out = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
    }
  } catch {
    /* 损坏或过大的图按没有图处理 */
  }
  if (tinyCache.size > 200) tinyCache.clear();
  tinyCache.set(file, out);
  return out;
}

type Resolve = (url: string) => string | null;

function cleanCss(css: string, resolve: Resolve): string {
  return css
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (_m, a?: string, b?: string, c?: string) => {
      const url = (a ?? b ?? c ?? '').trim();
      if (/^#[\w-]+$/.test(url)) return `url(${url})`;
      const file = resolve(url);
      const tiny = file && tinyImage(file);
      return tiny ? `url(${tiny})` : NO_IMAGE;
    })
    .replace(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, (q) => (/^["'][\w -]*["']$/.test(q) ? q : '""'))
    .replace(/(^|[;{\s])content\s*:[^;}]*/gi, '$1content:""')
    .replace(/</g, '');
}

/** resolve 把 /assets/ 地址换成本地文件，其他地址返回 null */
export function buildShareVeil(deck: Pick<HtmlDeckState, 'html' | 'headCss'>, resolve: Resolve): string {
  let css = deck.headCss ?? '';
  const first = (splitBalancedSlides(deck.html ?? '')[0] ?? '')
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, s: string) => {
      css += `\n${s}`;
      return '';
    })
    .replace(/<(script|template|noscript|iframe|textarea|title|desc|foreignObject)\b[\s\S]*?<\/\1\s*>/gi, '');

  const body = first.replace(
    /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g,
    (token, close: string | undefined, name: string | undefined, rawAttrs: string | undefined) => {
      if (!name) return token.startsWith('<') ? '' : maskText(token);
      const tag = name.toLowerCase();
      if (!TAGS.has(tag)) return '';
      if (close) return `</${name}>`;
      let style = '';
      let out = '';
      let src = '';
      for (const m of (rawAttrs ?? '').matchAll(/([a-zA-Z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const key = m[1].toLowerCase();
        const value = decode(m[2] ?? m[3] ?? '');
        if (key === 'style') style = cleanCss(value, resolve);
        else if (key === 'src') src = value;
        else if (ATTRS.has(key) && !/[^\x20-\x7e\s]/.test(value) && !/url\((?!\s*["']?#)/i.test(value)) out += ` ${m[1]}="${attr(value)}"`;
      }
      if (tag === 'img') {
        const file = resolve(src);
        const tiny = file && tinyImage(file);
        out += ` src="${tiny ?? 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='}"`;
        if (!tiny) style += `;background:${NO_IMAGE}`;
      }
      return `<${name}${out}${style ? ` style="${attr(style)}"` : ''}>`;
    },
  );
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>*,*::before,*::after{box-sizing:border-box;animation:none!important}html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:"PingFang SC","Microsoft YaHei",sans-serif}.slide-container{width:1280px;height:720px;position:relative;overflow:hidden}${cleanCss(css, resolve)}</style></head><body>${body}</body></html>`;
}
