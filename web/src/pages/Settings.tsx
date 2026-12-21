import { useMemo, useState } from 'react';
import { Modal, toast, toastError, useAsync } from '../ui';
import { Icon } from '../components/Icons';
import { api } from '../api';
import type { AppConfig, Pipeline, SkillInfo } from '../api';
import './pages.css';

const SRC: Record<string, string> = { workspace: '工作区已有', builtin: '内置', custom: '自定义' };
const MODE: Record<string, string> = { instructions: '指令注入', checker: '程序检查' };

export function Settings() {
  const cfg = useAsync(() => api.config(), []);
  const skills = useAsync(() => api.skills(), []);
  const pipes = useAsync(() => api.pipelines(), []);
  const tpls = useAsync(() => api.templates(), []);
  const stages = cfg.data?.stages ?? {};

  return (
    <div className="container">
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="navSettings" size={18} />
        </span>
        <div className="page-title-group">
          <h1>模型与流程</h1>
          <span className="desc">模型供应商、Skills 技能与自动化生成流程的配置总览</span>
        </div>
      </div>
      {cfg.error ? <div className="err">{cfg.error.message}</div> : null}
      {cfg.data ? <Providers cfg={cfg.data} /> : null}

      <div className="section-h"><Icon name="bookOpen" size={16} className="section-h-ico" /><h2>Skills（技能）</h2><span className="muted small">按阶段绑定到生成流程，指令类 Skill 注入提示词，检查类 Skill 由程序执行</span></div>
      <SkillTable skills={skills.data ?? []} stages={stages} />

      <div className="section-h"><Icon name="workflow" size={16} className="section-h-ico" /><h2>生成流程</h2><span className="muted small">流程 = 阶段链；每个阶段可绑定 Skills</span></div>
      <Pipelines pipelines={pipes.data ?? []} stages={stages} skills={skills.data ?? []} reload={pipes.reload} />

      <div className="section-h"><Icon name="layers" size={16} className="section-h-ico" /><h2>模板 ↔ 流程 ↔ Skills 关联</h2><span className="muted small">新建 PPT 选择模板后，默认使用模板推荐的流程</span></div>
      <Assoc templates={tpls.data ?? []} pipelines={pipes.data ?? []} skills={skills.data ?? []} />
    </div>
  );
}

function Providers({ cfg }: { cfg: AppConfig }) {
  const [res, setRes] = useState<Record<string, { loading?: boolean; ok?: boolean; text: string }>>({});
  const test = async (ref: string) => {
    setRes((r) => ({ ...r, [ref]: { loading: true, text: '' } }));
    try {
      const r = await api.testModel(ref);
      setRes((x) => ({ ...x, [ref]: { ok: true, text: `连通 · ${r.ms} ms · 回复：${r.reply}` } }));
    } catch (e) {
      setRes((x) => ({ ...x, [ref]: { ok: false, text: (e as Error).message } }));
    }
  };
  const anyConfigured = cfg.providers.some((p) => p.configured);
  return (
    <>
      <div className="section-h" style={{ marginTop: 0 }}>
        <Icon name="cpu" size={16} className="section-h-ico" />
        <h2>模型供应商</h2>
        <span className={`tag ${cfg.offline ? 'warn' : 'ok'}`}>{cfg.offline ? '当前：离线规则模式' : `当前模型：${cfg.activeModel}`}</span>
        <span className={`tag ${cfg.libreoffice ? 'ok' : 'warn'}`} title="用于服务端渲染检查（PPTX → 图片）">LibreOffice {cfg.libreoffice ? '可用 ✓' : '未检测到 ✗'}</span>
      </div>
      <div className="notice info" style={{ marginBottom: 12, lineHeight: 1.7 }}>
        API 密钥<b>只从服务端环境变量 / <span className="mono">.env</span> 读取</b>，供应商清单来自 <span className="mono">config/models.json</span>（可复制 <span className="mono">config/models.example.json</span> 后修改）；密钥不会存入浏览器，也不会经由页面传输。
        {anyConfigured ? null : <> 目前没有任何供应商配置了密钥，平台运行在<b>离线规则模式</b>：使用确定性的规则生成大纲与页面，<b>并非 AI 生成</b>；配置密钥并重启服务后即启用模型。</>}
        {cfg.libreoffice ? null : <> 未检测到 LibreOffice 时，「渲染检查」阶段无法生成整页渲染图，仅做元素级规则检查。</>}
      </div>
      <div className="card" style={{ overflow: 'auto' }}>
        <table className="tbl">
          <thead><tr><th>供应商</th><th>类型</th><th>Base URL</th><th>模型</th><th>密钥环境变量</th><th>已配置</th><th>连通性测试</th></tr></thead>
          <tbody>
            {cfg.providers.length === 0 ? <tr><td colSpan={7} className="empty">未发现供应商配置（缺少 config/models.json）</td></tr> : null}
            {cfg.providers.map((p) => (
              <tr key={p.id}>
                <td><b>{p.name}</b><div className="faint mono">{p.id}</div></td>
                <td>{p.type}</td>
                <td className="mono" style={{ wordBreak: 'break-all' }}>{p.baseUrl}</td>
                <td>{p.models.length ? p.models.map((m) => <div key={m} className="mono">{m}</div>) : <span className="faint">—</span>}</td>
                <td className="mono">{p.apiKeyEnv ?? '—'}</td>
                <td>{p.configured ? <span className="tag ok">✓ 已配置</span> : <span className="tag warn">✗ 未配置</span>}</td>
                <td>
                  {p.models.map((m) => {
                    const ref = `${p.id}:${m}`;
                    const r = res[ref];
                    return (
                      <div key={ref} style={{ marginBottom: 6 }}>
                        <button className="btn sm" disabled={r?.loading} onClick={() => test(ref)}>{r?.loading ? '测试中…' : `测试 ${m}`}</button>
                        {r && !r.loading ? <div className={`test-res ${r.ok ? '' : 'err'}`} style={r.ok ? { color: 'var(--ok)' } : undefined}>{r.ok ? '✓ ' : '✗ '}{r.text}</div> : null}
                      </div>
                    );
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function SkillTable({ skills, stages }: { skills: SkillInfo[]; stages: Record<string, string> }) {
  const [view, setView] = useState<SkillInfo | null>(null);
  const doc = useAsync(() => (view ? api.skillDoc(view.id) : Promise.resolve(null)), [view?.id]);
  return (
    <>
      <div className="card" style={{ overflow: 'auto' }}>
        <table className="tbl">
          <thead><tr><th>名称</th><th>ID</th><th>来源</th><th>类型</th><th>绑定阶段</th><th>说明</th><th></th></tr></thead>
          <tbody>
            {skills.map((s) => (
              <tr key={s.id}>
                <td><b>{s.name}</b></td>
                <td className="mono">{s.id}</td>
                <td><span className={`tag ${s.source === 'workspace' ? 'brand' : ''}`}>{SRC[s.source] ?? s.source}</span></td>
                <td>{MODE[s.mode] ?? s.mode}</td>
                <td><div className="chips" style={{ gap: 4 }}>{s.stages.length ? s.stages.map((st) => <span key={st} className="tag">{stages[st] ?? st}</span>) : <span className="faint">—</span>}</div></td>
                <td className="muted small" style={{ maxWidth: 360 }}>{s.description}</td>
                <td><button className="btn sm" onClick={() => setView(s)}><Icon name="bookOpen" size={12} />查看</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {view ? (
        <Modal title={`${view.name}（${view.id}）`} icon="bookOpen" onClose={() => setView(null)}>
          {doc.error ? <div className="err">{doc.error.message}</div> : <pre className="code" style={{ maxHeight: '60vh' }}>{doc.loading ? '加载中…' : (doc.data?.doc ?? '')}</pre>}
        </Modal>
      ) : null}
    </>
  );
}

function Flow({ p, stages }: { p: Pipeline; stages: Record<string, string> }) {
  return (
    <div className="flow">
      {p.steps.map((s, i) => (
        <span key={i} style={{ display: 'contents' }}>
          {i > 0 ? <span className="arrow">→</span> : null}
          <span className={`st ${s.skills?.length ? 'has' : ''}`}>
            <b>{stages[s.stage] ?? s.stage}</b>
            {s.skills?.length ? <span className="sk">{s.skills.map((k) => <span key={k} className="tag brand">{k}</span>)}</span> : <span className="faint small">无 Skill</span>}
          </span>
        </span>
      ))}
    </div>
  );
}

function Pipelines({ pipelines, stages, skills, reload }: { pipelines: Pipeline[]; stages: Record<string, string>; skills: SkillInfo[]; reload: () => void }) {
  const [edit, setEdit] = useState<{ p: Pipeline; isNew: boolean } | null>(null);
  const duplicate = (p: Pipeline) => {
    let n = 1;
    while (pipelines.some((x) => x.id === `${p.id}-copy${n > 1 ? n : ''}`)) n++;
    const id = `${p.id}-copy${n > 1 ? n : ''}`;
    setEdit({ p: { ...p, id, name: `${p.name}（副本）`, builtin: undefined }, isNew: true });
  };
  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {pipelines.map((p) => (
          <div className="card" key={p.id}><div className="card-body">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <b>{p.name}</b><span className="mono faint">{p.id}</span>
              {p.builtin ? <span className="tag">内置</span> : <span className="tag brand">自定义</span>}
              <span className="muted small" style={{ flex: 1 }}>{p.description}</span>
              <button className="btn sm" onClick={() => setEdit({ p, isNew: false })}><Icon name="sliders" size={12} />编辑</button>
              <button className="btn sm" onClick={() => duplicate(p)}><Icon name="copy" size={12} />新建流程（复制此流程）</button>
            </div>
            <Flow p={p} stages={stages} />
          </div></div>
        ))}
      </div>
      {edit ? <PipelineEditor init={edit.p} isNew={edit.isNew} stages={stages} skills={skills} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} /> : null}
    </>
  );
}

function PipelineEditor({ init, isNew, stages, skills, onClose, onSaved }: { init: Pipeline; isNew: boolean; stages: Record<string, string>; skills: SkillInfo[]; onClose: () => void; onSaved: () => void }) {
  const { builtin: _b, ...plain } = init;
  const [text, setText] = useState(JSON.stringify(plain, null, 2));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => {
    try {
      return { ok: true as const, v: JSON.parse(text) as Pipeline };
    } catch (e) {
      return { ok: false as const, msg: (e as Error).message };
    }
  }, [text]);
  const save = async () => {
    if (!parsed.ok) return setErr(`JSON 格式错误：${parsed.msg}`);
    const p = parsed.v;
    if (!p.id || !p.name || !Array.isArray(p.steps)) return setErr('必须包含 id、name 与 steps 数组');
    const bad = p.steps.find((s) => !stages[s.stage]);
    if (bad) return setErr(`未知阶段：${bad.stage}（可用：${Object.keys(stages).join('、')}）`);
    setBusy(true);
    setErr('');
    try {
      await api.savePipeline(p);
      toast(`流程「${p.name}」已保存`);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      icon="workflow"
      title={isNew ? '新建流程' : `编辑流程：${init.name}`}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}><Icon name="x" size={13} />取消</button><button className="btn primary" disabled={busy} onClick={save}><Icon name="save" size={13} />保存</button></>}
    >
      <div className="notice info" style={{ marginBottom: 10 }}>
        steps 为按顺序执行的阶段数组：<span className="mono">{'{ "stage": "阶段ID", "skills": ["skill-id"], "model": "供应商:模型（可选）" }'}</span>。修改 id 即另存为新流程。
      </div>
      <div className="small muted" style={{ marginBottom: 6 }}>可用阶段：{Object.entries(stages).map(([k, v]) => `${k}（${v}）`).join('、')}</div>
      <div className="small muted" style={{ marginBottom: 8 }}>可用 Skills：{skills.map((s) => s.id).join('、')}</div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label><Icon name="terminal" size={13} />流程定义 JSON</label>
        <textarea className="textarea mono" style={{ minHeight: 340 }} spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setErr(''); }} />
      </div>
      {!parsed.ok ? <div className="err" style={{ marginTop: 6 }}>JSON 格式错误：{parsed.msg}</div> : null}
      {err ? <div className="err" style={{ marginTop: 6 }}>{err}</div> : null}
    </Modal>
  );
}

function Assoc({ templates, pipelines, skills }: { templates: { id: string; name: string; pipelines?: string[] }[]; pipelines: Pipeline[]; skills: SkillInfo[] }) {
  const pName = (id: string) => pipelines.find((p) => p.id === id);
  const skillsOf = (p: Pipeline) => Array.from(new Set(p.steps.flatMap((s) => s.skills ?? [])));
  return (
    <div className="card" style={{ overflow: 'auto' }}>
      <table className="tbl">
        <thead><tr><th>模板</th><th>推荐流程</th><th>涉及的 Skills</th></tr></thead>
        <tbody>
          {templates.map((t) => {
            const ps = (t.pipelines ?? []).map(pName).filter((x): x is Pipeline => !!x);
            const sk = Array.from(new Set(ps.flatMap(skillsOf)));
            return (
              <tr key={t.id}>
                <td><b>{t.name}</b> <span className="faint mono">{t.id}</span></td>
                <td>{ps.length ? <div className="chips" style={{ gap: 4 }}>{ps.map((p) => <span key={p.id} className="tag brand">{p.name}</span>)}</div> : <span className="faint">未指定（使用标准流程）</span>}</td>
                <td><div className="chips" style={{ gap: 4 }}>{sk.length ? sk.map((k) => <span key={k} className="tag" title={skills.find((s) => s.id === k)?.description}>{skills.find((s) => s.id === k)?.name ?? k}</span>) : <span className="faint">—</span>}</div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
