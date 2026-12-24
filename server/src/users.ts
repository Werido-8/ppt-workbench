/** 账号与登录状态。密码只存加盐的 scrypt 结果，登录凭证只存哈希 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export interface User {
  id: string;
  name: string;
  role: 'user' | 'admin';
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /** 头像的随机种子，前端据此画出头像 */
  avatar: string;
}

const toUser = (r: Record<string, unknown>): User => ({
  id: r.id as string,
  name: r.name as string,
  role: r.role === 'admin' ? 'admin' : 'user',
  disabled: Boolean(r.disabled),
  createdAt: r.created_at as string,
  lastLoginAt: (r.last_login_at as string) ?? null,
  avatar: (r.avatar as string) ?? (r.id as string),
});

/** 全角、大小写不同但看起来一样的名字视为同一个 */
export const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase();
export const cleanName = (name: string) => name.normalize('NFKC').trim();

export function nameProblem(raw: string): string | null {
  const name = cleanName(raw);
  if ([...name].length < 2) return '账号至少 2 个字';
  if ([...name].length > 20) return '账号最多 20 个字';
  if (!/^[\p{Script=Han}A-Za-z0-9_-]+$/u.test(name)) return '账号只能用中文、字母、数字、下划线和短横线';
  return null;
}

const COMMON = new Set(['12345678', '123456789', '1234567890', '87654321', 'password', 'password1', 'passw0rd', 'qwertyui', 'qwerty123', 'abc12345', 'abcd1234', 'a1234567', '1q2w3e4r', '1qaz2wsx', 'iloveyou', 'woaini1314', '5201314520', 'admin123', 'admin888', '88888888', '11223344']);
export function passwordProblem(password: string, name: string): string | null {
  if (password.length < 8) return '密码至少 8 位';
  if (password.length > 64) return '密码最多 64 位';
  if (nameKey(password) === nameKey(name)) return '密码不能和账号一样';
  if (new Set(password).size < 3 || COMMON.has(password.toLowerCase())) return '这个密码太常见，容易被猜中';
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('base64')}.${(await scrypt(password, salt, 32, COST)).toString('base64')}`;
}

// 账号不存在时也照样算一遍，避免从响应快慢看出账号有没有注册
const DUMMY = `${Buffer.alloc(16).toString('base64')}.${Buffer.alloc(32).toString('base64')}`;

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;
/** 勾选“记住我”保持 30 天，常用就一直有效；不勾选的关掉浏览器就失效，服务端最多保留 12 小时 */
export const REMEMBER_MS = 30 * DAY;
const SHORT_MS = DAY / 2;

// 恢复码：16 位，去掉了容易看错的 I L O U；连字符、空格和大小写不影响核对
const CODE_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const randomCode = (n: number) => [...crypto.randomBytes(n)].map((b) => CODE_CHARS[b & 31]).join('');
const dashed = (code: string) => code.replace(/.{4}(?=.)/g, '$&-');
const codeKey = (code: string) => code.normalize('NFKC').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');

export const Users = {
  get(id: string): User | null {
    const r = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return r ? toUser(r) : null;
  },
  list(): (User & { projects: number })[] {
    return db
      .prepare('SELECT u.*, (SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id) AS projects FROM users u ORDER BY u.created_at')
      .all()
      .map((r) => ({ ...toUser(r), projects: Number(r.projects) }));
  },
  taken: (name: string) => !!db.prepare('SELECT 1 FROM users WHERE name_key = ?').get(nameKey(name)),
  hasAdmin: () => !!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get(),
  /** 密码先在外面算好哈希；这里到写入之间没有异步，不会同时产生两个首位管理员 */
  create(name: string, passHash: string, role: User['role']): User {
    const id = `u${crypto.randomBytes(9).toString('hex')}`;
    db.prepare('INSERT INTO users (id, name, name_key, pass_hash, role, created_at) VALUES (?,?,?,?,?,?)').run(id, cleanName(name), nameKey(name), passHash, role, new Date().toISOString());
    // 启用账号之前的项目都归第一位管理员
    if (role === 'admin') db.prepare('UPDATE projects SET owner_id = ? WHERE owner_id IS NULL').run(id);
    return this.get(id)!;
  },
  async verify(name: string, password: string): Promise<User | null> {
    const r = db.prepare('SELECT * FROM users WHERE name_key = ?').get(nameKey(name));
    const ok = await this.matches((r?.pass_hash as string) ?? DUMMY, password);
    return r && ok ? toUser(r) : null;
  },
  async matches(stored: string, password: string): Promise<boolean> {
    const [salt, hash] = stored.split('.').map((x) => Buffer.from(x, 'base64'));
    return crypto.timingSafeEqual(await scrypt(password, salt, 32, COST), hash);
  },
  setPassword(id: string, passHash: string) {
    db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(passHash, id);
  },
  setAvatar: (id: string, seed: string) => db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(seed, id),
  hasRecovery: (id: string) => !!db.prepare('SELECT 1 FROM users WHERE id = ? AND recovery_hash IS NOT NULL').get(id),
  /** 换一个新的恢复码，旧的立即作废。明文只在这里返回一次 */
  newRecovery(id: string): string {
    const code = randomCode(16);
    db.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').run(sha(code), id);
    return dashed(code);
  },
  clearRecovery: (id: string) => db.prepare('UPDATE users SET recovery_hash = NULL WHERE id = ?').run(id),
  byRecovery(name: string, code: string): User | null {
    const r = db.prepare('SELECT * FROM users WHERE name_key = ? AND recovery_hash = ?').get(nameKey(name), sha(codeKey(code)));
    return r ? toUser(r) : null;
  },
  setFlags(id: string, f: { disabled?: boolean; role?: User['role'] }) {
    if (f.disabled !== undefined) db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(f.disabled ? 1 : 0, id);
    if (f.role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(f.role, id);
    if (f.disabled) Sessions.endAll(id);
  },
};

export const Sessions = {
  start(userId: string, remember: boolean): string {
    const token = crypto.randomBytes(32).toString('base64url');
    const t = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
    db.prepare('INSERT INTO sessions (token_hash, user_id, remember, expires_at) VALUES (?,?,?,?)').run(sha(token), userId, remember ? 1 : 0, t + (remember ? REMEMBER_MS : SHORT_MS));
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date(t).toISOString(), userId);
    return token;
  },
  /** renewed：记住登录的有效期过了一天就顺延，调用方需要重发 Cookie */
  find(token: string): { user: User; renewed: boolean } | null {
    const h = sha(token);
    const r = db.prepare('SELECT s.remember, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0').get(h, Date.now());
    if (!r) return null;
    const life = r.remember ? REMEMBER_MS : SHORT_MS;
    const stale = Number(r.expires_at) - Date.now() < life - (r.remember ? DAY : 600_000);
    if (stale) db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() + life, h);
    return { user: toUser(r), renewed: stale && Boolean(r.remember) };
  },
  end: (token: string) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token)),
  count: (userId: string) => Number(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?').get(userId, Date.now())!.n),
  endAll(userId: string, exceptToken?: string) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, exceptToken ? sha(exceptToken) : '');
  },
};

/** 注册必须填邀请码，或者干脆不开放 */
export type Registration = { mode: 'invite' | 'closed'; code: string };
export const Registrations = {
  /** 还没有邀请码时自动生成一个，所以不会出现不用邀请码就能注册的空档 */
  get(): Registration {
    const r = db.prepare("SELECT value FROM settings WHERE key = 'registration'").get();
    return r ? (JSON.parse(r.value as string) as Registration) : this.save({ mode: 'invite', code: dashed(randomCode(8)) });
  },
  setMode(mode: Registration['mode']): Registration {
    return this.save({ ...this.get(), mode });
  },
  /** 换一个新的邀请码，旧的立即作废 */
  renew(): Registration {
    return this.save({ ...this.get(), code: dashed(randomCode(8)) });
  },
  /** 大小写、横线和空格不影响 */
  accepts(code: string): boolean {
    return crypto.timingSafeEqual(Buffer.from(sha(codeKey(code))), Buffer.from(sha(codeKey(this.get().code))));
  },
  save(v: Registration): Registration {
    db.prepare("INSERT INTO settings (key, value) VALUES ('registration', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(v));
    return v;
  },
};
