import type { FastifyInstance, InjectOptions } from 'fastify';

export const PASSWORD = 'correct-horse-7';

export const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie'] ?? '').split(';')[0];

/** 当前的邀请码 */
export const inviteCode = async () => (await import('../src/users')).Registrations.get().code;

/** 注册一个账号，返回带着它登录状态的请求函数；同一服务里第一个注册的是管理员 */
export async function register(app: FastifyInstance, name: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name, password: PASSWORD, code: await inviteCode() } });
  if (r.statusCode !== 200) throw new Error(`注册失败：${r.body}`);
  const cookie = cookieOf(r);
  const raw = app.inject.bind(app) as (o: InjectOptions) => Promise<Awaited<ReturnType<FastifyInstance['inject']>>>;
  const call = (o: InjectOptions | string) => {
    const opts = typeof o === 'string' ? { url: o } : o;
    return raw({ ...opts, headers: { cookie, ...opts.headers } });
  };
  return { id: r.json().user.id as string, cookie, call };
}

/** 与权限无关的测试用：之后 app.inject 都以这个账号发出 */
export async function signIn(app: FastifyInstance) {
  const { call, cookie } = await register(app, 'tester');
  (app as unknown as { inject: unknown }).inject = call;
  return cookie;
}
