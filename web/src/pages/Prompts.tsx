import { useEffect, useRef, useState } from 'react';
import { navigate, toast, toastError, useAsync } from '../ui';
import { api } from '../api';
import './pages.css';

type Target = 'generic' | 'platform';

export function Prompts() {
  const { data: scenarios, error } = useAsync(() => api.scenarios(), []);
  const [sid, setSid] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const [target, setTarget] = useState<Target>('generic');
  const [prompt, setPrompt] = useState('');
  const [err, setErr] = useState('');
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

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast('提示词已复制到剪贴板');
    } catch {
      // 非 https 环境下回退
      const ta = document.createElement('textarea');
      ta.value = prompt;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      ok ? toast('提示词已复制到剪贴板') : toastError(new Error('复制失败，请手动选中复制'));
    }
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
        <h1>提示词中心</h1>
        <span className="desc">按场景生成指定要求的提示词：可复制到其他 AI 工具，也可用于本平台生成</span>
      </div>
      {error ? <div className="err">{error.message}</div> : null}
      <div className="prompt-layout">
        <div className="sc-list">
          {(scenarios ?? []).map((s) => (
            <button key={s.id} className={`sc-item ${sc?.id === s.id ? 'active' : ''}`} onClick={() => setSid(s.id)}>
              <b>{s.name}</b>
              <span>{s.description}</span>
            </button>
          ))}
        </div>
        {sc ? (
          <div>
            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-body" style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>{sc.name}</div>
                  <div className="muted small" style={{ marginBottom: 8 }}>{sc.description}</div>
                  <div className="small"><span className="muted">推荐结构：</span></div>
                  <div className="chips" style={{ gap: 4, margin: '4px 0 8px' }}>
                    {sc.structure.map((s, i) => <span key={i} className="tag brand">{i + 1}. {s}</span>)}
                  </div>
                  <div className="small"><span className="muted">语气风格：</span>{sc.tone}　<span className="muted">默认页数：</span>{sc.defaultPages}</div>
                </div>
                <button className="btn primary" onClick={() => navigate(`/new?scenario=${sc.id}`)}>用此场景新建 PPT</button>
              </div>
            </div>
            <div className="prompt-body">
              <div className="card"><div className="card-body">
                {useCommon.map((f) => (
                  <div className="field" key={f.key}>
                    <label>{f.label}{(f as { required?: boolean }).required ? <b>*</b> : null}</label>
                    <input className="input" value={v[f.key] ?? ''} placeholder={f.placeholder} onChange={(e) => setV(f.key, e.target.value)} />
                  </div>
                ))}
                {extra.map((f) => (
                  <div className="field" key={f.key}>
                    <label>{f.label}{f.required ? <b>*</b> : null}</label>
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
                  <button className="btn" style={{ marginLeft: 'auto' }} disabled={!prompt} onClick={copy}>复制</button>
                </div>
                {err ? <div className="err" style={{ marginBottom: 6 }}>{err}</div> : null}
                <pre className="code prompt-out" data-testid="prompt-out">{prompt || '生成中…'}</pre>
                <div className="muted small" style={{ marginTop: 6 }}>
                  {target === 'generic' ? '通用提示词不含平台内部格式，可直接粘贴到任意对话式 AI 获取内容初稿。' : '平台提示词包含可用版式清单与 JSON 输出规范，供平台模型生成大纲时使用。'}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
