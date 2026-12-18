/** 访问令牌：请求头 / Cookie 生效，URL 参数不生效，异常 Cookie 不报 500，健康检查精确放行 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-tok-'));
process.env.PPTW_STORAGE_DIR = storage;
process.env.PPTW_MODEL_CONFIG = path.resolve(import.meta.dirname, '../../config/models.example.json'); // 无密钥 → 离线规则模式
process.env.PPTW_ACCESS_TOKEN = 's3cret';
process.env.LOG_LEVEL = 'silent';
let app: FastifyInstance;
beforeAll(async () => {
  app = await (await import('../src/index')).buildApp();
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  fs.rmSync(storage, { recursive: true, force: true });
});

const code = async (url: string, headers: Record<string, string> = {}) => (await app.inject({ method: 'GET', url, headers })).statusCode;

it('令牌校验', async () => {
  expect(await code('/api/projects')).toBe(401);
  expect(await code('/api/projects?token=s3cret')).toBe(401);
  expect(await code('/api/projects', { 'x-access-token': 's3cret' })).toBe(200);
  expect(await code('/api/projects', { cookie: 'a=1; pptw_token=s3cret' })).toBe(200);
  expect(await code('/api/projects', { cookie: 'pptw_token=s3cre' })).toBe(401);
  expect(await code('/api/projects', { cookie: 'pptw_token=%E0%A4%A' })).toBe(401);
  expect(await code('/assets/p1/x.png')).toBe(401);
  expect(await code('/api/health')).toBe(200);
  expect(await code('/api/healthz')).toBe(401);
});
