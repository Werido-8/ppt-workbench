/**
 * API 集成测试：用 OpenAI 兼容的模拟模型（test/mock-llm.mjs，测试替身）跑通
 * 需求 → 大纲 → 生成 → 元素/页面/整份 AI 修改（含越界拒绝）→ 版本 → 导出。
 * 另有离线规则模式用例。模拟模型只验证调用链路与校验逻辑，不代表真实模型效果。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import type { FastifyInstance } from 'fastify';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-test-'));
process.env.PPTW_STORAGE_DIR = storage;
process.env.PPTW_MODEL_CONFIG = path.resolve(import.meta.dirname, 'fixtures/models.mock.json');
process.env.MOCK_LLM_KEY = 'test-key';
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;
let mock: ChildProcess;

function sseEvents(body: string) {
  return body
    .split('\n\n')
    .map((c) => c.trim())
    .filter((c) => c.startsWith('data: '))
    .map((c) => JSON.parse(c.slice(6)));
}

beforeAll(async () => {
  mock = spawn(process.execPath, [path.resolve(import.meta.dirname, 'mock-llm.mjs'), '8911'], { stdio: 'pipe' });
  await new Promise((r) => mock.stdout!.once('data', r));
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await signIn(app);
}, 30000);

afterAll(async () => {
  await app?.close();
  mock?.kill();
  fs.rmSync(storage, { recursive: true, force: true });
});

describe('模型链路（模拟模型）', () => {
  let pid = '';
  let deck: any;

  it('配置接口不泄露密钥，显示当前模型', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/config' });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('test-key');
    expect(r.json().activeModel).toBe('mock:mock-1');
  });

  it('创建项目 + 上传参考资料', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/projects', payload: { brief: { topic: '配电网运维平台汇报', scenario: 'project-report', styleDescription: '深蓝商务风', templateId: null, pipelineId: 'exec-report' } } });
    pid = r.json().id;
    const boundary = '----t';
    const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ref.md"\r\nContent-Type: text/markdown\r\n\r\n# 背景\n2025 年故障 132 次。\r\n--${boundary}--\r\n`;
    const u = await app.inject({ method: 'POST', url: `/api/projects/${pid}/uploads`, payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
    expect(u.json()[0].kind).toBe('markdown');
  });

  it('生成大纲：各环节调用模型并挂载 Skill', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/generate/outline` });
    const ev = sseEvents(r.body);
    const done = ev.filter((e) => e.type === 'stage' && e.entry.status === 'done').map((e) => e.entry);
    expect(done.map((e) => e.stage)).toEqual(['understand', 'analyze_refs', 'outline']);
    expect(done.every((e) => e.model === 'mock:mock-1')).toBe(true);
    expect(done[0].skills).toContain('leader-intent-to-brief');
    const result = ev.find((e) => e.type === 'result');
    expect(result.data.outline.slides.length).toBe(7);
  });

  it('生成 PPT：自定义风格 + 页面规划 + 渲染检查 + 设计评审', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/generate/deck` });
    const ev = sseEvents(r.body);
    const stages = ev.filter((e) => e.type === 'stage' && e.entry.status === 'done').map((e) => e.entry.stage);
    expect(stages).toEqual(['style', 'plan', 'generate', 'render_check', 'fix', 'review']);
    const res = ev.find((e) => e.type === 'result');
    deck = res.data.deck;
    expect(deck.theme.colors.primary).toBe('123B6D'); // 来自模型返回的自定义风格
    expect(deck.slides.length).toBe(7);
  }, 120000);

  it('元素级修改：只改选中元素，越界操作被拒绝', async () => {
    const s = deck.slides[2];
    const title = s.elements.find((e: any) => e.role === 'title');
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/ai/edit`, payload: { scope: { type: 'element', slideId: s.id, elementIds: [title.id] }, instruction: '润色', deck } });
    const p = r.json();
    expect(p.mode).toBe('llm');
    expect(p.rejected.length).toBe(1);
    expect(p.ops.every((o: any) => o.elementId === title.id)).toBe(true);
    expect(p.ops[0].set.text).toContain('已润色');
  });

  it('页面级修改：relayout_slide 由版式引擎排版，保留页面 id', async () => {
    const s = deck.slides[2];
    // 用户手动加的文本框（无 source:'layout'）在重新排版后必须保留
    const userBox = { id: 'el_user_note', type: 'text', x: 900, y: 640, w: 300, h: 40, text: '手动备注', style: { fontSize: 12, color: 'theme:text' } };
    const d2 = { ...deck, slides: deck.slides.map((x: any, i: number) => (i === 2 ? { ...x, elements: [...x.elements, userBox] } : x)) };
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/ai/edit`, payload: { scope: { type: 'slide', slideId: s.id }, instruction: '改成流程', deck: d2 } });
    const p = r.json();
    expect(p.ops[0].op).toBe('replace_slide');
    expect(p.ops[0].slideId).toBe(s.id);
    expect(p.ops[0].slide.layout).toBe('process');
    expect(p.ops[0].slide.elements.find((e: any) => e.id === 'el_user_note')?.text).toBe('手动备注');
  });

  it('整份修改：主题色', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/projects/${pid}/ai/edit`, payload: { scope: { type: 'deck' }, instruction: '改主色', deck } });
    expect(r.json().ops[0].op).toBe('update_theme');
  });

  it('整份修改：非法主题色被结构校验拒绝，合法部分保留（N1）', async () => {
    const r = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/ai/edit`, payload: { scope: { type: 'deck' }, instruction: '非法主题', deck } })).json();
    expect(r.ops.length).toBe(1);
    expect(r.ops[0].set.colors.accent).toBe('E0A030');
    expect(r.rejected[0].reason).toMatch(/结构不合法/);
  });

  it('版本 + 导出可用的 PPTX', async () => {
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/versions`, payload: { label: 'v' } })).statusCode).toBe(200);
    const v = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/versions` })).json();
    expect(v.length).toBeGreaterThanOrEqual(2);
    const ex = await app.inject({ method: 'GET', url: `/api/projects/${pid}/export.pptx` });
    expect(ex.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(ex.rawPayload);
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides.length).toBe(7);
    const xml = await zip.file('ppt/slides/slide3.xml')!.async('string');
    expect(xml).toContain('<a:t>'); // 原生文本，非图片
    expect(xml).toMatch(/<a:spcPts val="\d+"/); // 固定行距，保证与网页一致
  });

  it('乐观并发：过期的 baseUpdatedAt 被拒绝', async () => {
    const r = await app.inject({ method: 'PATCH', url: `/api/projects/${pid}`, payload: { deck, baseUpdatedAt: '2000-01-01' } });
    expect(r.statusCode).toBe(409);
  });
});

describe('安全', () => {
  it('资源路径不可穿越', async () => {
    const { resolveAsset } = await import('../src/routes');
    expect(resolveAsset('/assets/p1/../../etc/passwd')).toBeNull();
    expect(resolveAsset('/assets/p1/a_x.png')).toMatch(/p1\/a_x\.png$/);
  });
  it('拒绝不支持的上传类型', async () => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { brief: { topic: 't' } } })).json();
    const boundary = '----t';
    const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.exe"\r\nContent-Type: application/octet-stream\r\n\r\nMZ\r\n--${boundary}--\r\n`;
    const u = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/uploads`, payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
    expect(u.json()[0].error).toMatch(/不支持/);
  });
});
