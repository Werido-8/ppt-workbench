import { useEffect, useRef, useState } from 'react';
import { Modal, confirmDialog, navigate, toast, toastError, useAsync } from '../ui';
import { Icon } from '../components/Icons';
import { api } from '../api';
import { deleteCustomPrompt, loadSavedPrompts, saveCustomPrompt, stageComposerFill, type SavedPrompt } from './promptStore';
import './pages.css';

type Target = 'generic' | 'platform';

export function Prompts() {
  const { data: scenarios, error } = useAsync(() => api.scenarios(), []);
  const [sid, setSid] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [target, setTarget] = useState<Target>('generic');
  const [prompt, setPrompt] = useState('');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState<SavedPrompt[]>(() => loadSavedPrompts());
  const [savingModal, setSavingModal] = useState<{ id?: string; name: string; content: string } | null>(null);
  const seq = useRef(0);

  const sc = scenarios?.find((s) => s.id === sid) ?? scenarios?.[0];
  const v = (sc && values[sc.id]) || {};
  const setV = (k: string, val: string) => sc && setValues((x) => ({ ...x, [sc.id]: { ...x[sc.id], [k]: val } }));

  useEffect(() => {
    if (!sc) return;
    const my = ++seq.current;
    const t = setTimeout(() => {
      api.renderPrompt(sc.id, v, target).then(
        (r) => my === seq.current && (setPrompt(r.prompt), setErr('')),
        (e) => my === seq.current && setErr((e as Error).message),
      );
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sc?.id, JSON.stringify(v), target]);

  const copy = async (text = prompt) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('提示词已复制到剪贴板');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      ok ? toast('提示词已复制到剪贴板') : toastError(new Error('复制失败，请手动选中复制'));
    }
  };

  const openSaveModal = () => {
    if (!prompt.trim() || !sc) return;
    const defaultName = v.topic?.trim() ? `${sc.name} · ${v.topic.trim().slice(0, 16)}` : `${sc.name}常用模板`;
    setSavingModal({ name: defaultName, content: prompt });
  };

  const submitSave = () => {
    if (!savingModal) return;
    const next = saveCustomPrompt({
      id: savingModal.id,
      name: savingModal.name,
      scenarioId: sc?.id,
      pages: Number(v.pages) || sc?.defaultPages,
      content: savingModal.content,
    });
    setSaved(next);
    setSavingModal(null);
    toast('已保存到我的常用提示词，可在首页输入框直接选用');
  };

  const useInHome = (content: string, scenarioId?: string, pages?: number) => {
    stageComposerFill({ content, scenarioId, pages });
    navigate('/');
  };

  const removeSaved = async (item: SavedPrompt) => {
    const ok = await confirmDialog({
      title: '删除常用提示词',
      message: `确定删除「${item.name}」？`,
    });
    if (!ok) return;
    setSaved(deleteCustomPrompt(item.id));
    toast('已删除');
  };

  const common = [
    { key: 'topic', label: '主题', placeholder: '例如：2025 年度电网数字化建设进展汇报' },
    { key: 'audience', label: '受众', placeholder: '例如：公司管理层 / 客户技术负责人' },
    { key: 'pages', label: '页数', placeholder: sc ? String(sc.defaultPages) : '' },
  ];
  const extra = (sc?.fields ?? []).filter((f) => !common.some((c) => c.key === f.key));
  const useCommon = common.map((c) => ({ ...c, ...(sc?.fields.find((f) => f.key === c.key) ?? {}) }));

  return (
    <div className="container">
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="navPrompts" size={18} />
        </span>
        <div className="page-title-group">
          <h1>提示词中心</h1>
          <span className="desc">按汇报场景生成高结构化提示词：可保存维护常用模板并在首页输入框直接选用</span>
        </div>
      </div>
      {error ? <div className="err">{error.message}</div> : null}
      <div className="prompt-layout">
        <div className="sc-list">
          {(scenarios ?? []).map((s) => (
            <button key={s.id} className={`sc-item ${sc?.id === s.id ? 'active' : ''}`} onClick={() => setSid(s.id)}>
              <b style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Icon name="compass" size={13} />
                {s.name}
              </b>
              <span>{s.description}</span>
            </button>
          ))}
        </div>
        {sc ? (
          <div>
            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-body" style={{ display: 'flex', gap: 18, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Icon name="sparkles" size={15} />
                    {sc.name}
                  </div>
                  <div className="muted small" style={{ marginBottom: 8 }}>{sc.description}</div>
                  <div className="small"><span className="muted">推荐结构：</span></div>
                  <div className="chips" style={{ gap: 4, margin: '4px 0 8px' }}>
                    {sc.structure.map((s, i) => <span key={i} className="tag brand">{i + 1}. {s}</span>)}
                  </div>
                  <div className="small"><span className="muted">语气风格：</span>{sc.tone}　<span className="muted">默认页数：</span>{sc.defaultPages}</div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn" disabled={!prompt} onClick={() => useInHome(prompt, sc.id, Number(v.pages) || sc.defaultPages)}>
                    <Icon name="arrowLeft" size={13} />
                    填入首页输入框
                  </button>
                  <button type="button" className="btn primary" onClick={() => navigate(`/new?scenario=${sc.id}`)}>
                    <Icon name="sparkles" size={14} />
                    用此场景新建 PPT
                  </button>
                </div>
              </div>
            </div>
            <div className="prompt-body">
              <div className="card"><div className="card-body">
                {useCommon.map((f) => (
                  <div className="field" key={f.key}>
                    <label>
                      <Icon name={f.key === 'topic' ? 'type' : f.key === 'audience' ? 'users' : 'hash'} size={13} />
                      {f.label}{(f as { required?: boolean }).required ? <b>*</b> : null}
                    </label>
                    <input className="input" value={v[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setV(f.key, e.target.value)} />
                  </div>
                ))}
                {extra.map((f) => (
                  <div className="field" key={f.key}>
                    <label>
                      <Icon name={f.multiline ? 'fileText' : 'tag'} size={13} />
                      {f.label}{f.required ? <b>*</b> : null}
                    </label>
                    {f.multiline ? (
                      <textarea className="textarea" value={v[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setV(f.key, e.target.value)} />
                    ) : (
                      <input className="input" value={v[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setV(f.key, e.target.value)} />
                    )}
                  </div>
                ))}
              </div></div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <div className="seg">
                    <button className={target === 'generic' ? 'on' : ''} onClick={() => setTarget('generic')}>通用提示词（可复制到其他 AI 工具）</button>
                    <button className={target === 'platform' ? 'on' : ''} onClick={() => setTarget('platform')}>平台生成提示词（含版式与 JSON 规范）</button>
                  </div>
                </div>
                {err ? <div className="err" style={{ marginBottom: 6 }}>{err}</div> : null}
                <div className="prompt-code-card">
                  <div className="prompt-code-head">
                    <span className="prompt-code-dots"><i /><i /><i /><span style={{ marginLeft: 6, fontFamily: 'var(--font-mono)' }}>{prompt ? `${prompt.length} chars` : 'rendering…'}</span></span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn sm" style={{ height: 24, padding: '0 8px' }} disabled={!prompt} onClick={openSaveModal}>
                        <Icon name="save" size={12} />
                        存为常用
                      </button>
                      <button className="btn sm" style={{ height: 24, padding: '0 8px' }} disabled={!prompt} onClick={() => copy()}>
                        <Icon name="copy" size={12} />
                        复制提示词
                      </button>
                    </div>
                  </div>
                  <pre className="code prompt-out" data-testid="prompt-out">{prompt || '生成中…'}</pre>
                </div>
              </div>
            </div>

            {saved.length > 0 ? (
              <div style={{ marginTop: 22 }}>
                <div className="section-h" style={{ marginTop: 0 }}>
                  <Icon name="bookOpen" size={15} className="section-h-ico" />
                  <h2>我的常用提示词 ({saved.length})</h2>
                </div>
                <div className="card">
                  <table className="tbl">
                    <thead><tr><th>名称</th><th>内容摘要</th><th>操作</th></tr></thead>
                    <tbody>
                      {saved.map((item) => (
                        <tr key={item.id}>
                          <td><b>{item.name}</b></td>
                          <td className="muted small" style={{ maxWidth: 420 }}>{item.content.replace(/\s+/g, ' ').slice(0, 90)}…</td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button type="button" className="btn sm primary" onClick={() => useInHome(item.content, item.scenarioId, item.pages)}>
                                <Icon name="sparkles" size={12} />
                                用到首页
                              </button>
                              <button type="button" className="btn sm" onClick={() => setSavingModal({ id: item.id, name: item.name, content: item.content })}>
                                <Icon name="sliders" size={12} />
                                编辑
                              </button>
                              <button type="button" className="btn sm" onClick={() => copy(item.content)}>
                                <Icon name="copy" size={12} />
                                复制
                              </button>
                              <button type="button" className="btn sm danger" onClick={() => removeSaved(item)}>
                                <Icon name="trash" size={12} />
                                删除
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {savingModal ? (
        <Modal
          wide
          icon="navPrompts"
          title={savingModal.id ? '编辑常用提示词' : '保存为常用提示词'}
          onClose={() => setSavingModal(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setSavingModal(null)}><Icon name="x" size={13} />取消</button>
              <button type="button" className="btn primary" onClick={submitSave}><Icon name="save" size={13} />保存</button>
            </>
          }
        >
          <div className="field">
            <label><Icon name="type" size={13} />提示词名称</label>
            <input className="input" value={savingModal.name} onChange={(e) => setSavingModal({ ...savingModal, name: e.target.value })} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label><Icon name="fileText" size={13} />提示词正文</label>
            <textarea className="textarea" rows={10} value={savingModal.content} onChange={(e) => setSavingModal({ ...savingModal, content: e.target.value })} />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
