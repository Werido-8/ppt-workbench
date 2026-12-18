import { createRequire } from 'module';
import { execFileSync } from 'node:child_process';
const require = createRequire(execFileSync('npm', ['root', '-g']).toString().trim() + '/');
const { chromium } = require('playwright');
const url = process.argv[2];
const shot = (p, n) => p.screenshot({ path: `${process.env.OUT ?? '/tmp/e2e'}/${n}.png` });
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const log = (...a) => console.log(...a);
await page.goto(url);
await page.waitForSelector('.wb-left .thumb');
// 选中第 3 页
await page.click('.wb-left .thumb >> nth=2');
await page.waitForTimeout(300);
// 点击标题元素（hit box 的 title 属性 = 元素 name）
await page.click('.stage div[title="标题"]');
log('selected text:', await page.textContent('.ai-scope'));
await page.fill('.ai-input textarea', '加粗并改为红色，字号改为 30');
await page.keyboard.press('Enter');
await page.waitForSelector('.preview-banner', { timeout: 20000 });
await shot(page, '06-ai-element-preview');
await page.click('.preview-banner button:has-text("应用")');
await page.waitForTimeout(500);
// 页面范围：重新排版（第 4 页 cards → process）
await page.click('.wb-left .thumb >> nth=3');
await page.click('.ai-scope button:has-text("当前页")');
await page.fill('.ai-input textarea', '重新排版');
await page.keyboard.press('Enter');
await page.waitForSelector('.preview-banner', { timeout: 20000 });
await shot(page, '07-ai-slide-preview');
await page.click('.preview-banner button:has-text("应用")');
await page.waitForTimeout(400);
// 整份：套用模板
await page.click('.ai-scope button:has-text("整份")');
await page.fill('.ai-input textarea', '整份套用科技产品模板');
await page.keyboard.press('Enter');
await page.waitForSelector('.preview-banner', { timeout: 20000 });
await shot(page, '08-ai-deck-preview');
await page.click('.preview-banner button:has-text("放弃")');
// 拖拽移动元素
await page.click('.ai-scope button:has-text("自动")');
await page.click('.wb-left .thumb >> nth=3');
await page.waitForTimeout(200);
const box = await page.locator('.stage div[title="标题"]').boundingBox();
await page.mouse.move(box.x + 20, box.y + 10);
await page.mouse.down();
await page.mouse.move(box.x + 80, box.y + 40, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(200);
// 双击编辑文字
await page.dblclick('.stage div[title="标题"]');
await page.waitForSelector('.edit-area');
await page.fill('.edit-area', '实施路径（已手工修改）');
await page.keyboard.press('Control+Enter');
await page.waitForTimeout(300);
await shot(page, '09-edited');
// 撤销 / 恢复
await page.keyboard.press('Control+z');
await page.waitForTimeout(200);
const afterUndo = await page.locator('.stage .slide-frame').innerText();
await page.keyboard.press('Control+y');
await page.waitForTimeout(200);
const afterRedo = await page.locator('.stage .slide-frame').innerText();
log('undo removed edit:', !afterUndo.includes('已手工修改'), 'redo restored:', afterRedo.includes('已手工修改'));
// 新增页面
await page.click('text=+ 新增页面');
await page.click('.wb-left button:has-text("卡片")');
await page.waitForTimeout(300);
log('slides after add:', await page.locator('.wb-left .thumb').count());
// 属性面板
await page.click('.tabs button:has-text("属性")');
await shot(page, '10-props');
// 检查 + LibreOffice 对照
await page.click('.tabs button:has-text("检查")');
await page.click('text=运行检查');
await page.click('text=导出渲染对照');
await page.waitForSelector('text=网页渲染 vs 导出 PPTX', { timeout: 120000 });
await page.waitForTimeout(1500);
await shot(page, '11-compare');
await page.keyboard.press('Escape');
// 保存版本
await page.waitForSelector('text=已保存', { timeout: 10000 });
await page.click('text=版本记录');
await page.fill('input[placeholder^="版本说明"]', 'E2E 版本');
await page.click('text=保存当前为新版本');
await page.waitForTimeout(600);
await shot(page, '12-versions');
await page.keyboard.press('Escape');
// 演示
await page.click('text=▶ 演示');
await page.waitForTimeout(600);
await page.keyboard.press('ArrowRight');
await shot(page, '13-present');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// 重新打开（验证保存）
await page.reload();
await page.waitForSelector('.wb-left .thumb');
log('slides after reload:', await page.locator('.wb-left .thumb').count());
await page.click('.wb-left .thumb >> nth=3');
log('persisted edit:', (await page.locator('.stage .slide-frame').innerText()).includes('已手工修改'));
// 导出
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=导出 PPTX')]);
await dl.saveAs(`${process.env.OUT ?? '/tmp/e2e'}/export.pptx`);
log('download name:', dl.suggestedFilename());
log('errors', errors);
await browser.close();
