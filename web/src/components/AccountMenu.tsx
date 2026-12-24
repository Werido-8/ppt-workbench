/** 左侧导航底部的头像：个人信息、改密码、退出 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { logout, useSession } from '../session';
import { Modal, navigate, toast, toastError } from '../ui';
import { Avatar } from './Avatar';
import { Icon } from './Icons';

export function AccountMenu({ active }: { active?: boolean }) {
  const me = useSession((s) => s.me);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!me) return null;
  return (
    <div className="acct" ref={root}>
      <button type="button" className={`acct-btn ${active ? 'active' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label={`账号：${me.name}`} title={me.name} onClick={() => setOpen((v) => !v)}>
        <Avatar seed={me.avatar} />
      </button>
      {open ? (
        <div className="acct-menu" role="menu">
          <div className="acct-who">
            <Avatar seed={me.avatar} size={28} />
            <b>{me.name}</b>
            {me.role === 'admin' ? <span className="tag">管理员</span> : null}
          </div>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); navigate('/me'); }}>
            <Icon name="user" size={14} />
            个人信息
          </button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); setChanging(true); }}>
            <Icon name="key" size={14} />
            修改密码
          </button>
          <button type="button" role="menuitem" onClick={() => void logout()}>
            <Icon name="arrowRight" size={14} />
            退出登录
          </button>
        </div>
      ) : null}
      {changing ? <ChangePassword name={me.name} onClose={() => setChanging(false)} /> : null}
    </div>
  );
}

export function ChangePassword({ name, onClose }: { name: string; onClose: () => void }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const problem = next && next.length < 8 ? '新密码至少 8 位' : again && again !== next ? '两次输入的新密码不一样' : '';
  const ready = cur && next.length >= 8 && again === next && !busy;
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await api.changePassword(cur, next);
      toast('密码已修改，其他设备需要重新登录');
      onClose();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="修改密码"
      icon="key"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="submit" form="chg-pw" className="btn primary" disabled={!ready}>修改密码</button>
        </>
      }
    >
      <form id="chg-pw" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input type="text" name="username" autoComplete="username" value={name} readOnly hidden />
        <div className="field"><label htmlFor="pw-cur">当前密码</label><input id="pw-cur" className="input" type="password" autoFocus autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
        <div className="field"><label htmlFor="pw-new">新密码（至少 8 位）</label><input id="pw-new" className="input" type="password" autoComplete="new-password" maxLength={64} value={next} onChange={(e) => setNext(e.target.value)} /></div>
        <div className="field"><label htmlFor="pw-again">再输一遍新密码</label><input id="pw-again" className="input" type="password" autoComplete="new-password" maxLength={64} value={again} onChange={(e) => setAgain(e.target.value)} /></div>
        {problem ? <div className="err" role="status">{problem}</div> : null}
      </form>
    </Modal>
  );
}
