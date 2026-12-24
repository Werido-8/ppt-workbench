/** 登录、注册、成员管理接口，以及所有接口共用的权限关卡 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { canEditProject, canReadAsset, canReadTemplate, findForeignRef, projectOwner } from './access';
import { ACCESS_TOKEN, HOST } from './config';
import { Projects } from './db';
import { hashPassword, nameProblem, passwordProblem, Registrations, REMEMBER_MS, Sessions, Users, type User } from './users';
import { usageOf, usageScope, usageTotals } from './usage';

declare module 'fastify' {
  interface FastifyRequest {
    /** 当前登录的人；只有公开接口里可能为空 */
    user: User;
  }
}

/** 常量时间比较，避免按响应时间猜测口令 */
function safeEqual(a: string, b: string): boolean {
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// ---------------- 登录凭证 Cookie ----------------
const COOKIE = 'pptw_sid';
const readSid = (req: FastifyRequest) => /(?:^|;\s*)pptw_sid=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1] ?? null;
function setSid(req: FastifyRequest, reply: FastifyReply, token: string | null, remember = false) {
  const https = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
  const age = token === null ? '; Max-Age=0' : remember ? `; Max-Age=${REMEMBER_MS / 1000}` : '';
  reply.header('set-cookie', `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax${age}${https ? '; Secure' : ''}`);
}

// ---------------- 权限关卡 ----------------
/** 不登录也能用的接口，写全「方法 路由」；其余 /api、/assets、/renders 一律要登录 */
const PUBLIC = new Set(['GET /api/health', 'GET /api/auth/state', 'GET /api/auth/name', 'POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/reset', 'POST /api/auth/logout']);
/** 影响所有人的设置（模型密钥、默认流程、默认模板、用户），只有管理员能动 */
const ADMIN = [/ \/api\/models\//, /^PUT \/api\/pipelines\//, / \/api\/admin\//, / \/api\/projects\/:id\/case$/, / \/api\/templates\/:id\/(shared|replace)$/];
/** 内置案例对所有人开放的操作 */
const CASE_OPEN = new Set(['GET /api/projects/:id/cover', 'GET /api/projects/:id/show', 'POST /api/projects/:id/copy']);

export function registerGuard(app: FastifyInstance) {
  app.decorateRequest('user', null as unknown as User);

  // 用命中的路由来判断，不看原始网址：/%61pi/ 这类编码写法也会命中同一个路由，按网址前缀判断会被绕过
  app.addHook('onRequest', async (req, reply) => {
    const url = req.routeOptions.url ?? '';
    if (!/^\/(api|assets|renders)\//.test(url)) return;
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const route = `${method} ${url}`;

    // 别的网站借用已登录的浏览器来提交
    const origin = req.headers.origin;
    if (method !== 'GET' && origin && ![req.headers.host, req.host].includes(origin.replace(/^https?:\/\//, ''))) return reply.code(403).send({ error: '不允许从其他网站提交' });

    const sid = readSid(req);
    const found = sid ? Sessions.find(sid) : null;
    if (found) {
      req.user = found.user;
      if (found.renewed) setSid(req, reply, sid, true);
    }
    if (PUBLIC.has(route)) return;
    if (!found) return reply.code(401).send({ error: '请先登录' });
    const { user } = found;
    if (user.role !== 'admin' && ADMIN.some((re) => re.test(route))) return reply.code(403).send({ error: '只有管理员能修改' });

    const id = (req.params as { id?: string }).id ?? '';
    if (/^\/api\/projects\/:id(\/|$)/.test(url)) {
      // 别人的项目一律说不存在，不透露它是否存在
      if (!canEditProject(user, id) && !(CASE_OPEN.has(route) && Projects.access(id)?.isCase)) return reply.code(404).send({ error: '项目不存在' });
    } else if (/^\/api\/templates\/:id(\/|$)/.test(url)) {
      if (!canReadTemplate(user, id)) return reply.code(404).send({ error: '模板不存在' });
    } else if (url.startsWith('/assets/') || url.startsWith('/renders/')) {
      const m = /^([A-Za-z0-9_-]+)\/([^/\\]+)$/.exec((req.params as { '*'?: string })['*'] ?? '');
      const ok = m && m[2] !== '..' && (url.startsWith('/assets/') ? canReadAsset(user, m[1], m[2]) : canEditProject(user, m[1]));
      if (!ok) return reply.code(404).send({ error: 'Not found' });
      reply.header('cache-control', 'private, no-cache');
    }
  });

  // 稿件只能引用主人看得到的素材和模板。管理员代改别人的稿件时，也按稿件主人的权限检查
  app.addHook('preHandler', async (req, reply) => {
    const url = req.routeOptions.url ?? '';
    if (!req.user || !req.body || !url.startsWith('/api/') || url.startsWith('/api/auth/')) return;
    const owner = url.startsWith('/api/projects/:id') ? projectOwner((req.params as { id: string }).id) : req.user;
    const bad = owner && findForeignRef(owner, req.body);
    if (bad) return reply.code(400).send({ error: bad });
  });

  // 从这里往后的模型调用都算在当前登录的人名下
  app.addHook('preHandler', (req, _reply, done) => {
    if (!req.user) return done();
    const url = req.routeOptions.url ?? '';
    usageScope.run({ userId: req.user.id, projectId: url.startsWith('/api/projects/:id') ? (req.params as { id: string }).id : null }, done);
  });
}

// ---------------- 防止反复试密码 ----------------
const hits = new Map<string, { n: number; until: number }>();
/** 先计数再处理，同时发很多个请求也绕不过去；返回还要等几秒，0 表示放行 */
function limited(key: string, max: number, windowMs: number): number {
  const t = Date.now();
  if (hits.size > 5000) for (const [k, v] of hits) if (v.until < t) hits.delete(k);
  const cur = hits.get(key);
  if (!cur || cur.until < t) {
    hits.set(key, { n: 1, until: t + windowMs });
    return 0;
  }
  return ++cur.n > max ? Math.ceil((cur.until - t) / 1000) : 0;
}
const MIN = 60_000;
const tooMany = (reply: FastifyReply, wait: number, what = '试得太频繁了') =>
  reply.code(429).header('retry-after', String(wait)).send({ error: `${what}，请 ${wait > 90 ? `${Math.ceil(wait / 60)} 分钟` : `${wait} 秒`}后再试` });

const publicUser = (u: User) => ({ id: u.id, name: u.name, role: u.role, avatar: u.avatar });

export async function registerAuthRoutes(app: FastifyInstance) {
  const small = { bodyLimit: 8 * 1024 };

  app.get('/api/auth/state', async (req) => {
    const setup = !Users.hasAdmin();
    return { user: req.user ? publicUser(req.user) : null, setup, needCode: setup ? !!ACCESS_TOKEN : Registrations.get().mode === 'invite', closed: !setup && Registrations.get().mode === 'closed' };
  });

  /** 注册时边输入边告诉用户账号能不能用 */
  app.get('/api/auth/name', async (req, reply) => {
    const wait = limited(`name|${req.ip}`, 60, MIN);
    if (wait) return tooMany(reply, wait);
    const name = String((req.query as { name?: unknown }).name ?? '');
    const error = nameProblem(name) ?? (Users.taken(name) ? '这个账号已经有人用了' : null);
    return { ok: !error, error };
  });

  const Register = z.object({ name: z.string().max(80), password: z.string().max(200), code: z.string().max(200).optional(), remember: z.boolean().optional() });
  app.post('/api/auth/register', small, async (req, reply) => {
    const b = Register.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '请填写账号和密码' });
    const { name, password, code = '', remember = false } = b.data;

    const gate = (): { field: string; error: string; status: number } | null => {
      if (!Users.hasAdmin()) {
        // 第一个账号就是管理员，对外开放的服务必须凭服务器上的令牌领取
        if (ACCESS_TOKEN) return safeEqual(code.trim(), ACCESS_TOKEN) ? null : { field: 'code', error: '访问令牌不对，请用服务器上设置的 PPTW_ACCESS_TOKEN', status: 403 };
        // 没设令牌时只允许在本机领取；前面有反向代理的话，来的可能是外人
        const local = ['127.0.0.1', 'localhost', '::1'].includes(HOST) && ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname) && !req.headers['x-forwarded-for'];
        return local ? null : { field: 'code', error: '请先在服务器上设置 PPTW_ACCESS_TOKEN，再创建管理员', status: 403 };
      }
      const reg = Registrations.get();
      if (reg.mode === 'closed') return { field: 'name', error: '现在不开放注册，请联系管理员', status: 403 };
      if (reg.mode === 'invite' && !(reg.code && safeEqual(code.trim(), reg.code))) return { field: 'code', error: '邀请码不对', status: 403 };
      return null;
    };
    const check = () => {
      const g = gate();
      if (g) return g;
      const n = nameProblem(name) ?? (Users.taken(name) ? '这个账号已经有人用了' : null);
      if (n) return { field: 'name', error: n, status: Users.taken(name) ? 409 : 400 };
      const p = passwordProblem(password, name);
      return p ? { field: 'password', error: p, status: 400 } : null;
    };
    const early = check();
    // 猜邀请码单独限次；填错账号密码不占注册次数
    const wait = early ? (early.field === 'code' ? limited(`code|${req.ip}`, 10, 15 * MIN) : 0) : limited(`reg|${req.ip}`, 30, 60 * MIN);
    if (wait) return tooMany(reply, wait);
    if (early) return reply.code(early.status).send(early);
    const hash = await hashPassword(password);
    // 算密码要几十毫秒，期间可能有人抢注同名或抢先成为管理员，写入前再查一遍
    const late = check();
    if (late) return reply.code(late.status).send(late);
    const user = Users.create(name, hash, Users.hasAdmin() ? 'user' : 'admin');
    setSid(req, reply, Sessions.start(user.id, remember), remember);
    return { user: publicUser(user), recovery: Users.newRecovery(user.id) };
  });

  const Login = z.object({ name: z.string().min(1).max(80), password: z.string().min(1).max(200), remember: z.boolean().optional() });
  app.post('/api/auth/login', small, async (req, reply) => {
    const b = Login.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '请填写账号和密码' });
    const { name, password, remember = false } = b.data;
    const one = `login|${req.ip}|${name.normalize('NFKC').trim().toLowerCase()}`;
    const wait = Math.max(limited(one, 8, 15 * MIN), limited(`login|${req.ip}`, 60, 15 * MIN));
    if (wait) return tooMany(reply, wait);
    const user = await Users.verify(name, password);
    if (!user) return reply.code(401).send({ error: '账号或密码不对' });
    if (user.disabled) return reply.code(403).send({ error: '这个账号已停用，请联系管理员' });
    hits.delete(one);
    const old = readSid(req);
    if (old) Sessions.end(old);
    setSid(req, reply, Sessions.start(user.id, remember), remember);
    return { user: publicUser(user) };
  });

  /** 忘记密码：凭注册时给的恢复码设新密码。用过就换一个新的恢复码 */
  const Reset = z.object({ name: z.string().max(80), code: z.string().max(80), password: z.string().max(200), remember: z.boolean().optional() });
  app.post('/api/auth/reset', small, async (req, reply) => {
    const b = Reset.safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '请填写账号、恢复码和新密码' });
    const { name, code, password, remember = false } = b.data;
    const p = passwordProblem(password, name);
    if (p) return reply.code(400).send({ field: 'password', error: p });
    const wait = limited(`reset|${req.ip}`, 10, 15 * MIN);
    if (wait) return tooMany(reply, wait);
    // 不区分是账号不存在还是恢复码不对，免得被人用来试探账号
    const wrong = () => reply.code(400).send({ field: 'code', error: '账号或恢复码不对' });
    if (!Users.byRecovery(name, code)) return wrong();
    const hash = await hashPassword(password);
    // 恢复码只能用一次：同时发来的第二个请求到这里已经对不上了
    const user = Users.byRecovery(name, code);
    if (!user) return wrong();
    if (user.disabled) return reply.code(403).send({ field: 'name', error: '这个账号已停用，请联系管理员' });
    const recovery = Users.newRecovery(user.id);
    Users.setPassword(user.id, hash);
    Sessions.endAll(user.id);
    hits.delete(`reset|${req.ip}`);
    setSid(req, reply, Sessions.start(user.id, remember), remember);
    return { user: publicUser(user), recovery };
  });

  // ---------------- 个人信息 ----------------
  app.get('/api/auth/me', async (req) => {
    const tz = Math.max(-840, Math.min(840, Math.round(Number((req.query as { tz?: string }).tz)) || 0));
    const { user } = req;
    return { ...publicUser(user), createdAt: user.createdAt, projects: Projects.count(user.id), hasRecovery: Users.hasRecovery(user.id), devices: Sessions.count(user.id), usage: usageOf(user.id, tz) };
  });

  app.post('/api/auth/avatar', small, async (req, reply) => {
    const b = z.object({ seed: z.string().regex(/^[a-z0-9]{4,32}$/i) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    Users.setAvatar(req.user.id, b.data.seed);
    return { ok: true };
  });

  /** 换恢复码要先验证密码，免得别人趁电脑没锁拿走账号 */
  app.post('/api/auth/recovery', small, async (req, reply) => {
    const b = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '请填写密码' });
    const wait = limited(`pw|${req.user.id}`, 8, 15 * MIN);
    if (wait) return tooMany(reply, wait);
    if (!(await Users.verify(req.user.name, b.data.password))) return reply.code(400).send({ error: '密码不对' });
    hits.delete(`pw|${req.user.id}`);
    return { recovery: Users.newRecovery(req.user.id) };
  });

  app.post('/api/auth/logout-others', small, async (req) => {
    Sessions.endAll(req.user.id, readSid(req) ?? undefined);
    return { ok: true };
  });

  app.post('/api/auth/logout', small, async (req, reply) => {
    const sid = readSid(req);
    if (sid) Sessions.end(sid);
    setSid(req, reply, null);
    return { ok: true };
  });

  app.post('/api/auth/password', small, async (req, reply) => {
    const b = z.object({ current: z.string().min(1).max(200), next: z.string().max(200) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '请填写当前密码和新密码' });
    const wait = limited(`pw|${req.user.id}`, 8, 15 * MIN);
    if (wait) return tooMany(reply, wait);
    if (!(await Users.verify(req.user.name, b.data.current))) return reply.code(400).send({ error: '当前密码不对' });
    const p = passwordProblem(b.data.next, req.user.name);
    if (p) return reply.code(400).send({ error: p });
    Users.setPassword(req.user.id, await hashPassword(b.data.next));
    hits.delete(`pw|${req.user.id}`);
    Sessions.endAll(req.user.id, readSid(req) ?? undefined);
    return { ok: true };
  });

  // ---------------- 用户管理（仅管理员，由关卡统一拦截） ----------------
  app.get('/api/admin/users', async () => {
    const spent = usageTotals();
    return { users: Users.list().map((u) => ({ ...u, spentUsd: spent.get(u.id) ?? 0 })), registration: Registrations.get() };
  });

  app.patch('/api/admin/users/:id', small, async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z.object({ disabled: z.boolean().optional(), role: z.enum(['user', 'admin']).optional() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    if (!Users.get(id)) return reply.code(404).send({ error: '用户不存在' });
    // 不能动自己，这样永远至少留有一位能用的管理员
    if (id === req.user.id) return reply.code(400).send({ error: '不能停用自己或改自己的身份' });
    Users.setFlags(id, b.data);
    return { ok: true };
  });

  /** 恢复码也丢了的，由管理员重置：生成一个临时密码，只显示这一次。旧恢复码一并作废，本人登录后可重新生成 */
  app.post('/api/admin/users/:id/password', small, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!Users.get(id)) return reply.code(404).send({ error: '用户不存在' });
    if (id === req.user.id) return reply.code(400).send({ error: '自己的密码请在账号菜单里修改' });
    const password = crypto.randomBytes(9).toString('base64url');
    Users.setPassword(id, await hashPassword(password));
    Users.clearRecovery(id);
    Sessions.endAll(id);
    return { password };
  });

  app.put('/api/admin/registration', small, async (req, reply) => {
    const b = z.object({ mode: z.enum(['open', 'invite', 'closed']), code: z.string().trim().max(60).default('') }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    if (b.data.mode === 'invite' && b.data.code.length < 4) return reply.code(400).send({ error: '邀请码至少 4 位' });
    Registrations.set(b.data);
    return b.data;
  });
}
