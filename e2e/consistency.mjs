/**
 * 一致性验证：同一份 Deck JSON
 *   A. 浏览器渲染（Chrome 截图，1280x720）
 *   B. 导出 PPTX → LibreOffice 渲染（96 DPI，1280x720）
 * 逐页计算像素差异比例，并输出并排对照图。
 * 用法：node e2e/consistency.mjs <baseUrl> <outDir> [templateId...]
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), '/'));
const { chromium } = require('playwright');
const [base = 'http://127.0.0.1:8787', out = '/tmp/consistency', ...tpls] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const j = async (m, u, b) => (await fetch(base + u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })).json();
const templates = tpls.length ? tpls : (await j('GET', '/api/templates')).filter((t) => t.builtin).map((t) => t.id);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const report = [];
for (const tid of templates) {
  const deck = await j('GET', `/api/templates/${tid}/preview`);
  const p = await j('POST', '/api/projects', { blank: true, title: `一致性-${tid}`, templateId: tid });
  await j('PATCH', `/api/projects/${p.id}`, { deck });
  const dir = path.join(out, tid);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < deck.slides.length; i++) {
    await page.goto(`${base}/#/render/${p.id}/${i}`);
    await page.waitForSelector('#render-ready');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(dir, `web-${i + 1}.png`), clip: { x: 0, y: 0, width: 1280, height: 720 } });
  }
  const pptx = Buffer.from(await (await fetch(`${base}/api/projects/${p.id}/export.pptx`)).arrayBuffer());
  fs.writeFileSync(path.join(dir, 'deck.pptx'), pptx);
  execFileSync('soffice', ['--headless', `-env:UserInstallation=file:///tmp/lo-cons-${tid}`, '--convert-to', 'pdf', '--outdir', dir, path.join(dir, 'deck.pptx')], { stdio: 'ignore', timeout: 120000 });
  execFileSync('pdftoppm', ['-png', '-r', '96', path.join(dir, 'deck.pdf'), path.join(dir, 'lo')]);
  await fetch(`${base}/api/projects/${p.id}`, { method: 'DELETE' });
  report.push({ tid, slides: deck.slides.length, dir });
}
await browser.close();
// 像素对比（Python + Pillow）
const py = `
import sys, json, glob, os
from PIL import Image, ImageChops
rep = json.loads(sys.argv[1]); out = []
for r in rep:
    d = r['dir']; rows = []
    los = sorted(glob.glob(os.path.join(d, 'lo-*.png')))
    for i in range(r['slides']):
        a = Image.open(os.path.join(d, f'web-{i+1}.png')).convert('RGB').resize((1280, 720))
        b = Image.open(los[i]).convert('RGB').resize((1280, 720))
        diff = ImageChops.difference(a, b).convert('L').point(lambda v: 255 if v > 48 else 0)
        ratio = sum(1 for v in diff.getdata() if v) / (1280 * 720)
        rows.append(round(ratio * 100, 2))
        sbs = Image.new('RGB', (1280 * 2 + 20, 720), 'white'); sbs.paste(a, (0, 0)); sbs.paste(b, (1300, 0))
        sbs.resize((1290, 360)).save(os.path.join(d, f'compare-{i+1}.png'))
    out.append({'template': r['tid'], 'diffPercentPerSlide': rows, 'mean': round(sum(rows) / len(rows), 2), 'max': max(rows)})
print(json.dumps(out, ensure_ascii=False, indent=1))
`;
const res = execFileSync('python3', ['-I', '-c', py, JSON.stringify(report)]).toString();
fs.writeFileSync(path.join(out, 'report.json'), res);
console.log(res);
