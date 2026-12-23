/** 分享管理：查看所有在线演示链接，关闭、恢复或作废 */
import { useState } from 'react';
import { api, type ShareItem } from '../api';
import { ShareDialog } from '../canvas/ShareDialog';
import { Icon } from '../components/Icons';
import { confirmDialog, copyText, fmtTime, toast, toastError, useAsync } from '../ui';
import './pages.css';

export function Shares() {
  const list = useAsync(() => api.shares(), []);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const on = list.data?.filter((s) => s.enabled) ?? [];
  const off = list.data?.filter((s) => !s.enabled) ?? [];

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      toast(done);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      list.reload();
    }
  };

  const setEnabled = (s: ShareItem, enabled: boolean) =>
    run(() => api.canvasUpdateShare(s.projectId, { enabled }), enabled ? '已恢复分享，原链接可以访问' : '已关闭分享，链接打不开了');

  const closeAll = async () => {
    const ok = await confirmDialog({
      title: `关闭全部 ${on.length} 个分享？`,
      message: '所有链接都会立即打不开，之后可以逐个恢复。',
      confirmText: '全部关闭',
      icon: 'eyeOff',
    });
    if (ok) await run(() => Promise.all(on.map((s) => api.canvasUpdateShare(s.projectId, { enabled: false }))), '已关闭全部分享');
  };

  const revoke = async (s: ShareItem) => {
    const ok = await confirmDialog({
      title: '作废这个链接？',
      message: `「${s.title}」的旧链接会永久失效，不能恢复。演示稿不受影响，以后可以重新分享，会生成新链接。`,
      confirmText: '作废链接',
    });
    if (ok) await run(() => api.revokeShare(s.projectId), '链接已作废');
  };

  const rows = (items: ShareItem[]) => (
    <ul className="share-list">
      {items.map((s) => (
        <li key={s.projectId} className={`share-item ${s.enabled ? '' : 'off'}`}>
          <div className="share-main">
            <a className="share-name" href={`#/canvas/${s.projectId}`} title={s.title}>{s.title}</a>
            <div className="share-meta">
              <span className="share-url">{s.url}</span>
              <span>{s.slides} 页</span>
              {s.hasPasscode ? <span>需要口令</span> : <span className={s.enabled ? 'open' : ''}>无口令，有链接就能看</span>}
              {s.notes ? <span className={s.enabled ? 'open' : ''}>带讲稿</span> : null}
              {s.sharedAt ? <span>{fmtTime(s.sharedAt)} 开启</span> : null}
            </div>
          </div>
          <div className="share-acts">
            {s.enabled ? (
              <>
                <button type="button" className="btn sm" onClick={() => void copyText(`${window.location.origin}${s.url}`, '已复制分享链接')}>
                  <Icon name="copy" size={13} />
                  复制链接
                </button>
                <a className="btn sm" href={s.url} target="_blank" rel="noopener noreferrer">
                  <Icon name="play" size={13} />
                  打开
                </a>
                <button type="button" className="btn sm" onClick={() => setEditing(s.projectId)}>
                  <Icon name="sliders" size={13} />
                  设置
                </button>
                <button type="button" className="btn sm danger" disabled={busy} onClick={() => void setEnabled(s, false)}>
                  关闭
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn sm" disabled={busy} onClick={() => void setEnabled(s, true)}>
                  恢复
                </button>
                <button type="button" className="btn sm danger" disabled={busy} onClick={() => void revoke(s)}>
                  作废
                </button>
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="shares">
      <div className="page-title">
        <div className="page-title-group">
          <h1>分享管理</h1>
          <p className="shares-lead">关闭后链接立即打不开，可以恢复；作废后旧链接永久失效。</p>
        </div>
        {on.length > 1 ? (
          <div className="actions">
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => void closeAll()}>
              全部关闭
            </button>
          </div>
        ) : null}
      </div>
      {list.error ? <div className="err">{list.error.message}</div> : null}
      {list.data && !list.data.length ? (
        <div className="empty">还没有分享过演示稿。打开一份画布演示稿，点右上角「分享」即可生成链接。</div>
      ) : null}
      {on.length ? (
        <>
          <div className="section-h"><h2>分享中（{on.length}）</h2></div>
          {rows(on)}
        </>
      ) : null}
      {off.length ? (
        <>
          <div className="section-h"><h2>已关闭（{off.length}）</h2></div>
          {rows(off)}
        </>
      ) : null}
      {editing ? (
        <ShareDialog
          projectId={editing}
          manageLink={false}
          onClose={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}
