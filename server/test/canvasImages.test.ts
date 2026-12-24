import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Outline } from '@pptw/core';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-canvasimg-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
delete process.env.PPTW_MAX_AUTO_IMAGES;
process.env.LOG_LEVEL = 'silent';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const slot = (kind = 'isometric-white', extra = '') =>
  `<div data-ai-image="true" data-kind="${kind}" data-ratio="4:3" data-icon="fa-solid fa-industry" data-prompt="glass tower > base" style="position:absolute;left:600px;top:100px;width:560px;height:420px;background:#eee;border:1px solid #ccc;">${extra}</div>`;
const slide = (n: number, inner: string) =>
  `<div class="slide-container" id="slide${n}" data-layout="hub" style="width:1280px;height:720px;background:linear-gradient(135deg,#F8FBFF 0%,#EAF3FF 100%);"><h1 contenteditable="true" style="color:#1D5BFF">第${n}页</h1>${inner}</div>`;

let app: FastifyInstance;
let mock: http.Server;
let textReply = '';
let imageFails = false;
let lastText: { system: string; user: string } = { system: '', user: '' };
let imageCalls: { prompt: string; aspectRatio: string; refs: number }[] = [];

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body || '{}');
      const partsText = (ps: { text?: string }[] = []) => ps.map((p) => p.text ?? '').join('\n');
      if (j.generationConfig?.responseModalities?.includes('IMAGE')) {
        imageCalls.push({ prompt: partsText(j.contents[0].parts), aspectRatio: j.generationConfig.imageConfig.aspectRatio, refs: j.contents[0].parts.filter((x: { inlineData?: unknown }) => x.inlineData).length });
        if (imageFails) {
          res.writeHead(500);
          return res.end('{"error":"boom"}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1120, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }], totalTokenCount: 1220 },
          }),
        );
      }
      lastText = { system: partsText(j.systemInstruction?.parts), user: partsText(j.contents?.at(-1)?.parts) };
      const payload = {
        candidates: [{ content: { parts: [{ text: textReply }] } }],
        usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1000, totalTokenCount: 2000 },
      };
      const streaming = req.url?.includes('stream');
      res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' });
      res.end(streaming ? `data: ${JSON.stringify(payload)}\n\n` : JSON.stringify(payload));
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
    payload: {
      id: 'gem',
      name: 'gem',
      type: 'gemini',
      baseUrl: `http://127.0.0.1:${port}/v1beta`,
      apiKey: 'k',
      models: ['gemini-helium', 'gemini-nano-banana-3'],
      jsonMode: true,
      setAsDefault: true,
    },
  });
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((r) => mock?.close(() => r()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* Windows 下 SQLite 文件可能仍被占用 */
  }
});

async function newProject(requirements = '') {
  const r = await app.inject({ method: 'POST', url: '/api/projects', payload: { brief: { topic: '测试', requirements } } });
  return r.json().id as string;
}
async function generate(pid: string, payload: Record<string, unknown>, route = 'generate') {
  imageCalls = [];
  const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/canvas/${route}`, payload });
  const events = r.body.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  return { events, deck: events.find((e) => e.type === 'result')?.data };
}

describe('hydrateAiImageSlots', () => {
  const asset = (n: number) => ({ id: `${n}`, url: `/assets/p/ai-a_${n}.png`, filename: '', width: 1, height: 1, model: 'm' });

  it('回填为干净的 <img>：保留定位、去掉占位底色与描边、属性含 > 也能解析', async () => {
    const { hydrateAiImageSlots } = await import('../src/gen/aiImageSlots');
    const seen: { prompt: string; palette?: { background: string } }[] = [];
    const r = await hydrateAiImageSlots({
      projectId: 'p',
      slides: [slide(1, slot() + '<p>尾部</p>')],
      maxImages: 4,
      generate: async (o) => (seen.push(o), asset(1)),
    });
    expect(r.generated).toBe(1);
    expect(seen[0].prompt).toBe('glass tower > base');
    expect(seen[0].palette?.background).toBe('#F8FBFF');
    expect(r.slides[0]).toContain('src="/assets/p/ai-a_1.png"');
    expect(r.slides[0]).toContain('left:600px;top:100px;width:560px;height:420px');
    expect(r.slides[0]).toContain('radial-gradient(ellipse closest-side');
    expect(r.slides[0]).not.toMatch(/data-ai-image|#eee|#ccc/);
    expect(r.slides[0]).toMatch(/<p>尾部<\/p><\/div>$/);
  });

  it('封面图贴满三边时只渐隐左缘，否则四周羽化，不露矩形边', async () => {
    const { hydrateAiImageSlots } = await import('../src/gen/aiImageSlots');
    const run = async (box: string) =>
      (
        await hydrateAiImageSlots({
          projectId: 'p',
          slides: [slide(1, `<div data-ai-image="true" data-kind="hero-right" data-prompt="x" style="position:absolute;${box}"></div>`)],
          maxImages: 1,
          generate: async () => ({ id: 'a', url: '/assets/p/ai-a.png', filename: 'a', width: 1, height: 1, model: 'm' }),
        })
      ).slides[0];
    expect(await run('left:560px;top:0;width:720px;height:720px')).toContain('linear-gradient(to right, transparent');
    expect(await run('left:640px;top:116px;width:616px;height:480px')).toContain('radial-gradient(ellipse closest-side');
  });

  it('淡背景只占半边时靠内一侧渐隐，铺满时不处理', async () => {
    const { hydrateAiImageSlots } = await import('../src/gen/aiImageSlots');
    const run = async (box: string) =>
      (
        await hydrateAiImageSlots({
          projectId: 'p',
          slides: [slide(1, `<div data-ai-image="true" data-kind="ambient-bg" data-prompt="x" style="position:absolute;top:0;height:720px;${box}"></div>`)],
          maxImages: 1,
          generate: async () => ({ id: 'a', url: '/assets/p/ai-a.png', filename: 'a', width: 1, height: 1, model: 'm' }),
        })
      ).slides[0];
    expect(await run('left:0;width:620px')).toContain('linear-gradient(to left, transparent');
    expect(await run('left:660px;width:620px')).toContain('linear-gradient(to right, transparent');
    expect(await run('right:0;width:620px')).toContain('linear-gradient(to right, transparent');
    expect(await run('left:0;width:1280px')).not.toContain('mask-image');
  });

  it('超出上限只生成前几张，其余降级；每页最多一张', async () => {
    const { hydrateAiImageSlots } = await import('../src/gen/aiImageSlots');
    let calls = 0;
    const r = await hydrateAiImageSlots({
      projectId: 'p',
      slides: [slide(1, slot('hero-right') + slot()), slide(2, slot()), slide(3, slot('banner-top'))],
      maxImages: 2,
      generate: async () => asset(++calls),
    });
    expect(calls).toBe(2);
    expect(r.slides.join('').match(/<img /g)).toHaveLength(2);
    expect(r.slides.join('')).not.toContain('data-ai-image');
    expect(r.slides[2]).not.toMatch(/<img|fa-industry/);
  });

  it('单张失败或未配置模型时降级为图标块，不影响其他页，占位块内文字不丢失', async () => {
    const { hydrateAiImageSlots } = await import('../src/gen/aiImageSlots');
    let calls = 0;
    const r = await hydrateAiImageSlots({
      projectId: 'p',
      slides: [slide(1, slot('hero-right', '<p contenteditable="true">说明</p>')), slide(2, slot()), slide(3, slot())],
      maxImages: 4,
      generate: async (o) => {
        if (o.kind === 'hero-right') throw new Error('x');
        return ++calls === 1 ? asset(2) : null; // null = 未配置生图模型
      },
    });
    expect(r.failed).toBe(2);
    expect(r.generated).toBe(1);
    expect(r.slides[0]).toContain('fa-solid fa-industry');
    expect(r.slides[0]).toContain('说明');
    expect(r.slides[0]).not.toContain('<img');
  });
});

describe('配图预算与规划', () => {
  it('普通修改不生图，要图或重绘才给额度，明确不要图时为 0', async () => {
    const { followupImageBudget } = await import('../src/gen/canvasDesign');
    expect(followupImageBudget('整体配色改成绿色', 'full', 0, 10)).toBe(0);
    expect(followupImageBudget('要偏科技风 3D 素材', 'full', 0, 10)).toBe(4);
    expect(followupImageBudget('第 3 页重新生成', 'replace', 4, 10)).toBe(0);
    expect(followupImageBudget('第 3 页换一张 3D 配图', 'replace', 4, 10)).toBe(1);
    expect(followupImageBudget('重新生成，不要配图', 'full', 0, 10)).toBe(0);
  });

  it('模型列表没有生图模型时，Gemini 官方 Key 默认可用，自定义网关不猜测', async () => {
    const { resolveImageModel } = await import('../src/gen/imageGen');
    const { loadModelConfig } = await import('../src/llm');
    const p = loadModelConfig().providers[0];
    const saved = { models: p.models, baseUrl: p.baseUrl };
    try {
      p.models = ['gemini-helium'];
      expect(resolveImageModel()).toBeNull();
      p.baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
      expect(resolveImageModel()?.model).toBe('gemini-nano-banana-3');
      expect(resolveImageModel({ configuredOnly: true })).toBeNull();
    } finally {
      Object.assign(p, saved);
    }
  });

  it('按大纲选取配图页：封面必选、总数封顶、不选表格与结束页', async () => {
    const { planOutlineImagePages } = await import('../src/gen/canvasDesign');
    const layouts = ['cover', 'agenda', 'cards', 'cards', 'table', 'process', 'kpi', 'image-text', 'cards', 'closing'];
    const pages = planOutlineImagePages({ title: 't', slides: layouts.map((layout) => ({ layout, title: 'x' })) } as Outline);
    expect(pages.size).toBe(4);
    expect(pages.has(0)).toBe(true);
    expect(pages.has(7)).toBe(true);
    for (const i of [1, 4, 6, 9]) expect(pages.has(i)).toBe(false);
  });

  it('风格预设文案不会被误识别为页数要求或「不要配图」', async () => {
    const { VISUAL_STYLE_PRESETS } = await import('../../web/src/canvas/stylePresets');
    const { extractExplicitPageCount } = await import('../src/gen/prompts');
    const { wantsNoImages } = await import('../src/gen/canvasDesign');
    for (const p of VISUAL_STYLE_PRESETS) {
      expect(extractExplicitPageCount(p.promptHint), p.id).toBeNull();
      expect(wantsNoImages(p.promptHint), p.id).toBe(false);
    }
  });

  it('mergeUsages 汇总费用，任一模型无单价时不给出偏低的总价', async () => {
    const { buildGeminiUsage, mergeUsages } = await import('../src/llmPricing');
    const a = buildGeminiUsage('gemini-helium', { promptTokenCount: 1000, candidatesTokenCount: 1000 });
    const b = buildGeminiUsage('unknown-image', { promptTokenCount: 10, candidatesTokenCount: 10 });
    expect(mergeUsages([a, a])?.estimatedCostUsd).toBeCloseTo(0.018, 6);
    expect(mergeUsages([a, b])?.estimatedCostUsd).toBeNull();
    expect(mergeUsages([a, b])?.totalTokens).toBe(2020);
    expect(mergeUsages([a, undefined])).toBe(a);
  });
});

describe('画布接口：自动配图端到端', () => {
  it('首次直出自动回填、推送进度并合并费用；随后调色不再生图', async () => {
    const pid = await newProject();
    textReply = slide(1, slot('hero-right'));
    const g = await generate(pid, { prompt: '做一页 AI 平台介绍' });
    expect(imageCalls).toHaveLength(1);
    expect(lastText.system).toContain('由你担任美术指导补全 data-prompt');
    expect(imageCalls[0].aspectRatio).toBe('4:3');
    expect(imageCalls[0].prompt).toContain('#F8FBFF');
    expect(g.events.some((e) => e.kind === 'status' && /配图/.test(e.text))).toBe(true);
    expect(g.deck.html).toMatch(new RegExp(`/assets/${pid}/ai-`));
    const usage = g.deck.messages.at(-1).usage;
    // 文本 (1000*1.5 + 1000*7.5)/1e6 + 图片 (100*1.5 + 1120*30)/1e6
    expect(usage.estimatedCostUsd).toBeCloseTo(0.009 + 0.03375, 6);

    const f = await generate(pid, { prompt: '卡片间距再大一点', currentHtml: g.deck.html });
    expect(imageCalls).toHaveLength(0);
    expect(lastText.system).toContain('本次不使用 AI 配图');
    expect(f.deck.html).not.toContain('data-ai-image');
  });

  it('说过要参考的上传图会传给生图模型；一句话里先改旧页再追加，两件事都做', async () => {
    const pid = await newProject();
    const { Assets } = await import('../src/db');
    const dir = path.join(storage, 'assets', pid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ref.png'), Buffer.concat([Buffer.from(PNG_B64, 'base64'), Buffer.alloc(400)]));
    Assets.create({ projectId: pid, mime: 'image/png', size: 1, text: null, id: `r-${pid}`, filename: '参考.png', stored: 'ref.png', kind: 'image', isReference: true });
    textReply = slide(1, slot('hero-right'));
    const plain = await generate(pid, { prompt: '做一页 AI 平台介绍' });
    expect(imageCalls[0].refs).toBe(0);
    const first = await generate(pid, { prompt: '参考这个图生成一页' });
    expect(imageCalls[0].refs).toBe(1);
    expect(imageCalls[0].prompt).toContain('same main visual motif');
    expect(lastText.system).toContain('【参考图】');
    expect(plain.deck).toBeTruthy();

    const both = await generate(pid, { prompt: '第一页的配图没有参考图好看，第一页结束后需要继续生成第2页，保持风格一致性', currentHtml: first.deck.html });
    expect(both.deck.slideCount).toBe(2);
    expect(both.deck.messages.at(-1).content).toContain('已按要求修改第 1 页');
    expect(both.deck.messages.at(-1).content).toContain('追加新页面');
    expect(imageCalls).toHaveLength(2);
    expect(both.deck.html).not.toContain(first.deck.html.match(/ai-[\w-]+\.\w+/)[0]);
    expect(lastText.system).toContain('排版、配色、背景和内容结构由你自由发挥');
  });

  it('生图接口报错时仍保存排版结果', async () => {
    const pid = await newProject();
    imageFails = true;
    try {
      const g = await generate(pid, { prompt: '做一页介绍' });
      expect(g.deck.html).toContain('fa-solid fa-industry');
      expect(g.deck.html).not.toMatch(/<img|data-ai-image/);
      expect(g.deck.messages.at(-1).content).toMatch(/1 张配图生成失败.*模型服务暂时不可用/);
    } finally {
      imageFails = false;
    }
  });

  it('按大纲逐页生成：带上风格预设、双栏正文、完整素材清单与版式去重，且不混入历史 AI 图', async () => {
    const pid = await newProject(`${'需求背景。'.repeat(400)}\n\n【视觉风格预设：测试风格】主色 #123456`);
    const { Assets, Projects } = await import('../src/db');
    const base = { projectId: pid, mime: null, size: 1, text: null };
    Assets.create({ ...base, id: 'd1', filename: '长文档.md', stored: 'd1.md', kind: 'doc', text: '长'.repeat(9000), isReference: true });
    Assets.create({ ...base, id: 'i1', filename: '现场图.png', stored: 'i1.png', kind: 'image', isReference: true });
    Assets.create({ ...base, id: 'i2', filename: 'AI配图.png', stored: 'ai-i2.png', kind: 'image', isReference: false });
    expect(Projects.get(pid)).toBeTruthy();
    const outline = {
      title: '总标题',
      slides: [
        { layout: 'cover', title: '封面' },
        { layout: 'two-column', title: '对比', left: { heading: '现状', bullets: ['人工巡检'] }, right: { heading: '目标', bullets: ['自动识别'] }, visual: '左右对照', takeaway: '效率提升' },
        { layout: 'closing', title: '谢谢' },
      ],
    };
    textReply = slide(2, '<p>x</p>');
    await generate(pid, { slideIndex: 1, outline, currentHtml: slide(1, '') }, 'generate-slide');
    for (const s of ['测试风格】主色 #123456', '人工巡检', '自动识别', '左右对照', '效率提升', `/assets/${pid}/i1.png`, 'P1=hub', '尽量与最近的 hub 不同']) {
      expect(lastText.user, s).toContain(s);
    }
    expect(lastText.user).not.toContain('ai-i2.png');
  });

  it('大纲校验保留 visual 与 takeaway 字段', async () => {
    const { OutlineSchema } = await import('../src/gen/runner');
    const o = OutlineSchema.parse({ title: 't', slides: [{ layout: 'cards', title: 'a', visual: 'v', takeaway: 'k' }] });
    expect(o.slides[0]).toMatchObject({ visual: 'v', takeaway: 'k' });
  });
});

describe('评审建议换图', () => {
  const old = (pid: string) => slide(1, `<img src="/assets/${pid}/ai-a_old.png"><img src="/assets/${pid}/a_logo.png">`);

  it('能生图时才给换图建议，并说明哪些图是用户提供的', async () => {
    const pid = await newProject();
    await app.inject({ method: 'PATCH', url: `/api/projects/${pid}/canvas`, payload: { html: old(pid), slideCount: 1 } });
    textReply = JSON.stringify({
      sawImage: true, summary: 's', issues: [], look: 'l',
      plan: { kind: 'restyle', title: '方案', detail: 'd', fix: 'f' }, polish: [],
      image: { title: '换成厂站主控室', detail: '丝带和内容无关', fix: '画一座厂站' },
    });
    const review = async () => (await app.inject({ method: 'POST', url: `/api/projects/${pid}/canvas/review`, payload: { image: 'data:image/png;base64,iVBORw0KGgo=', pageNumber: 1, total: 1 } })).json().review;
    expect((await review()).issues.map((x: { severity: string }) => x.severity)).toEqual(['restyle', 'image']);
    textReply = textReply.replace(/"image":\{.*?\}/, '"image":null');
    expect((await review()).issues.map((x: { severity: string }) => x.severity)).toEqual(['restyle']);
  });

  it('勾选换图才生成 1 张；没勾选不生图；失败时保留原页', async () => {
    const pid = await newProject();
    const html = old(pid);
    const run = (prompt: string) => generate(pid, { prompt, currentHtml: html, currentSlide: 0, fixPage: 1 });
    textReply = slide(1, slot('illustration'));
    const ok = await run('第 1 页按评审意见修改：\n【重新配图】换成厂站\n画一座厂站');
    expect(imageCalls).toHaveLength(1);
    expect(lastText.system).toContain('AI 配图占位');
    expect(lastText.user).toContain('不要新旧并存');
    expect(ok.deck.htmlDeck?.html ?? ok.deck.html).toMatch(/ai-a_(?!old)/);

    await run('第 1 页按评审意见修改：\n【需要修正】\n1. 标题小：放大');
    expect(imageCalls).toHaveLength(0);

    imageFails = true;
    try {
      const bad = await run('第 1 页按评审意见修改：\n【重新配图】换成厂站\n画一座厂站');
      expect(bad.deck).toBeUndefined();
      expect(JSON.stringify(bad.events)).toContain('已保留原来的页面');
    } finally {
      imageFails = false;
    }
  });
});
