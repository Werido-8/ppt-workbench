/** 用户管理（仅管理员）：谁能注册、查找用户、停用账号、重置密码 */
import { useDeferredValue, useMemo, useState } from 'react';
import { api, type Member, type Registration } from '../api';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/Icons';
import { Select } from '../components/Select';
import { useSession } from '../session';
import { confirmDialog, copyText, fmtDay, fmtMoney, fmtTime, Modal, toast, toastError, useAsync } from '../ui';
import './pages.css';

const MODES: { value: Registration['mode']; label: string }[] = [
  { value: 'invite', label: '凭邀请码注册' },
  { value: 'closed', label: '不开放注册' },
];
const PAGE = 20;
const FILTERS: { key: string; label: string; test: (m: Member) => boolean }[] = [
  { key: 'all', label: '全部', test: () => true },
  { key: 'admin', label: '管理员', test: (m) => m.role === 'admin' },
  { key: 'user', label: '普通用户', test: (m) => m.role === 'user' },
  { key: 'off', label: '已停用', test: (m) => m.disabled },
];
const SORTS: { value: string; label: string; by: (a: Member, b: Member) => number }[] = [
  { value: 'new', label: '最近注册的在前', by: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  { value: 'seen', label: '最近登录的在前', by: (a, b) => (b.lastLoginAt ?? '').localeCompare(a.lastLoginAt ?? '') },
  { value: 'spent', label: '消费多的在前', by: (a, b) => b.spentUsd - a.spentUsd },
  { value: 'decks', label: '作品多的在前', by: (a, b) => b.projects - a.projects },
];

export function Members() {
  const me = useSession((s) => s.me);
  const data = useAsync(() => api.members(), []);
  const [temp, setTemp] = useState<{ name: string; password: string } | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('new');
  const [page, setPage] = useState(0);
  const reg = data.data?.registration ?? null;
  const users = useMemo(() => data.data?.users ?? [], [data.data]);
  const kw = useDeferredValue(q).trim().toLowerCase();
  const shown = useMemo(
    () => users.filter((m) => FILTERS.find((f) => f.key === filter)!.test(m) && m.name.toLowerCase().includes(kw)).sort(SORTS.find((s) => s.value === sort)!.by),
    [users, filter, sort, kw],
  );
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages - 1);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast(done);
    } catch (e) {
      toastError(e);
    }
    data.reload();
  };
  const setMode = (mode: Registration['mode']) => void run(() => api.setRegistration(mode), mode === 'invite' ? '已开放，凭邀请码注册' : '已关闭注册，已有账号不受影响');
  const renew = async () => {
    if (!(await confirmDialog({ title: '换一个邀请码？', message: '旧邀请码立即作废，还没注册的人要用新的。已有账号不受影响。', confirmText: '生成新的' }))) return;
    void run(() => api.newInvite(), '已生成新的邀请码');
  };
  const reset = async (m: Member) => {
    if (!(await confirmDialog({ title: '重置密码？', message: `「${m.name}」现在的密码会立即失效，已登录的设备也会退出。`, confirmText: '重置密码' }))) return;
    try {
      setTemp({ name: m.name, password: (await api.resetPassword(m.id)).password });
    } catch (e) {
      toastError(e);
    }
  };
  const toggle = async (m: Member) => {
    if (!m.disabled && !(await confirmDialog({ title: '停用这个账号？', message: `「${m.name}」会立即退出并无法登录，作品会保留。`, confirmText: '停用' }))) return;
    void run(() => api.updateMember(m.id, { disabled: !m.disabled }), m.disabled ? '已恢复' : '已停用');
  };
  const setRole = async (m: Member) => {
    const up = m.role !== 'admin';
    if (up && !(await confirmDialog({ title: '设为管理员？', message: `「${m.name}」将能看到所有人的演示，并能改模型密钥、默认模板和用户。`, confirmText: '设为管理员' }))) return;
    void run(() => api.updateMember(m.id, { role: up ? 'admin' : 'user' }), up ? '已设为管理员' : '已改为普通用户');
  };

  return (
    <div className="container members">
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="users" size={18} />
        </span>
        <div className="page-title-group">
          <h1>用户管理</h1>
          <span className="desc">{data.data ? `共 ${users.length} 人，累计消费 ${fmtMoney(users.reduce((n, m) => n + m.spentUsd, 0))}` : '加载中…'}</span>
        </div>
        {reg ? (
          <div className="actions member-reg">
            {reg.mode === 'invite' ? (
              <>
                <span className="member-code"><span className="muted">邀请码</span><b>{reg.code}</b></span>
                <button type="button" className="btn sm" title="连同网址一起复制，直接发给同事" onClick={() => void copyText(`注册地址：${window.location.origin}/\n邀请码：${reg.code}`, '已复制网址和邀请码')}><Icon name="copy" size={13} />复制邀请</button>
                <button type="button" className="btn sm" onClick={() => void renew()}>换一个</button>
              </>
            ) : null}
            <Select size="sm" title="谁能注册" className="member-mode" value={reg.mode} onChange={(v) => setMode(v as Registration['mode'])} options={MODES} />
          </div>
        ) : null}
      </div>

      <div className="member-bar">
        <div className="chips">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className={`chip ${filter === f.key ? 'active' : ''}`} onClick={() => { setFilter(f.key); setPage(0); }}>
              {f.label} {users.filter(f.test).length}
            </button>
          ))}
        </div>
        <div className="select-slot"><Select size="sm" title="排序" value={sort} onChange={(v) => { setSort(v); setPage(0); }} options={SORTS} /></div>
        <div className="input-icon-wrap">
          <Icon name="search" size={13} className="input-lead-ico" />
          <input className="input" aria-label="搜索账号" placeholder="搜索账号…" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          {q ? <button type="button" className="input-clear-btn" title="清空搜索" onClick={() => setQ('')}><Icon name="x" size={12} /></button> : null}
        </div>
      </div>

      {data.error ? <div className="err">{data.error.message}</div> : null}
      {data.data && !shown.length ? <div className="empty">没有符合条件的用户</div> : null}
      {shown.length ? (
        <div className="card" style={{ overflow: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>账号</th><th>身份</th><th>作品</th><th>消费</th><th>注册时间</th><th>上次登录</th><th>操作</th></tr></thead>
            <tbody>
              {shown.slice(at * PAGE, (at + 1) * PAGE).map((m) => (
                <tr key={m.id}>
                  <td style={{ whiteSpace: 'nowrap' }}><span className="member-face"><Avatar seed={m.avatar} size={26} /></span><b>{m.name}</b>{m.id === me?.id ? <span className="faint"> 你自己</span> : null}{m.disabled ? <span className="tag warn" style={{ marginLeft: 6 }}>已停用</span> : null}</td>
                  <td>{m.role === 'admin' ? <span className="tag brand">管理员</span> : '普通用户'}</td>
                  <td>{m.projects} 份</td>
                  <td>{fmtMoney(m.spentUsd)}</td>
                  <td className="muted">{fmtDay(m.createdAt)}</td>
                  <td className="muted">{m.lastLoginAt ? fmtTime(m.lastLoginAt) : '还没有'}</td>
                  <td>
                    {m.id === me?.id ? null : (
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <button type="button" className="btn sm" onClick={() => void reset(m)}>重置密码</button>
                        <button type="button" className="btn sm" onClick={() => void setRole(m)}>{m.role === 'admin' ? '改为普通用户' : '设为管理员'}</button>
                        <button type="button" className={`btn sm ${m.disabled ? '' : 'danger'}`} onClick={() => void toggle(m)}>{m.disabled ? '恢复' : '停用'}</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {pages > 1 ? (
        <div className="member-pages">
          <span>第 {at + 1} / {pages} 页，符合条件 {shown.length} 人</span>
          <button type="button" className="btn sm" disabled={at === 0} onClick={() => setPage(at - 1)}>上一页</button>
          <button type="button" className="btn sm" disabled={at === pages - 1} onClick={() => setPage(at + 1)}>下一页</button>
        </div>
      ) : null}
      {temp ? (
        <Modal title="临时密码" icon="key" onClose={() => setTemp(null)} footer={<button type="button" className="btn primary" onClick={() => void copyText(temp.password, '已复制临时密码')}><Icon name="copy" size={13} />复制</button>}>
          <p>把它发给「{temp.name}」，登录后在个人信息里改掉。关掉这个窗口就看不到了。</p>
          <pre className="code">{temp.password}</pre>
        </Modal>
      ) : null}
    </div>
  );
}
