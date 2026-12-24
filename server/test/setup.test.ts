/** 首位管理员：设了 PPTW_ACCESS_TOKEN 的服务，必须凭令牌领取，之后令牌不再有任何权限 */
import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PASSWORD } from './signIn';

process.env.PPTW_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-setup-'));
process.env.PPTW_MODEL_CONFIG = path.resolve(import.meta.dirname, '../../config/models.example.json');
process.env.PPTW_ACCESS_TOKEN = 's3cret';
process.env.LOG_LEVEL = 'silent';

it('凭令牌领取管理员', async () => {
  const app = await (await import('../src/index')).buildApp();
  await app.ready();
  const reg = (name: string, code?: string) => app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, password: PASSWORD, code } });
  expect((await app.inject('/api/auth/state')).json()).toMatchObject({ user: null, setup: true, needCode: true });
  expect((await reg('路人')).statusCode).toBe(403);
  expect((await reg('路人', 'guess')).statusCode).toBe(403);
  // 两个人同时用令牌领取，也只会有一位管理员；有了管理员，令牌就不能再用来注册
  const both = await Promise.all([reg('老板', 's3cret'), reg('同事', 's3cret')]);
  expect(both.map((r) => r.statusCode).sort()).toEqual([200, 403]);
  expect(both.find((r) => r.statusCode === 200)!.json().user.role).toBe('admin');
  expect((await app.inject('/api/auth/state')).json()).toMatchObject({ setup: false, needCode: true });
  for (const headers of [{ 'x-access-token': 's3cret' }, { cookie: 'pptw_token=s3cret' }]) expect((await app.inject({ url: '/api/projects', headers })).statusCode).toBe(401);
  await app.close();
}, 30000);
