import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Deck, Template } from '@pptw/core';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-ai-enh-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;
let mockServer: http.Server;
let mockRoot = '';
let lastGeminiBody: Record<string, unknown> | null = null;
let lastOpenaiPrompt = '';

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.includes(':generateContent')) {
        lastGeminiBody = JSON.parse(body);
        return res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '正常' }] } }],
          }),
        );
      }
      if (req.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as { messages: { role: string; content: string }[] };
        const userText = parsed.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
        lastOpenaiPrompt = userText;
        if (parsed.messages[0]?.content.includes('精准排版与填槽')) {
          const m = userText.match(/页面所有可精简\/可调整元素.*：\n([\s\S]*)$/);
          const els = m ? (JSON.parse(m[1]) as { id: string; slotId?: string; name?: string }[]) : [];
          const emptyId = els.find((e) => e.name === '空胶囊')?.id ?? 'e_unused_pill';
          const keptId = els.find((e) => e.slotId === 'slot_item_1')?.id ?? 'e_kept_card';
          return res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      slots: { slot_title: '核心目标', slot_item_1: '保留项一' },
                      removeIds: [emptyId],
                      adjust: [{ id: keptId, w: 500 }],
                    }),
                  },
                },
              ],
            }),
          );
        }
        if (parsed.messages[0]?.content.includes('PPT 质量与错别字检查')) {
          return res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      issues: [
                        {
                          slideId: 's1',
                          slideIndex: 0,
                          elementId: 'e_typo',
                          severity: 'high',
                          code: 'typo',
                          message: '错别字：「配电往」应为「配电网」',
                          fix: { before: '配电往', after: '配电网' },
                        },
                        {
                          slideId: 's1',
                          slideIndex: 0,
                          severity: 'medium',
                          code: 'consistency',
                          message: '标题年份「2026」与正文「2024」口径不一致',
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
          );
        }
        return res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    summary: '已删除空白锁定矩形',
                    ops: [{ op: 'remove_element', slideId: 's1', elementId: 'e_locked_box' }],
                  }),
                },
              },
            ],
          }),
        );
      }
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address();
      if (addr && typeof addr === 'object') mockRoot = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await signIn(app);
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('AI 模板动态精简、附件对话与推理深度配置', () => {
  it('支持在配置页设置推理深度并在 Gemini 请求中生效', async () => {
    const addGem = await app.inject({
      method: 'POST',
      url: '/api/models/providers',
      payload: {
        id: 'gem-r',
        name: 'Gemini Reasoning',
        type: 'gemini',
        baseUrl: `${mockRoot}/v1beta`,
        apiKey: 'AIza-test-key',
        models: ['gemini-4-hydrogen'],
        reasoningEffort: 'high',
        setAsDefault: true,
      },
    });
    expect(addGem.statusCode).toBe(200);
    expect(addGem.json().provider.reasoningEffort).toBe('high');

    const cfg = (await app.inject({ method: 'GET', url: '/api/config' })).json();
    expect(cfg.providers[0].reasoningEffort).toBe('high');

    const ping = await app.inject({
      method: 'POST',
      url: '/api/models/test',
      payload: { ref: 'gem-r:gemini-4-hydrogen' },
    });
    expect(ping.statusCode).toBe(200);
    expect((lastGeminiBody as { generationConfig?: { thinkingConfig?: { thinkingLevel?: string } } })?.generationConfig?.thinkingConfig?.thinkingLevel).toBe('HIGH');

    const rt = await app.inject({
      method: 'PUT',
      url: '/api/models/routing',
      payload: { routing: { default: 'gem-r:gemini-4-hydrogen', reasoning: 'low' } },
    });
    expect(rt.statusCode).toBe(200);
    expect(rt.json().reasoningEffort).toBe('low');
  });

  it('AI 在页面作用域可删除 locked 模板元素，且透传剪贴板文字/附件上下文', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/models/providers',
      payload: {
        id: 'oa-edit',
        name: 'OpenAI Edit',
        type: 'openai',
        baseUrl: `${mockRoot}/v1`,
        apiKey: 'sk-test-edit',
        models: ['mock-editor'],
        setAsDefault: true,
      },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/models/routing',
      payload: { routing: { default: 'oa-edit:mock-editor', edit: 'oa-edit:mock-editor' } },
    });

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { blank: true, title: '测试项目' },
    });
    const pid = cr.json().id as string;

    const deck: Deck = {
      id: pid,
      title: '测试',
      theme: {
        name: 'T',
        colors: { primary: '112233', secondary: '223344', accent: 'FF6600', background: 'FFFFFF', surface: 'F5F6F8', text: '111111', textMuted: '666666', line: 'DDDDDD' },
        fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
      },
      slides: [
        {
          id: 's1',
          elements: [
            { id: 'e_locked_box', type: 'shape', shape: 'roundRect', x: 100, y: 100, w: 200, h: 60, fill: 'EEF2F8', locked: true, name: 'Rounded Rectangle 17' },
          ],
        },
      ],
    };

    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/ai/edit`,
      payload: {
        scope: { type: 'slide', slideId: 's1' },
        instruction: '删除空白胶囊',
        deck,
        attachments: [
          { filename: '剪贴板笔记.txt', kind: 'text', excerpt: '剪贴板附带的真实数据：Q4 增长 28%' },
          { filename: '图表.png', kind: 'image', url: `/assets/${pid}/chart.png` },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const j = res.json();
    expect(j.rejected).toEqual([]);
    expect(j.ops).toHaveLength(1);
    expect(j.ops[0]).toMatchObject({ op: 'remove_element', slideId: 's1', elementId: 'e_locked_box' });
    expect(lastOpenaiPrompt).toContain('Q4 增长 28%');
    expect(lastOpenaiPrompt).toContain(`/assets/${pid}/chart.png`);
  });

  it('原生模板生成时支持根据 removeIds 与 adjust 动态清理多余空白元素并调整宽度', async () => {
    const { fillSingleNativeSlide } = await import('../src/gen/nativeFill');
    const { getLlm } = await import('../src/llm');
    const llm = getLlm('default');
    const tpl: Template = {
      id: 't-dyn',
      name: 'Dyn',
      category: '导入',
      description: 'test',
      tags: [],
      scenarios: [],
      version: 1,
      kind: 'native-pptx',
      theme: {
        name: 'T',
        colors: { primary: '112233', secondary: '223344', accent: 'FF6600', background: 'FFFFFF', surface: 'F5F6F8', text: '111111', textMuted: '666666', line: 'DDDDDD' },
        fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
      },
      style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'band', cardStyle: 'filled', cardRadius: 8, sectionStyle: 'tint' },
      master: { elements: [] },
      nativeSlides: [
        {
          index: 0,
          name: '内容页',
          archetype: 'cards',
          description: '卡片',
          slots: [
            { slotId: 'slot_title', ooxmlId: 'ox1', kind: 'text', role: 'title', maxChars: 30, sampleText: '标题' },
            { slotId: 'slot_item_1', ooxmlId: 'ox2', kind: 'text', role: 'body', maxChars: 80, sampleText: '项1' },
          ],
          slide: {
            id: 'proto_s',
            elements: [
              { id: 'e_t', ooxmlId: 'ox1', slotId: 'slot_title', type: 'text', role: 'title', x: 60, y: 40, w: 600, h: 40, text: '标题', style: { fontSize: 24, color: '111111' } },
              { id: 'e_kept_card', ooxmlId: 'ox2', slotId: 'slot_item_1', type: 'shape', shape: 'roundRect', x: 60, y: 140, w: 220, h: 60, fill: 'EEF2F8', text: '项1', locked: true, style: { fontSize: 14, color: '111111' } },
              { id: 'e_unused_pill', type: 'shape', shape: 'roundRect', x: 320, y: 140, w: 220, h: 60, fill: 'EEF2F8', locked: true, name: '空胶囊' },
            ],
          },
        },
      ],
    };

    const filled = await fillSingleNativeSlide(tpl, 0, { layout: 'cards', title: '核心目标', items: [{ title: '保留项一' }] }, { llm, deckTitle: '测试' });
    expect(filled.elements.some((e) => e.name === '空胶囊')).toBe(false);
    const kept = filled.elements.find((e) => e.ooxmlId === 'ox2');
    expect(kept?.w).toBe(500);
  });

  it('支持 AI 错别字与前后口径一致性检查（POST /api/projects/:id/check?ai=1）', async () => {
    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { blank: true, title: '错别字检查测试' },
    });
    const pid = cr.json().id as string;
    const deck: Deck = {
      id: pid,
      title: '测试',
      theme: {
        name: 'T',
        colors: { primary: '112233', secondary: '223344', accent: 'FF6600', background: 'FFFFFF', surface: 'F5F6F8', text: '111111', textMuted: '666666', line: 'DDDDDD' },
        fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
      },
      slides: [
        {
          id: 's1',
          elements: [
            { id: 'e_typo', type: 'text', x: 80, y: 80, w: 500, h: 60, text: '配电往2026建设与2024规划', style: { fontSize: 18, color: '111111' } },
          ],
        },
      ],
    };
    const r = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/check?ai=1`,
      payload: { deck },
    });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.aiIssues).toHaveLength(2);
    expect(j.aiIssues[0].fix).toEqual({ before: '配电往', after: '配电网' });
  });
});
