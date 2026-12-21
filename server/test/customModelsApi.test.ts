import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-models-'));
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
      if (req.headers.authorization !== 'Bearer sk-silicon-secret-987654') {
        res.writeHead(401);
        return res.end('{"error":"invalid api key"}');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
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
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* ignore Windows file locks */
  }
});

describe('自定义模型供应商与页面级配置（无内置预设、生产默认）', () => {
  it('默认启动不含内置模型供应商，不返回明文密钥', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/config' });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.providers).toEqual([]);
    expect(j.activeModel).toBeNull();
  });

  it('支持在页面新增硅基流动等自定义供应商并脱敏返回密钥', async () => {
    const add = await app.inject({
      method: 'POST',
      url: '/api/models/providers',
      payload: {
        id: 'siliconflow',
        name: '硅基流动 SiliconFlow',
        type: 'openai',
        baseUrl: mockBaseUrl,
        apiKey: 'sk-silicon-secret-987654',
        models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
        jsonMode: true,
        setAsDefault: true,
      },
    });
    expect(add.statusCode).toBe(200);

    const cfg = await app.inject({ method: 'GET', url: '/api/config' });
    expect(cfg.statusCode).toBe(200);
    expect(cfg.body).not.toContain('sk-silicon-secret-987654');
    const j = cfg.json();
    expect(j.providers).toHaveLength(1);
    expect(j.providers[0].id).toBe('siliconflow');
    expect(j.providers[0].configured).toBe(true);
    expect(j.providers[0].keyPreview).toContain('sk-s');
    expect(j.activeModel).toBe('siliconflow:Qwen/Qwen2.5-72B-Instruct');

    // 测试连通性（走本地 mock LLM）
    const ping = await app.inject({
      method: 'POST',
      url: '/api/models/test',
      payload: { ref: 'siliconflow:Qwen/Qwen2.5-72B-Instruct' },
    });
    expect(ping.statusCode).toBe(200);
    expect(ping.json().ok).toBe(true);
  });

  it('支持编辑保留原密钥、切换默认路由及删除供应商', async () => {
    // 再次保存时不传 apiKey，应保留原密钥
    const upd = await app.inject({
      method: 'POST',
      url: '/api/models/providers',
      payload: {
        id: 'siliconflow',
        name: '硅基流动（已更新）',
        type: 'openai',
        baseUrl: mockBaseUrl,
        models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
        jsonMode: true,
      },
    });
    expect(upd.statusCode).toBe(200);

    const rt = await app.inject({
      method: 'PUT',
      url: '/api/models/routing',
      payload: { routing: { default: 'siliconflow:deepseek-ai/DeepSeek-V3', outline: 'siliconflow:Qwen/Qwen2.5-72B-Instruct' } },
    });
    expect(rt.statusCode).toBe(200);
    expect(rt.json().activeModel).toBe('siliconflow:deepseek-ai/DeepSeek-V3');

    const del = await app.inject({ method: 'DELETE', url: '/api/models/providers/siliconflow' });
    expect(del.statusCode).toBe(200);
    const after = (await app.inject({ method: 'GET', url: '/api/config' })).json();
    expect(after.providers).toEqual([]);
    expect(after.activeModel).toBeNull();
  });
});
