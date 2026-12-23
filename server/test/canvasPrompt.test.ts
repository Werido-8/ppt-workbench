import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-prompt-'));
process.env.PPTW_STORAGE_DIR = storage;
const { buildSlideSystemPrompt, needsInteraction, stylePresetOf } = await import('../src/gen/canvasDesign');
const { deckStyleTokens, describePreviousLayouts, extractInnerSlideChrome, pickChromePage } = await import('../src/gen/htmlSlideCanvas');

afterAll(() => {
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* Windows 下数据库句柄可能延迟释放 */
  }
});

const page = (n: number, layout: string, inner: string) =>
  `<div class="slide-container" id="slide${n}" data-layout="${layout}" style="width:1280px;background:linear-gradient(135deg,#FFFFFF,#EAF3FF);font-family:'Microsoft YaHei',sans-serif;">${inner}</div>`;
const body = '<div style="border-radius:16px;color:#4A5B75"><p style="color:#1D5BFF">第一张卡片正文</p></div>';
const chrome = (t: string) => `<header style="left:56px"><h1 style="color:#0B1F3F">${t}</h1></header>${body}<footer>页码</footer>`;

describe('绘制提示词按需拼装', () => {
  it('常驻部分精简，没用到的规则不发送', () => {
    const base = buildSlideSystemPrompt({ maxImages: 0 });
    expect(base.length).toBeLessThan(2100);
    for (const s of ['slide-container', 'linear-gradient', '<header>', '贴边出血', '15px', '没有依据的数字', '等宽白卡']) expect(base).toContain(s);
    expect(base).not.toMatch(/【参考图】|data-pptw-|data-kind|y=\d|200–450|hub|痛点|丝带|ribbon/);
  });

  it('参考图、配图、微交互各自独立开启', () => {
    const ref = buildSlideSystemPrompt({ maxImages: 0, hasReference: true });
    expect(ref).toContain('【参考图】');
    expect(ref).not.toContain('参考图主视觉的造型');
    const img = buildSlideSystemPrompt({ maxImages: 2 });
    for (const k of ['hero-right', 'isometric-white', 'banner-top', 'ambient-bg', 'illustration', '最多 2 个']) expect(img).toContain(k);
    expect(img).not.toMatch(/【参考图】|用户给了参考图|ribbon|platform/);
    expect(buildSlideSystemPrompt({ maxImages: 1, hasReference: true })).toContain('参考图主视觉的造型');
    expect(buildSlideSystemPrompt({ maxImages: 0, interactive: true })).toContain('data-pptw-modal');
  });

  it.each([
    ['点击卡片弹出详情', '', true],
    ['加一个 Tab 切换', '', true],
    ['卡片大一点', '<div data-pptw-modal="x">', true],
    ['做一页人机交互平台介绍', '', false],
    ['介绍数据库 table 设计', '', false],
  ])('微交互识别：%s', (text, html, expected) => expect(needsInteraction(text, html)).toBe(expected));

  it('旧项目存下的预设去掉构图与底栏要求，保留配色', () => {
    const p = stylePresetOf({ requirements: '介绍平台\n\n【视觉风格预设：蓝白】主色 #1D5BFF。内页以中心底座加四周引线等构图交替。次级信息用白底；底栏承载一句话结论。【视觉】主次分明。' } as never);
    expect(p).toBe('【视觉风格预设：蓝白】主色 #1D5BFF。【视觉】主次分明。');
    expect(stylePresetOf({ requirements: '没有预设' } as never)).toBe('');
  });
});

describe('追加页的样式继承', () => {
  const deck = [page(1, 'cover', '<h1>封面</h1>'), page(2, 'section', '<h1>章节</h1>'), page(3, 'split', chrome('内容页')), page(4, 'grid', chrome('后一页'))];

  it('标题区取第一张普通内容页，跳过封面、章节等自由页面', () => {
    expect(pickChromePage(deck)).toBe(2);
    expect(pickChromePage(deck.slice(0, 2))).toBe(-1);
    // 旧稿没有约定的版式名，仍取第 2 页
    expect(pickChromePage([page(1, 'x', '<h1>a</h1>'), page(2, 'hub', '<h1>b</h1>')])).toBe(1);
  });

  it('有 header/footer 时只取这两段，不带正文；旧稿退回按位置截取', () => {
    const c = extractInnerSlideChrome(deck[2]);
    expect(c).toContain('内容页</h1></header>');
    expect(c).toContain('<footer>页码</footer>');
    expect(c).not.toContain('第一张卡片正文');
    expect(extractInnerSlideChrome(page(2, 'hub', `<h1>旧稿</h1>${body}`))).toContain('旧稿');
  });

  it('全局规范只含配色、字体、圆角，不带页面结构', () => {
    const t = deckStyleTokens(deck);
    for (const s of ['#1D5BFF', '#0B1F3F', 'Microsoft YaHei', '16px', 'linear-gradient(135deg,#FFFFFF,#EAF3FF)']) expect(t).toContain(s);
    expect(t).not.toMatch(/<\w/);
    expect(deckStyleTokens([])).toBe('');
  });

  it('给出相邻页版式名用于错开', () => {
    expect(describePreviousLayouts(deck, 4)).toContain('split、grid');
    expect(describePreviousLayouts(deck, 0)).toBe('');
  });
});
