// 参考资料解析：docx / pdf / pptx / 文本 / 图片 → 纯文本
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { assertZipSafe } from './zipGuard';
import { extractText, getDocumentProxy } from 'unpdf';

export interface ParsedRef {
  kind: 'docx' | 'pdf' | 'pptx' | 'markdown' | 'text' | 'image' | 'unsupported';
  text: string;
  truncated: boolean;
  meta: { pages?: number; slides?: number; chars: number; title?: string };
}

const MAX_CHARS = 60_000;
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** 解码 XML/HTML 实体（含数字实体） */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function ext(filename: string): string {
  const i = filename.lastIndexOf('.');
  return i < 0 ? '' : filename.slice(i + 1).toLowerCase();
}

function finish(kind: ParsedRef['kind'], raw: string, meta: Omit<ParsedRef['meta'], 'chars'> = {}): ParsedRef {
  const truncated = raw.length > MAX_CHARS;
  const text = truncated ? raw.slice(0, MAX_CHARS) : raw;
  return { kind, text, truncated, meta: { ...meta, chars: text.length } };
}

function fail(filename: string, e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  return new Error(`无法解析文件: ${filename} (${msg})`);
}

async function parseDocx(buf: Buffer): Promise<string> {
  assertZipSafe(buf);
  const { value: html } = await mammoth.convertToHtml({ buffer: buf });
  const out = html
    .replace(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n${'#'.repeat(+n)} ${t}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t: string) => `\n- ${t}`)
    .replace(/<\/(p|h[4-6]|tr|ul|ol|table)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(out).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function parsePdf(buf: Buffer): Promise<{ text: string; pages: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [text];
  const joined = pages.map((p, i) => (i === 0 ? p : `\n\n--- 第${i + 1}页 ---\n${p}`)).join('');
  return { text: joined.trim(), pages: pages.length };
}

/** 提取一个 slide/notes XML 中按段落分组的 <a:t> 文本 */
function paragraphsOf(xml: string): string[] {
  const res: string[] = [];
  for (const p of xml.match(/<a:p[ >][\s\S]*?<\/a:p>/g) ?? []) {
    const t = [...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((m) => decodeEntities(m[1])).join('');
    if (t.trim()) res.push(t.trim());
  }
  return res;
}

async function parsePptx(buf: Buffer): Promise<{ text: string; slides: number }> {
  assertZipSafe(buf);
  const zip = await JSZip.loadAsync(buf);
  const num = (n: string) => parseInt(/(\d+)\.xml$/.exec(n)![1], 10);
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => num(a) - num(b));
  if (!slideNames.length) throw new Error('未找到幻灯片');
  const blocks: string[] = [];
  for (const [i, name] of slideNames.entries()) {
    const lines = paragraphsOf(await zip.files[name].async('string'));
    const notesFile = zip.file(`ppt/notesSlides/notesSlide${num(name)}.xml`);
    if (notesFile) {
      // 备注页里的纯数字段落通常是页码占位，忽略
      const notes = paragraphsOf(await notesFile.async('string')).filter((l) => !/^\d+$/.test(l));
      if (notes.length) lines.push('', '备注：' + notes.join('\n'));
    }
    blocks.push(`## 第${i + 1}页\n${lines.join('\n')}`.trimEnd());
  }
  return { text: blocks.join('\n\n'), slides: slideNames.length };
}

export async function parseReference(buf: Buffer, filename: string, mime?: string): Promise<ParsedRef> {
  const e = ext(filename);
  const m = (mime ?? '').toLowerCase();
  try {
    if (e === 'docx' || m.includes('wordprocessingml')) {
      return finish('docx', await parseDocx(buf));
    }
    if (e === 'pdf' || m === 'application/pdf') {
      const r = await parsePdf(buf);
      return finish('pdf', r.text, { pages: r.pages });
    }
    if (e === 'pptx' || m.includes('presentationml')) {
      const r = await parsePptx(buf);
      return finish('pptx', r.text, { slides: r.slides });
    }
    if (e === 'md' || e === 'markdown') return finish('markdown', buf.toString('utf8').replace(/^\uFEFF/, ''));
    if (e === 'txt' || e === 'csv' || m === 'text/plain' || m === 'text/csv') {
      return finish('text', buf.toString('utf8').replace(/^\uFEFF/, ''));
    }
    if (IMAGE_EXT.has(e) || m.startsWith('image/')) return finish('image', '');
  } catch (err) {
    throw fail(filename, err);
  }
  return finish('unsupported', '');
}
