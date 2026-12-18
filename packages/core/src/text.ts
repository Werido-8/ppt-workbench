/**
 * 文本度量（启发式）。用于：生成时自动选字号、渲染检查时判定溢出。
 * 浏览器端可用 canvas 精确测量（见 web 端 measure），服务端用此近似值，
 * 故布局预留 ~8% 余量，避免 PowerPoint / LibreOffice 字体替换导致换行差异。
 */

const PT_TO_PX = 96 / 72;

export function charWidthEm(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  if (c === 0x20) return 0.3;
  if (c >= 0x2e80 && c <= 0x9fff) return 1; // CJK
  if (c >= 0xac00 && c <= 0xd7af) return 1; // 韩文
  if (c >= 0xff00 && c <= 0xffef) return 1; // 全角
  if (c >= 0x3000 && c <= 0x303f) return 1; // CJK 标点
  if (c >= 0x2010 && c <= 0x2027) return 0.6;
  if (/[A-Z]/.test(ch)) return 0.66;
  if (/[mwMW]/.test(ch)) return 0.85;
  if (/[il.,:;'|!]/.test(ch)) return 0.3;
  if (/[a-z0-9]/.test(ch)) return 0.56;
  return 0.6;
}

export function textWidthPx(s: string, fontSizePt: number, bold = false): number {
  let em = 0;
  for (const ch of s) em += charWidthEm(ch);
  return em * fontSizePt * PT_TO_PX * (bold ? 1.05 : 1);
}

/** 贪心换行：CJK 可在任意字间断行；拉丁词整体换行 */
export function wrapLines(paragraph: string, widthPx: number, fontSizePt: number, bold = false): string[] {
  if (!paragraph) return [''];
  const tokens = paragraph.match(/[A-Za-z0-9][A-Za-z0-9\-_.%/]*|\s+|./gu) ?? [];
  const lines: string[] = [];
  let cur = '';
  let curW = 0;
  for (const t of tokens) {
    const w = textWidthPx(t, fontSizePt, bold);
    if (curW + w <= widthPx || cur === '') {
      if (cur === '' && w > widthPx && t.length > 1) {
        // 超长单词：逐字拆
        for (const ch of t) {
          const cw = textWidthPx(ch, fontSizePt, bold);
          if (curW + cw > widthPx && cur) {
            lines.push(cur);
            cur = '';
            curW = 0;
          }
          cur += ch;
          curW += cw;
        }
        continue;
      }
      cur += t;
      curW += w;
    } else {
      lines.push(cur.trimEnd());
      cur = /^\s+$/.test(t) ? '' : t;
      curW = /^\s+$/.test(t) ? 0 : w;
    }
  }
  if (cur || lines.length === 0) lines.push(cur.trimEnd());
  return lines;
}

export interface MeasureOpts {
  fontSize: number;
  lineHeight?: number;
  bold?: boolean;
  bullets?: boolean;
  paraSpace?: number; // pt
}

export function measureText(text: string, widthPx: number, o: MeasureOpts): { lines: number; heightPx: number; orphanLines: number } {
  const lh = (o.lineHeight ?? 1.2) * o.fontSize * PT_TO_PX;
  const bulletIndent = o.bullets ? o.fontSize * PT_TO_PX * 1.2 : 0;
  const paras = text.split('\n');
  let lines = 0;
  let orphanLines = 0;
  for (const p of paras) {
    const ls = wrapLines(p, Math.max(10, widthPx - bulletIndent), o.fontSize, o.bold);
    lines += ls.length;
    // 孤字：最后一行只有 1~2 个 CJK 字符/标点
    if (ls.length > 1) {
      const last = ls[ls.length - 1].trim();
      if ([...last].length <= 2) orphanLines++;
    }
  }
  const paraSpacePx = (o.paraSpace ?? 0) * PT_TO_PX * Math.max(0, paras.length - 1);
  return { lines, heightPx: lines * lh + paraSpacePx, orphanLines };
}

/** 在 [min, max] 范围内找到能放进盒子的最大字号（步长 1pt） */
export function fitFontSize(text: string, w: number, h: number, max: number, min: number, o: Omit<MeasureOpts, 'fontSize'> = {}): { fontSize: number; fits: boolean } {
  for (let fs = max; fs >= min; fs -= 1) {
    const m = measureText(text, w, { ...o, fontSize: fs });
    if (m.heightPx <= h * 0.94) return { fontSize: fs, fits: true };
  }
  return { fontSize: min, fits: false };
}
