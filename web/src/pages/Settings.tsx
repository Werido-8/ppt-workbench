import { useMemo, useState } from 'react';
import { Modal, confirmDialog, toast, toastError, useAsync } from '../ui';
import { Icon } from '../components/Icons';
import { Select } from '../components/Select';
import { api } from '../api';
import type { AppConfig, Pipeline, ProviderInfo, ReasoningEffort, SkillInfo } from '../api';
import { AUTO_SAVE_OPTIONS, formatAutoSaveLabel, setAutoSaveSec, useSavePrefs } from '../editor/savePrefs';

const REASONING_OPTIONS: { value: ReasoningEffort; label: string }[] = [
  { value: 'auto', label: '模型默认' },
  { value: 'none', label: '关闭 (极速)' },
  { value: 'low', label: '低 (轻量)' },
  { value: 'medium', label: '中 (均衡)' },
  { value: 'high', label: '高 (深度)' },
];
const TASK_ROWS = [
  { key: 'default', name: '画页面', desc: '主力模型：生成和重绘整页，最影响效果与费用；未单列的环节也用它' },
  { key: 'outline', name: '写大纲', desc: '规划每页的标题、要点和版式' },
  { key: 'edit', name: '局部修改', desc: '修改选中的元素、生成演讲稿' },
];
const REASONING_LABEL: Record<ReasoningEffort, string> = {
  auto: '默认',
  none: '关闭',
  low: '低推理',
  medium: '中推理',
  high: '高推理',
};
import './pages.css';

const SRC: Record<string, string> = { workspace: '工作区已有', builtin: '内置', custom: '自定义' };
const MODE: Record<string, string> = { instructions: '指令注入', checker: '程序检查' };

interface EndpointTemplate {
  key: string;
  label: string;
  id: string;
  name: string;
  type: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  models: string[];
  noAuth?: boolean;
  jsonMode?: boolean;
}

const ENDPOINT_TEMPLATES: EndpointTemplate[] = [
  { key: 'custom', label: '自定义', id: '', name: '', type: 'openai', baseUrl: '', models: [], jsonMode: true },
  {
    key: 'siliconflow',
    label: '硅基流动',
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    type: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    jsonMode: true,
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    id: 'deepseek',
    name: 'DeepSeek',
    type: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat'],
    jsonMode: true,
  },
  {
    key: 'qwen',
    label: '通义千问',
    id: 'qwen',
    name: '通义千问',
    type: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max'],
    jsonMode: true,
  },
  {
    key: 'glm',
    label: '智谱 GLM',
    id: 'glm',
    name: '智谱 GLM',
    type: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-plus'],
    jsonMode: true,
  },
  {
    key: 'openai',
    label: 'OpenAI',
    id: 'openai',
    name: 'OpenAI',
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4.1'],
    jsonMode: true,
  },
  {
    key: 'anthropic',
    label: 'Claude',
    id: 'anthropic',
    name: 'Anthropic Claude',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: ['claude-sonnet-4-5'],
    jsonMode: false,
  },
  {
    key: 'gemini',
    label: 'Gemini',
    id: 'gemini',
    name: 'Google Gemini',
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    jsonMode: true,
  },
  {
    key: 'ollama',
    label: 'Ollama',
    id: 'ollama',
    name: '本地 Ollama',
    type: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5:14b'],
    noAuth: true,
    jsonMode: true,
  },
];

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
        <h1>模型与流程</h1>
      </div>
      {cfg.error ? <div className="err">{cfg.error.message}</div> : null}
      {cfg.data ? <Providers cfg={cfg.data} reload={cfg.reload} /> : null}

      <SavePreferencesSection />

      <div className="section-h"><Icon name="bookOpen" size={16} className="section-h-ico" /><h2>Skills</h2></div>
      <SkillTable skills={skills.data ?? []} stages={stages} />

      <div className="section-h"><Icon name="workflow" size={16} className="section-h-ico" /><h2>生成流程</h2></div>
      <Pipelines pipelines={pipes.data ?? []} stages={stages} skills={skills.data ?? []} reload={pipes.reload} />

      <div className="section-h"><Icon name="layers" size={16} className="section-h-ico" /><h2>模板与流程</h2></div>
      <Assoc templates={tpls.data ?? []} pipelines={pipes.data ?? []} skills={skills.data ?? []} />
    </div>
  );
}

function Providers({ cfg, reload }: { cfg: AppConfig; reload: () => void }) {
  const [res, setRes] = useState<Record<string, { loading?: boolean; ok?: boolean; text: string }>>({});
  const [modal, setModal] = useState<{ mode: 'add' } | { mode: 'edit'; provider: ProviderInfo } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const test = async (ref: string) => {
    setRes((r) => ({ ...r, [ref]: { loading: true, text: '' } }));
    try {
      const r = await api.testModel(ref);
      setRes((x) => ({ ...x, [ref]: { ok: true, text: `${r.ms} ms · ${r.reply}` } }));
    } catch (e) {
      setRes((x) => ({ ...x, [ref]: { ok: false, text: (e as Error).message } }));
    }
  };

  const setRoute = async (task: string, ref: string) => {
    try {
      await api.saveRouting({ ...cfg.routing, [task]: ref || null });
      toast('配置已更新');
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const setEffort = async (task: string, r: ReasoningEffort) => {
    try {
      if (task === 'default') await api.saveRouting(cfg.routing, r);
      else await api.saveRouting(cfg.routing, undefined, { ...cfg.efforts, [task]: r });
      toast('推理能力已更新');
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const remove = async (p: ProviderInfo) => {
    const ok = await confirmDialog({
      title: '删除模型供应商',
      message: `确定移除供应商「${p.name}」及其密钥配置？`,
    });
    if (!ok) return;
    setBusyId(p.id);
    try {
      await api.deleteProvider(p.id);
      toast(`已删除供应商「${p.name}」`);
      reload();
    } catch (e) {
      toastError(e);
    } finally {
      setBusyId(null);
    }
  };

  const allModels = cfg.providers.flatMap((p) =>
    p.models.map((m) => ({ ref: `${p.id}:${m}`, label: `${p.name} · ${m}` })),
  );

  return (
    <>
      <div className="section-h" style={{ marginTop: 0 }}>
        <Icon name="cpu" size={16} className="section-h-ico" />
        <h2>模型供应商</h2>
        {cfg.activeModel ? (
          <span className="tag ok"><span className="status-dot" />{cfg.activeModel}</span>
        ) : (
          <span className="tag warn"><span className="status-dot" />待配置模型</span>
        )}
        <span className={`tag ${cfg.libreoffice ? 'ok' : 'warn'}`}>LibreOffice {cfg.libreoffice ? '✓' : '✗'}</span>
        <div className="actions">
          <button type="button" className="btn primary sm" onClick={() => setModal({ mode: 'add' })}>
            <Icon name="plus" size={14} />
            添加供应商
          </button>
        </div>
      </div>

      {cfg.providers.length === 0 ? (
        <button type="button" className="provider-empty-card" onClick={() => setModal({ mode: 'add' })}>
          <span className="provider-empty-ico"><Icon name="plus" size={20} /></span>
          <span className="provider-empty-title">添加模型供应商</span>
          <span className="provider-empty-tags">硅基流动 · DeepSeek · Gemini · 通义千问 · OpenAI · Claude · Ollama</span>
        </button>
      ) : (
        <div className="card" style={{ overflow: 'auto' }}>
          <table className="tbl">
            <thead>
              <tr>
                <th>供应商</th>
                <th>协议</th>
                <th>Base URL</th>
                <th>模型</th>
                <th>密钥</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {cfg.providers.map((p) => (
                <tr key={p.id}>
                  <td>
                    <b>{p.name}</b>
                    <div className="faint mono">{p.id}</div>
                  </td>
                  <td>
                    <span className="tag">{p.type}</span>
                    {p.reasoningEffort && p.reasoningEffort !== 'auto' ? (
                      <div style={{ marginTop: 4 }}>
                        <span className="tag brand">{REASONING_LABEL[p.reasoningEffort]}</span>
                      </div>
                    ) : null}
                  </td>
                  <td className="mono" style={{ wordBreak: 'break-all', maxWidth: 260 }}>{p.baseUrl}</td>
                  <td>
                    {p.models.map((m) => {
                      const ref = `${p.id}:${m}`;
                      const r = res[ref];
                      const isDef = cfg.activeModel === ref;
                      return (
                        <div key={ref} className="provider-model-row">
                          <span className="mono">{m}</span>
                          {isDef ? (
                            <span className="tag brand">默认</span>
                          ) : p.configured ? (
                            <button type="button" className="btn ghost sm" onClick={() => setRoute('default', ref)}>设为默认</button>
                          ) : null}
                          <button type="button" className="btn sm" disabled={r?.loading || !p.configured} onClick={() => test(ref)}>
                            <Icon name="play" size={11} />
                            {r?.loading ? '测试中' : '测试'}
                          </button>
                          {r && !r.loading ? (
                            <span className={`test-res ${r.ok ? '' : 'err'}`} style={r.ok ? { color: 'var(--ok)', marginTop: 0 } : { marginTop: 0 }}>
                              {r.ok ? '✓ ' : '✗ '}{r.text}
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </td>
                  <td>
                    {p.configured ? (
                      <span className="tag ok">{p.keyPreview ?? '已配置'}</span>
                    ) : (
                      <span className="tag warn">未配置</span>
                    )}
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <button type="button" className="btn sm" onClick={() => setModal({ mode: 'edit', provider: p })}>
                        <Icon name="sliders" size={12} />
                        编辑
                      </button>
                      <button type="button" className="btn danger sm" disabled={busyId === p.id} onClick={() => remove(p)}>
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
      )}

      {allModels.length > 0 ? (
        <div className="card" style={{ overflow: 'auto', marginTop: 12 }}>
          <table className="tbl">
            <thead><tr><th>环节</th><th>用在哪里</th><th style={{ minWidth: 260 }}>模型</th><th style={{ minWidth: 170 }}>推理能力</th></tr></thead>
            <tbody>
              {TASK_ROWS.map((t) => {
                const isMain = t.key === 'default';
                return (
                  <tr key={t.key}>
                    <td><b>{t.name}</b></td>
                    <td className="muted small">{t.desc}</td>
                    <td>
                      <Select
                        size="sm"
                        value={cfg.routing?.[t.key] ?? ''}
                        onChange={(v) => setRoute(t.key, v)}
                        options={[{ value: '', label: isMain ? '未选择' : '跟随画页面' }, ...allModels.map((m) => ({ value: m.ref, label: m.label }))]}
                      />
                    </td>
                    <td>
                      <Select
                        size="sm"
                        value={(isMain ? cfg.reasoningEffort : cfg.efforts?.[t.key]) ?? 'auto'}
                        onChange={(v) => setEffort(t.key, v as ReasoningEffort)}
                        options={isMain ? REASONING_OPTIONS : REASONING_OPTIONS.map((o) => (o.value === 'auto' ? { ...o, label: '跟随画页面' } : o))}
                      />
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td><b>配图</b></td>
                <td className="muted small">自动生成封面与内页的主视觉图片</td>
                <td>
                  <Select
                    size="sm"
                    value={cfg.routing?.image ?? ''}
                    onChange={(v) => setRoute('image', v)}
                    options={[
                      { value: '', label: cfg.imageModel && !cfg.routing?.image ? `自动选择（${cfg.imageModel.split(':').slice(1).join(':')}）` : '自动选择' },
                      ...(cfg.imageModels ?? []).map((m) => ({ value: m.ref, label: m.label })),
                      { value: 'off', label: '关闭自动配图' },
                    ]}
                  />
                </td>
                <td className="faint small">不适用</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}

      {modal ? (
        <ProviderModal
          initial={modal.mode === 'edit' ? modal.provider : null}
          onClose={() => setModal(null)}
          onSaved={() => { setModal(null); reload(); }}
        />
      ) : null}
    </>
  );
}

function SavePreferencesSection() {
  const prefs = useSavePrefs();
  return (
    <>
      <div className="section-h">
        <Icon name="save" size={16} className="section-h-ico" />
        <h2>工作台保存设置</h2>
        <span className={`tag ${prefs.autoSaveSec > 0 ? 'ok' : ''}`}>
          <span className="status-dot" />
          {formatAutoSaveLabel(prefs.autoSaveSec)}
        </span>
      </div>
      <div className="card routing-bar" style={{ marginTop: 0, flexWrap: 'wrap' }}>
        <div className="routing-field" style={{ maxWidth: 360 }}>
          <label><Icon name="save" size={13} />自动保存间隔</label>
          <Select
            size="sm"
            style={{ flex: 1 }}
            value={String(prefs.autoSaveSec)}
            onChange={(v) => {
              const next = setAutoSaveSec(Number(v));
              toast(next.autoSaveSec > 0 ? `已开启：${formatAutoSaveLabel(next.autoSaveSec)}` : '已关闭自动保存（仅手动保存）');
            }}
            options={AUTO_SAVE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
          />
        </div>
        <span className="small muted">存在未保存更改时离开页面会弹窗提醒确认；编辑时按 Ctrl+S 或点击顶栏「保存」可随时保存。</span>
      </div>
    </>
  );
}

function ProviderModal({ initial, onClose, onSaved }: { initial: ProviderInfo | null; onClose: () => void; onSaved: () => void }) {
  const isEdit = !!initial;
  const [presetKey, setPresetKey] = useState('custom');
  const [id, setId] = useState(initial?.id ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<'openai' | 'anthropic' | 'gemini'>(initial?.type ?? 'openai');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [noAuth, setNoAuth] = useState(initial?.noAuth ?? false);
  const [jsonMode, setJsonMode] = useState(initial?.jsonMode ?? true);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(initial?.reasoningEffort ?? 'auto');
  const [modelsText, setModelsText] = useState(initial?.models.join('\n') ?? '');
  const [discovered, setDiscovered] = useState<{ id: string; label?: string }[]>([]);
  const [modelFilter, setModelFilter] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [setAsDefault, setSetAsDefault] = useState(!isEdit);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testRes, setTestRes] = useState<{ ok: boolean; text: string } | null>(null);
  const [err, setErr] = useState('');

  const applyPreset = (tpl: EndpointTemplate) => {
    setPresetKey(tpl.key);
    setErr('');
    setTestRes(null);
    setDiscovered([]);
    setModelFilter('');
    if (tpl.key === 'custom') return;
    if (!isEdit) setId(tpl.id);
    setName(tpl.name);
    setType(tpl.type);
    setBaseUrl(tpl.baseUrl);
    setModelsText(tpl.models.join('\n'));
    setNoAuth(Boolean(tpl.noAuth));
    setJsonMode(tpl.jsonMode !== false);
  };

  const parsedModels = useMemo(
    () => Array.from(new Set(modelsText.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean))),
    [modelsText],
  );

  const selectedSet = useMemo(() => new Set(parsedModels), [parsedModels]);

  const toggleModel = (modelId: string) => {
    const next = selectedSet.has(modelId)
      ? parsedModels.filter((m) => m !== modelId)
      : [...parsedModels, modelId];
    setModelsText(next.join('\n'));
    setErr('');
  };

  const fetchModels = async () => {
    if (!baseUrl.trim()) {
      setErr('请先填写 Base URL');
      return;
    }
    if (!noAuth && !apiKey.trim() && !(isEdit && initial?.hasKey && !clearKey)) {
      setErr('请先填写 API 密钥或勾选免密本地接口');
      return;
    }
    setDiscovering(true);
    setErr('');
    try {
      const r = await api.discoverModels({
        id: id.trim() || undefined,
        type,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        noAuth,
      });
      setDiscovered(r.models);
      if (r.models.length === 0) {
        toast('未返回可用模型，请手动输入模型 ID');
      } else {
        toast(`已拉取 ${r.models.length} 个可用模型，可勾选使用`);
        if (parsedModels.length === 0) {
          setModelsText(r.models.slice(0, 2).map((m) => m.id).join('\n'));
        }
      }
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setDiscovering(false);
    }
  };

  const visibleDiscovered = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    return q ? discovered.filter((m) => m.id.toLowerCase().includes(q) || m.label?.toLowerCase().includes(q)) : discovered;
  }, [discovered, modelFilter]);

  const testDraft = async () => {
    if (!baseUrl.trim() || !parsedModels.length) {
      setErr('请先填写 Base URL 与至少一个模型 ID');
      return;
    }
    setTesting(true);
    setTestRes(null);
    setErr('');
    try {
      const r = await api.testModelDraft({
        id: id.trim() || undefined,
        type,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        noAuth,
        model: parsedModels[0],
        jsonMode,
        reasoningEffort,
      });
      setTestRes({ ok: true, text: `连通 · ${r.ms} ms · ${r.reply}` });
    } catch (e) {
      setTestRes({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!id.trim() || !baseUrl.trim() || !parsedModels.length) {
      setErr('请填写供应商 ID、Base URL 与模型 ID');
      return;
    }
    if (!noAuth && !apiKey.trim() && !(isEdit && initial?.hasKey && !clearKey)) {
      setErr('请填写 API 密钥或勾选免密本地接口');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.saveProvider({
        id: id.trim(),
        name: name.trim() || id.trim(),
        type,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        clearApiKey: clearKey || undefined,
        noAuth,
        jsonMode,
        reasoningEffort,
        models: parsedModels,
        setAsDefault,
      });
      toast(`已保存供应商「${name.trim() || id.trim()}」`);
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
      icon="cpu"
      title={isEdit ? `编辑供应商：${initial.name}` : '添加模型供应商'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={testing || busy} onClick={testDraft}>
            <Icon name="play" size={13} />
            {testing ? '测试中…' : '测试连接'}
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            <Icon name="x" size={13} />
            取消
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={save}>
            <Icon name="save" size={13} />
            保存
          </button>
        </>
      }
    >
      {!isEdit ? (
        <div className="field">
          <label><Icon name="sparkles" size={13} />端点模板</label>
          <div className="chips">
            {ENDPOINT_TEMPLATES.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`chip ${presetKey === t.key ? 'active' : ''}`}
                onClick={() => applyPreset(t)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="row" style={{ gap: 12 }}>
        <div className="field" style={{ flex: 1 }}>
          <label><Icon name="hash" size={13} />供应商 ID</label>
          <input
            className="input mono"
            disabled={isEdit}
            placeholder="如 siliconflow / deepseek"
            value={id}
            onChange={(e) => { setId(e.target.value); setErr(''); }}
          />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label><Icon name="type" size={13} />显示名称</label>
          <input
            className="input"
            placeholder="如 硅基流动 SiliconFlow"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field" style={{ width: 155 }}>
          <label><Icon name="sliders" size={13} />接口协议</label>
          <Select
            value={type}
            onChange={(v) => setType(v as 'openai' | 'anthropic' | 'gemini')}
            options={[
              { value: 'openai', label: 'OpenAI 兼容' },
              { value: 'gemini', label: 'Google Gemini' },
              { value: 'anthropic', label: 'Anthropic' },
            ]}
          />
        </div>
        <div className="field" style={{ width: 135 }}>
          <label><Icon name="sparkles" size={13} />推理能力</label>
          <Select
            value={reasoningEffort}
            onChange={(v) => setReasoningEffort(v as ReasoningEffort)}
            options={REASONING_OPTIONS}
          />
        </div>
      </div>

      <div className="field">
        <label><Icon name="compass" size={13} />Base URL</label>
        <input
          className="input mono"
          placeholder={
            type === 'gemini'
              ? 'https://generativelanguage.googleapis.com/v1beta'
              : type === 'anthropic'
                ? 'https://api.anthropic.com'
                : 'https://api.siliconflow.cn/v1'
          }
          value={baseUrl}
          onChange={(e) => { setBaseUrl(e.target.value); setErr(''); }}
        />
      </div>

      <div className="field">
        <label><Icon name="key" size={13} />API 密钥</label>
        <div className="key-input-wrap">
          <input
            className="input mono"
            type={showKey ? 'text' : 'password'}
            disabled={noAuth || clearKey}
            placeholder={
              isEdit && initial?.hasKey
                ? `留空保持原密钥（${initial.keyPreview}）`
                : type === 'gemini'
                  ? 'AIza...'
                  : 'sk-...'
            }
            value={apiKey}
            onChange={(e) => { setApiKey(e.target.value); setErr(''); }}
          />
          <button type="button" className="btn key-toggle-btn" onClick={() => setShowKey((s) => !s)} title={showKey ? '隐藏密钥' : '显示密钥'}>
            <Icon name={showKey ? 'eyeOff' : 'eye'} size={14} />
          </button>
        </div>
      </div>

      <div className="field">
        <div className="model-field-head">
          <label><Icon name="cpu" size={13} />模型配置（支持刷新勾选或手动填写）</label>
          <button type="button" className="btn sm" disabled={discovering || busy} onClick={fetchModels}>
            <Icon name="search" size={12} />
            {discovering ? '拉取中…' : '根据 Key 刷新模型'}
          </button>
        </div>

        {discovered.length > 0 ? (
          <div className="model-picker">
            <div className="model-picker-head">
              <input
                className="input"
                placeholder="筛选模型 ID…"
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
              />
              <span className="faint small">已选 {parsedModels.length}/{discovered.length}</span>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setModelsText(Array.from(new Set([...parsedModels, ...visibleDiscovered.map((m) => m.id)])).join('\n'))}
              >
                全选
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setModelsText('')}>
                清空
              </button>
            </div>
            <div className="model-picker-list">
              {visibleDiscovered.map((m) => {
                const checked = selectedSet.has(m.id);
                return (
                  <label key={m.id} className={`model-chk-item ${checked ? 'on' : ''}`} title={m.label ? `${m.id} (${m.label})` : m.id}>
                    <input type="checkbox" checked={checked} onChange={() => toggleModel(m.id)} />
                    <span className="mono">{m.id}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        <textarea
          className="textarea mono"
          style={{ minHeight: 76 }}
          placeholder={
            type === 'gemini'
              ? 'gemini-2.5-flash\ngemini-2.5-pro'
              : 'Qwen/Qwen2.5-72B-Instruct\ndeepseek-ai/DeepSeek-V3'
          }
          value={modelsText}
          onChange={(e) => { setModelsText(e.target.value); setErr(''); }}
        />
      </div>

      <div className="chk-row">
        <label className="chk-label">
          <input type="checkbox" checked={jsonMode} onChange={(e) => setJsonMode(e.target.checked)} />
          <span>支持 JSON 模式</span>
        </label>
        <label className="chk-label">
          <input type="checkbox" checked={noAuth} onChange={(e) => setNoAuth(e.target.checked)} />
          <span>免密本地接口</span>
        </label>
        <label className="chk-label">
          <input type="checkbox" checked={setAsDefault} onChange={(e) => setSetAsDefault(e.target.checked)} />
          <span>设为默认模型</span>
        </label>
        {isEdit && initial?.hasKey ? (
          <label className="chk-label">
            <input type="checkbox" checked={clearKey} onChange={(e) => { setClearKey(e.target.checked); if (e.target.checked) setApiKey(''); }} />
            <span>清除已存密钥</span>
          </label>
        ) : null}
      </div>

      {testRes ? (
        <div className={testRes.ok ? 'test-ok-banner' : 'err'} style={{ marginTop: 10 }}>
          {testRes.ok ? '✓ ' : '✗ '}{testRes.text}
        </div>
      ) : null}
      {err ? <div className="err" style={{ marginTop: 10 }}>{err}</div> : null}
    </Modal>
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
                <td><div className="chips" style={{ gap: 4 }}>{s.stages.length ? s.stages.map((st) => <span key={st} className="tag">{stages[st] ?? st}</span>) : <span className="faint">—</span>}{s.canvas ? <span className="tag brand" title="AI 直出画布会使用该 Skill 的精简摘要">AI 直出画布</span> : null}</div></td>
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
