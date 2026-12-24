import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { registerAuthRoutes, registerGuard } from './auth';
import { ASSET_DIR, HOST, MAX_UPLOAD_MB, PORT, RENDER_DIR, ROOT } from './config';
import { registerRoutes } from './routes';

declare module 'fastify' {
  interface FastifyInstance {
    allRoutes: { method: string; url: string }[];
  }
}

process.removeAllListeners('warning'); // 屏蔽 node:sqlite 实验特性警告

export async function buildApp() {
  // 只信本机反向代理报来的访客地址：不信的话，所有访客会共用一份登录限次
  const app = Fastify({ trustProxy: 'loopback', logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 20 * 1024 * 1024 });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

  // 记下注册过的全部路由，权限测试据此逐个检查，新加的接口漏了权限会直接测试失败
  const routes: { method: string; url: string }[] = [];
  app.addHook('onRoute', (r) => { for (const method of [r.method].flat()) routes.push({ method, url: r.url }); });
  app.decorate('allRoutes', routes);

  // 所有路由的登录与权限检查，必须在注册路由之前挂上
  registerGuard(app);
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
  await registerAuthRoutes(app);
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
