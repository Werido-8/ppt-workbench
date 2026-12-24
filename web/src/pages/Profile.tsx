/** 个人信息：头像、消费和账号安全 */
import React, { useState } from 'react';
import { api } from '../api';
import { ChangePassword } from '../components/AccountMenu';
import { Avatar, randomSeed } from '../components/Avatar';
import { Icon } from '../components/Icons';
import { useSession } from '../session';
import { confirmDialog, copyText, fmtDay, fmtMoney, fmtTime, Modal, toast, toastError, useAsync } from '../ui';

const DAY = 86_400_000;
const localDay = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export function Profile() {
  const me = useSession((s) => s.me)!;
  const data = useAsync(() => api.me(), []);
  const [open, setOpen] = useState<'password' | 'recovery' | null>(null);
  const [turn, setTurn] = useState(0);
  const p = data.data;
  const u = p?.usage;

  const reroll = async () => {
    const was = me.avatar;
    const seed = randomSeed();
    setTurn((n) => n + 1);
    useSession.setState({ me: { ...me, avatar: seed } });
    try {
      await api.setAvatar(seed);
    } catch (e) {
      useSession.setState({ me: { ...me, avatar: was } });
      toastError(e);
    }
  };
  const quitOthers = async () => {
    if (!(await confirmDialog({ title: '退出其他设备？', message: '除了现在这个浏览器，其他地方都要重新登录。', confirmText: '全部退出' }))) return;
    try {
      await api.logoutOthers();
      toast('其他设备都已退出');
    } catch (e) {
      toastError(e);
    }
    data.reload();
  };

  const now = Date.now();
  const spent = new Map(u?.days.map((d) => [d.day, d.usd]));
  const days = Array.from({ length: 30 }, (_, i) => localDay(now - (29 - i) * DAY)).map((day) => ({ day, usd: spent.get(day) ?? 0 }));
  const top = Math.max(...days.map((d) => d.usd), 1e-9);

  return (
    <div className="container profile">
      <header className="pf-head">
        <button type="button" className="pf-face" onClick={() => void reroll()} aria-label="随机换一个头像" title="随机换一个头像">
          <span key={turn} className={turn ? 'pf-roll' : ''}><Avatar seed={me.avatar} size={96} /></span>
        </button>
        <div>
          <h1>{me.name}{me.role === 'admin' ? <span className="tag">管理员</span> : null}</h1>
          <p className="muted">{p ? `${fmtDay(p.createdAt)} 加入，做了 ${p.projects} 份演示` : ' '}</p>
          <button type="button" className="btn sm" onClick={() => void reroll()}><Icon name="wand" size={13} />换个头像</button>
        </div>
      </header>
      {data.error ? <div className="err">{data.error.message}</div> : null}

      {u ? (
        <section className="pf-sec">
          <div className="section-h"><Icon name="barChart" size={16} className="section-h-ico" /><h2>消费</h2></div>
          <div className="pf-nums">
            <div className="big"><b>{fmtMoney(u.totalUsd)}</b><span>累计</span></div>
            <div><b>{fmtMoney(u.monthUsd)}</b><span>本月</span></div>
            <div><b>{u.images}</b><span>张配图</span></div>
            <div><b>{u.calls}</b><span>次模型调用</span></div>
          </div>
          <div className="pf-days" role="img" aria-label={`最近 30 天的消费，最多的一天 ${fmtMoney(Math.max(...days.map((d) => d.usd)))}`}>
            {days.map((d) => <i key={d.day} className={d.usd ? 'on' : ''} title={`${d.day.slice(5)}  ${fmtMoney(d.usd)}`} style={{ '--v': d.usd / top } as React.CSSProperties} />)}
          </div>
          <div className="pf-axis"><span>{days[0].day.slice(5)}</span><span>今天</span></div>
          {u.projects.length ? (
            <table className="tbl pf-tbl">
              <thead><tr><th>演示</th><th>最近使用</th><th>配图</th><th>消费</th></tr></thead>
              <tbody>
                {u.projects.map((x) => (
                  <tr key={x.id ?? '-'}>
                    <td>{x.title && x.id ? <b>{x.title}</b> : <span className="muted">{x.id ? '已删除的演示' : '其他'}</span>}</td>
                    <td className="muted">{fmtTime(x.at)}</td>
                    <td>{x.images} 张</td>
                    <td>{fmtMoney(x.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">还没有消费。生成或修改演示后，这里会列出每一份花了多少。</p>
          )}
          <p className="pf-note">按模型官方公开单价估算{u.since ? `，从 ${fmtDay(u.since)} 开始统计` : ''}{u.unpriced ? `。另有 ${u.unpriced} 次调用没有公开单价，没有计入` : ''}。</p>
        </section>
      ) : null}

      {p ? (
        <section className="pf-sec">
          <div className="section-h"><Icon name="key" size={16} className="section-h-ico" /><h2>账号安全</h2></div>
          <ul className="pf-safe">
            <li><div><b>密码</b><span>改了之后，其他设备要重新登录</span></div><button type="button" className="btn sm" onClick={() => setOpen('password')}>修改密码</button></li>
            <li><div><b>恢复码</b><span>{p.hasRecovery ? '忘记密码时，在登录页用它重设' : '还没有。生成一个，忘记密码时能自己重设'}</span></div><button type="button" className={`btn sm ${p.hasRecovery ? '' : 'primary'}`} onClick={() => setOpen('recovery')}>{p.hasRecovery ? '换一个新的' : '生成恢复码'}</button></li>
            <li><div><b>已登录的设备</b><span>{p.devices > 1 ? `一共 ${p.devices} 处，包括这里` : '只有这里'}</span></div>{p.devices > 1 ? <button type="button" className="btn sm" onClick={() => void quitOthers()}>退出其他设备</button> : null}</li>
          </ul>
        </section>
      ) : null}
      {open === 'password' ? <ChangePassword name={me.name} onClose={() => { setOpen(null); data.reload(); }} /> : null}
      {open === 'recovery' ? <NewRecovery name={me.name} had={!!p?.hasRecovery} onClose={() => { setOpen(null); data.reload(); }} /> : null}
    </div>
  );
}

function NewRecovery({ name, had, onClose }: { name: string; had: boolean; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    try {
      setCode((await api.newRecovery(password)).recovery);
    } catch (err) {
      toastError(err);
    }
    setBusy(false);
  };
  return (
    <Modal
      title="恢复码"
      icon="key"
      onClose={onClose}
      footer={code ? <button type="button" className="btn primary" onClick={() => void copyText(code, '已复制恢复码')}><Icon name="copy" size={13} />复制</button> : <button type="submit" form="new-rc" className="btn primary" disabled={!password || busy}>生成</button>}
    >
      {code ? (
        <>
          <p>找个安全的地方存好。忘记密码时，在登录页点「忘记密码」用它重设。关掉这个窗口就看不到了。</p>
          <pre className="code">{code}</pre>
        </>
      ) : (
        <form id="new-rc" onSubmit={(e) => void make(e)}>
          <input type="text" name="username" autoComplete="username" value={name} readOnly hidden />
          <div className="field">
            <label htmlFor="rc-pw">先输入密码确认是你{had ? '。生成后，旧的恢复码就不能用了' : ''}</label>
            <input id="rc-pw" className="input" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </form>
      )}
    </Modal>
  );
}
