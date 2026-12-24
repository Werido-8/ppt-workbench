import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { register, signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-canvasjobs-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

const page = (text: string) =>
  `<div class="slide-container" style="width:1280px;height:720px;background:#EAF3FF;"><h1 contenteditable="true">${text}</h1></div>`;

let app: FastifyInstance;
let mock: http.Server;
let base = '';
let cookie = '';
let delay = 60;
let fail = false;
let calls = 0;
let cut = 0; // 还没答完就被我们断开的请求数

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    req.resume();
    res.on('close', () => { if (!res.writableEnded) cut++; });
    req.on('end', () => {
      const n = ++calls;
      setTimeout(() => {
        if (fail) {
          res.writeHead(400);
          return res.end('{"error":"模型拒绝"}');
        }
        const payload = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: page(`成稿${n}`) }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 1000, totalTokenCount: 2000 } };
        const streaming = req.url?.includes('stream');
        res.writeHead(200, { 'content-type': streaming ? 'text/event-stream' : 'application/json' });
        res.end(streaming ? `data: ${JSON.stringify(payload)}\n\n` : JSON.stringify(payload));
      }, delay);
    });
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  const { port } = mock.address() as { port: number };
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  cookie = await signIn(app);
  base = await app.listen({ port: 0, host: '127.0.0.1' });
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
  delay = 60;
  fail = false;
  calls = 0;
  cut = 0;
});

const json = async (url: string, method = 'GET', payload?: object) => (await app.inject({ method: method as 'GET', url, payload })).json();
const create = async () => (await json('/api/projects', 'POST', { brief: { topic: '后台任务' } })).id as string;
const summary = async (id: string) => ((await json('/api/projects')) as { id: string; isHtmlCanvas: boolean; canvasStatus: string | null }[]).find((x) => x.id === id)!;
/** 真实 HTTP 请求，收到第一段数据后断开，模拟离开页面 */
async function startThenLeave(url: string, body: object) {
  const ac = new AbortController();
  const res = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body), signal: ac.signal });
  await res.body!.getReader().read();
  ac.abort();
}
async function idle(id: string) {
  for (let i = 0; i < 200; i++) {
    if (!((await json('/api/canvas/tasks')) as { projectId: string }[]).some((t) => t.projectId === id)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('任务没有结束');
}
const eventsOf = (body: string) => body.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));

describe('画布后台任务', () => {
  it('首次生成时离开：列表认得出是画布，重新接上能看到进度，最后成稿入库', async () => {
    delay = 400;
    const id = await create();
    await startThenLeave(`/api/projects/${id}/canvas/generate`, { prompt: '介绍平台', extraFileNames: ['a.docx'] });
    expect(await summary(id)).toMatchObject({ isHtmlCanvas: true, canvasStatus: 'running' });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/generate`, payload: { prompt: '再来' } })).statusCode).toBe(409);

    const ev = eventsOf((await app.inject({ method: 'GET', url: `/api/projects/${id}/canvas/follow` })).body);
    expect(ev[0]).toMatchObject({ type: 'snapshot', task: { status: 'running', userMsg: { content: '介绍平台', files: ['a.docx'] } } });
    expect(ev.at(-1)).toMatchObject({ type: 'end', status: 'done' });
    const p = await json(`/api/projects/${id}`);
    expect(p.htmlDeck.slideCount).toBe(1);
    expect(p.canvasTask).toBeNull();
    expect((await app.inject({ method: 'GET', url: `/api/projects/${id}/canvas/follow` })).statusCode).toBe(404);
  });

  it('按大纲逐页：离开后仍画完所有页，大纲要点不当作讲稿', async () => {
    const id = await create();
    const outline = { title: '三页', slides: [1, 2, 3].map((n) => ({ layout: 'content', title: `第${n}节`, notes: `备注${n}` })) };
    await startThenLeave(`/api/projects/${id}/canvas/generate-slide`, { slideIndex: 0, toEnd: true, outline });
    await idle(id);
    const p = await json(`/api/projects/${id}`);
    expect(p.htmlDeck.slideCount).toBe(3);
    expect((p.htmlDeck.notes ?? []).join('')).toBe('');
    expect(p.htmlDeck.messages).toHaveLength(6);
    expect(calls).toBe(3);
  });

  it('离开页面后继续生成的，也记到发起人名下；别人的用量不受影响', async () => {
    const id = await create();
    const other = await register(app, '旁观者');
    const was = (await json('/api/auth/me')).usage;
    const outline = { title: '两页', slides: [1, 2].map((n) => ({ layout: 'content', title: `第${n}节` })) };
    await startThenLeave(`/api/projects/${id}/canvas/generate-slide`, { slideIndex: 0, toEnd: true, outline });
    await idle(id);
    const now = (await json('/api/auth/me?tz=480')).usage;
    // gemini-helium：输入 1000 × 1.5 + 输出 1000 × 7.5，单位是每百万 token 美元
    expect(now.totalUsd - was.totalUsd).toBeCloseTo(0.018, 6);
    expect(now.monthUsd).toBeCloseTo(now.totalUsd, 6);
    expect(now.calls - was.calls).toBe(2);
    expect(now.projects[0]).toMatchObject({ id, title: '两页' });
    expect(now.days).toHaveLength(1);
    expect((await other.call('/api/auth/me')).json().usage).toMatchObject({ totalUsd: 0, calls: 0, projects: [] });
    expect((await json('/api/admin/users')).users.find((u: { name: string }) => u.name === 'tester').spentUsd).toBeCloseTo(now.totalUsd, 6);
  });

  it('停止：不写入结果，保留需求，可以立刻重试', async () => {
    delay = 400;
    const id = await create();
    await startThenLeave(`/api/projects/${id}/canvas/generate`, { prompt: '介绍平台' });
    expect(await json(`/api/projects/${id}/canvas/cancel`, 'POST')).toMatchObject({ cancelled: true });
    expect((await json(`/api/projects/${id}/canvas/task`)).task).toMatchObject({ status: 'cancelled', userMsg: { content: '介绍平台' } });
    expect((await json(`/api/projects/${id}`)).htmlDeck).toBeNull();
    delay = 20;
    const r = eventsOf((await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/generate`, payload: { prompt: '介绍平台' } })).body);
    expect(r.at(-1)).toMatchObject({ type: 'end', status: 'done' });
  });

  it('失败：记录原因，列表仍打开画布', async () => {
    fail = true;
    const id = await create();
    const ev = eventsOf((await app.inject({ method: 'POST', url: `/api/projects/${id}/canvas/generate`, payload: { prompt: '介绍平台' } })).body);
    expect(ev.at(-1)).toMatchObject({ type: 'end', status: 'error' });
    expect(await summary(id)).toMatchObject({ isHtmlCanvas: true, canvasStatus: 'error' });
    expect((await json(`/api/projects/${id}/canvas/task`)).task.error).toBeTruthy();
  });

  it('生成期间改了别的页：两边的修改都保留', async () => {
    const id = await create();
    const html = [page('甲'), page('乙')].join('\n\n');
    await json(`/api/projects/${id}/canvas`, 'PATCH', { html, slideCount: 2, notes: ['n1', 'n2'] });
    delay = 300;
    await startThenLeave(`/api/projects/${id}/canvas/generate`, { prompt: '第2页改成深色', currentHtml: html, currentSlide: 1, fixPage: 2 });
    await json(`/api/projects/${id}/canvas`, 'PATCH', { html: html.replace('甲', '甲改'), slideCount: 2 });
    await idle(id);
    const p = await json(`/api/projects/${id}`);
    expect(p.htmlDeck.html).toContain('甲改');
    expect(p.htmlDeck.html).toContain('成稿');
    expect(p.htmlDeck.html).not.toContain('乙');
    expect(p.htmlDeck.notes).toEqual(['n1', 'n2']);
  });

  it('服务重启：没跑完的任务标记为可重试；删除项目会停掉任务', async () => {
    const { Projects } = await import('../src/db');
    const id = await create();
    Projects.setCanvasTask(id, { kind: 'prompt', status: 'running', userMsg: { id: 'm', role: 'user', content: 'x', at: '' }, target: { mode: 'full' }, startedAt: '' });
    Projects.interruptCanvasTasks();
    expect((await json(`/api/projects/${id}/canvas/task`)).task).toMatchObject({ status: 'error', error: expect.stringContaining('重启') });

    delay = 400;
    await startThenLeave(`/api/projects/${id}/canvas/generate`, { prompt: 'x' });
    await app.inject({ method: 'DELETE', url: `/api/projects/${id}` });
    expect(await json('/api/canvas/tasks')).toEqual([]);
  });

  it.each(['outline', 'canvas'])('生成中删除项目会断开模型请求，不再继续消耗：%s', async (kind) => {
    delay = 4000;
    const id = await create();
    const ac = new AbortController();
    const url = kind === 'outline' ? `/api/projects/${id}/generate/outline` : `/api/projects/${id}/canvas/generate`;
    const running = fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ prompt: '做 1 页' }), signal: ac.signal }).then((r) => r.text()).catch(() => '');
    await expect.poll(() => calls, { timeout: 3000 }).toBeGreaterThan(0);
    const before = calls;
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${id}` })).statusCode).toBe(200);
    await expect.poll(() => cut, { timeout: 2000 }).toBeGreaterThan(0);
    await running;
    expect(calls).toBe(before);
    expect(await json('/api/generate/active')).toEqual([]);
    expect(await json('/api/canvas/tasks')).toEqual([]);
    ac.abort();
  });
});
