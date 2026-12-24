/** 入口：没登录显示首页，登录后才加载工作台 */
import React, { useEffect, useState } from 'react';
import { enter, loadSession, markExpired, submitAuth, useSession, type AuthState, type Me, authCall } from './session';

const Landing = React.lazy(() => import('./home/Landing'));
const App = React.lazy(() => import('./App').then((m) => ({ default: m.App })));

const plain: React.CSSProperties = { minHeight: '100vh', display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 14, fontFamily: 'system-ui, sans-serif' };

export function Root() {
  const { auth, me, expired, offline } = useSession();
  useEffect(() => {
    void loadSession();
    window.addEventListener('pptw:unauthorized', markExpired);
    // 在另一个标签页换了账号：当前页面还是上一个人的内容，重新加载
    const onShow = () => {
      const cur = useSession.getState();
      if (document.hidden || !cur.me || cur.expired) return;
      void authCall<AuthState & { user: Me | null }>('GET', 'state').then(({ user }) => {
        if (!user) markExpired();
        else if (user.id !== useSession.getState().me?.id) location.reload();
      }, () => null);
    };
    document.addEventListener('visibilitychange', onShow);
    return () => {
      window.removeEventListener('pptw:unauthorized', markExpired);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, []);

  if (offline && !auth) {
    return (
      <div style={plain}>
        <span>连不上服务</span>
        <button type="button" onClick={() => void loadSession()}>重试</button>
      </div>
    );
  }
  if (!auth) return null;
  return (
    <React.Suspense fallback={null}>
      {me ? <App key={me.id} /> : <Landing auth={auth} />}
      {me && expired ? <Relogin me={me} /> : null}
    </React.Suspense>
  );
}

/** 登录过期：盖在当前页面上重新输入密码，没保存的修改不会丢 */
function Relogin({ me }: { me: Me }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    try {
      enter((await submitAuth('login', { name: me.name, password, remember: true })).user);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="modal-mask confirm-mask">
      <form className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="relogin-t" onSubmit={submit}>
        <h2 id="relogin-t">登录过期了</h2>
        <p>重新输入「{me.name}」的密码就能继续，页面上的内容还在。</p>
        <input type="text" name="username" autoComplete="username" value={me.name} readOnly hidden />
        <input className="input" type="password" autoFocus autoComplete="current-password" aria-label="密码" value={password} onChange={(e) => { setPassword(e.target.value); setError(''); }} />
        {error ? <div className="err" role="alert" style={{ marginTop: 10 }}>{error}</div> : null}
        <div className="confirm-acts" style={{ marginTop: 14 }}>
          <button type="button" className="btn" onClick={() => location.reload()}>换个账号</button>
          <button type="submit" className="btn primary" disabled={busy || !password}>继续</button>
        </div>
      </form>
    </div>
  );
}
