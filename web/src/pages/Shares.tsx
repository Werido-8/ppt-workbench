/** 分享管理：查看所有正在分享的演示，改设置或删除链接 */
import { useState } from 'react';
import { api, type ShareItem } from '../api';
import { useSession } from '../session';
import { ShareDialog } from '../canvas/ShareDialog';
import { Icon } from '../components/Icons';
import { confirmDialog, copyText, fmtTime, navigate, toast, toastError, useAsync } from '../ui';
import { ProjectCover } from './Home';
import './pages.css';

export function Shares() {
  const list = useAsync(() => api.shares(), []);
  const [editing, setEditing] = useState<string | null>(null);
  const me = useSession((s) => s.me?.name);
  const items = list.data ?? [];
  const open = items.filter((s) => !s.hasPasscode).length;

  const remove = async (s: ShareItem) => {
    const ok = await confirmDialog({
      title: '删除这个分享？',
      message: `「${s.title}」的链接会立即失效，无法恢复。演示稿会保留，以后可以重新分享。`,
    });
    if (!ok) return;
    try {
      await api.deleteShare(s.projectId);
      toast('分享已删除');
    } catch (e) {
      toastError(e);
    }
    list.reload();
  };

  return (
    <div className="container shares">
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="share" size={18} />
        </span>
        <div className="page-title-group">
          <h1>分享管理</h1>
          <span className="desc">
            {!items.length
              ? '分享出去的演示都会列在这里。'
              : `正在分享 ${items.length} 份演示，${open ? `其中 ${open} 份没有口令，拿到链接就能看。` : '都设了访问口令。'}`}
          </span>
        </div>
      </div>
      {list.error ? <div className="err">{list.error.message}</div> : null}
      {list.data ? (
        <div className="gallery-grid">
          {items.map((s, i) => (
            <article key={s.projectId} className="deck-card share-card">
              <a className="share-cover" href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`打开「${s.title}」的分享页`}>
                <ProjectCover
                  project={{
                    id: s.projectId,
                    title: s.title,
                    status: 'generated',
                    templateId: null,
                    slides: s.slides,
                    isHtmlCanvas: true,
                    createdAt: s.updatedAt,
                    updatedAt: s.updatedAt,
                  }}
                  index={i}
                  tplName="AI 直出画布"
                />
                <span className="share-play" aria-hidden="true">
                  <span>
                    <Icon name="play" size={13} />
                    打开分享页
                  </span>
                </span>
              </a>
              <div className="deck-meta">
                <div className="deck-meta-text">
                  <a className="deck-meta-name" href={`#/canvas/${s.projectId}`} title={s.title}>{s.title}</a>
                  <div className="deck-meta-sub">
                    {s.sharedAt ? `${fmtTime(s.sharedAt)} 开始分享` : '较早前开始分享'}
                    {s.notes ? '，附带讲稿' : ''}
                    {s.ownerName && s.ownerName !== me ? `，${s.ownerName} 的` : ''}
                  </div>
                </div>
                <span className={`tag ${s.hasPasscode ? 'ok' : 'warn'}`}>{s.hasPasscode ? '有口令' : '无口令'}</span>
              </div>
              <div className="share-link">
                <code>{`${window.location.host}${s.url}`}</code>
                <button type="button" className="btn sm" onClick={() => void copyText(`${window.location.origin}${s.url}`, '已复制分享链接')}>
                  <Icon name="copy" size={13} />
                  复制
                </button>
              </div>
              <div className="share-acts">
                <button type="button" className="btn ghost sm" onClick={() => setEditing(s.projectId)}>
                  <Icon name="sliders" size={13} />
                  设置
                </button>
                <button type="button" className="btn ghost sm" onClick={() => navigate(`/canvas/${s.projectId}`)}>
                  <Icon name="edit" size={13} />
                  编辑演示
                </button>
                <button type="button" className="btn ghost sm danger" onClick={() => void remove(s)}>
                  <Icon name="trash" size={13} />
                  删除
                </button>
              </div>
            </article>
          ))}
          <button type="button" className="ghost-add-card" onClick={() => navigate('/')}>
            <span className="ghost-add-circle">
              <Icon name="plus" size={20} />
            </span>
            <span className="ghost-add-title">{items.length ? '再分享一份演示' : '分享第一份演示'}</span>
            <span className="ghost-add-sub">到工作区，把鼠标移到演示卡片上点「分享」</span>
          </button>
        </div>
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
