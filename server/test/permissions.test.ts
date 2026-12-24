/** 权限：管理员、甲、乙三个账号，逐个接口互相试；登录、注册、停用、改密码后的状态 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { cookieOf, inviteCode, PASSWORD, register } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-perm-'));
process.env.PPTW_STORAGE_DIR = storage;
process.env.PPTW_MODEL_CONFIG = path.resolve(import.meta.dirname, '../../config/models.example.json');
process.env.PPTW_ACCESS_TOKEN = '';
process.env.LOG_LEVEL = 'silent';

type Someone = Awaited<ReturnType<typeof register>>;
let app: FastifyInstance;
let admin: Someone;
let a: Someone;
let b: Someone;

const slide = (inner = '') => `<div class="slide-container" style="width:1280px;height:720px;background:#fff"><h1>第一页</h1>${inner}</div>`;
const post = (who: Someone, url: string, payload: object = {}, method = 'POST') => who.call({ method: method as 'POST', url, payload });
async function deckOf(who: Someone, html?: string) {
  const id = (await post(who, '/api/projects', { brief: { topic: '我的稿件' } })).json().id as string;
  fs.mkdirSync(path.join(storage, 'assets', id), { recursive: true });
  fs.writeFileSync(path.join(storage, 'assets', id, 'used.png'), 'used');
  fs.writeFileSync(path.join(storage, 'assets', id, 'secret.png'), 'secret');
  const r = await post(who, `/api/projects/${id}/canvas`, { html: html ?? slide(`<img src="/assets/${id}/used.png">`) }, 'PATCH');
  expect(r.statusCode).toBe(200);
  return id;
}

beforeAll(async () => {
  // 启用账号之前就有的旧项目
  await import('../src/db');
  const db = new DatabaseSync(path.join(storage, 'pptw.sqlite'));
  db.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('pold', '旧项目', '2026-01-01', '2026-01-01')").run();
  db.close();
  app = await (await import('../src/index')).buildApp();
  await app.ready();
  // 没设令牌时，从反向代理或别的域名过来的人不能抢先成为管理员
  for (const headers of [{ host: 'ppt.example.com' }, { 'x-forwarded-for': '203.0.113.9' }]) {
    const r = await app.inject({ method: 'POST', url: '/api/auth/register', headers, payload: { name: '路人', password: PASSWORD } });
    expect(r.statusCode).toBe(403);
  }
  admin = await register(app, '管理员');
  a = await register(app, '小甲');
  b = await register(app, '小乙');
}, 60000);
afterAll(async () => {
  await app?.close();
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* Windows 下数据库句柄可能延迟释放 */
  }
});

const PUBLIC = ['GET /api/health', 'GET /api/auth/state', 'GET /api/auth/name', 'POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/reset', 'POST /api/auth/logout'];
const routes = (re: RegExp) => app.allRoutes.filter((r) => re.test(r.url) && !['HEAD', 'OPTIONS'].includes(r.method));
const fill = (url: string, id: string) => url.replace(':id', id).replace(/:\w+/g, '1').replace('*', `${id}/used.png`);

describe('没登录', () => {
  it('除登录注册外，所有接口和文件都要登录', async () => {
    const id = await deckOf(a);
    const all = routes(/^\/(api|assets|renders)\//);
    expect(all.length).toBeGreaterThan(70);
    for (const r of all) {
      if (PUBLIC.includes(`${r.method} ${r.url}`)) continue;
      const res = await app.inject({ method: r.method as 'GET', url: fill(r.url, id), ...(r.method === 'GET' ? {} : { payload: {} }) });
      expect([`${r.method} ${r.url}`, res.statusCode]).toEqual([`${r.method} ${r.url}`, 401]);
    }
  });

  it('换一种网址写法也绕不过去', async () => {
    const id = await deckOf(a);
    for (const url of ['/%61pi/projects', `/%61pi/projects/${id}`, `/%61ssets/${id}/used.png`, `/assets/%70${id.slice(1)}/used.png`, `/%72enders/${id}/x.png`]) {
      const res = await app.inject(url);
      expect([url, res.statusCode, res.body.includes('我的稿件')]).toEqual([url, 401, false]);
    }
  });

  it('旧的访问令牌、伪造或过期的凭证都不能用', async () => {
    for (const headers of [{ 'x-access-token': '' }, { cookie: 'pptw_token=' }, { cookie: `pptw_sid=${'A'.repeat(43)}` }, { cookie: 'pptw_sid=%E0%A4%A' }]) expect((await app.inject({ url: '/api/projects', headers })).statusCode).toBe(401);
  });
});

describe('普通用户之间', () => {
  it('别人的项目：每个接口都当作不存在，内容也没被改动', async () => {
    const id = await deckOf(a);
    const before = (await a.call(`/api/projects/${id}`)).json();
    const all = routes(/^\/api\/projects\/:id(\/|$)/);
    expect(all.length).toBeGreaterThan(35);
    for (const r of all) {
      const res = await b.call({ method: r.method as 'GET', url: fill(r.url, id), ...(r.method === 'GET' ? {} : { payload: {} }) });
      expect([`${r.method} ${r.url}`, [403, 404].includes(res.statusCode), res.body.includes('第一页')]).toEqual([`${r.method} ${r.url}`, true, false]);
    }
    expect((await a.call(`/api/projects/${id}`)).json()).toEqual(before);
  });

  it('列表、分享、进行中的任务只有自己的', async () => {
    const id = await deckOf(a);
    await post(a, `/api/projects/${id}/canvas/share`, { enabled: true });
    const ids = async (who: Someone, url: string) => ((await who.call(url)).json() as { id?: string; projectId?: string }[]).map((x) => x.id ?? x.projectId);
    expect(await ids(a, '/api/projects')).toContain(id);
    expect(await ids(a, '/api/shares')).toContain(id);
    for (const url of ['/api/projects', '/api/shares', '/api/cases', '/api/canvas/tasks', '/api/generate/active']) expect(await ids(b, url)).not.toContain(id);
    expect((await b.call('/api/projects?scope=all')).statusCode).toBe(403);
  });

  it('别人的图片和渲染图看不到，绕路径也不行', async () => {
    const id = await deckOf(a);
    const mine = await deckOf(b);
    fs.mkdirSync(path.join(storage, 'renders', id), { recursive: true });
    fs.writeFileSync(path.join(storage, 'renders', id, 'p1.png'), 'x');
    expect((await a.call(`/assets/${id}/used.png`)).statusCode).toBe(200);
    expect((await a.call(`/renders/${id}/p1.png`)).statusCode).toBe(200);
    for (const url of [`/assets/${id}/used.png`, `/renders/${id}/p1.png`, `/assets/${mine}/../${id}/used.png`, `/assets/${mine}/%2e%2e/${id}/used.png`, `/assets/${mine}/..%2f${id}%2fused.png`, `/assets//${id}/used.png`, `/assets/${mine}%2f..%2f${id}/used.png`])
      expect([url, (await b.call(url)).statusCode]).toEqual([url, 404]);
  });

  it('不能在自己的稿件里引用别人的图片，再借分享或导出读出来', async () => {
    const id = await deckOf(a);
    const mine = await deckOf(b);
    for (const src of [`/assets/${id}/secret.png`, `/assets//${id}/secret.png`, `/assets/${mine}/../${id}/secret.png`]) {
      expect((await post(b, `/api/projects/${mine}/canvas`, { html: slide(`<img src="${src}">`) }, 'PATCH')).statusCode).toBe(400);
      expect((await post(b, `/api/projects/${mine}/canvas/generate`, { prompt: '照着画', extraImageUrls: [src] })).statusCode).toBe(400);
      expect((await post(b, `/api/projects/${mine}/export-deck.pptx`, { deck: { title: 'x', slides: [{ elements: [{ type: 'image', src }] }] } })).statusCode).toBe(400);
    }
    // 就算库里已经有这样的引用，分享页也不放行
    const db = new DatabaseSync(path.join(storage, 'pptw.sqlite'));
    db.prepare("UPDATE projects SET html_deck_json = json_set(html_deck_json, '$.html', ?) WHERE id = ?").run(slide(`<img src="/assets/${id}/secret.png">`), mine);
    db.close();
    const share = (await post(b, `/api/projects/${mine}/canvas/share`, { enabled: true })).json().url as string;
    expect((await app.inject(`${share}/assets/${id}/secret.png`)).statusCode).toBe(404);
  });

  it('自己存的模板别人看不到、用不了、改不了，也抢不走 id', async () => {
    const id = await deckOf(a);
    const mine = await deckOf(b);
    const t = (await post(a, `/api/projects/${id}/save-as-template`, { name: '甲的母版' })).json();
    const list = async (who: Someone) => ((await who.call('/api/templates')).json() as { id: string }[]).map((x) => x.id);
    expect(await list(a)).toContain(t.id);
    expect(await list(b)).not.toContain(t.id);
    expect(await list(admin)).not.toContain(t.id);
    for (const r of routes(/^\/api\/templates\/:id(\/|$)/)) {
      const res = await b.call({ method: r.method as 'GET', url: fill(r.url, t.id), ...(r.method === 'GET' ? {} : { payload: t }) });
      expect([`${r.method} ${r.url}`, [403, 404].includes(res.statusCode)]).toEqual([`${r.method} ${r.url}`, true]);
    }
    expect((await b.call(`/assets/tpl-${t.id}/used.png`)).statusCode).toBe(404);
    expect((await a.call(`/assets/tpl-${t.id}/used.png`)).statusCode).toBe(200);
    expect((await post(b, '/api/projects', { brief: { topic: 'x', templateId: t.id } })).statusCode).toBe(400);
    expect((await post(b, '/api/projects', { blank: true, templateId: t.id })).statusCode).toBe(400);
    expect((await post(b, `/api/projects/${mine}/apply-template`, { templateId: t.id, deck: {} })).statusCode).toBe(400);
    const body = `--x\r\nContent-Disposition: form-data; name="file"; filename="t.json"\r\n\r\n${JSON.stringify({ ...t, name: '抢走' })}\r\n--x--\r\n`;
    expect((await b.call({ method: 'POST', url: '/api/templates/import', payload: body, headers: { 'content-type': 'multipart/form-data; boundary=x' } })).statusCode).toBe(400);
    expect((await a.call(`/api/templates/${t.id}`)).json().name).toBe('甲的母版');
    // 管理员设为默认模板后所有人能用，但只有管理员能改
    expect((await post(a, `/api/templates/${t.id}/shared`, { shared: true }, 'PUT')).statusCode).toBe(403);
    expect((await post(admin, `/api/templates/${t.id}/shared`, { shared: true }, 'PUT')).statusCode).toBe(200);
    expect(await list(b)).toContain(t.id);
    expect((await b.call(`/api/templates/${t.id}`)).json()).toMatchObject({ shared: true, canEdit: false });
    expect((await post(b, `/api/templates/${t.id}`, t, 'PUT')).statusCode).toBe(403);
    expect((await b.call({ method: 'DELETE', url: `/api/templates/${t.id}` })).statusCode).toBe(403);
  });

  it('默认模板：每人可以复制一份自己改；管理员一键更新后所有人用到新的，用旧模板做的演示不受影响', async () => {
    const html = (n: string, id: string) => slide(`<h2>${n}</h2><img src="/assets/${id}/used.png">`);
    const make = async (who: Someone, name: string) => {
      const id = await deckOf(who);
      await post(who, `/api/projects/${id}/canvas`, { html: html(name, id) }, 'PATCH');
      return (await post(who, `/api/projects/${id}/save-as-template`, { name, category: `${name}类` })).json();
    };
    const all = async (who: Someone) => (await who.call('/api/templates')).json() as { id: string; name: string; category: string; version: number; shared: boolean; retired: boolean; htmlTemplate: { html: string } }[];
    const old = await make(admin, '公司母版');
    await post(admin, `/api/templates/${old.id}/shared`, { shared: true }, 'PUT');

    // 甲复制一份：图片也是自己的，改了不影响默认模板，别人看不到
    const copy = (await post(a, `/api/templates/${old.id}/copy`, { name: '甲改的' })).json();
    expect(copy).toMatchObject({ name: '甲改的', shared: false, canEdit: true });
    expect(copy.htmlTemplate.html).toContain(`/assets/tpl-${copy.id}/used.png`);
    expect(copy.htmlTemplate.html).not.toContain(old.id);
    expect((await a.call(`/assets/tpl-${copy.id}/used.png`)).statusCode).toBe(200);
    expect((await post(a, `/api/templates/${copy.id}`, { ...copy, name: '甲又改了' }, 'PUT')).statusCode).toBe(200);
    expect((await all(b)).map((t) => t.name)).not.toContain('甲又改了');

    // 乙用默认模板做了一份演示
    const deck = await deckOf(b, slide(`<img src="/assets/tpl-${old.id}/used.png">`));

    const next = await make(admin, '新设计');
    expect((await post(a, `/api/templates/${copy.id}/replace`, { targetId: old.id }, 'PUT')).statusCode).toBe(403);
    expect((await post(admin, `/api/templates/${copy.id}/replace`, { targetId: old.id }, 'PUT')).statusCode).toBe(400);
    expect((await post(admin, `/api/templates/${next.id}/replace`, { targetId: copy.id }, 'PUT')).statusCode).toBe(400);
    expect((await post(admin, `/api/templates/${next.id}/replace`, { targetId: old.id }, 'PUT')).statusCode).toBe(200);
    for (const who of [a, b]) {
      const seen = (await all(who)).filter((t) => t.name.startsWith('公司母版'));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ id: next.id, category: '公司母版类', shared: true, version: old.version + 1 });
      expect(seen[0].htmlTemplate.html).toContain('新设计');
    }
    expect((await all(a)).map((t) => t.name)).toContain('甲又改了');
    expect((await all(admin)).find((t) => t.id === old.id)).toMatchObject({ shared: false, retired: true });

    // 旧演示照常显示和保存；旧模板删掉后，还在用的图片也留着
    const save = () => post(b, `/api/projects/${deck}/canvas`, { html: slide(`<p>改</p><img src="/assets/tpl-${old.id}/used.png">`) }, 'PATCH');
    expect((await save()).statusCode).toBe(200);
    expect((await post(b, `/api/templates/${old.id}`, old, 'PUT')).statusCode).toBe(403);
    expect((await admin.call({ method: 'DELETE', url: `/api/templates/${old.id}` })).json()).toMatchObject({ result: 'deleted', preservedAssets: true });
    expect((await b.call(`/assets/tpl-${old.id}/used.png`)).statusCode).toBe(200);
    expect((await save()).statusCode).toBe(200);
  });
});

describe('管理员', () => {
  it('看得到、改得了所有人的稿件；旧项目归管理员', async () => {
    const id = await deckOf(a);
    const all = (await admin.call('/api/projects?scope=all')).json() as { id: string; ownerName: string }[];
    expect(all.find((p) => p.id === id)?.ownerName).toBe('小甲');
    const own = ((await admin.call('/api/projects')).json() as { id: string }[]).map((p) => p.id);
    expect(own).toContain('pold');
    expect(own).not.toContain(id);
    expect((await admin.call(`/api/projects/${id}`)).statusCode).toBe(200);
    expect((await admin.call(`/assets/${id}/secret.png`)).statusCode).toBe(200);
    expect((await post(admin, `/api/projects/${id}`, { title: '改过' }, 'PATCH')).statusCode).toBe(200);
    // 代改之后仍然是原主人的
    expect((await a.call(`/api/projects/${id}`)).json().title).toBe('改过');
    expect((await b.call('/api/projects/pold')).statusCode).toBe(404);
  });

  it('模型、流程和成员设置只有管理员能动；普通用户看不到接口地址和密钥信息', async () => {
    for (const r of routes(/^\/api\/(models|admin)\//).concat({ method: 'PUT', url: '/api/pipelines/:id' })) {
      const res = await a.call({ method: r.method as 'GET', url: fill(r.url, 'x'), ...(r.method === 'GET' ? {} : { payload: {} }) });
      expect([`${r.method} ${r.url}`, res.statusCode]).toEqual([`${r.method} ${r.url}`, 403]);
    }
    for (const p of (await a.call('/api/config')).json().providers) expect(p).toMatchObject({ baseUrl: '', keyPreview: null });
    expect((await admin.call('/api/admin/users')).body).not.toMatch(/pass|hash/i);
  });

  it('不能停用自己或给自己降级；停用别人立即生效', async () => {
    expect((await post(admin, `/api/admin/users/${admin.id}`, { role: 'user' }, 'PATCH')).statusCode).toBe(400);
    const c = await register(app, '小丙');
    expect((await post(admin, `/api/admin/users/${c.id}`, { disabled: true }, 'PATCH')).statusCode).toBe(200);
    expect((await c.call('/api/projects')).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { name: '小丙', password: PASSWORD } })).statusCode).toBe(403);
    expect((await post(admin, `/api/admin/users/${c.id}`, { disabled: false }, 'PATCH')).statusCode).toBe(200);
    // 重置密码：旧密码和旧登录都失效
    const { password } = (await post(admin, `/api/admin/users/${c.id}/password`)).json();
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { name: '小丙', password: PASSWORD } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { name: '小丙', password } })).statusCode).toBe(200);
  });
});

describe('内置案例', () => {
  it('所有人能看、能复制成自己的，但不能改原稿，也看不到参考资料', async () => {
    const id = await deckOf(admin);
    expect((await post(a, `/api/projects/${id}/case`, { on: true }, 'PUT')).statusCode).toBe(403);
    expect((await post(admin, `/api/projects/${id}/case`, { on: true }, 'PUT')).statusCode).toBe(200);
    expect(((await b.call('/api/cases')).json() as { id: string }[]).map((x) => x.id)).toContain(id);
    expect((await b.call(`/api/projects/${id}/cover`)).statusCode).toBe(200);
    expect((await b.call(`/api/projects/${id}/show`)).body).toContain('第一页');
    expect((await b.call(`/assets/${id}/used.png`)).statusCode).toBe(200);
    expect((await b.call(`/assets/${id}/secret.png`)).statusCode).toBe(404);
    for (const [m, u] of [['GET', ''], ['PATCH', ''], ['DELETE', ''], ['PATCH', '/canvas'], ['GET', '/canvas/share'], ['POST', '/canvas/share'], ['POST', '/canvas/generate'], ['PUT', '/case']] as const)
      expect([m + u, [403, 404].includes((await b.call({ method: m, url: `/api/projects/${id}${u}`, ...(m === 'GET' ? {} : { payload: {} }) })).statusCode)]).toEqual([m + u, true]);

    const copy = (await post(b, `/api/projects/${id}/copy`)).json().id as string;
    const got = (await b.call(`/api/projects/${copy}`)).json();
    expect(got.htmlDeck.html).toContain(`/assets/${copy}/`);
    expect(got.htmlDeck.html).not.toContain(id);
    const img = /\/assets\/[^"]+/.exec(got.htmlDeck.html)![0];
    // 取消案例、甚至删掉原稿，复制出来的都不受影响
    await post(admin, `/api/projects/${id}/case`, { on: false }, 'PUT');
    expect((await b.call(`/api/projects/${id}/cover`)).statusCode).toBe(404);
    expect((await b.call(`/assets/${id}/used.png`)).statusCode).toBe(404);
    await admin.call({ method: 'DELETE', url: `/api/projects/${id}` });
    expect((await b.call(img)).body).toBe('used');
  });

  it('分享和放映页不执行稿件里夹带的脚本', async () => {
    const id = await deckOf(a, slide('<img src=x onerror="fetch(\'/api/projects\')">'));
    const url = (await post(a, `/api/projects/${id}/canvas/share`, { enabled: true })).json().url as string;
    for (const r of [await app.inject(url), await a.call(`/api/projects/${id}/show`)]) {
      const csp = String(r.headers['content-security-policy']);
      const nonce = /script-src 'nonce-([^']+)';/.exec(csp)?.[1];
      expect(nonce).toBeTruthy();
      expect([...r.body.matchAll(/<script\b([^>]*)>/g)].every((m) => m[1].includes(nonce!))).toBe(true);
    }
  });
});

describe('登录与注册', () => {
  // 注册时默认带上当前邀请码；要测邀请码本身就自己传 code
  const send = async (url: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: `/api/auth/${url}`, payload: url === 'register' ? { code: await inviteCode(), ...payload } : payload, headers });

  it('重名、弱密码、不合规的账号会被拒绝', async () => {
    expect((await send('register', { name: '小甲', password: PASSWORD })).statusCode).toBe(409);
    for (const [name, password] of [['x', PASSWORD], ['有 空格', PASSWORD], ['<b>hi</b>', PASSWORD], ['短密码', '1234567'], ['常见密码', '12345678'], ['samesame1', 'SameSame1'], ['重复字符', 'aaaaaaaaaa']]) expect([name, (await send('register', { name, password })).statusCode]).toEqual([name, 400]);
    // 大小写、全角不同也算同一个账号
    expect((await send('register', { name: 'Tomcat', password: PASSWORD })).statusCode).toBe(200);
    for (const name of ['tomcat', 'ＴＯＭＣＡＴ']) expect((await app.inject(`/api/auth/name?name=${encodeURIComponent(name)}`)).json().ok).toBe(false);
    expect((await send('login', { name: 'TOMCAT', password: PASSWORD })).statusCode).toBe(200);
  });

  it('同时抢注同一个名字只成功一个', async () => {
    const all = await Promise.all(Array.from({ length: 4 }, () => send('register', { name: '抢注', password: PASSWORD })));
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409]);
  });

  it('记住我：勾选保留 30 天，不勾选随浏览器关闭失效；凭证脚本读不到；退出后作废', async () => {
    const long = await send('login', { name: '小甲', password: PASSWORD, remember: true });
    const short = await send('login', { name: '小甲', password: PASSWORD });
    expect(String(long.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Lax; Max-Age=2592000$/);
    expect(String(short.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Lax$/);
    const cookie = cookieOf(short);
    expect((await app.inject({ url: '/api/projects', headers: { cookie } })).statusCode).toBe(200);
    await send('logout', {}, { cookie });
    expect((await app.inject({ url: '/api/projects', headers: { cookie } })).statusCode).toBe(401);
    const raw = fs.readFileSync(path.join(storage, 'pptw.sqlite')).toString('latin1') + fs.readFileSync(path.join(storage, 'pptw.sqlite-wal')).toString('latin1');
    expect(raw).not.toContain(PASSWORD);
    expect(raw).not.toContain(cookieOf(long).split('=')[1]);
  });

  it('改密码后，其他设备上的登录全部失效', async () => {
    const d = await register(app, '小丁');
    const other = cookieOf(await send('login', { name: '小丁', password: PASSWORD }));
    expect((await post(d, '/api/auth/password', { current: '不对', next: 'another-good-9' })).statusCode).toBe(400);
    expect((await post(d, '/api/auth/password', { current: PASSWORD, next: 'another-good-9' })).statusCode).toBe(200);
    expect((await d.call('/api/projects')).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/projects', headers: { cookie: other } })).statusCode).toBe(401);
  });

  it('忘记密码：凭恢复码设新密码，只能用一次，其他设备全部退出', async () => {
    const reg = await send('register', { name: '小戊', password: PASSWORD });
    const cookie = cookieOf(reg);
    const code = reg.json().recovery as string;
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    const next = 'brand-new-pass-3';
    // 账号不存在、恢复码不对、拿别人的恢复码，回答都一样
    const bad = [await send('reset', { name: '小戊', code: 'AAAA-AAAA-AAAA-AAAA', password: next }), await send('reset', { name: '没这个人', code, password: next }), await send('reset', { name: '小甲', code, password: next })];
    expect(bad.map((r) => [r.statusCode, r.json().error])).toEqual(Array(3).fill([400, '账号或恢复码不对']));
    expect((await send('reset', { name: '小戊', code, password: '1234567' })).json().field).toBe('password');
    // 小写、不带横线也认；同时用两次只成功一次
    const both = await Promise.all([send('reset', { name: '小戊', code: code.toLowerCase().replaceAll('-', ''), password: next }), send('reset', { name: '小戊', code, password: next })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    const done = both.find((r) => r.statusCode === 200)!;
    expect(done.json().recovery).not.toBe(code);
    expect((await app.inject({ url: '/api/projects', headers: { cookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/projects', headers: { cookie: cookieOf(done) } })).statusCode).toBe(200);
    expect((await send('login', { name: '小戊', password: PASSWORD })).statusCode).toBe(401);
    expect((await send('login', { name: '小戊', password: next })).statusCode).toBe(200);
    // 换恢复码要密码；管理员重置密码后旧恢复码作废
    const auth = { cookie: cookieOf(done) };
    expect((await send('recovery', { password: 'not-this-one' }, auth)).statusCode).toBe(400);
    const fresh = (await send('recovery', { password: next }, auth)).json().recovery;
    expect((await send('reset', { name: '小戊', code: done.json().recovery, password: PASSWORD })).statusCode).toBe(400);
    await post(admin, `/api/admin/users/${done.json().user.id}/password`);
    expect((await send('reset', { name: '小戊', code: fresh, password: PASSWORD })).statusCode).toBe(400);
  });

  it('可以同时在几处登录；退出其他设备只留下当前这处', async () => {
    const here = cookieOf(await send('register', { name: '小庚', password: PASSWORD }));
    const others = [cookieOf(await send('login', { name: '小庚', password: PASSWORD, remember: true })), cookieOf(await send('login', { name: '小庚', password: PASSWORD }))];
    const status = async (cookie: string) => (await app.inject({ url: '/api/projects', headers: { cookie } })).statusCode;
    expect(await Promise.all([here, ...others].map(status))).toEqual([200, 200, 200]);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: here } })).json().devices).toBe(3);
    await send('logout-others', {}, { cookie: here });
    expect(await Promise.all([here, ...others].map(status))).toEqual([200, 401, 401]);
    expect(await status(a.cookie)).toBe(200);
  });

  it('停用的账号不能靠恢复码回来', async () => {
    const reg = await send('register', { name: '小己', password: PASSWORD });
    await post(admin, `/api/admin/users/${reg.json().user.id}`, { disabled: true }, 'PATCH');
    expect((await send('reset', { name: '小己', code: reg.json().recovery, password: 'brand-new-pass-3' })).statusCode).toBe(403);
  });

  it('个人信息和头像只动自己的', async () => {
    expect((await post(a, '/api/auth/avatar', { seed: '<svg>' })).statusCode).toBe(400);
    await post(a, '/api/auth/avatar', { seed: 'abcd1234' });
    expect((await a.call('/api/auth/me')).json()).toMatchObject({ name: '小甲', avatar: 'abcd1234', hasRecovery: true });
    expect((await b.call('/api/auth/me')).json().avatar).toBe(b.id);
  });

  it('其他网站不能借登录状态提交', async () => {
    const r = await a.call({ method: 'POST', url: '/api/projects', payload: { brief: { topic: 'x' } }, headers: { origin: 'https://evil.example' } });
    expect(r.statusCode).toBe(403);
  });

  it('注册必填邀请码；换码后旧的作废；可以关闭注册', async () => {
    const old = (await admin.call('/api/admin/users')).json().registration.code as string;
    expect(old).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect((await app.inject('/api/auth/state')).json()).toMatchObject({ needCode: true, closed: false });
    expect((await app.inject('/api/auth/state')).body).not.toContain(old);
    for (const code of [undefined, '', 'AAAA-AAAA']) expect((await send('register', { name: '没有码', password: PASSWORD, code })).statusCode).toBe(403);
    expect((await send('register', { name: '有码', password: PASSWORD, code: ` ${old.replace('-', '').toLowerCase()} ` })).json().user.role).toBe('user');
    expect((await post(a, '/api/admin/registration/code')).statusCode).toBe(403);
    const next = (await post(admin, '/api/admin/registration/code')).json().code as string;
    expect(next).not.toBe(old);
    expect((await send('register', { name: '用旧码', password: PASSWORD, code: old })).statusCode).toBe(403);
    expect((await post(admin, '/api/admin/registration', { mode: 'open' }, 'PUT')).statusCode).toBe(400);
    await post(admin, '/api/admin/registration', { mode: 'closed' }, 'PUT');
    expect((await send('register', { name: '来晚了', password: PASSWORD, code: next })).statusCode).toBe(403);
    // 重新开放后还是同一个码
    expect((await post(admin, '/api/admin/registration', { mode: 'invite' }, 'PUT')).json()).toEqual({ mode: 'invite', code: next });
  });

  it('连续试错密码会被拦下，同时发出也绕不过', async () => {
    const all = await Promise.all(Array.from({ length: 12 }, () => send('login', { name: '小乙', password: 'wrong-pass-1' })));
    expect(all.filter((r) => r.statusCode === 401)).toHaveLength(8);
    expect(all.filter((r) => r.statusCode === 429)).toHaveLength(4);
  });
});
