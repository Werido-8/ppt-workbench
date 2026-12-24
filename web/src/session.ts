/** 当前登录的人。登录凭证在 HttpOnly Cookie 里，网页脚本读不到，这里只有名字和身份 */
import { create } from 'zustand';

export interface Me {
  id: string;
  name: string;
  role: 'user' | 'admin';
  /** 头像的随机种子 */
  avatar: string;
}
export interface AuthState {
  /** 还没有管理员，第一个注册的账号就是管理员 */
  setup: boolean;
  /** 注册要填访问令牌（首位管理员）或邀请码 */
  needCode: boolean;
  closed: boolean;
}

export const useSession = create<{ auth: AuthState | null; me: Me | null; expired: boolean; offline: boolean }>(() => ({ auth: null, me: null, expired: false, offline: false }));

export const useIsAdmin = () => useSession((s) => s.me?.role === 'admin');

export class AuthError extends Error {
  constructor(message: string, readonly status: number, readonly field?: string) {
    super(message);
  }
}
export async function authCall<T>(method: string, path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/auth/${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body && JSON.stringify(body) });
  } catch {
    throw new AuthError('连不上服务，请检查网络后重试', 0);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string; field?: string }) | null;
  if (!res.ok || !data) throw new AuthError(data?.error ?? `服务暂时不可用（${res.status}）`, res.status, data?.field);
  return data;
}

const WHO = 'pptw:who';
const LAST_NAME = 'pptw:last-name';
const boxOf = (id: string) => `pptw-box:${id}`;
const shared = (k: string) => k === WHO || k === LAST_NAME || k.startsWith('pptw-box:') || k.includes('theme');

/** 便签、常用提示词等存在浏览器里。同一台电脑换人登录时各存各的，不会看到上一个人的 */
function switchLocalData(id: string) {
  try {
    const was = localStorage.getItem(WHO);
    if (was && was !== id) {
      const mine = Object.keys(localStorage).filter((k) => !shared(k));
      localStorage.setItem(boxOf(was), JSON.stringify(Object.fromEntries(mine.map((k) => [k, localStorage.getItem(k)]))));
      mine.forEach((k) => localStorage.removeItem(k));
      sessionStorage.clear();
      const back = JSON.parse(localStorage.getItem(boxOf(id)) ?? '{}') as Record<string, string>;
      Object.entries(back).forEach(([k, v]) => localStorage.setItem(k, v));
      localStorage.removeItem(boxOf(id));
    }
    localStorage.setItem(WHO, id);
  } catch {
    /* 浏览器禁用了本地存储，不影响登录 */
  }
}

export const lastName = () => {
  try {
    return localStorage.getItem(LAST_NAME) ?? '';
  } catch {
    return '';
  }
};

/** 必须在加载工作台代码之前调用：那些模块一加载就会读本地数据 */
export function enter(me: Me) {
  switchLocalData(me.id);
  useSession.setState({ me, expired: false });
}

export async function loadSession() {
  // 旧版把访问令牌存在浏览器里，已经没用了，清掉
  try {
    localStorage.removeItem('pptw-token');
    document.cookie = 'pptw_token=; path=/; max-age=0';
  } catch {
    /* ignore */
  }
  try {
    const { user, ...auth } = await authCall<AuthState & { user: Me | null }>('GET', 'state');
    if (user) enter(user);
    useSession.setState({ auth, offline: false });
  } catch {
    useSession.setState({ offline: true });
  }
}

/** 注册和重设密码会带回一个恢复码，只显示这一次 */
export async function submitAuth(kind: 'login' | 'register' | 'reset', body: { name: string; password: string; code?: string; remember: boolean }): Promise<{ user: Me; recovery?: string }> {
  const r = await authCall<{ user: Me; recovery?: string }>('POST', kind, body);
  try {
    if (body.remember) localStorage.setItem(LAST_NAME, r.user.name);
    else localStorage.removeItem(LAST_NAME);
  } catch {
    /* ignore */
  }
  return r;
}

export async function logout() {
  await authCall('POST', 'logout', {}).catch(() => null);
  location.hash = '#/';
  location.reload();
}

/** 接口返回 401：保留正在编辑的页面，弹窗重新输入密码 */
export function markExpired() {
  if (useSession.getState().me) useSession.setState({ expired: true });
}
