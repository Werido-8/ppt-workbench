import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Deck } from '@pptw/core';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-htmlcanvas-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let app: FastifyInstance;
let mockServer: http.Server;
let mockBaseUrl = '';

const SAMPLE_SLIDE_HTML = `\`\`\`html
<div class="slide-container active" id="slide1" style="width:1280px;height:720px;background:#fafcfb;display:flex;flex-direction:column;padding:32px;">
  <h1 contenteditable="true" style="font-size:32px;font-weight:900;color:#0f172a;">本体：让人工智能理解真实的生产业务</h1>
  <p contenteditable="true" style="font-size:14px;color:#475569;">统一建模设备、系统、关联关系和专业规则。</p>
  <svg viewBox="0 0 120 80" width="120" height="80" xmlns="http://www.w3.org/2000/svg"><circle cx="60" cy="40" r="30" fill="#047857"/></svg>
</div>
\`\`\``;

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        const thoughtChunk = JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: '分析图片与版式结构…' }] } }] });
        const textChunk = JSON.stringify({
          candidates: [{ content: { parts: [{ text: SAMPLE_SLIDE_HTML }] } }],
          usageMetadata: { promptTokenCount: 2000, cachedContentTokenCount: 500, candidatesTokenCount: 1000, thoughtsTokenCount: 400, totalTokenCount: 3400 },
        });
        res.write(`data: ${thoughtChunk}\n\n`);
        res.write(`data: ${textChunk}\n\n`);
        return res.end();
      }
      if (req.url?.includes(':generateContent')) {
        const parsed = JSON.parse(body) as { systemInstruction?: { parts?: { text?: string }[] } };
        const sys = parsed.systemInstruction?.parts?.map((p) => p.text).join('\n') ?? '';
        const textOut = sys.includes('局部修改专家')
          ? '```html\n<h1 contenteditable="true" style="font-size:34px;font-weight:900;color:#047857;">本体</h1>\n```'
          : SAMPLE_SLIDE_HTML;
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: textOut }] } }] }));
      }
      res.writeHead(404);
      res.end('{}');
    });
  });

  await new Promise<void>((r) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address() as { port: number };
      mockBaseUrl = `http://127.0.0.1:${addr.port}/v1beta`;
      r();
    });
  });

  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await signIn(app);

  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: {
      id: 'gemini-canvas-mock',
      name: 'Gemini Canvas Mock',
      type: 'gemini',
      baseUrl: mockBaseUrl,
      apiKey: 'AIza-canvas-test',
      models: ['gemini-helium'],
      jsonMode: true,
      setAsDefault: true,
    },
  });
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((r) => mockServer?.close(() => r()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('Gemini 同款 AI 直出 HTML 幻灯片画布闭环', () => {
  it('parseHtmlSlides 清理 script、提取标题与多页数量', async () => {
    const { parseHtmlSlides } = await import('../src/gen/htmlSlideCanvas');
    const parsed = parseHtmlSlides(
      '```html\n<style>.x{color:red}</style><div class="slide-container" id="slide1"><h1>演示标题</h1><script>alert(1)</script></div><div class="slide-container" id="slide2"><h2>第二页</h2></div>\n```',
    );
    expect(parsed.title).toBe('演示标题');
    expect(parsed.slideCount).toBe(2);
    expect(parsed.headCss).toContain('.x{color:red}');
    expect(parsed.slidesHtml).not.toContain('<script');

    // 未闭合围栏也能干净剥离，绝不泄漏 ```html 到画面
    const unclosed = parseHtmlSlides('```html\n<div class="slide-container" id="slide2"><h1>第二页</h1></div>');
    expect(unclosed.slidesHtml).not.toContain('```');
    expect(unclosed.slideCount).toBe(1);
  });

  it('追加第二页走增量拼接、指定第N页重绘走定向替换，自动修复未闭合截断页并支持版本回退', async () => {
    const { detectCanvasIntent, splitBalancedSlides } = await import('../src/gen/htmlSlideCanvas');
    expect(detectCanvasIntent('我需要继续生成第二页，参考这个图吧', 1)).toEqual({ mode: 'append' });
    expect(detectCanvasIntent('第二页ppt重新生成，参考配图', 2)).toEqual({ mode: 'replace', pageNumber: 2 });
    expect(detectCanvasIntent('第二页的背景图换一张', 2)).toEqual({ mode: 'background', pageNumber: 2 });
    expect(detectCanvasIntent('调整下第二页标题，换一换', 2)).toEqual({ mode: 'text-patch', pageNumber: 2 });
    expect(detectCanvasIntent('把第二页标题改简短一点', 2)).toEqual({ mode: 'text-patch', pageNumber: 2 });
    expect(detectCanvasIntent('第 2 页重新生成，优化视觉排版', 2)).toEqual({ mode: 'replace', pageNumber: 2 });
    expect(detectCanvasIntent('重新生成整份幻灯片', 2)).toEqual({ mode: 'deck' });

    // 验证即使历史数据里混入了 ```html 且第 2 页未闭合 </div>，拆分器也能自动清理并补齐闭合
    const repaired = splitBalancedSlides(
      '```html\n<div class="slide-container" id="slide1"><div>第一页</div></div>\n<div class="slide-container" id="slide2"><div>半截第二页',
    );
    expect(repaired).toHaveLength(2);
    expect(repaired[0]).not.toContain('```');
    expect(repaired[1].endsWith('</div></div>')).toBe(true);

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '流水线版本测试' } },
    });
    const pid = cr.json().id as string;

    // V1: 首次生成
    const g1 = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/generate`,
      payload: { prompt: '生成第一页本体介绍' },
    });
    expect(g1.statusCode).toBe(200);
    const p1 = (await app.inject({ method: 'GET', url: `/api/projects/${pid}` })).json();
    expect(p1.htmlDeck.versions).toHaveLength(1);
    const v1Id = p1.htmlDeck.versions[0].id as string;

    // V2: 追加第二页（增量模式，不重写第一页）
    const g2 = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/generate`,
      payload: {
        prompt: '继续生成第二页，展示业务价值',
        currentHtml: p1.htmlDeck.html,
        currentHeadCss: p1.htmlDeck.headCss,
      },
    });
    expect(g2.statusCode).toBe(200);
    expect(g2.body).toContain('"focusSlideIndex":1');

    const p2 = (await app.inject({ method: 'GET', url: `/api/projects/${pid}` })).json();
    expect(p2.htmlDeck.slideCount).toBe(2);
    expect(p2.htmlDeck.versions).toHaveLength(2);
    expect(p2.htmlDeck.versions[1].action).toBe('append');

    // 回退至 V1
    const rest = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/versions/${v1Id}/restore`,
    });
    expect(rest.statusCode).toBe(200);
    expect(rest.json().htmlDeck.slideCount).toBe(1);
    expect(rest.json().htmlDeck.activeVersionId).toBe(v1Id);
  });

  it('直出流式生成 -> 任意元素局部 Patch -> 原地保存 -> 转入工作台 Deck -> 导出可编辑 PPTX', async () => {
    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '根据图片生成一页pptx文件' } },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    // 1) 直出生成（SSE）
    const genRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/generate`,
      payload: { prompt: '根据图片生成一页本体介绍幻灯片' },
    });
    expect(genRes.statusCode).toBe(200);
    expect(genRes.body).toContain('"type":"result"');
    expect(genRes.body).toContain('本体：让人工智能理解真实的生产业务');

    // 验证已持久化到项目列表与详情
    const projRes = await app.inject({ method: 'GET', url: `/api/projects/${pid}` });
    expect(projRes.statusCode).toBe(200);
    expect(projRes.json().htmlDeck?.slideCount).toBe(1);
    expect(projRes.json().htmlDeck?.title).toBe('本体：让人工智能理解真实的生产业务');

    const listRes = await app.inject({ method: 'GET', url: '/api/projects' });
    const summary = (listRes.json() as { id: string; isHtmlCanvas?: boolean }[]).find((x) => x.id === pid);
    expect(summary?.isHtmlCanvas).toBe(true);

    // 2) 选中任意元素发起局部精改
    const patchRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/patch`,
      payload: {
        slideHtml: projRes.json().htmlDeck.html,
        elementHtml: '<h1 contenteditable="true">本体：让人工智能理解真实的生产业务</h1>',
        elementLabel: '标题文本',
        instruction: '调整标题为本体',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().mode).toBe('element');
    expect(patchRes.json().html).toContain('>本体</h1>');

    // 3) 原地修改后保存
    const saveRes = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${pid}/canvas`,
      payload: {
        title: '本体',
        html: projRes.json().htmlDeck.html.replace('本体：让人工智能理解真实的生产业务', '本体'),
        slideCount: 1,
      },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.json().htmlDeck.title).toBe('本体');

    // 4) DOM 提取 Deck 转入三栏工作台（内联 PNG 自动落盘为项目资产）
    const convertedDeck: Deck = {
      id: pid,
      title: '本体',
      theme: {
        name: 'AI 直出主题',
        colors: {
          primary: '047857',
          secondary: '0EA5E9',
          accent: '047857',
          background: 'FAFCFB',
          surface: 'FFFFFF',
          text: '0F172A',
          textMuted: '64748B',
          line: 'E2E8F0',
        },
        fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
      },
      templateId: 'html-canvas',
      slides: [
        {
          id: 's1',
          layout: 'cover',
          showMaster: false,
          background: { color: 'FAFCFB' },
          elements: [
            { id: 'e1', type: 'text', role: 'title', x: 36, y: 40, w: 600, h: 48, text: '本体', style: { fontSize: 24, color: '0F172A', bold: true } },
            { id: 'e2', type: 'image', role: 'image', x: 36, y: 140, w: 360, h: 240, src: `data:image/png;base64,${TINY_PNG_B64}`, fit: 'contain' },
          ],
        },
      ],
    };
    const toDeckRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/canvas/to-deck`,
      payload: { deck: convertedDeck },
    });
    expect(toDeckRes.statusCode, JSON.stringify(toDeckRes.json())).toBe(200);
    const savedImg = toDeckRes.json().deck.slides[0].elements[1];
    expect(savedImg.src).toMatch(new RegExp(`^/assets/${pid}/svg_.*\\.png$`));

    // 5) 直接导出可编辑 PPTX 二进制
    const expRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/export-deck.pptx`,
      payload: { deck: convertedDeck },
    });
    expect(expRes.statusCode).toBe(200);
    expect(expRes.rawPayload.slice(0, 2).toString('utf8')).toBe('PK');

    // 6) 验证助手消息记录了真实 token 与费用估算
    const assistantMsg = projRes.json().htmlDeck.messages.find((m: { role: string }) => m.role === 'assistant');
    expect(assistantMsg?.usage?.totalTokens).toBe(3400);
    expect(assistantMsg?.usage?.cachedTokens).toBe(500);
    expect(assistantMsg?.usage?.thoughtTokens).toBe(400);
    // gemini-helium: (1500*1.5 + 500*0.075 + (1000+400)*7.5) / 1e6 = 0.012788
    expect(assistantMsg?.usage?.estimatedCostUsd).toBeCloseTo(0.012788, 6);
  });

  it('llmPricing 精准处理缓存去重、思考输出、图片输出 4 倍单价与 gemini-3.8-flash 调价规则', async () => {
    const { buildGeminiUsage } = await import('../src/llmPricing');

    // 1) gemini-nano-banana-3：图片 1120 * $30 + 文本 316 * $7.5 + 思考 872 * $7.5 = $0.04251（仅输出侧）
    const imgUsage = buildGeminiUsage('gemini:gemini-nano-banana-3', {
      promptTokenCount: 0,
      candidatesTokenCount: 1436,
      thoughtsTokenCount: 872,
      candidatesTokensDetails: [
        { modality: 'IMAGE', tokenCount: 1120 },
        { modality: 'TEXT', tokenCount: 316 },
      ],
      totalTokenCount: 2308,
    });
    expect(imgUsage?.imageOutputTokens).toBe(1120);
    expect(imgUsage?.textOutputTokens).toBe(316);
    expect(imgUsage?.thoughtTokens).toBe(872);
    expect(imgUsage?.estimatedCostUsd).toBeCloseTo(0.04251, 5);

    // 2) gemini-3.8-flash：2026 年底前 vs 2027-01-01 起单价翻倍
    const meta = { promptTokenCount: 1_000_000, cachedContentTokenCount: 200_000, candidatesTokenCount: 500_000, thoughtsTokenCount: 500_000 };
    const u2026 = buildGeminiUsage('gemini-3.8-flash', meta, new Date('2026-12-22T00:00:00Z'));
    const u2027 = buildGeminiUsage('gemini-3.8-flash', meta, new Date('2027-01-01T00:00:00Z'));
    expect(u2026?.estimatedCostUsd).toBeCloseTo(0.8 * 0.75 + 0.2 * 0.075 + 1.0 * 3.75, 5);
    expect(u2027?.estimatedCostUsd).toBeCloseTo(0.8 * 1.5 + 0.2 * 0.15 + 1.0 * 7.5, 5);

    // 3) 未收录单价的模型仍保留 token 明细，但不强行估算错误价格
    const unknown = buildGeminiUsage('custom-local-model', { promptTokenCount: 1000, candidatesTokenCount: 500 });
    expect(unknown?.totalTokens).toBe(1500);
    expect(unknown?.pricingMatched).toBe(false);
    expect(unknown?.estimatedCostUsd).toBeNull();
  });
});
