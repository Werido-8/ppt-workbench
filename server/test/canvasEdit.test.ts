import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { detectCanvasIntent } from '@pptw/core';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-canvasedit-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

const page = (n: number, text = `原文${n}`) =>
  `<div class="slide-container" id="slide${n}" style="width:1280px;height:720px;background:#EAF3FF;"><h1 contenteditable="true" style="color:#1D5BFF">${text}</h1></div>`;
const deck = (n: number) => Array.from({ length: n }, (_, i) => page(i + 1)).join('\n\n');

let app: FastifyInstance;
let mock: http.Server;
type Call = { system: string; user: string; effort?: string };
let calls: Call[] = [];
let respond: (c: Call) => { text?: string; finish?: string; status?: number } = () => ({ text: '' });
let active = 0;
let peak = 0;
const pageOf = (c: Call) => Number(c.user.match(/【定向重绘第 (\d+) 页/)?.[1] ?? c.user.match(/当前第 (\d+) 页文本/)?.[1] ?? 0);

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      const t = (ps: { text?: string }[] = []) => ps.map((p) => p.text ?? '').join('\n');
      const call = { system: t(j.systemInstruction?.parts), user: t(j.contents?.at(-1)?.parts), effort: j.generationConfig?.thinkingConfig?.thinkingLevel };
      calls.push(call);
      peak = Math.max(peak, ++active);
      setTimeout(() => {
        active--;
        const r = respond(call);
        if (r.status) {
          res.writeHead(r.status);
          return res.end('{"error":"boom"}');
        }
        const payload = {
          candidates: [{ finishReason: r.finish ?? 'STOP', content: { parts: [{ text: r.text }] } }],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1000, totalTokenCount: 2000 },
        };
        const streaming = req.url?.includes('stream');
        res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' });
        res.end(streaming ? `data: ${JSON.stringify(payload)}\n\n` : JSON.stringify(payload));
      }, 25);
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  const { port } = mock.address() as { port: number };
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: { id: 'gem', name: 'gem', type: 'gemini', baseUrl: `http://127.0.0.1:${port}/v1beta`, apiKey: 'k', models: ['gemini-helium'], jsonMode: true, setAsDefault: true },
  });
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((r) => mock.close(() => r()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* Windows 下数据库句柄可能延迟释放 */
  }
});

beforeEach(() => {
  calls = [];
  peak = 0;
  respond = (c) => ({ text: page(pageOf(c), `新${pageOf(c)}`) });
});

async function run(payload: Record<string, unknown>) {
  const pid = (await app.inject({ method: 'POST', url: '/api/projects', payload: { brief: { topic: 't' } } })).json().id as string;
  const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/canvas/generate`, payload });
  const events = r.body.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  const saved = (await app.inject({ method: 'GET', url: `/api/projects/${pid}` })).json().htmlDeck;
  return { result: events.find((e) => e.type === 'result')?.data, error: events.find((e) => e.type === 'error')?.message as string | undefined, events, saved };
}

describe('追问意图：默认改当前页，明确说整套才改全部', () => {
  it.each([
    ['太空了，调整一下布局', { mode: 'replace', pageNumber: 3, implicit: true }],
    ['主色换成蓝色', { mode: 'replace', pageNumber: 3, implicit: true }],
    ['标题改短一点', { mode: 'text-patch', pageNumber: 3, implicit: true }],
    ['第2页改成深色', { mode: 'replace', pageNumber: 2 }],
    ['保持和整套一致，重画第3页', { mode: 'replace', pageNumber: 3 }],
    ['所有页面统一修改：把第2页改成深色', { mode: 'replace', pageNumber: 2 }],
    ['所有页的卡片圆角小一点', { mode: 'deck' }],
    ['给每一页补充页码', { mode: 'deck' }],
    ['所有页标题精简一点', { mode: 'deck', textOnly: true }],
    ['把第2页的风格应用到所有页', { mode: 'deck' }],
    ['按整套风格再加一页总结', { mode: 'append' }],
    ['继续生成第 11 页：总结', { mode: 'append' }],
    ['把整份压缩成5页', { mode: 'full' }],
    ['清空重来，改讲数据安全', { mode: 'full' }],
  ])('%s', (prompt, expected) => {
    expect(detectCanvasIntent(prompt, 10, 2)).toEqual(expected);
  });
});

describe('整套修改逐页执行', () => {
  it('每次请求只带一页，最多 3 页并发，单页失败或截断保留原页', async () => {
    respond = (c) => {
      const n = pageOf(c);
      if (n === 4) return { status: 500 };
      if (n === 5) return { text: page(5, '半截'), finish: 'MAX_TOKENS' };
      return { text: page(n, `新${n}`) };
    };
    const r = await run({ prompt: '所有页的卡片圆角小一点', currentHtml: deck(8) });
    expect(calls).toHaveLength(8);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    for (const c of calls) expect(c.user.match(/原文\d/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(r.result.slideCount).toBe(8);
    expect(r.result.html.match(/(?:新|原文)\d/g)).toEqual(['新1', '新2', '新3', '原文4', '原文5', '新6', '新7', '新8']);
    expect(r.result.messages.at(-1).content).toContain('第 4、5 页修改失败');
    expect(r.result.messages.at(-1).usage.totalTokens).toBe(14000);
  });

  it('第一页就失败时停止，不再请求其余页', async () => {
    respond = () => ({ status: 500 });
    const r = await run({ prompt: '所有页的卡片圆角小一点', currentHtml: deck(6) });
    expect(calls).toHaveLength(1);
    expect(r.error).toBeTruthy();
    expect(r.saved ?? null).toBeNull();
  });

  it('样板页保持原样，其余页以它为基准', async () => {
    const r = await run({ prompt: '把第2页的风格应用到所有页', currentHtml: deck(4) });
    expect(calls.map(pageOf).sort()).toEqual([1, 3, 4]);
    expect(calls[0].user).toContain('样式基准（第 2 页');
    expect(r.result.html).toContain('原文2');
  });

  it('整套改文案走轻量文本补丁，允许个别页不改', async () => {
    respond = (c) => ({ text: pageOf(c) === 2 ? '{"edits":[]}' : '{"edits":[{"index":0,"newText":"短"}]}' });
    const r = await run({ prompt: '所有页标题精简一点', currentHtml: deck(3) });
    expect(calls).toHaveLength(3);
    expect(calls[0].user).not.toContain('<div');
    expect(r.result.html.match(/>(短|原文2)</g)).toEqual(['>短<', '>原文2<', '>短<']);
  });
});

describe('防丢页', () => {
  it('整份重写页数变少或被截断时保留原稿', async () => {
    respond = () => ({ text: page(1) + page(2), finish: 'MAX_TOKENS' });
    const cut = await run({ prompt: '把整份压缩成5页', currentHtml: deck(8) });
    expect(cut.error).toContain('已保留原稿');
    expect(cut.saved ?? null).toBeNull();
    respond = () => ({ text: page(1) + page(2) });
    expect((await run({ prompt: '调整一下页面顺序', currentHtml: deck(3) })).error).toContain('只返回了 2 页');
    expect((await run({ prompt: '把第一部分合并，压缩成2页', currentHtml: deck(3) })).result.slideCount).toBe(2);
  });

  it('单页重绘被截断时不覆盖；首次生成被截断时只留完整页', async () => {
    respond = () => ({ text: page(2, '半截'), finish: 'MAX_TOKENS' });
    expect((await run({ prompt: '第2页改成深色', currentHtml: deck(3) })).error).toContain('已保留原稿');
    respond = () => ({ text: page(1) + page(2) + page(3, '半截'), finish: 'MAX_TOKENS' });
    const first = await run({ prompt: '做一份介绍' });
    expect(first.result.slideCount).toBe(2);
    expect(first.result.html).not.toContain('半截');
    expect(first.result.messages.at(-1).content).toContain('已保留 2 个完整页面');
  });
});

describe('未配置生图模型', () => {
  it('首次生成时明确提示，用户不要配图时不提示', async () => {
    respond = () => ({ text: page(1) });
    expect((await run({ prompt: '做一页介绍' })).result.messages.at(-1).content).toContain('尚未配置生图模型');
    expect((await run({ prompt: '做一页介绍，不要配图' })).result.messages.at(-1).content).not.toContain('生图模型');
  });
});

describe('各环节的模型与推理能力', () => {
  const put = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/models/routing', payload });
  const routing = { default: 'gem:gemini-helium' };

  it('单独设置优先，未设置时跟随画页面', async () => {
    const { getLlm } = await import('../src/llm');
    const effortOf = async (task: 'generate' | 'outline' | 'edit') => {
      calls = [];
      await getLlm(task)!.chat([{ role: 'user', content: 'x' }]);
      return calls[0].effort;
    };
    respond = () => ({ text: 'ok' });
    try {
      await put({ routing, reasoningEffort: 'medium', efforts: { outline: 'high' } });
      expect([await effortOf('generate'), await effortOf('outline'), await effortOf('edit')]).toEqual(['MEDIUM', 'HIGH', 'MEDIUM']);
      // 只改模型不会丢掉已设的推理能力；auto 恢复跟随
      await put({ routing });
      expect(await effortOf('outline')).toBe('HIGH');
      await put({ routing, efforts: { outline: 'auto' } });
      expect(await effortOf('outline')).toBe('MEDIUM');
    } finally {
      await put({ routing, reasoningEffort: 'auto', efforts: {} });
    }
  });

  it('配图可指定模型，也可关闭自动配图', async () => {
    const { resolveImageModel } = await import('../src/gen/imageGen');
    const { imageQuotaForPages } = await import('../src/gen/canvasDesign');
    try {
      await put({ routing: { ...routing, image: 'gem:my-image-model' } });
      expect(resolveImageModel()?.model).toBe('my-image-model');
      expect(imageQuotaForPages(10)).toBe(4);
      await put({ routing: { ...routing, image: 'off' } });
      expect(imageQuotaForPages(10)).toBe(0);
    } finally {
      await put({ routing });
    }
  });
});

describe('本地换色', () => {
  it('整套换主色不调用模型；没写页码只换当前页', async () => {
    const all = await run({ prompt: '所有页主色换成绿色', currentHtml: deck(3) });
    expect(calls).toHaveLength(0);
    expect(all.result.html).not.toMatch(/#1D5BFF|#EAF3FF/);
    const one = await run({ prompt: '主色换成绿色', currentHtml: deck(3), currentSlide: 1 });
    expect(calls).toHaveLength(0);
    expect(one.result.html.match(/#1D5BFF/g)).toHaveLength(2);
    expect(one.result.messages.at(-1).content).toContain('只改了当前的第 2 页');
  });

  it('保留警示色、正文与 SVG 引用，含其他要求时交给模型', async () => {
    const { parseRecolorTarget, recolorHtml } = await import('../src/gen/canvasRecolor');
    const src = '<div style="background:rgba(29, 91, 255,0.1);color:#1D5BFF;border-color:#1D5BFF"><b style="color:#E5484D">见 #1D5BFF</b><path fill="url(#abc)" stroke="#475569"/></div>';
    const out = recolorHtml([src], '', '#0F766E')!.slides[0];
    expect(out).toContain('color:#0F766E');
    expect(out).toContain('#E5484D');
    expect(out).toContain('见 #1D5BFF');
    expect(out).toContain('url(#abc)');
    expect(out).not.toContain('29, 91, 255');
    expect(parseRecolorTarget('第 2 页：主色从绿色换成蓝色')).toBe('蓝');
    for (const p of ['主色换成蓝色，标题再大一点', '标题颜色改成蓝色', '主色换成深蓝色', '配色改成高级一点']) expect(parseRecolorTarget(p), p).toBeNull();
  });
});

describe('Skill 摘要', () => {
  it('按环节注入，且总量受控', async () => {
    const { buildSlideSystemPrompt } = await import('../src/gen/canvasDesign');
    const { canvasSkillBlock, skillDoc } = await import('../src/registry');
    const draw = buildSlideSystemPrompt(0);
    for (const s of ['汇报页面设计评审', '参考驱动的可编辑 PPTX', '管理层通俗化与准确性把关', '领导意图梳理']) expect(draw).toContain(s);
    expect(buildSlideSystemPrompt(0, 'revise')).not.toContain('领导意图梳理');
    expect(canvasSkillBlock('outline')).toContain('visual');
    expect(canvasSkillBlock('draw').length).toBeLessThan(1500);
    expect(skillDoc('slide-design-review')).toContain('眯眼看整页');
  });

  it('只附带本页相关 CSS', async () => {
    const { cssForSlide } = await import('../src/gen/htmlSlideCanvas');
    const css = '.a{color:red}#slide1 .b{x:1}@media print{#slide2 .c{y:2}}#slide12 .d{z:3}';
    expect(cssForSlide(css, page(2))).toBe('.a{color:red}\n@media print{#slide2 .c{y:2}}');
  });
});
