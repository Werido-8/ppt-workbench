import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildSampleNativePptx } from './fixtures/samplePptx';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-native-api-'));
process.env.PPTW_STORAGE_DIR = storage;
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;

function multipartPptx(filename: string, buf: Buffer, fields: Record<string, string> = {}) {
  const boundary = '----pptwBoundary1234';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/vnd.openxmlformats-officedocument.presentationml.presentation\r\n\r\n`),
  );
  parts.push(buf);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(parts),
  };
}

beforeAll(async () => {
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await signIn(app);
});

afterAll(async () => {
  await app?.close();
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* Windows SQLite 文件锁清理容错 */
  }
});

describe('原生 PPTX 模板存储与 API', () => {
  let tplId = '';
  let mediaUrl = '';
  let projId = '';
  let sampleBuf: Buffer;

  it('上传 16:9 .pptx 自动走原生导入，保存底包与媒体并暴露真实预览与底包下载', async () => {
    sampleBuf = await buildSampleNativePptx();
    const mp = multipartPptx('blue-tech.pptx', sampleBuf, { name: '蓝白科技测试' });
    const r = await app.inject({ method: 'POST', url: '/api/templates/import', ...mp });
    expect(r.statusCode).toBe(200);
    const tpl = r.json();
    expect(tpl.kind).toBe('native-pptx');
    expect(tpl.nativeSlides).toHaveLength(3);
    expect(tpl.sourcePptx).toBe(`${tpl.id}.pptx`);
    expect(tpl.mediaAssets.length).toBeGreaterThanOrEqual(2);
    tplId = tpl.id;
    mediaUrl = tpl.mediaAssets[0].url;

    // 真实预览：3 页而非 10 页固定商务示例
    const prev = await app.inject({ method: 'GET', url: `/api/templates/${tplId}/preview` });
    expect(prev.statusCode).toBe(200);
    expect(prev.json().slides).toHaveLength(3);
    expect(prev.json().nativeTemplateId).toBe(tplId);

    // 原底包下载
    const src = await app.inject({ method: 'GET', url: `/api/templates/${tplId}/source.pptx` });
    expect(src.statusCode).toBe(200);
    expect(src.rawPayload.length).toBe(sampleBuf.length);

    // 共享媒体访问（带沙箱 CSP）
    const asset = await app.inject({ method: 'GET', url: mediaUrl });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-security-policy']).toContain('sandbox');
  });

  it('新建空白演示选用原生模板时，从原封面起稿并绑定 nativeTemplateId', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { blank: true, title: '空白原生项目', templateId: tplId },
    });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    projId = p.id;
    expect(p.deck.nativeTemplateId).toBe(tplId);
    expect(p.deck.slides).toHaveLength(1);
    expect(p.deck.slides[0].sourceSlideIndex).toBe(0);

    const cov = await app.inject({ method: 'GET', url: `/api/projects/${projId}/cover` });
    expect(cov.statusCode).toBe(200);
    expect(cov.json().nativeTemplateId).toBe(tplId);
    expect(cov.json().slides).toHaveLength(1);
    expect(cov.json().slides[0].sourceSlideIndex).toBe(0);
  });

  it('删除已被项目引用的原生模板时，仅隐藏模板 JSON，保留底包与媒体防断图', async () => {
    const del = await app.inject({ method: 'DELETE', url: `/api/templates/${tplId}` });
    expect(del.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/templates' });
    expect(list.json().some((t: { id: string }) => t.id === tplId)).toBe(false);
    // 媒体与底包文件仍然保留
    const asset = await app.inject({ method: 'GET', url: mediaUrl });
    expect(asset.statusCode).toBe(200);
    expect(fs.existsSync(path.join(storage, 'templates', `${tplId}.pptx`))).toBe(true);
    // 清理测试项目
    await app.inject({ method: 'DELETE', url: `/api/projects/${projId}` });
  });

  it('0 页 .potx 自动降级为 theme-only 模式；4:3 .pptx 默认拒绝并可在 theme-only 模式导入', async () => {
    const emptyPotx = await buildSampleNativePptx({ zeroSlides: true });
    const r1 = await app.inject({ method: 'POST', url: '/api/templates/import', ...multipartPptx('empty.potx', emptyPotx) });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().importMode).toBe('theme-only');
    expect(r1.json().notice).toBeTruthy();

    const ratio43 = await buildSampleNativePptx({ cx: 9144000, cy: 6858000 });
    const r2 = await app.inject({ method: 'POST', url: '/api/templates/import', ...multipartPptx('old43.pptx', ratio43) });
    expect(r2.statusCode).toBe(400);
    expect(r2.json().error).toMatch(/16:9/);

    const r3 = await app.inject({ method: 'POST', url: '/api/templates/import', ...multipartPptx('old43.pptx', ratio43, { mode: 'theme-only' }) });
    expect(r3.statusCode).toBe(200);
    expect(r3.json().importMode).toBe('theme-only');
  });
});
