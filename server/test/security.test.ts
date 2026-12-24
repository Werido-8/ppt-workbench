/**
 * 安全与导出回归测试（离线规则模式，无需模型）：
 * 模板 id 穿越、Skill id 穿越、deck 结构校验、上传内容沙箱头、Zip 炸弹防护、图片 contain/cover 导出。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import type { FastifyInstance } from 'fastify';
import { signIn } from './signIn';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-sec-'));
process.env.PPTW_STORAGE_DIR = storage;
process.env.PPTW_MODEL_CONFIG = path.resolve(import.meta.dirname, '../../config/models.example.json'); // 无密钥 → 离线规则模式
process.env.LOG_LEVEL = 'silent';

let app: FastifyInstance;
beforeAll(async () => {
  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();
  await signIn(app);
});
afterAll(async () => {
  await app?.close();
  fs.rmSync(storage, { recursive: true, force: true });
});

/** 生成一张 w×h 的纯色 PNG（测试素材） */
function png(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([30, 80, 160], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function upload(pid: string, filename: string, buf: Buffer, type: string) {
  const b = '----t';
  const payload = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),
    buf,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  return (await app.inject({ method: 'POST', url: `/api/projects/${pid}/uploads`, payload, headers: { 'content-type': `multipart/form-data; boundary=${b}` } })).json()[0];
}

describe('输入校验', () => {
  it('模板删除不可路径穿越（H1）', async () => {
    const { deleteUserTemplate } = await import('../src/registry');
    const victim = path.join(storage, 'victim.json');
    fs.writeFileSync(victim, '{}');
    expect(deleteUserTemplate('../victim')).toBe('not-found');
    expect(deleteUserTemplate('../../' + path.basename(storage) + '/victim')).toBe('not-found');
    expect(fs.existsSync(victim)).toBe(true);
    const r = await app.inject({ method: 'DELETE', url: '/api/templates/..%2Fvictim' });
    expect([400, 404]).toContain(r.statusCode);
    expect(fs.existsSync(victim)).toBe(true);
  });

  it('Skill 文档只允许已注册 id（L1）', async () => {
    const { skillDoc, listSkills } = await import('../src/registry');
    expect(skillDoc('../../package')).toBeNull();
    expect(skillDoc(listSkills()[0].id)).toBeTypeOf('string');
  });

  it('保存 deck 时拒绝非法结构与外部图片地址', async () => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { blank: true } })).json();
    const deck = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}` })).json().deck;
    const bad = structuredClone(deck);
    bad.slides[0].elements.push({ id: 'el_x', type: 'image', x: 0, y: 0, w: 100, h: 100, src: 'https://evil.example/x.png' });
    const r = await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { deck: bad } });
    expect(r.statusCode).toBe(400);
    const other = structuredClone(deck);
    other.slides[0].elements.push({ id: 'el_y', type: 'image', x: 0, y: 0, w: 100, h: 100, src: '/assets/another-project/a.png' });
    expect((await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { deck: other } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { deck } })).statusCode).toBe(200);
  });

  it('服务端 /patch 调试接口已移除（L10）', async () => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { blank: true } })).json();
    const r = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/patch`, payload: { ops: [] } });
    expect(r.statusCode).toBe(404);
  });

  it('拒绝 SVG 上传，素材响应带沙箱 CSP（H2）', async () => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { blank: true } })).json();
    expect((await upload(p.id, 'x.svg', Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml')).error).toMatch(/不支持/);
    const ok = await upload(p.id, 'a.png', png(20, 10), 'image/png');
    const r = await app.inject({ method: 'GET', url: ok.url });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-security-policy']).toContain('sandbox');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });

  it('Zip 炸弹防护（L8）', async () => {
    const { assertZipSafe } = await import('../src/refs/zipGuard');
    const zip = new JSZip();
    zip.file('big.xml', Buffer.alloc(2 * 1024 * 1024));
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    expect(buf.length).toBeLessThan(50 * 1024);
    expect(() => assertZipSafe(buf, 1024 * 1024)).toThrow(/过大/);
    expect(() => assertZipSafe(buf)).not.toThrow();
    expect(() => assertZipSafe(Buffer.from('not a zip at all, just text padding'))).toThrow();
  });
});

describe('图片导出', () => {
  it('contain 保持比例居中，cover 裁切填满', async () => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { blank: true } })).json();
    const img = await upload(p.id, 'wide.png', png(200, 100), 'image/png');
    const deck = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}` })).json().deck;
    deck.slides[0].elements.push(
      { id: 'el_contain', name: 'contain', type: 'image', x: 96, y: 96, w: 384, h: 384, src: img.url, fit: 'contain' },
      { id: 'el_cover', name: 'cover', type: 'image', x: 576, y: 96, w: 384, h: 384, src: img.url, fit: 'cover' },
    );
    expect((await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { deck } })).statusCode).toBe(200);
    const ex = await app.inject({ method: 'GET', url: `/api/projects/${p.id}/export.pptx` });
    expect(ex.statusCode).toBe(200);
    const xml = await (await JSZip.loadAsync(ex.rawPayload)).file('ppt/slides/slide1.xml')!.async('string');
    const pic = (id: string) => xml.split('<p:pic>').find((s) => s.includes(id))!;
    // contain：4in×4in 框内放 2:1 图 → 4in×2in，纵向居中（y = 1in + 1in）
    const c = pic('el_contain');
    expect(c).toMatch(/<a:off x="914400" y="1828800"\/>/);
    expect(c).toMatch(/<a:ext cx="3657600" cy="1828800"\/>/);
    // cover：外框仍为 4in×4in，左右通过 srcRect 裁切
    const v = pic('el_cover');
    expect(v).toMatch(/<a:ext cx="3657600" cy="3657600"\/>/);
    expect(v).toMatch(/<a:srcRect l="\d+" r="\d+"/);
  });
});
