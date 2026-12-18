/**
 * POC：示例大纲 → 版式引擎 → Deck JSON → PPTX → LibreOffice 渲染 PNG，并运行确定性检查。
 * 用法：npx tsx scripts/poc-export.ts [templateId] [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildDeckFromOutline, checkDeck, type Template } from '@pptw/core';
import { SAMPLE_OUTLINE } from '../src/gen/sample';
import { exportPptx } from '../src/export/pptx';
import { renderPptxToPngs } from '../src/render/libre';

const id = process.argv[2] ?? 'power-energy';
const out = process.argv[3] ?? `/tmp/poc/${id}`;
fs.mkdirSync(out, { recursive: true });
const t: Template = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, `../data/templates/${id}.json`), 'utf8'));
const deck = buildDeckFromOutline(t, SAMPLE_OUTLINE, 'poc');
fs.writeFileSync(`${out}/deck.json`, JSON.stringify(deck, null, 2));
const issues = checkDeck(deck);
console.log('issues:', issues.length, issues.slice(0, 10).map((i) => `${i.slideIndex + 1}:${i.code}:${i.message}`));
const buf = await exportPptx(deck, { resolveAsset: () => null });
fs.writeFileSync(`${out}/deck.pptx`, buf);
const r = await renderPptxToPngs(buf, { dpi: 50 });
if (r.ok) r.pages.forEach((p, i) => fs.writeFileSync(`${out}/lo-${i + 1}.png`, p));
console.log('pptx bytes', buf.length, 'render', r.ok ? r.pages.length + ' pages' : r.error);
