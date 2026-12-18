import { describe, it, expect } from 'vitest';
import { isLibreOfficeAvailable, renderPptxToPngs } from '../src/render/libre.js';
import { makePptx } from './helpers.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('libre render', () => {
  it('renders 2 slides to PNG', async () => {
    expect(await isLibreOfficeAvailable()).toBe(true);
    const r = await renderPptxToPngs(await makePptx(2));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pages).toHaveLength(2);
    for (const p of r.pages) expect(p.subarray(0, 8).equals(PNG)).toBe(true);
  }, 120_000);

  it('respects maxPages', async () => {
    const r = await renderPptxToPngs(await makePptx(3), { maxPages: 1 });
    expect(r.ok && r.pages.length).toBe(1);
  }, 120_000);

  it('degrades gracefully when tools are missing', async () => {
    const old = process.env.PATH;
    process.env.PATH = '/nonexistent';
    try {
      expect(await isLibreOfficeAvailable()).toBe(false);
      const r = await renderPptxToPngs(Buffer.from('x'));
      expect(r.ok).toBe(false);
    } finally {
      process.env.PATH = old;
    }
  });
});
