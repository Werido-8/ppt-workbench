import { useState } from 'react';
import { api } from '../api';
import { Modal, fmtTime, navigate, toastError, useAsync } from '../ui';

const STATUS: Record<string, [string, string]> = { draft: ['填写需求中', 'warn'], outlined: ['待确认大纲', 'brand'], generated: ['已生成', 'ok'] };

export function Home() {
  const list = useAsync(() => api.projects(), []);
  const templates = useAsync(() => api.templates(), []);
  const [blank, setBlank] = useState(false);
  const [title, setTitle] = useState('');
  const [tpl, setTpl] = useState('');
  return (
    <div className="container">
      <div className="page-title">
        <h1>我的 PPT 项目</h1>
        <span className="desc">AI 生成、在线编辑、局部 AI 修改、导出可编辑 PPTX</span>
        <div className="actions">
          <button className="btn" onClick={() => setBlank(true)}>
            新建空白
          </button>
          <button className="btn primary" onClick={() => navigate('/new')}>
            ＋ AI 生成 PPT
          </button>
        </div>
      </div>
      {list.loading && !list.data ? <div className="empty">加载中…</div> : null}
      {list.data?.length === 0 ? (
        <div className="card empty">
          还没有项目。<a onClick={() => navigate('/new')} style={{ cursor: 'pointer' }}>输入需求，AI 生成第一份 PPT →</a>
        </div>
      ) : null}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {list.data?.map((p) => (
          <div key={p.id} className="card card-body" style={{ cursor: 'pointer' }} onClick={() => navigate(p.status === 'generated' ? `/p/${p.id}` : `/new/${p.id}`)}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span className={`tag ${STATUS[p.status]?.[1] ?? ''}`}>{STATUS[p.status]?.[0] ?? p.status}</span>
              <span className="faint small">{p.slides ? `${p.slides} 页` : ''}</span>
              <button
                className="btn ghost sm danger"
                style={{ marginLeft: 'auto' }}
                onClick={async (e) => {
                  e.stopPropagation();
                  if (!confirm(`删除项目「${p.title}」？此操作不可恢复。`)) return;
                  try {
                    await api.deleteProject(p.id);
                    list.reload();
                  } catch (err) {
                    toastError(err);
                  }
                }}
              >
                删除
              </button>
            </div>
            <div style={{ fontWeight: 700, marginBottom: 6, lineHeight: 1.4 }}>{p.title}</div>
            <div className="small faint">
              {templates.data?.find((t) => t.id === p.templateId)?.name ?? (p.templateId ? p.templateId : '自定义风格')} · 更新于 {fmtTime(p.updatedAt)}
            </div>
          </div>
        ))}
      </div>
      {blank ? (
        <Modal
          title="新建空白演示文稿"
          onClose={() => setBlank(false)}
          footer={
            <>
              <button className="btn" onClick={() => setBlank(false)}>取消</button>
              <button
                className="btn primary"
                onClick={async () => {
                  try {
                    const p = await api.createBlank(title, tpl || templates.data?.[0]?.id || '');
                    navigate(`/p/${p.id}`);
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                创建
              </button>
            </>
          }
        >
          <div className="field">
            <label>标题</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="未命名演示文稿" />
          </div>
          <div className="field">
            <label>模板</label>
            <select className="select" value={tpl} onChange={(e) => setTpl(e.target.value)}>
              {templates.data?.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
