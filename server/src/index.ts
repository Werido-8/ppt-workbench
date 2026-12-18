import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ACCESS_TOKEN, ASSET_DIR, HOST, MAX_UPLOAD_MB, PORT, RENDER_DIR, ROOT } from './config';
import { registerRoutes } from './routes';

process.removeAllListeners('warning'); // 屏蔽 node:sqlite 实验特性警告

export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 20 * 1024 * 1024 });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

  // 简易访问控制：设置 PPTW_ACCESS_TOKEN 后，API 需要 x-access-token 头
  if (ACCESS_TOKEN) {
    app.addHook('onRequest', async (req, reply) => {
      if (!req.url.startsWith('/api/') || req.url === '/api/health') return;
      const tok = req.headers['x-access-token'] ?? new URL(req.url, 'http://x').searchParams.get('token');
      if (tok !== ACCESS_TOKEN) return reply.code(401).send({ error: '未授权：需要访问令牌' });
    });
  }
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
  });

  await app.register(fastifyStatic, { root: ASSET_DIR, prefix: '/assets/', decorateReply: false });
  await app.register(fastifyStatic, { root: RENDER_DIR, prefix: '/renders/', decorateReply: false });
  await registerRoutes(app);

  // 生产模式：托管前端构建产物
  const webDist = path.join(ROOT, 'web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/', decorateReply: true });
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
