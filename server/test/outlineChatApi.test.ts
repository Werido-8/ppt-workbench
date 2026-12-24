import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-ochat-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;
let mockServer: http.Server;
let mockBaseUrl = '';

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404);
        return res.end('{}');
      }
      const parsed = JSON.parse(body) as { messages: { role: string; content: string }[] };
      const userMsg = parsed.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
      res.writeHead(200, { 'content-type': 'application/json' });
      if (userMsg.includes('天气') || userMsg.includes('快排')) {
        return res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    refused: true,
                    reply: '抱歉，本助手仅协助当前 PPT 项目的大纲与汇报内容调整，暂不回答天气或通用编程问题。',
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
                  refused: false,
                  reply: '已按分管领导受众定位调整第 2 页为对比结构。',
                  updatedPages: [2],
                  outline: {
                    title: '配电网智能运维汇报',
                    slides: [
                      { layout: 'cover', title: '配电网智能运维汇报', subtitle: '面向分管领导汇报' },
                      {
                        layout: 'two-column',
                        title: '现状痛点与目标成效对比',
                        left: { heading: '现状痛点', bullets: ['人工巡检耗时'] },
                        right: { heading: '建设目标', bullets: ['AI 预警秒级响应'] },
                      },
                      { layout: 'closing', title: '谢谢' },
                    ],
                  },
                }),
              },
            },
          ],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address();
      if (addr && typeof addr === 'object') mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
      resolve();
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
      id: 'mock-ochat',
      name: 'Mock',
      type: 'openai',
      baseUrl: mockBaseUrl,
      apiKey: 'sk-test-123456',
      models: ['mock-chat'],
      jsonMode: true,
      setAsDefault: true,
    },
  });
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* ignore Windows SQLite lock */
  }
});

describe('大纲互动精修对话（主题强约束）与生成打断', () => {
  it('拒绝回答与当前 PPT/主题无关的问题且不篡改大纲，支持围绕主题修改并持久化大纲', async () => {
    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        brief: { topic: '配电网智能运维汇报', scenario: 'project-report', pageCount: 3 },
      },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    const initialOutline = {
      title: '配电网智能运维汇报',
      slides: [
        { layout: 'cover', title: '配电网智能运维汇报' },
        { layout: 'bullets', title: '现状分析', bullets: ['点1'] },
        { layout: 'closing', title: '谢谢' },
      ],
    };
    await app.inject({ method: 'PATCH', url: `/api/projects/${pid}`, payload: { outline: initialOutline } });

    // 1) 无关问题必须拒绝
    const off = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/outline/chat`,
      payload: { message: '今天北京天气怎么样，顺便写个快排代码', outline: initialOutline },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().refused).toBe(true);
    expect(off.json().outline).toBeUndefined();

    // 2) 围绕当前主题与 PPT 的回复调整大纲并落库
    const on = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/outline/chat`,
      payload: { message: '受众是分管领导，把第2页改成左右对比结构', outline: initialOutline },
    });
    expect(on.statusCode).toBe(200);
    expect(on.json().refused).toBe(false);
    expect(on.json().updatedPages).toEqual([2]);
    expect(on.json().outline.slides[1].layout).toBe('two-column');

    const proj = (await app.inject({ method: 'GET', url: `/api/projects/${pid}` })).json();
    expect(proj.outline.slides[1].layout).toBe('two-column');

    // 3) 打断生成接口可用
    const cancel = await app.inject({ method: 'POST', url: `/api/projects/${pid}/generate/cancel` });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().ok).toBe(true);

    // 4) 允许主题留空建项（由 AI 提炼正式标题），并在无大纲状态下通过互动对话框直接补充生成大纲
    const noTopic = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: {
        brief: { topic: '', requirements: '生成一份厂站项目介绍的ppt吧', scenario: 'project-report', pageCount: 3 },
      },
    });
    expect(noTopic.statusCode).toBe(200);
    const pid2 = noTopic.json().id as string;
    const genFromChat = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid2}/outline/chat`,
      payload: { message: '厂站主要是智能化监控改造，重点讲成果与验收', outline: null },
    });
    expect(genFromChat.statusCode).toBe(200);
    expect(genFromChat.json().outline.title).toBe('配电网智能运维汇报');
  });
});
