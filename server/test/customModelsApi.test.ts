import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-models-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;
let mockServer: http.Server;
let mockBaseUrl = '';
let mockRootUrl = '';

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        if (req.headers.authorization !== 'Bearer sk-silicon-secret-987654') {
          res.writeHead(401);
          return res.end('{"error":"invalid api key"}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            data: [
              { id: 'Qwen/Qwen2.5-72B-Instruct' },
              { id: 'deepseek-ai/DeepSeek-V3' },
              { id: 'Pro/deepseek-ai/DeepSeek-R1' },
            ],
          }),
        );
      }
      if ((req.url === '/v1beta/models' || req.url?.startsWith('/v1beta/models?')) && req.method === 'GET') {
        if (req.headers['x-goog-api-key'] !== 'AIza-gemini-test-key') {
          res.writeHead(401);
          return res.end('{"error":{"message":"invalid gemini key"}}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            models: [
              { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
              { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
            ],
          }),
        );
      }
      if (req.url === '/v1beta/models/gemini-2.5-flash:generateContent' && req.method === 'POST') {
        if (req.headers['x-goog-api-key'] !== 'AIza-gemini-test-key') {
          res.writeHead(401);
          return res.end('{"error":"invalid gemini key"}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '正常' }] } }] }));
      }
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
      if (addr && typeof addr === 'object') {
        mockRootUrl = `http://127.0.0.1:${addr.port}`;
        mockBaseUrl = `${mockRootUrl}/v1`;
      }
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

  it('支持根据 Key 拉取 OpenAI 兼容模型列表，以及原生 Gemini 协议拉取与连通测试', async () => {
    // 1. OpenAI 兼容接口根据 Key 刷新模型列表
    const discOpenai = await app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: {
        type: 'openai',
        baseUrl: mockBaseUrl,
        apiKey: 'sk-silicon-secret-987654',
      },
    });
    expect(discOpenai.statusCode).toBe(200);
    const list1 = discOpenai.json().models as { id: string }[];
    expect(list1.map((m) => m.id)).toContain('Pro/deepseek-ai/DeepSeek-R1');

    // 2. Gemini 原生 v1beta 接口拉取模型（应过滤仅 embedding 模型并去掉 models/ 前缀）
    const geminiBase = `${mockRootUrl}/v1beta`;
    const discGemini = await app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: {
        type: 'gemini',
        baseUrl: geminiBase,
        apiKey: 'AIza-gemini-test-key',
      },
    });
    expect(discGemini.statusCode).toBe(200);
    const gemIds = (discGemini.json().models as { id: string }[]).map((m) => m.id);
    expect(gemIds).toContain('gemini-2.5-flash');
    expect(gemIds).toContain('gemini-2.5-pro');
    expect(gemIds).not.toContain('text-embedding-004');

    // 3. 保存 Gemini 供应商、不传 apiKey 复用已存密钥再次刷新、并测试 generateContent 连通
    const saveGem = await app.inject({
      method: 'POST',
      url: '/api/models/providers',
      payload: {
        id: 'gemini',
        name: 'Google Gemini',
        type: 'gemini',
        baseUrl: geminiBase,
        apiKey: 'AIza-gemini-test-key',
        models: ['gemini-2.5-flash'],
        jsonMode: true,
        setAsDefault: true,
      },
    });
    expect(saveGem.statusCode).toBe(200);

    const discSaved = await app.inject({
      method: 'POST',
      url: '/api/models/discover',
      payload: { id: 'gemini', type: 'gemini', baseUrl: geminiBase },
    });
    expect(discSaved.statusCode).toBe(200);
    expect((discSaved.json().models as { id: string }[]).map((m) => m.id)).toContain('gemini-2.5-flash');

    const pingGem = await app.inject({
      method: 'POST',
      url: '/api/models/test',
      payload: { ref: 'gemini:gemini-2.5-flash' },
    });
    expect(pingGem.statusCode).toBe(200);
    expect(pingGem.json().ok).toBe(true);
    expect(pingGem.json().reply).toBe('正常');
  });

  it('转发地址只返回打码结果；原样传回沿用旧地址，填写新地址则覆盖', async () => {
    const { loadModelConfig, maskBaseUrl } = await import('../src/llm');
    const secret = 'a1b2c3d4'.repeat(6);
    const full = `https://gemini-relay-123.asia-southeast1.run.app/${secret}/v1beta`;
    const save = (baseUrl: string) =>
      app.inject({ method: 'POST', url: '/api/models/providers', payload: { id: 'relay', type: 'gemini', baseUrl, apiKey: 'AIza-test-key', models: ['gemini-helium'] } });
    const stored = () => loadModelConfig().providers.find((p) => p.id === 'relay')!.baseUrl;

    const first = await save(full);
    const masked = first.json().provider.baseUrl as string;
    expect(masked).toBe('https://gemini-relay••••••/v1beta');
    expect((await app.inject({ method: 'GET', url: '/api/config' })).body).not.toContain(secret);

    expect((await save(masked)).statusCode).toBe(200);
    expect(stored()).toBe(full);
    expect((await save('https://gemini••••••/v1beta')).statusCode).toBe(400);
    expect(stored()).toBe(full);
    await save(`https://other.example.com/${secret}/v1beta`);
    expect(stored()).toContain('other.example.com');

    expect(maskBaseUrl('https://generativelanguage.googleapis.com/v1beta', 'gemini')).toBe('https://generativelanguage.googleapis.com/v1beta');
    expect(maskBaseUrl('https://api.siliconflow.cn/v1', 'openai')).toBe('https://api.siliconflow.cn/v1');
    expect(maskBaseUrl(`https://x.com/v1/${secret}`, 'openai')).not.toContain('a1b2');
    await app.inject({ method: 'DELETE', url: '/api/models/providers/relay' });
  });
});
