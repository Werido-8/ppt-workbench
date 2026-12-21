import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Outline, Template } from '@pptw/core';
import { checkDeck, validateDeck } from '@pptw/core';
import type { LlmClient } from '../src/llm';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-freeform-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

// 1x1 valid PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let app: FastifyInstance;
let mockServer: http.Server;
let mockBaseUrl = '';

const sampleTpl: Template = {
  id: 'tpl-free-test',
  name: '蓝白科技风',
  category: '科技',
  description: '测试模板',
  scenarios: ['project-report'],
  tags: [],
  version: 1,
  theme: {
    name: '蓝白科技',
    colors: {
      primary: '1D4ED8',
      secondary: '0EA5E9',
      accent: '06B6D4',
      background: 'F8FAFC',
      surface: 'FFFFFF',
      text: '0F172A',
      textMuted: '64748B',
      line: 'E2E8F0',
    },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
  },
  style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'full', cardStyle: 'filled', cardRadius: 10, sectionStyle: 'primary' },
  master: { elements: [] },
};

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.includes('gemini-3.1-flash-image:generateContent')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: TINY_PNG_B64 } }] } }],
          }),
        );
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

  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: {
      id: 'gemini-mock',
      name: 'Gemini Mock',
      type: 'gemini',
      baseUrl: mockBaseUrl,
      apiKey: 'AIza-test-key',
      models: ['gemini-4-hydrogen', 'gemini-3.1-flash-image'],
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

describe('AI 自由视觉设计引擎与零配置生图素材', () => {
  it('normalizeDesignedSlide 补齐缺失样式、清理 Markdown 符号、自动注入动态页码且不崩溃', async () => {
    const { normalizeDesignedSlide } = await import('../src/gen/aiSlideDesigner');
    const { slide, imageSlots } = normalizeDesignedSlide(
      {
        elements: [
          { type: 'text', role: 'title', x: 56, y: 40, w: 800, h: 48, text: '**五大运行痛点**' },
          {
            type: 'chart',
            chartKind: 'column',
            title: '运维效率提升',
            x: 60,
            y: 160,
            w: 540,
            h: 360,
            categories: ['Q1', 'Q2', 'Q3'],
            series: [{ name: '效率', values: [40, 68, 92] }],
          },
          { type: 'imageSlot', x: 660, y: 160, w: 520, h: 360, prompt: 'modern smart power substation 3d illustration' },
        ],
      },
      { layout: 'image-text', slideIndex: 3, totalSlides: 12, deckTitle: '智能厂站项目介绍' },
    );
    expect(slide.elements.some((e) => e.type === 'text' && e.text === '五大运行痛点')).toBe(true);
    expect(slide.elements.some((e) => e.type === 'chart')).toBe(true);
    expect(slide.elements.some((e) => e.type === 'text' && e.text === '04 / 12')).toBe(true);
    expect(imageSlots).toHaveLength(1);
  });

  it('零配置自动发现 Gemini 生图模型，自由设计整份 Deck 并生成可编辑图片与原生图表', async () => {
    const { designDeckWithAi } = await import('../src/gen/aiSlideDesigner');
    const { resolveImageModel } = await import('../src/gen/imageGen');
    const picked = resolveImageModel();
    expect(picked?.model).toBe('gemini-3.1-flash-image');

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '智能厂站项目介绍', designMode: 'ai-freeform', pageCount: 4 } },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    // 工作台随手 AI 生图接口也可用
    const aiImg = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/ai/image`,
      payload: { prompt: 'smart power station 3d isometric diagram' },
    });
    expect(aiImg.statusCode, JSON.stringify(aiImg.json())).toBe(200);
    expect(aiImg.json().url).toMatch(new RegExp(`^/assets/${pid}/ai-`));

    const mockLlm: LlmClient = {
      label: 'gemini-mock:gemini-4-hydrogen',
      async chat() {
        return JSON.stringify({
          background: { color: 'theme:background' },
          elements: [
            { type: 'text', role: 'title', x: 56, y: 40, w: 900, h: 48, text: '智能厂站项目介绍', style: { fontSize: 28, color: 'theme:text', bold: true } },
            { type: 'shape', shape: 'roundRect', x: 56, y: 140, w: 540, h: 460, fill: 'theme:surface', radius: 12 },
            { type: 'text', role: 'body', x: 80, y: 170, w: 490, h: 380, text: '全面打通规程知识库与设备巡检闭环', style: { fontSize: 15, color: 'theme:text' } },
            { type: 'imageSlot', x: 640, y: 140, w: 580, h: 460, cropShape: 'roundRect', prompt: 'clean 3d enterprise power grid digital twin' },
          ],
          notes: '本页介绍智能厂站核心建设目标。',
        });
      },
    };

    const outline: Outline = {
      title: '智能厂站项目介绍',
      slides: [
        { layout: 'cover', title: '智能厂站项目介绍', subtitle: '数字化运维升级' },
        { layout: 'image-text', title: '五大运行痛点与破局路径', bullets: ['痛点一', '痛点二', '痛点三', '痛点四', '痛点五'] },
      ],
    };

    const res = await designDeckWithAi(sampleTpl, outline, {
      projectId: pid,
      llm: mockLlm,
      refs: [],
      images: [],
    });

    expect(res.fallbackSlides).toEqual([]);
    expect(res.generatedImages).toBe(2);
    expect(res.deck.slides[0].elements.some((e) => e.type === 'image' && e.src.startsWith(`/assets/${pid}/ai-`))).toBe(true);
    expect(validateDeck(res.deck)).toEqual([]);
    expect(() => checkDeck(res.deck)).not.toThrow();
  });
});
