import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { detectCanvasIntent } from '@pptw/core';
import { signIn } from './signIn';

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
  await signIn(app);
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
    // 绘制页面不带评审与排版类 Skill，避免限制设计；评审照常使用
    expect(buildSlideSystemPrompt({ maxImages: 0 })).not.toMatch(/引线|眯眼|模板感/);
    for (const x of ['汇报页面设计评审', '参考驱动的可编辑 PPTX', '管理层通俗化与准确性把关']) expect(canvasSkillBlock('review')).toContain(x);
    expect(canvasSkillBlock('review')).toContain('“赋能、引领、智慧”这类汇报常用词可以用');
    expect(canvasSkillBlock('outline')).toContain('visual');
    expect(skillDoc('slide-design-review')).toContain('眯眼看整页');
  });

  it('只附带本页相关 CSS', async () => {
    const { cssForSlide } = await import('../src/gen/htmlSlideCanvas');
    const css = '.a{color:red}#slide1 .b{x:1}@media print{#slide2 .c{y:2}}#slide12 .d{z:3}';
    expect(cssForSlide(css, page(2))).toBe('.a{color:red}\n@media print{#slide2 .c{y:2}}');
  });
});

describe('AI 评审本页', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const newProject = async () => {
    const r = await app.inject({ method: 'POST', url: '/api/projects', payload: { title: '评审', brief: { topic: '评审' } } });
    return r.json().id ?? r.json().project?.id;
  };

  const isDesign = (c: Call) => c.system.includes('设计总监');
  const answer = (check: object, design: object | null) => (c: Call) =>
    isDesign(c) ? (design ? { text: JSON.stringify({ sawImage: true, ...design }) } : { status: 400 }) : { text: JSON.stringify({ sawImage: true, summary: '总评', issues: [], ...check }) };
  const plan = { kind: 'restyle', title: '方案', detail: 'd', fix: 'f' };

  it('查错与美化分两次请求，美化在前、问题按轻重排序并限量', async () => {
    const id = await newProject();
    const issue = (severity: string, n: number) => ({ severity, title: `问题${n}`, detail: 'd', fix: 'f' });
    const tip = (n: number) => ({ title: `提升${n}`, detail: 'd', fix: 'f', targets: ['E2'] });
    respond = answer(
      { issues: [{ ...issue('low', 1), box: [10, 20, 'a', 5], targets: ['E2', 'E2', 'E99'] }, { ...issue('high', 2), box: [100, 50, 300, 1200] }, issue('x', 3), { title: '无改法' }, issue('low', 4), issue('low', 5), issue('low', 6)] },
      { look: '眼睛先落在深色块', plan: { ...plan, kind: 'redesign' }, polish: [tip(1), { title: '没有动作' }, tip(2), tip(3)] },
    );
    const r = await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/review`, payload: { image: PNG, pageNumber: 2, total: 3, knownIssues: ['底部溢出'], elements: [{ id: 'E2', kind: '文字', text: '数据层说明', box: [1, 2, 3, 4], style: '22px 700 #112233' }] } });
    expect(r.statusCode).toBe(200);
    const { review, usage } = r.json();
    expect(review.issues.map((x: { severity: string; title: string }) => `${x.severity}:${x.title}`)).toEqual(['redesign:方案', 'polish:提升1', 'polish:提升2', 'high:问题2', 'medium:问题3', 'low:问题1', 'low:问题4', 'low:问题5']);
    expect(review.issues[3].box).toEqual([100, 50, 300, 1000]);
    expect(review.issues[5]).toMatchObject({ targets: ['E2'] });
    expect(review.issues[5].box).toBeUndefined();
    expect(review.summary).toBe('眼睛先落在深色块');
    expect(review.missing).toBeUndefined();
    expect(usage.totalTokens).toBeGreaterThan(0);

    expect(calls).toHaveLength(2);
    const design = calls.find(isDesign)!;
    const check = calls.find((c) => !isDesign(c))!;
    expect(check.system).toContain('slide-design-review');
    expect(check.system).toContain('画面融合与样式');
    expect(check.system).not.toContain('## 美化方案');
    expect(check.user).toContain('底部溢出');
    expect(check.user).toContain('E2 文字 [1,2,3,4] 数据层说明');
    expect(design.system).toContain('## 美化方案');
    expect(design.system).toContain('不算美化方案');
    expect(design.system).not.toContain('评审维度');
    expect(design.user).not.toContain('底部溢出');
    expect(design.user).toContain('{22px 700 #112233}');
  });

  it('其中一次请求失败时保留另一半结果并说明', async () => {
    const id = await newProject();
    respond = answer({ issues: [{ severity: 'high', title: '问题', detail: 'd', fix: 'f' }] }, null);
    const r = await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/review`, payload: { image: PNG, pageNumber: 1, total: 1 } });
    expect(r.json().review).toMatchObject({ missing: 'design', summary: '总评', issues: [{ title: '问题' }] });
    respond = () => ({ status: 400 });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/review`, payload: { image: PNG, pageNumber: 1, total: 1 } })).statusCode).toBe(502);
  });

  it('模型看不到图或截图格式不对时报错', async () => {
    const id = await newProject();
    respond = () => ({ text: '{"sawImage":false}' });
    const url = `/api/projects/${id}/canvas/review`;
    const blind = await app.inject({ method: 'POST', url, payload: { image: PNG, pageNumber: 1, total: 1 } });
    expect(blind.statusCode).toBe(502);
    expect(blind.json().error).toContain('不支持看图');
    calls = [];
    const bad = await app.inject({ method: 'POST', url, payload: { image: 'https://example.com/a.png', pageNumber: 1, total: 1 } });
    expect(bad.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('修复评审意见只重绘指定页，不受“新增”“所有页”“换色”等字样影响', async () => {
    const { generateHtmlCanvasSlides } = await import('../src/gen/htmlSlideCanvas');
    const { Projects } = await import('../src/db');
    const project = Projects.get(await newProject())!;
    respond = () => ({ text: page(2, '已修复') });
    for (const prompt of ['第 2 页按评审意见修改：\n1. 重点：新增一页式总结条，所有页面标题统一', '主色换成绿色']) {
      calls = [];
      const r = await generateHtmlCanvasSlides({ project, prompt, currentHtml: deck(3), currentSlideIndex: 0, fixPage: 2 });
      expect(calls).toHaveLength(1);
      expect(r.replacedPage).toBe(2);
      expect(r.parsed.slideCount).toBe(3);
      expect(r.parsed.slidesHtml).toContain('原文1');
      expect(r.parsed.slidesHtml).toContain('已修复');
      expect(r.parsed.slidesHtml).toContain('原文3');
    }
  });

  it('按美化方案重画时带上当前截图，并放开版式改动', async () => {
    const { generateHtmlCanvasSlides } = await import('../src/gen/htmlSlideCanvas');
    const { Projects } = await import('../src/db');
    const project = Projects.get(await newProject())!;
    respond = () => ({ text: page(2, '已修复') });
    const run = async (prompt: string) => {
      calls = [];
      await generateHtmlCanvasSlides({ project, prompt, currentHtml: deck(3), currentSlideIndex: 1, fixPage: 2, fixImage: PNG });
      return calls[0].user;
    };
    const restyled = await run('第 2 页按评审意见修改：\n【美化方案】放大主角\n图占三分之二');
    expect(restyled).toContain('以用户给出的美化方案为准');
    expect(restyled).toContain('现在的效果图');
    expect(await run('第 2 页按评审意见修改：\n【需要修正】\n1. 溢出：缩短')).toContain('只改用户要求的部分');
  });
});

describe('追加页上下文', () => {
  it('只传规范、标题区片段和版式名，不传前页正文', async () => {
    const inner = `<div class="slide-container" id="slide2" data-layout="split" style="background:#F4F8FF"><header class="hd"><h1 style="color:#1D5BFF">内页</h1></header><section class="bd"><p>前页正文内容</p></section><footer>02</footer></div>`;
    const css = '#slide2 .hd{left:56px}\n#slide2 .bd{left:99px}';
    respond = () => ({ text: page(3, '新3') });
    const r = await run({ prompt: '继续生成第 3 页，讲落地计划', currentHtml: page(1) + inner, currentHeadCss: css });
    expect(r.result.slideCount).toBe(3);
    const { user, system } = calls[0];
    for (const x of ['【增量追加模式】', '取自第 2 页', '.hd{left:56px}', '<footer>02</footer>', '#1D5BFF', 'P2=split', '可以自由设计']) expect(user, x).toContain(x);
    expect(user).not.toMatch(/前页正文内容|left:99px|完整还原|严格一致/);
    expect(system).not.toContain('【参考图】');
  });
});
