/** PPT 工作台：左侧缩略图 / 中间画布 / 右侧 AI 助手与属性 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Issue, SlideElement, Template } from '@pptw/core';
import { SLIDE_H, SLIDE_W } from '@pptw/core';
import { api, type Project } from '../api';
import { SlideView } from '../render/SlideView';
import { Modal, fmtTime, navigate, toast, toastError, useAsync } from '../ui';
import { currentSlide, useEditor } from './store';
import { Canvas } from './Canvas';
import { SlideList } from './SlideList';
import { Inspector } from './Inspector';
import { AiPanel } from './AiPanel';
import { CheckPanel } from './CheckPanel';
import { cloneElement, newImage, newShape, newTable, newText } from './factory';

type SaveState = 'saved' | 'saving' | 'dirty' | 'error' | 'conflict';

export function Workbench({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  const [template, setTemplate] = useState<Template | null>(null);
  const [tab, setTab] = useState<'ai' | 'props' | 'check'>('ai');
  const [save, setSave] = useState<SaveState>('saved');
  const [showVersions, setShowVersions] = useState(false);
  const [present, setPresent] = useState<number | null>(null);
  const [issueSlides, setIssueSlides] = useState<Set<string>>(new Set());
  const updatedAt = useRef<string>('');
  const cfg = useAsync(() => api.config(), []);
  const state = useEditor();
  const { deck, dirty, past, future, proposal, selected } = state;
  const fileRef = useRef<HTMLInputElement>(null);
  const clipboard = useRef<SlideElement[]>([]);

  // 载入项目
  useEffect(() => {
    api.project(projectId).then(
      (p) => {
        if (!p.deck) {
          navigate(`/new/${projectId}`);
          return;
        }
        setProject(p);
        updatedAt.current = p.updatedAt;
        useEditor.getState().init(projectId, p.deck);
        const iss = (p.deck.meta?.issues as Issue[] | undefined) ?? [];
        setIssueSlides(new Set(iss.filter((i) => i.severity === 'high').map((i) => i.slideId)));
        if (p.deck.templateId) api.template(p.deck.templateId).then(setTemplate, () => setTemplate(null));
      },
      (e) => toastError(e),
    );
  }, [projectId]);

  // 自动保存（防抖 + 串行）：同一时刻只有一个保存请求，避免并发请求互相触发 409
  const saving = useRef<Promise<boolean> | null>(null);
  const conflict = useRef(false);
  const flush = useCallback(async (force = false): Promise<boolean> => {
    if (conflict.current && !force) return false;
    while (saving.current) await saving.current;
    const d = useEditor.getState().deck;
    if (!d) return false;
    const run = (async () => {
      setSave('saving');
      try {
        const r = await api.updateProject(projectId, { deck: d, baseUpdatedAt: force ? undefined : updatedAt.current });
        updatedAt.current = r.updatedAt;
        conflict.current = false;
        // 保存期间又有新修改：保持“未保存”状态，由防抖再次触发
        setSave(useEditor.getState().deck === d ? 'saved' : 'dirty');
        return true;
      } catch (e) {
        if ((e as { status?: number }).status === 409) {
          conflict.current = true;
          setSave('conflict');
        } else {
          setSave('error');
          toastError(e);
        }
        return false;
      }
    })();
    saving.current = run;
    try {
      return await run;
    } finally {
      saving.current = null;
    }
  }, [projectId]);
  useEffect(() => {
    if (!dirty) return;
    setSave('dirty');
    const t = setTimeout(() => flush(), 900);
    return () => clearTimeout(t);
  }, [dirty, flush]);
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (save !== 'saved') e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [save]);

  // 应用 AI 预览
  useEffect(() => {
    const h = async () => {
      const p = useEditor.getState().proposal;
      if (!p) return;
      if (p.scope.type === 'deck') {
        // 整份修改前留一个版本，便于整体回退
        try {
          if (await flush()) await api.saveVersion(projectId, `AI 整体修改前：${p.instruction.slice(0, 30)}`, 'ai');
        } catch {
          /* 版本记录失败不阻塞 */
        }
      }
      useEditor.getState().apply(p.ops, `AI：${p.instruction.slice(0, 20)}`);
      useEditor.getState().setProposal(null);
      toast('已应用修改（可撤销）');
    };
    window.addEventListener('pptw:apply-proposal', h);
    return () => window.removeEventListener('pptw:apply-proposal', h);
  }, [flush, projectId]);

  // 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const st = useEditor.getState();
      const mod = e.ctrlKey || e.metaKey;
      const slide = currentSlide(st);
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flush();
        return;
      }
      if (st.proposal || !slide) return;
      const sel = slide.elements.filter((x) => st.selected.includes(x.id));
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
        e.preventDefault();
        const del = sel.filter((x) => !x.locked);
        if (del.length < sel.length) toast('已锁定的元素不会被删除');
        if (del.length) st.apply(del.map((x) => ({ op: 'remove_element', slideId: slide.id, elementId: x.id })), '删除元素');
      } else if (e.key.startsWith('Arrow') && sel.length) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
        const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
        st.apply(sel.map((x) => ({ op: 'update_element', slideId: slide.id, elementId: x.id, set: { x: x.x + dx, y: x.y + dy } })), '微调位置');
      } else if (mod && e.key.toLowerCase() === 'd' && sel.length) {
        e.preventDefault();
        const c = sel.map((x) => cloneElement(x));
        st.apply(c.map((x) => ({ op: 'add_element', slideId: slide.id, element: x })), '复制元素');
        st.select(c.map((x) => x.id));
      } else if (mod && e.key.toLowerCase() === 'c' && sel.length) {
        clipboard.current = sel.map((x) => structuredClone(x));
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard.current.length) {
        e.preventDefault();
        const c = clipboard.current.map((x) => cloneElement(x));
        st.apply(c.map((x) => ({ op: 'add_element', slideId: slide.id, element: x })), '粘贴元素');
        st.select(c.map((x) => x.id));
      } else if (e.key === 'Escape') st.select([]);
      else if (e.key === 'F5') {
        e.preventDefault();
        setPresent(e.shiftKey ? st.deck!.slides.indexOf(slide) : 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flush]);

  // 选中元素时自动切到属性页？保持用户当前 tab，仅首次选中时提示
  if (!project || !deck) return <div className="empty">加载中…</div>;
  const slide = currentSlide(state);
  const insert = (el: SlideElement) => {
    if (!slide) return;
    state.apply([{ op: 'add_element', slideId: slide.id, element: el }], '插入元素');
    state.select([el.id]);
    setTab('props');
  };

  const exportPptx = async () => {
    // 先保存再导出：保存失败时中止，避免导出旧内容
    if (!(await flush())) {
      toast(conflict.current ? '项目在其他窗口被修改，请先处理冲突再导出' : '保存失败，已取消导出');
      return;
    }
    const a = document.createElement('a');
    a.href = api.exportUrl(projectId);
    a.download = `${useEditor.getState().deck?.title ?? 'presentation'}.pptx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="wb">
      <div className="wb-top">
        <button className="btn ghost sm" onClick={() => navigate('/')}>
          ← 项目
        </button>
        <input
          className="title-input"
          defaultValue={deck.title}
          key={deck.title}
          onBlur={(e) => e.target.value.trim() && e.target.value !== deck.title && state.apply([{ op: 'update_deck', set: { title: e.target.value.trim() } }], '修改标题')}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <span className={`small ${save === 'error' || save === 'conflict' ? 'err' : 'faint'}`}>{{ saved: '已保存', saving: '保存中…', dirty: '有未保存修改', error: '保存失败', conflict: '保存冲突' }[save]}</span>
        {save === 'conflict' && (
          <span className="conflict-bar small">
            项目已在其他窗口被修改
            <button className="btn sm" onClick={() => location.reload()}>载入最新版</button>
            <button className="btn sm danger" onClick={() => void flush(true)}>用当前内容覆盖</button>
          </span>
        )}
        <span className="spacer" style={{ flex: 1 }} />
        <button className="btn sm ghost" disabled={!past.length || !!proposal} onClick={state.undo} title={past.length ? `撤销：${past[past.length - 1].label}（Ctrl+Z）` : '撤销'}>
          ↶ 撤销
        </button>
        <button className="btn sm ghost" disabled={!future.length || !!proposal} onClick={state.redo} title={future.length ? `恢复：${future[0].label}（Ctrl+Y）` : '恢复'}>
          ↷ 恢复
        </button>
        <span className="sep" />
        <button className="btn sm" onClick={() => setShowVersions(true)}>
          版本记录
        </button>
        <button className="btn sm" onClick={() => setPresent(slide ? deck.slides.indexOf(slide) : 0)} title="从当前页开始演示（F5 从头）">
          ▶ 演示
        </button>
        <button className="btn sm primary" onClick={exportPptx}>
          导出 PPTX
        </button>
      </div>
      <div className="wb-main">
        <SlideList template={template} issueSlides={issueSlides} />
        <div className="wb-center">
          <div className="toolbar">
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newText())}>
              T 文本
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newShape('rect'))}>
              ▭ 矩形
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newShape('roundRect'))}>
              ▢ 圆角
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newShape('ellipse'))}>
              ◯ 圆形
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newShape('chevron'))}>
              ➤ 箭头
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newShape('line'))}>
              ─ 线条
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => fileRef.current?.click()}>
              🖼 图片
            </button>
            <button className="btn sm ghost" disabled={!!proposal} onClick={() => insert(newTable())}>
              ▦ 表格
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                try {
                  const [r] = await api.uploadFiles(projectId, [f]);
                  if ('error' in r) throw new Error(r.error);
                  const img = new Image();
                  img.onload = () => insert(newImage(r.url, img.naturalWidth || 800, img.naturalHeight || 600, f.name));
                  img.onerror = () => insert(newImage(r.url, 800, 600, f.name));
                  img.src = r.url;
                } catch (err) {
                  toastError(err);
                }
              }}
            />
            <span style={{ flex: 1 }} />
            <span className="small faint">
              {selected.length ? `已选 ${selected.length} 个元素 · 双击编辑文字 · Shift 多选 · Alt 拖动不吸附` : '点击元素选中，选中后可在右侧用 AI 修改'}
            </span>
          </div>
          <Canvas />
          {slide ? (
            <div className="notes">
              <textarea
                placeholder="演讲者备注（导出到 PPTX 备注页）"
                value={slide.notes ?? ''}
                disabled={!!proposal}
                onChange={(e) => state.apply([{ op: 'update_slide', slideId: slide.id, set: { notes: e.target.value } }], '编辑备注')}
              />
            </div>
          ) : null}
        </div>
        <div className="wb-right">
          <div className="tabs">
            <button className={tab === 'ai' ? 'active' : ''} onClick={() => setTab('ai')}>
              AI 助手
            </button>
            <button className={tab === 'props' ? 'active' : ''} onClick={() => setTab('props')}>
              属性
            </button>
            <button className={tab === 'check' ? 'active' : ''} onClick={() => setTab('check')}>
              检查
            </button>
          </div>
          {tab === 'ai' ? <AiPanel offline={!!cfg.data?.offline} /> : null}
          {tab === 'props' ? <Inspector template={template} /> : null}
          {tab === 'check' ? <CheckPanel libreoffice={!!cfg.data?.libreoffice} onIssues={(iss) => setIssueSlides(new Set(iss.filter((i) => i.severity === 'high').map((i) => i.slideId)))} /> : null}
        </div>
      </div>
      {showVersions ? <Versions projectId={projectId} onClose={() => setShowVersions(false)} flush={flush} onRestored={(d, at) => {
        updatedAt.current = at;
        useEditor.getState().replaceDeck(d, '恢复版本');
      }} /> : null}
      {present !== null ? <Present start={present} onClose={() => setPresent(null)} /> : null}
    </div>
  );
}

function Versions({ projectId, onClose, flush, onRestored }: { projectId: string; onClose: () => void; flush: () => Promise<boolean>; onRestored: (d: import('@pptw/core').Deck, updatedAt: string) => void }) {
  const list = useAsync(() => api.versions(projectId), [projectId]);
  const [label, setLabel] = useState('');
  const [preview, setPreview] = useState<{ id: number; deck: import('@pptw/core').Deck } | null>(null);
  const SRC: Record<string, string> = { manual: '手动', generate: '生成', ai: 'AI 修改前', restore: '恢复前备份' };
  return (
    <Modal title="版本记录" wide onClose={onClose}>
      <div className="row" style={{ marginBottom: 14 }}>
        <input className="input" placeholder="版本说明，如：领导审阅前" value={label} onChange={(e) => setLabel(e.target.value)} />
        <button
          className="btn primary"
          style={{ flex: 'none' }}
          onClick={async () => {
            if (!(await flush())) return toast('当前修改未能保存，已取消创建版本');
            await api.saveVersion(projectId, label || '手动保存');
            setLabel('');
            list.reload();
            toast('已保存版本');
          }}
        >
          保存当前为新版本
        </button>
      </div>
      <div style={{ display: 'flex', gap: 16 }}>
        <div style={{ width: 340, flex: 'none' }}>
          {list.data?.map((v) => (
            <div key={v.id} className="card" style={{ padding: '8px 10px', marginBottom: 6, boxShadow: 'none', cursor: 'pointer', borderColor: preview?.id === v.id ? 'var(--brand)' : undefined }} onClick={async () => setPreview({ id: v.id, deck: await api.version(projectId, v.id) })}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <b className="small">{v.label}</b>
                <span className="tag">{SRC[v.source] ?? v.source}</span>
              </div>
              <div className="small faint">
                {fmtTime(v.createdAt)} · {v.slides} 页
              </div>
            </div>
          ))}
          {list.data?.length === 0 ? <div className="muted small">暂无版本</div> : null}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {preview ? (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 420, overflow: 'auto' }}>
                {preview.deck.slides.map((s, i) => (
                  <div key={s.id} style={{ boxShadow: '0 0 0 1px var(--line)' }}>
                    <SlideView deck={preview.deck} slide={s} index={i} width={200} />
                  </div>
                ))}
              </div>
              <button
                className="btn primary"
                style={{ marginTop: 12 }}
                onClick={async () => {
                  await flush();
                  const r = await api.restoreVersion(projectId, preview.id);
                  onRestored(r.deck, r.updatedAt);
                  toast('已恢复该版本（恢复前的内容已自动备份为版本）');
                  onClose();
                }}
              >
                恢复到此版本
              </button>
            </>
          ) : (
            <div className="muted small">点击左侧版本预览</div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Present({ start, onClose }: { start: number; onClose: () => void }) {
  const deck = useEditor((s) => s.deck)!;
  const [i, setI] = useState(start);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const n = deck.slides.length;
  useEffect(() => {
    const onClose = () => closeRef.current();
    document.documentElement.requestFullscreen?.().catch(() => undefined);
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(e.key)) setI((x) => Math.min(n - 1, x + 1));
      else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) setI((x) => Math.max(0, x - 1));
      else if (e.key === 'Home') setI(0);
      else if (e.key === 'End') setI(n - 1);
      else if (e.key === 'Escape') onClose();
    };
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    const onFs = () => !document.fullscreenElement && onClose();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    };
  }, [n]);
  const width = Math.min(size.w, (size.h * SLIDE_W) / SLIDE_H);
  return (
    <div className="present" onClick={() => setI((x) => Math.min(deck.slides.length - 1, x + 1))} onContextMenu={(e) => { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }}>
      <SlideView deck={deck} slide={deck.slides[i]} index={i} width={width} />
      <div className="hint">
        {i + 1} / {deck.slides.length} · ←/→ 翻页 · Esc 退出
      </div>
    </div>
  );
}
