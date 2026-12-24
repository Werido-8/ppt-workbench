/** 未登录时的首页：左边登录和注册，右边是用这个工具做出来的真实成稿 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AuthError, authCall, enter, lastName, submitAuth, useSession, type AuthState, type Me } from '../session';
import './landing.css';
import { LoginPet, type PetPose } from './LoginPet';
import { RecoveryCard } from './RecoveryCard';
import { PinField } from './PinField';
import { mountWave, type Wave } from './wave';

type Mode = 'login' | 'register' | 'reset';
type FieldKey = 'name' | 'password' | 'confirm' | 'code';
const MIN = 8;
const CODE_LEN = 19;
/** 恢复码每 4 位加一个横线 */
const formatCode = (v: string) => (v.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 16).match(/.{1,4}/g) ?? []).join('-');

/** 密码提示：先说还差多少，够长之后再说好不好猜 */
function passwordHint(pw: string, name: string): { text: string; tone: '' | 'ok' | 'bad' } {
  if (!pw) return { text: '至少 8 位', tone: '' };
  if (pw.length < MIN) return { text: `还差 ${MIN - pw.length} 位`, tone: '' };
  if (new Set(pw).size < 3) return { text: '重复太多，容易被猜中', tone: 'bad' };
  if (name && pw.toLowerCase() === name.trim().toLowerCase()) return { text: '不能和账号一样', tone: 'bad' };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const score = pw.length + kinds * 2;
  return { text: score >= 20 ? '很难猜中' : score >= 14 ? '不错' : '能用，再长一点更好', tone: 'ok' };
}

export default function Landing({ auth }: { auth: AuthState }) {
  const root = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const wave = useRef<Wave | null>(null);

  const [mode, setMode] = useState<Mode>(auth.setup ? 'register' : 'login');
  const [name, setName] = useState(lastName);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(true);
  const [show, setShow] = useState(false);
  const [focus, setFocus] = useState<FieldKey | null>(null);
  const [caret, setCaret] = useState(0);
  const [caps, setCaps] = useState(false);
  const [near, setNear] = useState(false);
  const [card, setCard] = useState<{ me: Me; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [welcome, setWelcome] = useState('');
  const [error, setError] = useState<{ field: FieldKey; text: string } | null>(null);
  const [nameState, setNameState] = useState<{ name: string; ok: boolean; text: string } | null>(null);
  const [mouse, setMouse] = useState({ x: 0.4, y: 0.4 });
  const reg = mode === 'register';
  const reset = mode === 'reset';
  /** 要设新密码的：注册和重设 */
  const fresh = mode !== 'login';

  // 右侧画面
  useEffect(() => {
    const el = root.current!;
    const w = mountWave(el);
    wave.current = w;
    document.title = 'PPT Workbench 所想，皆成篇';
    return () => w.destroy();
  }, []);

  // 页仔平时看着鼠标
  useEffect(() => {
    const on = (e: PointerEvent) => {
      const r = petRef.current?.getBoundingClientRect();
      if (!r) return;
      const f = (d: number) => Math.round(Math.max(-1, Math.min(1, d / 260)) * 10) / 10;
      setMouse({ x: f(e.clientX - r.left - r.width / 2), y: f(e.clientY - r.top - r.height / 2) });
    };
    window.addEventListener('pointermove', on, { passive: true });
    return () => window.removeEventListener('pointermove', on);
  }, []);

  // 注册时边输入边查账号能不能用
  useEffect(() => {
    const n = name.trim();
    setNameState(null);
    if (!reg || !n) return;
    let alive = true;
    const t = window.setTimeout(() => {
      authCall<{ ok: boolean; error: string | null }>('GET', `name?name=${encodeURIComponent(n)}`).then(
        (r) => alive && setNameState({ name: n, ok: r.ok, text: r.error ?? '可以用' }),
        () => null,
      );
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [name, reg]);

  const pw = passwordHint(password, name);
  const wrongAt = useMemo(() => {
    for (let i = 0; i < confirm.length; i++) if (confirm[i] !== password[i]) return i;
    return -1;
  }, [confirm, password]);
  const matched = !!confirm && confirm === password;

  // ---------- 每个输入框旁边的一句话 ----------
  const hint = (k: FieldKey): { text: string; tone: '' | 'ok' | 'bad' } => {
    if (error?.field === k) return { text: error.text, tone: 'bad' };
    if (caps && focus === k && (k === 'password' || k === 'confirm')) return { text: '大写锁定开着', tone: 'bad' };
    if (!fresh) return { text: '', tone: '' };
    if (k === 'name' && reset) return { text: '', tone: '' };
    if (k === 'name') return nameState && name.trim() ? { text: nameState.text, tone: nameState.ok ? 'ok' : 'bad' } : { text: '中文、字母或数字都行', tone: '' };
    if (k === 'password') return pw;
    if (k === 'code' && reset) return { text: '注册时给你的 16 位', tone: code.length === CODE_LEN ? 'ok' : '' };
    if (k === 'code') return { text: auth.setup ? '服务器上的 PPTW_ACCESS_TOKEN' : '向管理员要', tone: '' };
    if (!confirm) return { text: '逐位和上面核对', tone: '' };
    if (matched) return { text: '每一位都对上了', tone: 'ok' };
    if (wrongAt >= password.length) return { text: `多了 ${confirm.length - password.length} 位`, tone: 'bad' };
    if (wrongAt >= 0) return { text: `第 ${wrongAt + 1} 位不一样，点它可以改`, tone: 'bad' };
    return { text: `对上 ${confirm.length} 位，还差 ${password.length - confirm.length} 位`, tone: '' };
  };

  // ---------- 按钮随填写进度填满 ----------
  const needCode = reset || (reg && auth.needCode);
  const confirmPart = password ? (wrongAt >= 0 ? wrongAt : confirm.length) / Math.max(password.length, MIN) : 0;
  const parts = fresh
    ? [reset ? (name.trim() ? 1 : 0) : nameState?.ok ? 1 : 0, pw.tone === 'bad' ? 0.5 : Math.min(1, password.length / MIN), confirmPart, ...(needCode ? [reset ? code.length / CODE_LEN : code.trim() ? 1 : 0] : [])]
    : [name.trim() ? 1 : 0, Math.min(1, password.length / MIN)];
  const sum = parts.reduce((a, b) => a + b, 0) / parts.length;
  /** 全部填对，可以提交了 */
  const ready = sum >= 1 && (!fresh || matched) && !error;
  const progress = ready ? 1 : Math.min(0.96, sum);

  // ---------- 页仔 ----------
  const petRef = useRef<HTMLDivElement>(null);
  const fields: FieldKey[] = ['name', 'password', ...(fresh ? (['confirm'] as const) : []), ...(needCode ? (['code'] as const) : [])];
  // 填完了就跳到按钮上招手。登录时留在原位，那里有「忘记密码」
  const onGo = ready && fresh;
  const perch: FieldKey | 'go' = error?.field ?? (onGo ? 'go' : focus ?? 'name');
  const hiding = focus === 'password' || focus === 'confirm';
  const pose: PetPose = welcome ? 'star' : error ? 'error' : onGo || (ready && near) ? 'cheer' : focus === 'confirm' && matched ? 'happy' : hiding ? (show ? 'peek' : 'cover') : 'watch';
  const look = pose === 'watch' && (focus === 'name' || focus === 'code') ? { x: Math.min(1, -1 + (focus === 'name' ? name : code).length / 14), y: 0.9 } : pose === 'watch' ? mouse : { x: 0, y: 0 };
  useLayoutEffect(() => {
    const place = () => {
      const box = form.current?.querySelector<HTMLElement>(perch === 'go' ? '.go' : `[data-f="${fields.includes(perch) ? perch : 'name'}"] .box`);
      if (box && petRef.current) petRef.current.style.transform = `translateY(${box.offsetTop - petRef.current.offsetHeight + 4}px)`;
    };
    place();
    const ro = new ResizeObserver(place);
    if (form.current) ro.observe(form.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perch, mode, auth.needCode, !!card]);

  // ---------- 动作 ----------
  const edit = (k: FieldKey, set: (v: string) => void) => (v: string) => {
    set(v);
    setError((e) => (e?.field === k || (e && !fresh) ? null : e));
    wave.current?.ripple(k === 'confirm' && v && v[v.length - 1] !== password[v.length - 1] ? 1.3 : 0.6);
  };
  const fail = (field: FieldKey, text: string) => {
    setError({ field, text });
    const el = form.current?.querySelector<HTMLInputElement>(`[data-f="${field}"] input`);
    el?.focus({ preventScroll: true });
    el?.select();
  };
  const swap = (m: Mode) => {
    if (m === mode || busy) return;
    setMode(m);
    setError(null);
    setPassword('');
    setConfirm('');
    setCode('');
    setShow(false);
    wave.current?.ripple(1.2);
  };

  /** 道别一下再进工作台 */
  const go = (me: Me) => {
    void import('../App');
    setWelcome(me.name);
    const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
    window.setTimeout(() => {
      useSession.setState({ auth: { ...auth, setup: false } });
      enter(me);
    }, calm ? 0 : 900);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || welcome) return;
    if (!name.trim()) return fail('name', '先填账号');
    if (reg && nameState && nameState.name === name.trim() && !nameState.ok) return fail('name', nameState.text);
    if (!password) return fail('password', '还没填密码');
    if (fresh) {
      if (reset && code.length < CODE_LEN) return fail('code', '恢复码是 16 位');
      if (password.length < MIN || pw.tone === 'bad') return fail('password', pw.text);
      if (!matched) return fail('confirm', confirm ? hint('confirm').text : '再输一遍密码');
      if (needCode && !code.trim()) return fail('code', auth.setup ? '填访问令牌' : '填邀请码');
    }
    setBusy(true);
    setError(null);
    void import('../App');
    try {
      const { user, recovery } = await submitAuth(mode, { name: name.trim(), password, remember, ...(needCode ? { code: code.trim() } : {}) });
      (document.activeElement as HTMLElement | null)?.blur();
      wave.current?.next();
      if (recovery) {
        setCard({ me: user, code: recovery });
        setBusy(false);
      } else go(user);
    } catch (err) {
      const x = err as AuthError;
      setBusy(false);
      const at = (['name', 'password', 'code'] as const).find((k) => k === x.field && (k !== 'code' || needCode));
      fail(at ?? (fresh ? 'name' : 'password'), x.message);
      // 令牌或邀请码的要求可能刚被管理员改过
      if (x.status === 403 && reg) void authCall<AuthState>('GET', 'state').then(({ setup, needCode, closed }) => useSession.setState({ auth: { setup, needCode, closed } }), () => null);
    }
  };

  const bind = (k: FieldKey) => ({
    onFocus: () => setFocus(k),
    onBlur: () => setFocus((f) => (f === k ? null : f)),
  });
  const onKey = (e: React.KeyboardEvent) => setCaps(e.getModifierState('CapsLock'));
  const label = (k: FieldKey, text: string) => {
    const h = hint(k);
    return (
      <div className="lab">
        <label htmlFor={ids[k]}>{text}</label>
        <span id={`${ids[k]}-h`} className={h.tone} role="status">{h.text}</span>
      </div>
    );
  };

  return (
    <div className={`hm ${reg ? 'reg' : ''} ${welcome ? 'bye' : ''}`} ref={root}>
      <canvas aria-hidden="true" />
      <img className="pic" alt="" />
      <div className="top">
        <div className="brand">
          <svg viewBox="0 0 32 32" fill="none" stroke="#15171a" strokeWidth="2.4" aria-hidden="true">
            <rect x="3" y="5" width="24" height="18" rx="4" />
            <path d="M8 11h9M8 16h5M10 28h11" />
            <rect x="18" y="13" width="5" height="5" fill="#d94e1f" stroke="none" />
          </svg>
          PPT Workbench
        </div>
      </div>

      <main className="side">
        <h1>所想，皆成篇</h1>
        {card ? null : reset ? (
          <p className="note">重设密码</p>
        ) : auth.setup ? (
          <p className="note">第一个注册的账号就是管理员</p>
        ) : (
          <div className="tabs" role="tablist" aria-label="登录或注册">
            <button type="button" role="tab" aria-selected={!reg} onClick={() => swap('login')}>登录</button>
            {auth.closed ? null : <button type="button" role="tab" aria-selected={reg} onClick={() => swap('register')}>注册</button>}
            <i className={reg ? 'r' : ''} aria-hidden="true" />
          </div>
        )}

        {card ? <RecoveryCard name={card.me.name} code={card.code} leaving={!!welcome} onDone={() => go(card.me)} /> : null}
        {card ? null : <form ref={form} onSubmit={submit} noValidate>
          <div className="pet" ref={petRef}><div key={`${perch}-${mode}`} className={error ? 'shake' : 'hop'}><LoginPet pose={pose} look={look} /></div></div>

          <div className="fld" data-f="name">
            {label('name', '账号')}
            <div className={`box ${error?.field === 'name' ? 'bad' : ''}`}>
              <input id={ids.name} name="username" value={name} maxLength={20} autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-describedby={`${ids.name}-h`} onChange={(e) => edit('name', setName)(e.target.value)} {...bind('name')} />
              <svg className={`tick ${reg && nameState?.ok ? 'on' : ''}`} viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </div>
          </div>

          {reset ? (
            <div className="fld" data-f="code">
              {label('code', '恢复码')}
              <div className={`box code ${error?.field === 'code' ? 'bad' : ''}`}>
                <input id={ids.code} name="recovery" value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" aria-describedby={`${ids.code}-h`} onChange={(e) => {
                  const el = e.target;
                  // 改中间的字时不重排，免得光标跳到末尾
                  edit('code', setCode)(el.selectionStart === el.value.length ? formatCode(el.value) : el.value.toUpperCase().slice(0, CODE_LEN));
                }} {...bind('code')} />
              </div>
            </div>
          ) : null}

          <div className="fld" data-f="password">
            {label('password', reset ? '新密码' : '密码')}
            <PinField key={mode} id={ids.password} value={password} onChange={edit('password', setPassword)} show={show} onToggleShow={() => setShow((v) => !v)} echo={focus === 'confirm' ? caret - 1 : -1} bad={error?.field === 'password'} autoComplete={fresh ? 'new-password' : 'current-password'} describedBy={`${ids.password}-h`} onKey={onKey} {...bind('password')} />
          </div>

          {fresh ? (
            <div className="fld" data-f="confirm">
              {label('confirm', '再输一遍')}
              <PinField id={ids.confirm} value={confirm} onChange={edit('confirm', setConfirm)} target={password} show={show} onCaret={setCaret} bad={error?.field === 'confirm'} autoComplete="new-password" describedBy={`${ids.confirm}-h`} onKey={onKey} {...bind('confirm')} />
            </div>
          ) : null}

          {reg && auth.needCode ? (
            <div className="fld" data-f="code">
              {label('code', auth.setup ? '访问令牌' : '邀请码')}
              <div className={`box ${error?.field === 'code' ? 'bad' : ''}`}>
                <input id={ids.code} name="invite" value={code} maxLength={200} autoComplete="off" spellCheck={false} aria-describedby={`${ids.code}-h`} onChange={(e) => edit('code', setCode)(e.target.value)} {...bind('code')} />
              </div>
            </div>
          ) : null}

          <div className="opts">
            <label className="keep">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <i aria-hidden="true" />
              记住我，30 天内不用再登录
            </label>
            {reg ? null : <button type="button" className="lnk" onClick={() => swap(reset ? 'login' : 'reset')}>{reset ? '返回登录' : '忘记密码'}</button>}
          </div>
          {reset ? <p className="tip">恢复码找不到了，可以请管理员重置密码。</p> : null}

          <button type="submit" className={`go ${ready ? 'ready' : ''}`} aria-busy={busy} onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)} style={{ '--p': welcome ? 1 : progress } as React.CSSProperties}>
            <em aria-hidden="true">{Array.from({ length: 26 }, (_, i) => <i key={i} style={{ '--i': i } as React.CSSProperties} />)}</em>
            <span>{welcome ? `欢迎，${welcome}` : busy ? (reset ? '正在重设' : reg ? '正在注册' : '正在登录') : reset ? '重设并登录' : reg ? '注册并开始' : '登录'}</span>
          </button>
        </form>}
      </main>

      <div className="gap" />
      <div className="nav">
        <div className="ths" role="group" aria-label="翻看成稿" />
        <p className="say" role="note"><span aria-hidden="true" /><b aria-hidden="true" /><u aria-hidden="true" /></p>
      </div>
    </div>
  );
}

const ids: Record<FieldKey, string> = { name: 'acc', password: 'pw', confirm: 'pw2', code: 'invite' };
