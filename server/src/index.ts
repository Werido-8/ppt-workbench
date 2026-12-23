import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ACCESS_TOKEN, ASSET_DIR, HOST, MAX_UPLOAD_MB, PORT, RENDER_DIR, ROOT } from './config';
import { registerRoutes } from './routes';

process.removeAllListeners('warning'); // 屏蔽 node:sqlite 实验特性警告

/** 常量时间比较，避免按响应时间猜测令牌 */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 20 * 1024 * 1024 });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

  // 简易访问控制：设置 PPTW_ACCESS_TOKEN 后，API 与项目素材/渲染图都需要令牌
  // （x-access-token 头，或前端写入的同站 Cookie pptw_token；不再接受 URL 参数，避免令牌进入日志/历史）
  if (ACCESS_TOKEN) {
    app.addHook('onRequest', async (req, reply) => {
      const url = req.url;
      const isHealth = url === '/api/health' || url.startsWith('/api/health?');
      const guarded = (url.startsWith('/api/') && !isHealth) || url.startsWith('/assets/') || url.startsWith('/renders/');
      if (!guarded) return;
      const cookie = /(?:^|;\s*)pptw_token=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
      let tok = req.headers['x-access-token'];
      if (tok === undefined && cookie) {
        try { tok = decodeURIComponent(cookie); } catch { tok = undefined; }
      }
      if (!safeEqual(typeof tok === 'string' ? tok : '', ACCESS_TOKEN)) return reply.code(401).send({ error: '未授权：需要访问令牌' });
    });
  }
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
  });

  // 用户上传内容与渲染图：强制沙箱 CSP，即便是 SVG/HTML 也无法执行脚本（存储型 XSS 防护）
  const sandboxHeaders = (res: { setHeader: (k: string, v: string) => void }) => {
    res.setHeader('content-security-policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
  };
  await app.register(fastifyStatic, { root: ASSET_DIR, prefix: '/assets/', decorateReply: false, setHeaders: sandboxHeaders });
  await app.register(fastifyStatic, { root: RENDER_DIR, prefix: '/renders/', decorateReply: false, setHeaders: sandboxHeaders });
  await registerRoutes(app);

  // 生产模式：托管前端构建产物
  const webDist = path.join(ROOT, 'web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', decorateReply: true, preCompressed: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/') || req.url.startsWith('/renders/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const app = await buildApp();
  await app.listen({ port: PORT, host: HOST });
}
