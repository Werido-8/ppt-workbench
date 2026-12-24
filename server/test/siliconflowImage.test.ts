import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-sfimg-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
delete process.env.PPTW_IMAGE_WATERMARK;
process.env.LOG_LEVEL = 'silent';

// 只需要文件头正确即可识别为 JPEG
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x03, 0xa0, 0x06, 0x80]), Buffer.alloc(120)]);
let app: FastifyInstance;
let mock: http.Server;
let origin = '';
let calls: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
let replies: { status: number; body: string }[] = [];
let sf: typeof import('../src/gen/siliconflowImage');

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/file') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(JPEG);
      }
      if (req.url !== '/v1/images/generations') {
        res.writeHead(404);
        return res.end('"404 page not found"');
      }
      calls.push({ headers: req.headers, body: JSON.parse(raw) });
      const r = replies.shift() ?? { status: 200, body: JSON.stringify({ images: [{ url: `${origin}/file` }], timings: { inference: 1 }, seed: 1 }) };
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(r.body);
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
  app = await (await import('../src/index')).buildApp();
  await app.ready();
  await signIn(app);
  sf = await import('../src/gen/siliconflowImage');
  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: { id: 'siliconflow', name: '硅基流动', type: 'openai', baseUrl: `${origin}/v1`, apiKey: 'k', models: ['moonshotai/Kimi-K2.7-Code', 'Qwen/Qwen-Image-Edit-2509', 'Qwen/Qwen-Image'], setAsDefault: true },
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
  replies = [];
  delete process.env.PPTW_IMAGE_WATERMARK;
});

const direct = (model: string, refs: { mimeType: string; dataBase64: string }[] = []) =>
  sf.siliconFlowImage({
    provider: { id: 'siliconflow', type: 'openai', baseUrl: `${origin}/v1`, models: [] } as never,
    model,
    key: 'k',
    prompt: 'p',
    aspectRatio: '16:9',
    refs: refs as never,
    signal: AbortSignal.timeout(5000),
    retryDelays: [5, 5],
  });

describe('硅基流动配图', () => {
  it.each([
    ['Qwen/Qwen-Image', '16:9', '1664x928'],
    ['Qwen/Qwen-Image', '4:3', '1472x1140'],
    ['Qwen/Qwen-Image', '1:1', '1328x1328'],
    ['OpenMOSS-Team/MOSS-Image', '21:9', '1568x672'],
    ['sensenova/SenseNova-U1.6-8B-MoT', '3:4', '1760x2336'],
    ['Tongyi-MAI/Z-Image-Turbo', '16:9', '1280x720'],
  ])('%s %s → %s', (model, ratio, size) => {
    expect(sf.siliconFlowSize(model, ratio)).toBe(size);
  });

  it('完整链路：自动选中文生图模型（跳过图片编辑模型），下载并按真实格式存入素材', async () => {
    const cfg = (await app.inject({ method: 'GET', url: '/api/config' })).json();
    expect(cfg.imageModel).toBe('siliconflow:Qwen/Qwen-Image');
    expect(cfg.imageModels.map((m: { ref: string }) => m.ref)).toEqual(['siliconflow:Qwen/Qwen-Image']);

    const pid = (await app.inject({ method: 'POST', url: '/api/projects', payload: { brief: { topic: 't' } } })).json().id;
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/ai/image`, payload: { prompt: '智能电厂', width: 640, height: 360 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().url).toMatch(/\.jpg$/);
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.authorization).toBe('Bearer k');
    expect(calls[0].body).toMatchObject({ model: 'Qwen/Qwen-Image', image_size: '1664x928' });
    expect(calls[0].body).not.toHaveProperty('size');
    expect(calls[0].body).not.toHaveProperty('response_format');
  });

  it('默认保留平台水印，明确设置后才关闭', async () => {
    await direct('Qwen/Qwen-Image');
    process.env.PPTW_IMAGE_WATERMARK = '0';
    await direct('Qwen/Qwen-Image');
    expect(calls.map((c) => c.headers['x-enable-watermark'])).toEqual([undefined, '0']);
  });

  it('限流和繁忙会重试，尺寸不支持改用 1024x1024，其他错误直接说明原因', async () => {
    replies = [{ status: 429, body: '{"message":"TPM limit reached"}' }, { status: 503, body: '{"code":50505}' }];
    await direct('Qwen/Qwen-Image');
    expect(calls).toHaveLength(3);

    calls = [];
    replies = [{ status: 400, body: '{"code":20012,"message":"image_size is invalid"}' }];
    await direct('Tongyi-MAI/Z-Image-Turbo');
    expect(calls.map((c) => c.body.image_size)).toEqual(['1280x720', '1024x1024']);

    replies = [{ status: 403, body: '"余额不足"' }];
    await expect(direct('Qwen/Qwen-Image')).rejects.toThrow('余额不足');
  });

  it('风格参考图只发给支持的模型', async () => {
    const ref = { mimeType: 'image/png', dataBase64: 'AAAA' };
    await direct('Qwen/Qwen-Image', [ref]);
    await direct('sensenova/SenseNova-U1.6-8B-MoT', [ref]);
    expect(calls[0].body).not.toHaveProperty('images');
    expect(calls[1].body.images).toEqual([{ url: 'data:image/png;base64,AAAA' }]);
  });
});
