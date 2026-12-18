const ALPHA = '0123456789abcdefghijklmnopqrstuvwxyz';

/** 短且足够唯一的 id（元素级 AI 修改依赖稳定 id） */
export function newId(prefix = 'e'): string {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ALPHA[b % 36];
  return `${prefix}_${s}`;
}
