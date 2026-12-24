import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { inferNoteAudience } from '@pptw/core';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-notes-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

const page = (t: string) => `<div class="slide-container" style="width:1280px;height:720px;"><h1>${t}</h1></div>`;
const html = [page('封面'), page('巡检痛点'), page('下一步')].join('\n');

let app: FastifyInstance;
let mock: http.Server;
let answers: object[] = [];
let prompts: string[] = [];
let onCall: (() => Promise<unknown>) | null = null;

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      prompts.push(body);
      await onCall?.();
      const text = JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]);
      const payload = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] };
      const streaming = req.url?.includes('stream');
      res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' });
      res.end(streaming ? `data: ${JSON.stringify(payload)}\n\n` : JSON.stringify(payload));
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  const { port } = mock.address() as { port: number };
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await signIn(app);
  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: { id: 'gem', name: 'gem', type: 'gemini', baseUrl: `http://127.0.0.1:${port}/v1beta`, apiKey: 'k', models: ['gemini-helium'], setAsDefault: true },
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
  prompts = [];
  onCall = null;
});

const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, payload });
async function create(brief: object, notes?: string[]) {
  const id = (await call('POST', '/api/projects', { brief: { topic: '智能巡检', ...brief } })).json().id as string;
  await call('PATCH', `/api/projects/${id}/canvas`, { html, slideCount: 3, ...(notes ? { notes } : {}) });
  return id;
}

describe('讲稿', () => {
  it('按受众和场景推断讲给谁听', () => {
    expect(inferNoteAudience({ audience: '客户技术负责人' })).toBe('expert');
    expect(inferNoteAudience({ audience: '甲方业务部门' })).toBe('customer');
    expect(inferNoteAudience({ audience: '公司分管领导、业务部门负责人' })).toBe('leader');
    expect(inferNoteAudience({ audience: '项目组同事' })).toBe('team');
    expect(inferNoteAudience({ scenario: 'presales' })).toBe('customer');
    expect(inferNoteAudience({ topic: '做一份给电网客户看的介绍' })).toBe('customer');
    expect(inferNoteAudience({ topic: '客户管理系统建设' })).toBe('leader');
    expect(inferNoteAudience(null)).toBe('leader');
  });

  it('每类听众都带上通用写法和自己那一节，且没有被截断', async () => {
    const { NOTE_AUDIENCES } = await import('@pptw/core');
    const { notesGuide } = await import('../src/gen/speakerNotes');
    for (const a of NOTE_AUDIENCES) {
      const g = notesGuide(a.id);
      expect(g).toContain('## 不能编');
      expect(g.match(/## 听众：/g)).toHaveLength(1);
      expect(g).toContain(`## 听众：${a.name}`);
      expect(g).not.toContain('已截断');
    }
  });

  it('单页：带上听众与需求，只改这一页，不覆盖等待期间的修改', async () => {
    const id = await create({ audience: '电网客户', requirements: '巡检靠人工抄表' }, ['', '一句要点', '手写']);
    answers = [{ note: '**您这边**的班组\n\n每天要抄表。' }];
    onCall = () => call('PATCH', `/api/projects/${id}/canvas`, { html: html.replace('封面', '新封面'), slideCount: 3, notes: ['刚写的', '一句要点', '手写'] });
    const r = await call('POST', `/api/projects/${id}/canvas/notes`, { mode: 'single', slideIndex: 1 });
    expect(r.statusCode).toBe(200);
    expect(r.json().changedPage).toBe(1);
    expect(prompts[0]).toContain('听众：客户');
    expect(prompts[0]).not.toContain('听众：领导');
    expect(prompts[0]).toContain('巡检靠人工抄表');
    const deck = (await call('GET', `/api/projects/${id}`)).json().htmlDeck;
    expect(deck.notes).toEqual(['刚写的', '您这边的班组\n每天要抄表。', '手写']);
    expect(deck.html).toContain('新封面');
  });

  it('分享页默认不带讲稿，开启后才有；画布保存后设置仍在', async () => {
    const id = await create({}, ['内部讲稿', '', '']);
    const share = async (body: object) => (await call('POST', `/api/projects/${id}/canvas/share`, body)).json();
    const s = await share({ enabled: true, motion: 'fade' });
    expect(s.notes).toBe(false);
    const view = async () => (await call('GET', s.url)).body;
    expect(await view()).not.toContain('内部讲稿');
    expect((await share({ notes: true })).notes).toBe(true);
    await call('PATCH', `/api/projects/${id}/canvas`, { html, slideCount: 3 });
    expect((await call('GET', `/api/projects/${id}/canvas/share`)).json()).toMatchObject({ notes: true, motion: 'fade' });
    expect(await view()).toContain('内部讲稿');
    await share({ notes: false });
    expect(await view()).not.toContain('内部讲稿');
  });

  it('分享管理：列出链接，关闭后不再列出，删除后旧链接永久失效', async () => {
    const id = await create({});
    const share = async (body: object) => (await call('POST', `/api/projects/${id}/canvas/share`, body)).json();
    const row = async () => (await call('GET', '/api/shares')).json().find((x: { projectId: string }) => x.projectId === id);
    const status = async (url: string) => (await call('GET', url)).statusCode;
    const edited = async () => (await call('GET', `/api/projects/${id}`)).json().updatedAt;
    expect(await row()).toBeUndefined();
    const before = await edited();
    const s = await share({ enabled: true, passcode: 'p1' });
    const first = await row();
    expect(first).toMatchObject({ url: s.url, hasPasscode: true, notes: false, slides: 3 });
    expect(JSON.stringify(first)).not.toContain('p1');
    await share({ passcode: null });
    expect((await row()).sharedAt).toBe(first.sharedAt);

    await share({ enabled: false });
    expect(await status(s.url)).toBe(404);
    expect(await row()).toBeUndefined();
    await share({ enabled: true });
    expect(await status(s.url)).toBe(200);
    expect(await edited()).toBe(before);

    expect((await call('DELETE', `/api/projects/${id}/canvas/share`)).statusCode).toBe(200);
    expect(await status(s.url)).toBe(404);
    expect(await row()).toBeUndefined();
    const again = await share({ enabled: true });
    expect(again).toMatchObject({ hasPasscode: false });
    expect(again.url).not.toBe(s.url);
    expect(await status(s.url)).toBe(404);
    expect((await call('DELETE', '/api/projects/none/canvas/share')).statusCode).toBe(404);
  });

  it('分享页图片：不用访问令牌也能加载，只放行稿件用到的图，受口令和关闭控制', async () => {
    const id = await create({});
    const dir = path.join(storage, 'assets', id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['used.png', 'bg.png', 'private.png']) fs.writeFileSync(path.join(dir, f), f);
    const withImg = html.replace('<h1>封面</h1>', `<img src="/assets/${id}/used.png"><img src="https://x.com/assets/${id}/used.png">`);
    await call('PATCH', `/api/projects/${id}/canvas`, { html: withImg, slideCount: 3, headCss: `.a{background:url(/assets/${id}/bg.png)}` });
    const { url } = (await call('POST', `/api/projects/${id}/canvas/share`, { enabled: true })).json();
    const body = (await call('GET', url)).body;
    expect(body).toContain(`src="${url}/assets/${id}/used.png"`);
    expect(body).toContain(`url(${url}/assets/${id}/bg.png)`);
    expect(body).toContain(`https://x.com/assets/${id}/used.png`);
    const img = (f: string, cookie = '') => app.inject({ method: 'GET', url: `${url}/assets/${id}/${f}`, headers: { cookie } });
    const ok = await img('used.png');
    expect([ok.statusCode, ok.headers['content-type'], ok.body]).toEqual([200, 'image/png', 'used.png']);
    expect((await img('bg.png')).statusCode).toBe(200);
    expect((await img('private.png')).statusCode).toBe(404);
    expect((await img('..%2F..%2Fpptw.sqlite')).statusCode).toBe(404);

    await call('POST', `/api/projects/${id}/canvas/share`, { passcode: 'p1' });
    expect((await img('used.png')).statusCode).toBe(404);
    const unlock = await call('POST', `${url}/unlock`, { passcode: 'p1' });
    expect((await img('used.png', String(unlock.headers['set-cookie']).split(';')[0])).statusCode).toBe(200);
    await call('POST', `/api/projects/${id}/canvas/share`, { enabled: false, passcode: null });
    expect((await img('used.png')).statusCode).toBe(404);
  });

  it('口令页背景：有首页的版式和配色，源码里读不到内容和原图', async () => {
    const id = await create({});
    const dir = path.join(storage, 'assets', id);
    fs.mkdirSync(dir, { recursive: true });
    const { PNG } = await import('pngjs');
    const jpeg = (await import('jpeg-js')).default;
    const red = new PNG({ width: 200, height: 100 });
    for (let i = 0; i < red.data.length; i += 4) red.data.set([200, 10, 10, 255], i);
    fs.writeFileSync(path.join(dir, 'a.png'), PNG.sync.write(red));
    fs.writeFileSync(path.join(dir, 'b.jpg'), jpeg.encode({ width: 200, height: 100, data: red.data }, 90).data);
    const cover = `<div class="slide-container" data-secret="机密甲" style="background:#0a3d62 url(&quot;/assets/${id}/b.jpg&quot;)"><!-- 机密乙 --><style>.k::after{content:"SECRET1"}</style><h1 title="机密丙" onclick="x()">营收 SECRET2 &yen;42</h1><img src="/assets/${id}/a.png" alt="机密丁"><img src="https://x.com/SECRET3.png"><svg><title>机密戊</title><text x="1">SECRET4</text></svg><script>SECRET5</script></div>`;
    await call('PATCH', `/api/projects/${id}/canvas`, { title: '季度汇报', html: cover + page('第二页SECRET6'), slideCount: 2, headCss: '/* 机密己 */.a{color:red}.b::before{content:"SECRET7"}' });
    const { url } = (await call('POST', `/api/projects/${id}/canvas/share`, { enabled: true, passcode: 'p1' })).json();
    const body = (await call('GET', url)).body;
    expect(body).toContain('季度汇报');
    expect(body).toContain('#0a3d62');
    expect(body.match(/data:image\/png;base64/g)).toHaveLength(2);
    expect(body).toContain('国国 nnnnnnn');
    expect(body).not.toMatch(/机密|SECRET|营收|\/assets\/|onclick|x\.com/);
    const tiny = PNG.sync.read(Buffer.from(/data:image\/png;base64,([\w+/=]+)/.exec(body)![1], 'base64'));
    expect([tiny.width, tiny.height]).toEqual([28, 14]);
    expect(tiny.data[0]).toBeGreaterThan(180);
  });

  it('整份：指定听众优先；页数不对时要求模型重写', async () => {
    const id = await create({ audience: '电网客户' });
    answers = [{ notes: ['只有一页'] }, { notes: ['一', '二', '三'] }];
    const r = await call('POST', `/api/projects/${id}/canvas/notes`, { mode: 'all', audience: 'expert' });
    expect(r.json().notes).toEqual(['一', '二', '三']);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('听众：技术专家');
    expect((await call('POST', `/api/projects/${id}/canvas/notes`, { mode: 'all', audience: 'x' })).statusCode).toBe(400);
  });
});
