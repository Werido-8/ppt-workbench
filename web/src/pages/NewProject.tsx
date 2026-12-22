/** 新建 PPT 向导：需求 → 模板/风格与流程 → 大纲（生成、确认、编辑）→ 生成 PPT（实时进度） */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Deck, LayoutId, NativeTemplateSlide, Outline, SlideContent } from '@pptw/core';
import { LAYOUT_IDS, LAYOUT_INFO } from '@pptw/core';
import { api, type AssetInfo, type Brief, type GenLogEntry } from '../api';
import { SlideView } from '../render/SlideView';
import { Icon } from '../components/Icons';
import { Select } from '../components/Select';
import { useGenTasks, type LiveStreamState } from '../gen/genTaskStore';
import { navigate, toast, toastError, useAsync } from '../ui';

function StreamOutputBox({
  streamData,
  streaming,
}: {
  streamData: LiveStreamState | null;
  streaming: boolean;
}) {
  const textRef = useRef<HTMLPreElement>(null);
  const thoughtRef = useRef<HTMLPreElement>(null);
  const [showThought, setShowThought] = useState(true);
  const [followThought, setFollowThought] = useState(true);
  const [followText, setFollowText] = useState(true);
  const progThoughtRef = useRef(false);
  const progTextRef = useRef(false);

  // 切换阶段时重新锁定跟随最新输出
  useEffect(() => {
    setFollowThought(true);
    setFollowText(true);
  }, [streamData?.stage]);

  useEffect(() => {
    const el = thoughtRef.current;
    if (!el || !followThought) return;
    progThoughtRef.current = true;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
      setTimeout(() => {
        progThoughtRef.current = false;
      }, 40);
    });
    return () => cancelAnimationFrame(raf);
  }, [streamData?.thought, followThought, showThought]);

  useEffect(() => {
    const el = textRef.current;
    if (!el || !followText) return;
    progTextRef.current = true;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
      setTimeout(() => {
        progTextRef.current = false;
      }, 40);
    });
    return () => cancelAnimationFrame(raf);
  }, [streamData?.text, followText]);

  const onThoughtScroll = () => {
    const el = thoughtRef.current;
    if (!el || progThoughtRef.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    if (atBottom !== followThought) setFollowThought(atBottom);
  };

  const onTextScroll = () => {
    const el = textRef.current;
    if (!el || progTextRef.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
    if (atBottom !== followText) setFollowText(atBottom);
  };

  const thought = streamData?.thought ?? '';
  const text = streamData?.text ?? '';
  const isThinkingNow = streaming && !!thought && !text;
  const totalChars = thought.length + text.length;

  return (
    <div className="stream-panel">
      <div className="stream-panel-head">
        <span className={`stream-live-dot ${streaming ? 'on' : ''}`} />
        <b>模型实时输出</b>
        {streamData?.label ? <span className="tag brand">{streamData.label}</span> : null}
        {streamData?.model ? <span className="tag">{streamData.model}</span> : null}
        {isThinkingNow ? (
          <span className="stream-thinking-badge">
            <span className="stream-think-wave"><i /><i /><i /></span>
            <span>深度思考中</span>
          </span>
        ) : streaming && text ? (
          <span className="stream-writing-badge">
            <span className="stream-think-wave"><i /><i /><i /></span>
            <span>实时生成中</span>
          </span>
        ) : null}
        <span style={{ flex: 1 }} />
        {totalChars > 0 ? <span className="small faint mono">已输出 {totalChars} 字</span> : null}
        {thought ? (
          <button type="button" className="btn ghost sm" style={{ height: 22, fontSize: 11 }} onClick={() => setShowThought((v) => !v)}>
            {showThought ? '收起思考' : `展开思考 (${thought.length}字)`}
          </button>
        ) : null}
      </div>

      {thought && showThought ? (
        <div className="stream-thought-wrap">
          <div className="stream-sub-label">
            <span>推理 / 思考过程</span>
            {isThinkingNow ? <span className="stream-sub-pulse">正在推演中…</span> : null}
            {!followThought ? (
              <button
                type="button"
                className="stream-follow-btn"
                onClick={() => {
                  setFollowThought(true);
                  if (thoughtRef.current) thoughtRef.current.scrollTop = thoughtRef.current.scrollHeight;
                }}
              >
                回到底部 ↓
              </button>
            ) : null}
          </div>
          <pre ref={thoughtRef} className="stream-pre thought" onScroll={onThoughtScroll}>
            {thought.replace(/\n+$/, '')}
            {isThinkingNow ? (
              <span className="stream-tail-thinking">
                <span className="stream-cursor">▍</span>
                <span className="stream-tail-dots"><i /><i /><i /></span>
              </span>
            ) : null}
          </pre>
        </div>
      ) : null}

      <div className="stream-text-wrap">
        {thought ? (
          <div className="stream-sub-label">
            <span>生成正文 / JSON</span>
            {!followText ? (
              <button
                type="button"
                className="stream-follow-btn"
                onClick={() => {
                  setFollowText(true);
                  if (textRef.current) textRef.current.scrollTop = textRef.current.scrollHeight;
                }}
              >
                回到底部 ↓
              </button>
            ) : null}
          </div>
        ) : null}
        <pre ref={textRef} className="stream-pre text" onScroll={onTextScroll}>
          {text ? (
            <>
              {text}
              {streaming ? (
                <span className="stream-tail-thinking">
                  <span className="stream-cursor">▍</span>
                </span>
              ) : null}
            </>
          ) : streaming ? (
            <span className="stream-wait-row">
              <span className="stream-think-wave"><i /><i /><i /></span>
              <span className="faint">
                {thought ? '正在整理推理结论，随后在此实时输出正文…' : '正在连接模型并唤醒推理，请稍候…'}
              </span>
            </span>
          ) : (
            <span className="faint">暂无可显示的模型输出正文</span>
          )}
        </pre>
      </div>
    </div>
  );
}

function Timeline({ log }: { log: GenLogEntry[] }) {
  return (
    <div className="timeline">
      {log.map((e, i) => (
        <div className="tl-item" key={i}>
          <span className={`tl-dot ${e.status}`}>{e.status === 'done' ? '✓' : e.status === 'error' ? '!' : i + 1}</span>
          <div className="tl-body">
            <div className="h">
              <b>{e.label}</b>
              {e.model ? <span className="tag brand">{e.model}</span> : null}
              {e.skills?.map((s) => (
                <span key={s} className="tag" title="本环节使用的 Skill">
                  Skill: {s}
                </span>
              ))}
              {e.ms !== undefined ? <span className="faint small">{(e.ms / 1000).toFixed(1)}s</span> : null}
            </div>
            {e.summary ? <div className={`small ${e.status === 'error' ? 'err' : 'muted'}`} style={{ marginTop: 3 }}>{e.summary}</div> : null}
            {e.detail ? (
              <details>
                <summary>查看阶段结果</summary>
                <pre className="code">{e.detail}</pre>
              </details>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 从阶段一「需求理解」Markdown 提取待确认问题 */
function extractPendingQuestions(detail?: string): string[] {
  if (!detail) return [];
  const idx = detail.search(/待确认问题|需确认/);
  if (idx < 0) return [];
  const slice = detail.slice(idx);
  const qs: string[] = [];
  for (const line of slice.split('\n')) {
    const m = line.match(/^\s*(?:\d+[.、]|[-*])\s+\*{0,2}([^：:*]+)\*{0,2}[：:]\s*(.+)/);
    if (m) qs.push(`${m[1].trim()}：${m[2].replace(/\*+/g, '').trim()}`);
    if (qs.length >= 4) break;
  }
  return qs;
}

// ---------- 大纲编辑（一屏联动：纵向页码导航 + 右侧卡片） ----------
const itemsToText = (items?: SlideContent['items']) => (items ?? []).map((i) => [i.title, i.body ?? '', i.value ?? ''].join('｜').replace(/｜+$/, '')).join('\n');
const textToItems = (t: string) =>
  t
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [title, body, value] = l.split(/[｜|]/).map((x) => x.trim());
      return { title, body: body || undefined, value: value || undefined };
    });
const USES_ITEMS: LayoutId[] = ['agenda', 'cards', 'process', 'kpi'];

function OutlineEditor({
  outline,
  onChange,
  nativeSlides,
  activeIdx,
  onSelectIdx,
  highlightPages,
}: {
  outline: Outline;
  onChange: (o: Outline) => void;
  nativeSlides?: NativeTemplateSlide[];
  activeIdx: number;
  onSelectIdx: (idx: number) => void;
  highlightPages: number[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const lockingScroll = useRef(false);
  const fromScroll = useRef(false);

  useEffect(() => {
    if (fromScroll.current) {
      fromScroll.current = false;
      return;
    }
    const card = cardRefs.current[activeIdx];
    if (!card) return;
    lockingScroll.current = true;
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const t = setTimeout(() => {
      lockingScroll.current = false;
    }, 360);
    return () => clearTimeout(t);
  }, [activeIdx]);

  const setSlide = (i: number, s: SlideContent) => onChange({ ...outline, slides: outline.slides.map((x, k) => (k === i ? s : x)) });
  const move = (i: number, d: number) => {
    const s = [...outline.slides];
    const [x] = s.splice(i, 1);
    const target = Math.max(0, Math.min(s.length, i + d));
    s.splice(target, 0, x);
    onChange({ ...outline, slides: s });
    onSelectIdx(target);
  };

  const jumpTo = (i: number) => {
    onSelectIdx(i);
    const card = cardRefs.current[i];
    if (!card) return;
    lockingScroll.current = true;
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => {
      lockingScroll.current = false;
    }, 380);
  };

  const handleScroll = () => {
    if (lockingScroll.current || !scrollRef.current) return;
    const boxTop = scrollRef.current.getBoundingClientRect().top;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < outline.slides.length; i++) {
      const el = cardRefs.current[i];
      if (!el) continue;
      const dist = Math.abs(el.getBoundingClientRect().top - boxTop - 12);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    if (best !== activeIdx) {
      fromScroll.current = true;
      onSelectIdx(best);
    }
  };

  return (
    <div className="outline-split">
      <aside className="outline-vnav" aria-label="大纲页面导航">
        <div className="outline-vnav-list">
          {outline.slides.map((s, i) => {
            const isAct = i === activeIdx;
            const isUpd = highlightPages.includes(i + 1);
            return (
              <button
                key={i}
                type="button"
                className={`outline-vnav-item ${isAct ? 'active' : ''} ${isUpd ? 'updated' : ''}`}
                onClick={() => jumpTo(i)}
                title={s.title || `第 ${i + 1} 页`}
              >
                <span className="outline-vnav-no">{String(i + 1).padStart(2, '0')}</span>
                <div className="outline-vnav-txt">
                  <span className="outline-vnav-title">{s.title || '未命名页面'}</span>
                  <span className="outline-vnav-meta">{LAYOUT_INFO[s.layout]?.name ?? s.layout}</span>
                </div>
                {isUpd ? <span className="outline-vnav-dot" title="AI 已更新此页" /> : null}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="btn sm outline-vnav-add"
          onClick={() => {
            const next = [...outline.slides, { layout: 'bullets' as LayoutId, title: '新增页面', bullets: ['核心要点'] }];
            onChange({ ...outline, slides: next });
            setTimeout(() => jumpTo(next.length - 1), 40);
          }}
        >
          <Icon name="plus" size={12} />
          添加页面
        </button>
      </aside>

      <div className="outline-scroll" ref={scrollRef} onScroll={handleScroll}>
        {outline.slides.map((s, i) => (
          <div
            key={i}
            ref={(el) => {
              cardRefs.current[i] = el;
            }}
            className={`outline-item ${i === activeIdx ? 'active' : ''} ${highlightPages.includes(i + 1) ? 'ai-updated' : ''}`}
            onMouseDown={() => i !== activeIdx && onSelectIdx(i)}
          >
            <div className="no">{String(i + 1).padStart(2, '0')}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row" style={{ marginBottom: 6 }}>
                <Select
                  size="sm"
                  style={{ flex: 'none', width: 122 }}
                  value={s.layout}
                  onChange={(v) => setSlide(i, { ...s, layout: v as LayoutId })}
                  options={LAYOUT_IDS.map((l) => ({ value: l, label: LAYOUT_INFO[l].name }))}
                />
                {nativeSlides?.length ? (
                  <Select
                    size="sm"
                    style={{ flex: 'none', width: 205 }}
                    value={s.templateSlideIndex === undefined ? '' : String(s.templateSlideIndex)}
                    onChange={(v) => setSlide(i, { ...s, templateSlideIndex: v === '' ? undefined : Number(v) })}
                    title="指定复用原 PPTX 模板的哪一页版式"
                    options={[
                      { value: '', label: '模板页：自动匹配' },
                      ...nativeSlides.map((ns) => ({ value: String(ns.index), label: ns.name, badge: ns.archetype })),
                    ]}
                  />
                ) : null}
                <input className="input" style={{ height: 30, fontSize: 13, fontWeight: 600 }} value={s.title} placeholder="页面标题" onChange={(e) => setSlide(i, { ...s, title: e.target.value })} />
              </div>
              {['cover', 'section', 'quote', 'closing', 'bullets', 'cards', 'process', 'kpi', 'two-column', 'table', 'image-text'].includes(s.layout) ? (
                <input className="input" style={{ marginBottom: 6, height: 30, fontSize: 12.5 }} value={s.subtitle ?? ''} placeholder="副标题 / 导语（可选）" onChange={(e) => setSlide(i, { ...s, subtitle: e.target.value || undefined })} />
              ) : null}
              {USES_ITEMS.includes(s.layout) ? (
                <textarea className="textarea" rows={Math.max(3, s.items?.length ?? 3)} placeholder={s.layout === 'kpi' ? '每行一项：指标名｜说明｜数值（仅填真实数据）' : '每行一项：小标题｜说明'} value={itemsToText(s.items)} onChange={(e) => setSlide(i, { ...s, items: textToItems(e.target.value) })} />
              ) : s.layout === 'two-column' ? (
                <div className="row">
                  {(['left', 'right'] as const).map((k) => (
                    <div key={k}>
                      <input className="input" style={{ marginBottom: 4 }} placeholder={k === 'left' ? '左栏标题' : '右栏标题'} value={s[k]?.heading ?? ''} onChange={(e) => setSlide(i, { ...s, [k]: { heading: e.target.value, bullets: s[k]?.bullets ?? [] } })} />
                      <textarea className="textarea" rows={3} placeholder="每行一个要点" value={(s[k]?.bullets ?? []).join('\n')} onChange={(e) => setSlide(i, { ...s, [k]: { heading: s[k]?.heading ?? '', bullets: e.target.value.split('\n') } })} />
                    </div>
                  ))}
                </div>
              ) : s.layout === 'table' ? (
                <textarea className="textarea" rows={4} placeholder="每行一行，单元格用 | 分隔，第一行为表头" value={(s.table ?? []).map((r) => r.join(' | ')).join('\n')} onChange={(e) => setSlide(i, { ...s, table: e.target.value.split('\n').filter(Boolean).map((r) => r.split(/[|｜]/).map((c) => c.trim())) })} />
              ) : s.layout === 'cover' || s.layout === 'closing' ? (
                <input className="input" placeholder={s.layout === 'cover' ? '汇报人 / 日期' : '联系方式（可选）'} value={s.meta ?? ''} onChange={(e) => setSlide(i, { ...s, meta: e.target.value || undefined })} />
              ) : s.layout === 'section' ? null : (
                <textarea className="textarea" rows={Math.max(3, s.bullets?.length ?? 3)} placeholder="每行一个要点" value={(s.bullets ?? []).join('\n')} onChange={(e) => setSlide(i, { ...s, bullets: e.target.value.split('\n') })} />
              )}
              {s.notes ? <div className="small faint" style={{ marginTop: 4 }}>讲稿：{s.notes}</div> : null}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <button className="btn sm ghost" title="上移" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button className="btn sm ghost" title="下移" disabled={i === outline.slides.length - 1} onClick={() => move(i, 1)}>↓</button>
              <button className="btn sm ghost" title="在下方插入" onClick={() => { onChange({ ...outline, slides: [...outline.slides.slice(0, i + 1), { layout: 'bullets', title: '新页面', bullets: ['要点'] }, ...outline.slides.slice(i + 1)] }); jumpTo(i + 1); }}>＋</button>
              <button className="btn sm ghost danger" title="删除" disabled={outline.slides.length <= 1} onClick={() => onChange({ ...outline, slides: outline.slides.filter((_, k) => k !== i) })}>✕</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- 模板卡片 ----------
function TemplatePick({ id, name, desc, active, recommended, onClick }: { id: string; name: string; desc: string; active: boolean; recommended: boolean; onClick: () => void }) {
  const [deck, setDeck] = useState<Deck | null>(null);
  useEffect(() => {
    api.templatePreview(id).then(setDeck, () => undefined);
  }, [id]);
  return (
    <div className={`tpl-card ${active ? 'active' : ''}`} onClick={onClick}>
      {deck ? <SlideView deck={deck} slide={deck.slides[0]} index={0} width={260} /> : <div style={{ width: 260, height: 146, background: 'var(--panel-muted)' }} />}
      <div className="meta">
        <b>{name}</b> {recommended ? <span className="tag brand">推荐</span> : null}
        <div className="small muted" style={{ marginTop: 2 }}>{desc}</div>
      </div>
    </div>
  );
}

export function NewProject({ projectId: initialId }: { projectId?: string }) {
  const [pid, setPid] = useState<string | undefined>(initialId);
  const [step, setStep] = useState(1);
  const scenarios = useAsync(() => api.scenarios(), []);
  const templates = useAsync(() => api.templates(), []);
  const pipelines = useAsync(() => api.pipelines(), []);
  const appCfg = useAsync(() => api.config(), []);
  const qs = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  const [brief, setBrief] = useState<Brief>(() => {
    let draft: Partial<Brief> = {};
    if (!initialId) {
      try {
        const raw = window.sessionStorage.getItem('pptw:draftBrief');
        if (raw) draft = JSON.parse(raw) as Partial<Brief>;
        else {
          const legacyTopic = window.sessionStorage.getItem('pptw:draftTopic');
          if (legacyTopic) draft = { topic: legacyTopic };
        }
      } catch {
        /* ignore */
      }
    }
    return {
      topic: draft.topic ?? '',
      scenario: draft.scenario ?? qs.get('scenario') ?? 'project-report',
      pageCount: draft.pageCount ?? 10,
      templateId: draft.templateId ?? qs.get('template') ?? null,
      designMode: draft.designMode ?? 'ai-freeform',
      pipelineId: draft.pipelineId ?? 'standard',
    };
  });
  useEffect(() => {
    const tId = qs.get('template');
    if (!initialId && tId && templates.data) {
      const matched = templates.data.find((t) => t.id === tId);
      if (matched) {
        setBrief((b) => ({
          ...b,
          templateId: matched.id,
          pipelineId: matched.pipelines?.[0] ?? b.pipelineId,
          scenario: matched.scenarios?.[0] ?? b.scenario,
        }));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialId, templates.data]);
  useEffect(() => {
    if (initialId) return;
    try {
      window.sessionStorage.removeItem('pptw:draftBrief');
      window.sessionStorage.removeItem('pptw:draftTopic');
    } catch {
      /* ignore */
    }
  }, [initialId]);
  const [useTemplate, setUseTemplate] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [prepBusy, setPrepBusy] = useState(false);
  const [outline, setOutline] = useState<Outline | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [done, setDone] = useState<{ slides: number; issues: number } | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const [styleDropOver, setStyleDropOver] = useState(false);
  const [styleUploading, setStyleUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const styleFileRef = useRef<HTMLInputElement>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  // Step 3 一屏联动与 AI 大纲助手状态
  const [leftTab, setLeftTab] = useState<'progress' | 'chat'>('progress');
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [highlightPages, setHighlightPages] = useState<number[]>([]);
  const [chatMsgs, setChatMsgs] = useState<{ role: 'user' | 'assistant'; text: string; refused?: boolean; updatedPages?: number[] }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [dismissedQs, setDismissedQs] = useState<number[]>([]);
  const [pendingOpen, setPendingOpen] = useState(true);
  const [focusCurrentSlide, setFocusCurrentSlide] = useState(false);
  const [dbLog, setDbLog] = useState<GenLogEntry[]>([]);
  const [showRawStream, setShowRawStream] = useState(false);
  const [canvasFlowMeta, setCanvasFlowMeta] = useState<{
    projectId: string;
    prompt: string;
    extraImageUrls?: string[];
    extraFileNames?: string[];
  } | null>(() => {
    if (!initialId) return null;
    try {
      const raw = window.sessionStorage.getItem('pptw:canvasOutlineFlow');
      if (raw) {
        const parsed = JSON.parse(raw) as { projectId: string; prompt: string; extraImageUrls?: string[]; extraFileNames?: string[] };
        if (parsed.projectId === initialId) return parsed;
      }
    } catch {
      /* ignore */
    }
    return null;
  });
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);

  const activeJob = useGenTasks((s) => (pid ? s.jobs[pid] : undefined));
  const jobRunning = activeJob?.status === 'running';
  const busy = prepBusy || jobRunning;
  const aborted = activeJob?.status === 'cancelled';
  const error = localError ?? (activeJob?.status === 'error' ? activeJob.error ?? '生成失败' : null);
  const log = activeJob?.phase === 'outline' && activeJob.log.length ? activeJob.log : dbLog;
  const deckLog = activeJob?.phase === 'deck' ? activeJob.log : dbLog;
  const liveStream = activeJob?.liveStream ?? null;

  const sc = scenarios.data?.find((s) => s.id === brief.scenario);

  useEffect(() => {
    if (!jobRunning || !activeJob) {
      setElapsedSec(0);
      return;
    }
    const t0 = activeJob.startedAt || Date.now();
    setElapsedSec(Math.max(0, (Date.now() - t0) / 1000));
    const timer = setInterval(() => setElapsedSec(Math.max(0, (Date.now() - t0) / 1000)), 200);
    return () => clearInterval(timer);
  }, [jobRunning, activeJob?.startedAt]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMsgs, leftTab]);

  // 同步后台任务完成后的结果（即便途中切出过页面，返回后仍可无缝接续）
  const handledJobKeyRef = useRef<string>('');
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.status === 'done' && activeJob.phase === 'outline' && activeJob.outlineResult) {
      const sig = `outline:${activeJob.startedAt}`;
      if (handledJobKeyRef.current !== sig) {
        handledJobKeyRef.current = sig;
        const o = activeJob.outlineResult.outline;
        setOutline(o);
        if (activeJob.outlineResult.brief?.topic) setBrief((b) => ({ ...b, topic: activeJob.outlineResult!.brief!.topic }));
        else if (!brief.topic.trim()) setBrief((b) => ({ ...b, topic: o.title }));
        setActiveSlideIdx(0);
        setLeftTab('chat');
      }
    } else if (activeJob.status === 'done' && activeJob.phase === 'deck' && activeJob.deckResult) {
      const sig = `deck:${activeJob.startedAt}`;
      if (handledJobKeyRef.current !== sig) {
        handledJobKeyRef.current = sig;
        const d = activeJob.deckResult;
        setDone({ slides: d.deck.slides.length, issues: d.issues?.length ?? 0 });
        setStep(4);
      }
    }
  }, [activeJob, brief.topic]);

  // 继续未完成的项目，并恢复进行中/刚结束的后台进度
  useEffect(() => {
    if (!initialId) return;
    let alive = true;
    Promise.all([
      api.project(initialId),
      useGenTasks.getState().reconnectProject({ projectId: initialId }),
    ]).then(([p, bgJob]) => {
      if (!alive) return;
      if (bgJob?.status === 'running') {
        if (p.brief) {
          setBrief(p.brief);
          setUseTemplate(!!p.brief.templateId);
        }
        setAssets(p.assets);
        setDbLog(p.genLog);
        if (p.outline) setOutline(p.outline);
        setStep(bgJob.phase === 'deck' ? 4 : 3);
        setLeftTab('progress');
        return;
      }
      if (p.deck && bgJob?.phase !== 'deck') return navigate(`/p/${p.id}`);
      if (p.brief) {
        setBrief(p.brief);
        setUseTemplate(!!p.brief.templateId);
      }
      setAssets(p.assets);
      setDbLog(p.genLog);
      if (p.outline) {
        setOutline(p.outline);
        setStep(bgJob?.phase === 'deck' ? 4 : 3);
        if (!bgJob?.phase) setLeftTab('chat');
      } else if (
        bgJob?.phase === 'outline' ||
        p.genLog.some((l) => ['understand', 'analyze_refs', 'outline'].includes(l.stage))
      ) {
        setStep(3);
        setLeftTab('progress');
      } else if (canvasFlowMeta && canvasFlowMeta.projectId === p.id) {
        // 直出画布大纲模式：自动跳过繁琐配置步，直接启动大纲生成
        setStep(3);
        setLeftTab('progress');
        void useGenTasks.getState().startGeneration({
          projectId: p.id,
          title: p.brief?.topic?.trim() || p.title || 'AI 演示文稿',
          phase: 'outline',
        });
      }
    }, toastError);
    return () => {
      alive = false;
    };
  }, [initialId]);

  useEffect(() => {
    if (sc && !initialId && brief.pageCount === 10) setBrief((b) => ({ ...b, pageCount: sc.defaultPages }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sc?.id]);

  const set = (k: keyof Brief, v: unknown) => setBrief((b) => ({ ...b, [k]: v }));

  const saveBrief = async (): Promise<string> => {
    const b: Brief = { ...brief, templateId: useTemplate ? brief.templateId : null, styleDescription: useTemplate ? undefined : brief.styleDescription };
    if (!pid) {
      const p = await api.createProject(b);
      setPid(p.id);
      window.history.replaceState(null, '', `#/new/${p.id}`);
      return p.id;
    }
    await api.updateProject(pid, { brief: b });
    return pid;
  };

  const prepareStep1 = async (goDirectOutline: boolean) => {
    if (!brief.topic.trim() && !brief.requirements?.trim() && !files.length && !assets.length) {
      return setLocalError('请输入 PPT 主题、内容要求或上传参考资料（主题留空时 AI 将自动提炼大标题）');
    }
    setLocalError(null);
    setPrepBusy(true);
    try {
      const id = await saveBrief();
      let latestAssets = assets;
      if (files.length) {
        const r = await api.uploadFiles(id, files);
        const errs = r.filter((x) => 'error' in x) as { filename: string; error: string }[];
        if (errs.length) toastError(new Error(errs.map((e) => `${e.filename}：${e.error}`).join('；')));
        setFiles([]);
        latestAssets = (await api.project(id)).assets;
        setAssets(latestAssets);
      } else {
        latestAssets = (await api.project(id)).assets;
        setAssets(latestAssets);
      }
      if (goDirectOutline && useTemplate && brief.templateId) {
        setStep(3);
        setLeftTab('progress');
        setOutline(null);
        setShowRawStream(false);
        setHighlightPages([]);
        void useGenTasks.getState().startGeneration({
          projectId: id,
          title: brief.topic.trim() || brief.requirements?.trim().slice(0, 20) || '新建 PPT',
          phase: 'outline',
        });
        return;
      }
      if (useTemplate && !brief.templateId && sc?.recommendedTemplates[0]) set('templateId', sc.recommendedTemplates[0]);
      setStep(2);
    } catch (e) {
      toastError(e);
    } finally {
      setPrepBusy(false);
    }
  };

  const next1 = () => void prepareStep1(false);

  const uploadImagesInStep2 = async (imgFiles: File[], role: 'style' | 'ref' = 'style') => {
    const imgs = imgFiles.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    if (!imgs.length || styleUploading) return;
    setStyleUploading(true);
    try {
      const id = await saveBrief();
      const r = await api.uploadFiles(id, imgs, role);
      const errs = r.filter((x) => 'error' in x) as { filename: string; error: string }[];
      if (errs.length) toastError(new Error(errs.map((e) => `${e.filename}：${e.error}`).join('；')));
      setAssets((await api.project(id)).assets);
      toast(`已上传 ${imgs.length - errs.length} 张参考图片`);
    } catch (e) {
      toastError(e);
    } finally {
      setStyleUploading(false);
    }
  };

  const toggleAssetRole = async (assetId: string, nextRole: 'ref' | 'style') => {
    if (!pid) return;
    try {
      await api.setAssetRole(pid, assetId, nextRole);
      setAssets((cur) => cur.map((a) => (a.id === assetId ? { ...a, role: nextRole } : a)));
    } catch (e) {
      toastError(e);
    }
  };

  const genOutline = async () => {
    const hasUploadedImages = assets.some((a) => a.kind === 'image');
    if (useTemplate && !brief.templateId) return setLocalError('请选择模板，或改为上传参考图 / 描述风格');
    if (!useTemplate && !brief.styleDescription?.trim() && !hasUploadedImages) {
      return setLocalError('请上传至少 1 张参考图片，或填写期望的设计风格描述');
    }
    setLocalError(null);
    setPrepBusy(true);
    try {
      const id = await saveBrief();
      setStep(3);
      setLeftTab('progress');
      setOutline(null);
      setShowRawStream(false);
      setHighlightPages([]);
      void useGenTasks.getState().startGeneration({
        projectId: id,
        title: brief.topic.trim() || brief.requirements?.trim().slice(0, 20) || '新建 PPT',
        phase: 'outline',
      });
    } catch (e) {
      setLocalError((e as Error).message);
      toastError(e);
    } finally {
      setPrepBusy(false);
    }
  };

  const abortGeneration = async () => {
    if (pid) await useGenTasks.getState().abortProject(pid);
  };

  const sendOutlineChat = async (textOverride?: string) => {
    const raw = (textOverride ?? chatInput).trim();
    if (!pid || !raw || chatBusy) return;
    const focusedTitle = outline?.slides[activeSlideIdx]?.title;
    const msg =
      focusCurrentSlide && !textOverride && outline && !/第\s*\d+\s*页/.test(raw)
        ? `（针对第 ${activeSlideIdx + 1} 页「${focusedTitle || '当前页'}」）${raw}`
        : raw;
    if (busy) await abortGeneration();
    setChatBusy(true);
    setChatMsgs((m) => [...m, { role: 'user', text: msg }]);
    if (!textOverride) setChatInput('');
    try {
      const history = chatMsgs.slice(-8).map((m) => ({ role: m.role, content: m.text }));
      const r = await api.outlineChat(pid, { message: msg, outline, history });
      setChatMsgs((m) => [...m, { role: 'assistant', text: r.reply, refused: r.refused, updatedPages: r.updatedPages }]);
      if (!r.refused && r.outline) {
        setLocalError(null);
        setOutline(r.outline);
        if (!brief.topic.trim() && r.outline.title) setBrief((b) => ({ ...b, topic: r.outline!.title }));
        setHighlightPages(r.updatedPages ?? []);
        if (r.updatedPages?.length) setActiveSlideIdx(Math.max(0, r.updatedPages[0] - 1));
      }
    } catch (e) {
      setChatMsgs((m) => [...m, { role: 'assistant', text: `调整失败：${(e as Error).message}`, refused: true }]);
      toastError(e);
    } finally {
      setChatBusy(false);
    }
  };

  const genDeck = async () => {
    if (!pid || !outline) return;
    setLocalError(null);
    setDone(null);
    setPrepBusy(true);
    try {
      await api.updateProject(pid, { outline });
      setStep(4);
      void useGenTasks.getState().startGeneration({
        projectId: pid,
        title: outline.title || brief.topic.trim() || '新建 PPT',
        phase: 'deck',
      });
    } catch (e) {
      setLocalError((e as Error).message);
      toastError(e);
    } finally {
      setPrepBusy(false);
    }
  };

  const pendingQuestions = useMemo(
    () => extractPendingQuestions(log.find((l) => l.stage === 'understand')?.detail),
    [log],
  );
  const activePending = useMemo(
    () => pendingQuestions.map((q, idx) => ({ idx, text: q })).filter((x) => !dismissedQs.includes(x.idx)),
    [pendingQuestions, dismissedQs],
  );
  const currentOutlineSlide = outline?.slides[Math.min(activeSlideIdx, (outline?.slides.length ?? 1) - 1)];
  const outlineQuickActions = useMemo(
    () => [
      {
        icon: 'type' as const,
        title: '结论式标题',
        desc: '将各页标题润色为结论先行',
        prompt: '把所有页面标题润色为结论先行的专业汇报句式，保持字数精炼',
      },
      {
        icon: 'sparkles' as const,
        title: outline ? `深化第 ${activeSlideIdx + 1} 页` : '丰富论证细节',
        desc: currentOutlineSlide?.title ? `扩展「${currentOutlineSlide.title.slice(0, 10)}…」` : '充实要点与业务价值',
        prompt: outline
          ? `请重点深化第 ${activeSlideIdx + 1} 页「${currentOutlineSlide?.title || ''}」的要点结构与具体阐述`
          : '请丰富每页的核心要点与逻辑衔接',
      },
      {
        icon: 'layers' as const,
        title: '对比与图谱版式',
        desc: '增加双栏对比与流程/卡片页',
        prompt: '减少纯列表页，适当调整为双栏对比、流程步骤和架构卡片版式，提升视觉丰富度',
      },
      {
        icon: 'sliders' as const,
        title: '精简至 8 页',
        desc: '合并冗余页，聚焦核心主线',
        prompt: '保持核心汇报主线不变，将整份大纲结构精简至 8 页左右',
      },
    ],
    [outline, activeSlideIdx, currentOutlineSlide?.title],
  );
  const runningOutlineStage = [...log].reverse().find((l) => l.status === 'running');
  const runningDeckStage = [...deckLog].reverse().find((l) => l.status === 'running');
  const pipeline = pipelines.data?.find((p) => p.id === brief.pipelineId);
  const deckDoneCount = deckLog.filter((l) => l.status === 'done').length;
  const deckTotalStages = Math.max(4, pipeline?.steps.filter((s) => !['understand', 'analyze_refs', 'outline'].includes(s.stage)).length ?? 6);
  const deckProgressPct = done ? 100 : busy ? Math.min(94, 12 + Math.round((deckDoneCount / deckTotalStages) * 82)) : Math.round((deckDoneCount / deckTotalStages) * 100);
  const STEPS = ['填写需求', '模板与流程', '确认大纲', '生成 PPT'];

  return (
    <div className="container" style={{ maxWidth: step === 3 ? 1320 : 1080 }}>
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="navNew" size={18} />
        </span>
        <div className="page-title-group">
          <h1>新建 AI 生成 PPT</h1>
          <span className="desc">填写核心汇报诉求与参考资料，自动匹配企业母版并生成可编辑大纲与演示文稿</span>
        </div>
      </div>
      <div className="steps">
        {STEPS.map((s, i) => {
          const idx = i + 1;
          const canClick =
            idx !== step &&
            ((idx === 1 && !busy) ||
              (idx === 2 && !busy) ||
              (idx === 3 && (!!outline || activeJob?.phase === 'outline' || dbLog.some((l) => l.stage === 'outline'))));
          return (
            <div
              key={s}
              className={`st ${step === idx ? 'on' : step > idx ? 'done' : ''}`}
              style={canClick ? { cursor: 'pointer' } : undefined}
              title={canClick ? `点击切换到「${s}」` : undefined}
              onClick={() => canClick && setStep(idx)}
            >
              <b>{step > idx ? '✓' : idx}</b>
              {s}
            </div>
          );
        })}
      </div>
      {error ? <div className="notice" style={{ marginBottom: 12 }}>{error}</div> : null}

      {step === 1 ? (
        <div className="card card-body">
          {brief.templateId ? (
            <div className="row" style={{ alignItems: 'center', marginBottom: 14, padding: '8px 12px', borderRadius: 10, background: 'var(--accent-soft)', border: '1px solid var(--accent-glow)', flexWrap: 'wrap' }}>
              <span style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text)' }}>
                <Icon name="layout" size={14} />
                已选定模板：<b>{templates.data?.find((t) => t.id === brief.templateId)?.name ?? brief.templateId}</b>
              </span>
              <span className="spacer" />
              <button type="button" className="btn ghost sm" style={{ flex: 'none' }} onClick={() => set('templateId', null)}>
                <Icon name="x" size={12} />
                取消绑定
              </button>
            </div>
          ) : null}
          <div className="field">
            <label><Icon name="compass" size={13} />使用场景</label>
            <div className="chips">
              {scenarios.data?.map((s) => (
                <button key={s.id} className={`chip ${brief.scenario === s.id ? 'active' : ''}`} onClick={() => set('scenario', s.id)} title={s.description}>
                  {s.name}
                </button>
              ))}
            </div>
            {sc ? <div className="small faint">推荐结构：{sc.structure.join(' → ')}</div> : null}
          </div>
          <div className="field">
            <label>
              <Icon name="type" size={13} />
              PPT 主题（即首页大标题，留空由 AI 自动提炼）
            </label>
            <input className="input" value={brief.topic} placeholder="留空则由 AI 根据内容要求与参考资料自动确立首页大标题" onChange={(e) => set('topic', e.target.value)} />
          </div>
          <div className="row">
            <div className="field">
              <label><Icon name="target" size={13} />用途 / 目标</label>
              <input className="input" value={brief.purpose ?? ''} placeholder="如：争取二期立项支持" onChange={(e) => set('purpose', e.target.value)} />
            </div>
            <div className="field">
              <label><Icon name="users" size={13} />目标受众</label>
              <input className="input" value={brief.audience ?? ''} placeholder="如：公司分管领导、业务部门负责人" onChange={(e) => set('audience', e.target.value)} />
            </div>
          </div>
          <div className="row">
            <div className="field">
              <label><Icon name="user" size={13} />汇报人 / 单位</label>
              <input className="input" value={brief.presenter ?? ''} placeholder="如：数字化研究院 · 2026" onChange={(e) => set('presenter', e.target.value)} />
            </div>
            <div className="field">
              <label><Icon name="hash" size={13} />期望页数</label>
              <input className="input" type="number" min={3} max={40} value={brief.pageCount ?? 10} onChange={(e) => set('pageCount', Number(e.target.value))} />
            </div>
          </div>
          <div className="field">
            <label><Icon name="fileText" size={13} />内容要求</label>
            <textarea className="textarea" rows={5} value={brief.requirements ?? ''} placeholder="要讲什么、不讲什么、必须包含的数据或结论、领导的口头意见等" onChange={(e) => set('requirements', e.target.value)} />
          </div>
          <div className="field">
            <label><Icon name="paperclip" size={13} />参考资料（Word / PDF / PPT / Markdown / TXT / 图片，单个不超过 30MB）</label>
            <div
              className={`upload-drop ${dropOver ? 'over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDropOver(true);
              }}
              onDragLeave={() => setDropOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDropOver(false);
                if (e.dataTransfer.files?.length) setFiles((f) => [...f, ...Array.from(e.dataTransfer.files)]);
              }}
            >
              <div className="upload-drop-row">
                <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
                  <Icon name="upload" size={13} />
                  选择或拖入文件
                </button>
                <input ref={fileRef} type="file" hidden multiple accept=".docx,.pdf,.pptx,.md,.markdown,.txt,.csv,image/*" onChange={(e) => setFiles((f) => [...f, ...Array.from(e.target.files ?? [])])} />
                <span className="small faint">文档与图片会一并传给大模型分析；图片也可在下一步设为「视觉风格参考图」。</span>
              </div>
              {(files.length > 0 || assets.length > 0) ? (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {files.map((f, i) => (
                    <span key={i} className="tag">
                      <Icon name="fileText" size={11} />
                      {f.name}{' '}
                      <a onClick={() => setFiles((x) => x.filter((_, k) => k !== i))} style={{ cursor: 'pointer', marginLeft: 4 }}>✕</a>
                    </span>
                  ))}
                  {assets.map((a) => (
                    <span key={a.id} className="tag ok" title={a.kind === 'image' ? a.filename : `已解析 ${a.chars} 字`}>
                      {a.kind === 'image' ? (
                        <img src={a.url} alt={a.filename} style={{ width: 14, height: 14, borderRadius: 3, objectFit: 'cover' }} />
                      ) : (
                        <Icon name="check" size={11} />
                      )}
                      {a.filename}（{a.kind === 'image' ? (a.role === 'style' ? '风格参考图' : '图片素材') : `${a.chars} 字`}）
                      <a style={{ cursor: 'pointer', marginLeft: 4 }} onClick={async () => { await api.deleteAsset(pid!, a.id); setAssets((x) => x.filter((y) => y.id !== a.id)); }}>✕</a>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => navigate('/')}>
              <Icon name="x" size={13} />
              取消
            </button>
            {useTemplate && brief.templateId ? (
              <>
                <button className="btn" disabled={busy} onClick={next1}>
                  <Icon name="sliders" size={13} />
                  调整模板与流程
                </button>
                <button className="btn primary" disabled={busy} onClick={() => void prepareStep1(true)}>
                  <Icon name="sparkles" size={14} />
                  {busy ? '处理中…' : '直接生成大纲'}
                  <Icon name="arrowRight" size={14} />
                </button>
              </>
            ) : (
              <button className="btn primary" disabled={busy} onClick={next1}>
                {busy ? '处理中…' : '下一步：选择模板'}
                <Icon name="arrowRight" size={14} />
              </button>
            )}
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="card card-body">
          <div className="field" style={{ marginBottom: 16 }}>
            <label><Icon name="sparkles" size={13} />AI 视觉创作模式</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10 }}>
              <button
                type="button"
                className={`card ${(brief.designMode ?? 'ai-freeform') === 'ai-freeform' ? 'active' : ''}`}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  cursor: 'pointer',
                  borderColor: (brief.designMode ?? 'ai-freeform') === 'ai-freeform' ? 'var(--accent)' : 'var(--line)',
                  background: (brief.designMode ?? 'ai-freeform') === 'ai-freeform' ? 'var(--accent-soft)' : 'var(--bg-elev)',
                }}
                onClick={() => set('designMode', 'ai-freeform')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <b className="small">AI 自由设计 + 自动生图</b>
                  <span className="tag brand">推荐</span>
                  {appCfg.data?.imageModel ? <span className="tag ok">已就绪配图</span> : null}
                </div>
                <div className="small muted" style={{ lineHeight: 1.5 }}>
                  把所选模板素材与用户参考图+文档一并传给多模态大模型，由 AI 自由构图与自动配图，全画布可编辑。
                </div>
              </button>
              <button
                type="button"
                className={`card ${brief.designMode === 'template-fill' ? 'active' : ''}`}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  cursor: 'pointer',
                  borderColor: brief.designMode === 'template-fill' ? 'var(--accent)' : 'var(--line)',
                  background: brief.designMode === 'template-fill' ? 'var(--accent-soft)' : 'var(--bg-elev)',
                }}
                onClick={() => set('designMode', 'template-fill')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <b className="small">原模板逐槽严格复用</b>
                </div>
                <div className="small muted" style={{ lineHeight: 1.5 }}>
                  1:1 保留企业 .pptx 底包原有页面图形与装饰，仅向原模板槽位填入对应文案与数据。
                </div>
              </button>
            </div>
          </div>

          <div className="seg" style={{ marginBottom: 16 }}>
            <button className={useTemplate ? 'on' : ''} onClick={() => setUseTemplate(true)}>使用企业模板</button>
            <button className={!useTemplate ? 'on' : ''} onClick={() => setUseTemplate(false)}>不用模板，上传参考图 / 自定义风格</button>
          </div>
          {useTemplate ? (
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, 264px)' }}>
              {templates.data?.map((t) => (
                <TemplatePick key={t.id} id={t.id} name={t.name} desc={t.description} active={brief.templateId === t.id} recommended={!!sc?.recommendedTemplates.includes(t.id)} onClick={() => set('templateId', t.id)} />
              ))}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>
                  <Icon name="image" size={13} />
                  风格参考图（上传 PPT 截图、风格样张或灵感图，将与参考文档一起传给模型生成同风格 PPT）
                </label>
                <div
                  className={`upload-drop ${styleDropOver ? 'over' : ''}`}
                  tabIndex={0}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setStyleDropOver(true);
                  }}
                  onDragLeave={() => setStyleDropOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setStyleDropOver(false);
                    if (e.dataTransfer.files?.length) void uploadImagesInStep2(Array.from(e.dataTransfer.files), 'style');
                  }}
                  onPaste={(e) => {
                    const imgs = Array.from(e.clipboardData?.items ?? [])
                      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
                      .map((it) => it.getAsFile())
                      .filter((f): f is File => !!f);
                    if (imgs.length) {
                      e.preventDefault();
                      void uploadImagesInStep2(imgs, 'style');
                    }
                  }}
                >
                  <div className="upload-drop-row">
                    <button type="button" className="btn sm primary" disabled={styleUploading} onClick={() => styleFileRef.current?.click()}>
                      <Icon name="upload" size={13} />
                      {styleUploading ? '上传中…' : '上传参考图片'}
                    </button>
                    <input
                      ref={styleFileRef}
                      type="file"
                      hidden
                      multiple
                      accept="image/*"
                      onChange={(e) => {
                        if (e.target.files?.length) void uploadImagesInStep2(Array.from(e.target.files), 'style');
                        e.target.value = '';
                      }}
                    />
                    <span className="small faint">
                      支持多图上传 / 拖拽 / 点击此处 Ctrl+V 粘贴截图；已关联 {assets.filter((a) => a.kind === 'image').length} 张图片、{assets.filter((a) => a.kind !== 'image').length} 份文档
                    </span>
                  </div>
                  {assets.some((a) => a.kind === 'image') ? (
                    <div className="style-ref-grid">
                      {assets
                        .filter((a) => a.kind === 'image')
                        .map((a) => {
                          const isStyle = a.role === 'style';
                          return (
                            <div key={a.id} className={`style-ref-card ${isStyle ? 'is-style' : ''}`}>
                              <div className="style-ref-thumb">
                                <img src={a.url} alt={a.filename} />
                                <span className={`style-ref-badge ${isStyle ? 'style' : 'ref'}`}>
                                  {isStyle ? '风格参考' : '内容/参考'}
                                </span>
                                <button
                                  type="button"
                                  className="style-ref-del"
                                  title="移除图片"
                                  onClick={async () => {
                                    await api.deleteAsset(pid!, a.id);
                                    setAssets((cur) => cur.filter((x) => x.id !== a.id));
                                  }}
                                >
                                  ✕
                                </button>
                              </div>
                              <div className="style-ref-foot">
                                <span className="style-ref-name" title={a.filename}>{a.filename}</span>
                                <button
                                  type="button"
                                  className="btn ghost sm"
                                  style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                                  onClick={() => void toggleAssetRole(a.id, isStyle ? 'ref' : 'style')}
                                  title={isStyle ? '切换为页面内容配图' : '标记为纯视觉风格参考图'}
                                >
                                  {isStyle ? '设为内容图' : '设为风格参考'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>补充风格文字说明（已上传参考图时可留空）</label>
                <textarea
                  className="textarea"
                  rows={3}
                  value={brief.styleDescription ?? ''}
                  placeholder="可补充如：延续参考图里的深蓝玻璃磨砂卡片质感，标题精炼、适合向领导汇报"
                  onChange={(e) => set('styleDescription', e.target.value)}
                />
              </div>
            </div>
          )}
          <div className="field" style={{ marginTop: 18 }}>
            <label><Icon name="workflow" size={13} />生成流程</label>
            <Select
              style={{ maxWidth: 360 }}
              value={brief.pipelineId ?? 'standard'}
              onChange={(v) => set('pipelineId', v)}
              options={(pipelines.data ?? []).map((p) => ({ value: p.id, label: p.name, hint: p.description }))}
            />
            {pipeline ? (
              <div className="chips" style={{ marginTop: 4 }}>
                {pipeline.steps.map((s, i) => (
                  <span key={i} className="tag" title={s.skills?.length ? `Skill：${s.skills.join('、')}` : ''}>
                    {i + 1}. {({ understand: '需求理解', analyze_refs: '资料分析', outline: '大纲', style: '风格匹配', plan: '页面规划', generate: '生成', render_check: '渲染检查', fix: '质量修正', review: '设计评审' } as Record<string, string>)[s.stage]}
                    {s.skills?.length ? ` · ${s.skills.length} Skill` : ''}
                  </span>
                ))}
              </div>
            ) : null}
            {pipeline ? <div className="small faint">{pipeline.description}</div> : null}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <button className="btn" onClick={() => setStep(1)}>上一步</button>
            <button className="btn primary" disabled={busy} onClick={genOutline}>生成大纲</button>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="gen-step3-grid">
          <div className="card gen-left-card">
            <div className="gen-left-tabs">
              <button type="button" className={leftTab === 'chat' ? 'active' : ''} onClick={() => setLeftTab('chat')}>
                <Icon name="sparkles" size={14} />
                AI 大纲助手
                {activePending.length > 0 && outline ? (
                  <span className="gen-tab-badge" title="有待补充建议">{activePending.length}</span>
                ) : null}
              </button>
              <button type="button" className={leftTab === 'progress' ? 'active' : ''} onClick={() => setLeftTab('progress')}>
                <Icon name="workflow" size={14} />
                执行步骤
              </button>
            </div>

            {leftTab === 'progress' ? (
              <div className="gen-left-scroll">
                {log.length ? <Timeline log={log} /> : <div className="muted small">{busy ? '启动中…' : '尚未生成'}</div>}
                {activePending.length > 0 ? (
                  <div className="gen-pending-hint">
                    <div className="small" style={{ fontWeight: 600 }}>阶段一梳理了 {activePending.length} 项待确认建议</div>
                    <button type="button" className="btn sm primary" onClick={() => setLeftTab('chat')}>
                      <Icon name="sparkles" size={12} />
                      前往 AI 大纲助手处理
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="ochat-pane">
                <div className="ochat-scroll">
                  {activePending.length > 0 ? (
                    <div className="ochat-clarify-wrap">
                      <button
                        type="button"
                        className="ochat-clarify-toggle"
                        onClick={() => setPendingOpen((v) => !v)}
                      >
                        <span className="ochat-clarify-title">
                          <span className="ochat-clarify-dot" />
                          <span>待补充信息（{activePending.length}）</span>
                        </span>
                        <span className="small faint">{pendingOpen ? '收起 ▴' : '展开 ▾'}</span>
                      </button>
                      {pendingOpen ? (
                        <div className="ochat-clarify-list">
                          {activePending.map(({ idx, text }) => {
                            const splitIdx = text.indexOf('：');
                            const qTitle = splitIdx > 0 ? text.slice(0, splitIdx) : `确认项 ${idx + 1}`;
                            const qBody = splitIdx > 0 ? text.slice(splitIdx + 1) : text;
                            return (
                              <div key={idx} className="ochat-clarify-card">
                                <div className="ochat-clarify-head">
                                  <span className="ochat-clarify-tag">{qTitle}</span>
                                  <button
                                    type="button"
                                    className="ochat-clarify-dismiss"
                                    title="忽略该建议"
                                    onClick={() => setDismissedQs((d) => [...d, idx])}
                                  >
                                    <Icon name="x" size={11} />
                                  </button>
                                </div>
                                <div className="ochat-clarify-body">{qBody}</div>
                                <div className="ochat-clarify-acts">
                                  <button
                                    type="button"
                                    className="btn sm"
                                    disabled={chatBusy}
                                    onClick={() => {
                                      setDismissedQs((d) => [...d, idx]);
                                      void sendOutlineChat(`关于「${qTitle}」，请按现有资料合理定位即可，无需额外补充真实数据`);
                                    }}
                                  >
                                    按现状继续
                                  </button>
                                  <button
                                    type="button"
                                    className="btn sm primary"
                                    onClick={() => {
                                      setChatInput(`补充「${qTitle}」：`);
                                      requestAnimationFrame(() => chatInputRef.current?.focus());
                                    }}
                                  >
                                    补充说明
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {chatMsgs.length === 0 ? (
                    <div className="ochat-hero">
                      <div className="ochat-hero-head">
                        <span className="ochat-hero-ico"><Icon name="sparkles" size={16} /></span>
                        <div>
                          <b>AI 大纲精修助手</b>
                          <div className="small muted">一句话增删页面、切换版式或精简扩写</div>
                        </div>
                      </div>
                      <div className="ochat-action-grid">
                        {outlineQuickActions.map((act) => (
                          <button
                            key={act.title}
                            type="button"
                            className="ochat-action-card"
                            disabled={chatBusy}
                            onClick={() => void sendOutlineChat(act.prompt)}
                          >
                            <span className="ochat-action-ico"><Icon name={act.icon} size={14} /></span>
                            <div className="ochat-action-txt">
                              <b>{act.title}</b>
                              <span>{act.desc}</span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="ochat-msgs">
                      {chatMsgs.map((m, idx) => (
                        <div key={idx} className={`msg-row ${m.role === 'user' ? 'user' : 'ai'}`}>
                          {m.role !== 'user' ? <span className="ai-avatar">✦</span> : null}
                          <div className={`ochat-bubble ${m.role} ${m.refused ? 'refused' : ''}`}>
                            <div>{m.text}</div>
                            {m.updatedPages?.length ? (
                              <div className="ochat-pages">
                                {m.updatedPages.map((pg) => (
                                  <button
                                    key={pg}
                                    type="button"
                                    className="ochat-page-pill"
                                    onClick={() => setActiveSlideIdx(Math.max(0, pg - 1))}
                                  >
                                    已更新第 {pg} 页 →
                                  </button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ))}
                      {chatBusy ? (
                        <div className="msg-row ai">
                          <span className="ai-avatar">✦</span>
                          <div className="ochat-bubble assistant ai-thinking">
                            <span className="ai-dots"><i /><i /><i /></span>
                            <span>正在精修大纲结构…</span>
                          </div>
                        </div>
                      ) : null}
                      <div ref={chatEndRef} />
                    </div>
                  )}
                </div>

                <div className="ochat-foot">
                  {chatMsgs.length > 0 ? (
                    <div className="ochat-quick-row">
                      {outlineQuickActions.slice(0, 3).map((act) => (
                        <button key={act.title} type="button" disabled={chatBusy} onClick={() => void sendOutlineChat(act.prompt)}>
                          ✦ {act.title}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <div className="ochat-composer">
                    {outline ? (
                      <div className="ochat-scope-bar">
                        <button
                          type="button"
                          className={`ochat-scope-pill ${!focusCurrentSlide ? 'active' : ''}`}
                          onClick={() => setFocusCurrentSlide(false)}
                        >
                          全局大纲 ({outline.slides.length} 页)
                        </button>
                        <button
                          type="button"
                          className={`ochat-scope-pill ${focusCurrentSlide ? 'active' : ''}`}
                          onClick={() => setFocusCurrentSlide(true)}
                          title={currentOutlineSlide?.title || ''}
                        >
                          聚焦第 {activeSlideIdx + 1} 页
                        </button>
                      </div>
                    ) : null}

                    <textarea
                      ref={chatInputRef}
                      rows={2}
                      placeholder={
                        outline
                          ? focusCurrentSlide
                            ? `输入对第 ${activeSlideIdx + 1} 页的修改要求…`
                            : '告诉 AI 如何调整大纲，如“第 3 页拆成对比页”“删减到 8 页”…'
                          : busy
                            ? '可在此补充背景要求（发送将按新要求重算大纲）…'
                            : '补充汇报受众、核心要点或调整指令…'
                      }
                      disabled={chatBusy}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void sendOutlineChat();
                        }
                      }}
                    />

                    <div className="ochat-composer-foot">
                      <span className="ochat-hint-txt">
                        <Icon name="shieldCheck" size={11} />
                        {chatMsgs.length > 0 ? (
                          <button type="button" className="ochat-clear-btn" onClick={() => setChatMsgs([])}>
                            清空对话
                          </button>
                        ) : (
                          <span>仅围绕当前演示大纲对话</span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="ai-send-btn"
                        disabled={chatBusy || !chatInput.trim()}
                        onClick={() => void sendOutlineChat()}
                        title={outline ? '发送指令 (Enter)' : '补充并生成'}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="12" y1="19" x2="12" y2="5" />
                          <polyline points="5 12 12 5 19 12" />
                        </svg>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="card gen-right-card">
            {outline ? (
              <>
                <div className="outline-bar">
                  <div className="outline-bar-title">
                    <Icon name="type" size={14} className="faint" />
                    <input
                      className="input"
                      value={outline.title}
                      onChange={(e) => setOutline({ ...outline, title: e.target.value })}
                      placeholder="输入 PPT 标题"
                    />
                    <span className="tag brand">{outline.slides.length} 页</span>
                  </div>
                  <div className="outline-bar-actions">
                    {liveStream ? (
                      <button type="button" className={`btn sm ${showRawStream ? 'primary' : ''}`} onClick={() => setShowRawStream((v) => !v)}>
                        <Icon name="terminal" size={13} />
                        {showRawStream ? '收起模型输出' : '模型输出'}
                      </button>
                    ) : null}
                    <button type="button" className="btn sm" onClick={() => setStep(2)}>上一步</button>
                    <button type="button" className="btn sm" disabled={busy} onClick={genOutline}>重新生成</button>
                    {canvasFlowMeta ? (
                      <button
                        type="button"
                        className="btn sm"
                        disabled={busy}
                        onClick={() => {
                          if (!pid) return;
                          try {
                            window.sessionStorage.removeItem('pptw:canvasOutlineFlow');
                            window.sessionStorage.setItem('pptw:canvasAutoPrompt', JSON.stringify(canvasFlowMeta));
                          } catch {
                            /* ignore */
                          }
                          setCanvasFlowMeta(null);
                          navigate(`/canvas/${pid}`);
                        }}
                        title="忽略当前大纲，直接将原始需求发给模型自由直出"
                      >
                        忽略大纲直接生成
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={`btn sm ${canvasFlowMeta ? 'primary' : 'hc-launch-btn'}`}
                      disabled={busy || !outline}
                      onClick={async () => {
                        if (!pid || !outline) return;
                        try {
                          await api.updateProject(pid, { outline });
                          window.sessionStorage.removeItem('pptw:canvasOutlineFlow');
                          window.sessionStorage.setItem(
                            'pptw:canvasOutlineQueue',
                            JSON.stringify({ projectId: pid, autoStart: true }),
                          );
                          navigate(`/canvas/${pid}`);
                        } catch (e) {
                          toastError(e);
                        }
                      }}
                      title="按当前大纲逐页直出高审美 HTML 幻灯片（页 1 定调后自动连续画完剩余页，随时可暂停）"
                    >
                      <Icon name="zap" size={13} />
                      确认大纲 · 逐页直出
                    </button>
                    <button type="button" className={`btn sm ${canvasFlowMeta ? '' : 'primary'}`} disabled={busy} onClick={genDeck}>
                      <Icon name="sparkles" size={13} />
                      {canvasFlowMeta ? '生成经典矢量 PPT' : '确认大纲，生成 PPT'}
                    </button>
                  </div>
                </div>
                {showRawStream && liveStream ? (
                  <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)', background: 'var(--bg)' }}>
                    <StreamOutputBox streamData={liveStream} streaming={busy} />
                  </div>
                ) : null}
                <OutlineEditor
                  outline={outline}
                  onChange={setOutline}
                  nativeSlides={useTemplate ? templates.data?.find((t) => t.id === brief.templateId)?.nativeSlides : undefined}
                  activeIdx={Math.min(activeSlideIdx, outline.slides.length - 1)}
                  onSelectIdx={setActiveSlideIdx}
                  highlightPages={highlightPages}
                />
              </>
            ) : busy ? (
              <div className="gen-stage-loader">
                <div className="gen-loader-head">
                  <div className="gen-loader-badge"><Icon name="sparkles" size={20} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="gen-loader-title">{runningOutlineStage ? `正在${runningOutlineStage.label}…` : '正在策划整份演示大纲…'}</div>
                    <div className="small muted">AI 正在梳理汇报结构并匹配版式 · 已耗时 {elapsedSec.toFixed(1)}s</div>
                  </div>
                  <button type="button" className="btn sm danger" onClick={abortGeneration}>
                    <Icon name="x" size={13} />
                    打断调整
                  </button>
                </div>
                <div className="gen-prog-bar"><span /></div>
                <StreamOutputBox streamData={liveStream} streaming={busy} />
                <div className="gen-skel-list" style={{ maxHeight: 150, overflow: 'hidden', opacity: 0.65 }}>
                  {[0, 1].map((k) => (
                    <div key={k} className="gen-skel-card" style={{ animationDelay: `${k * 0.14}s` }}>
                      <div className="gen-skel-top">
                        <span className="gen-skel-chip" />
                        <span className="gen-skel-line" style={{ width: '48%' }} />
                      </div>
                      <span className="gen-skel-line" style={{ width: '72%' }} />
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="gen-stage-loader">
                {liveStream && (liveStream.thought || liveStream.text) ? (
                  <StreamOutputBox streamData={liveStream} streaming={false} />
                ) : null}
                <div className="empty" style={{ margin: 'auto', padding: '18px 16px' }}>
                  {aborted ? '已停止生成大纲，你可以返回修改需求或重新生成' : '大纲生成未完成'}
                  <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'center' }}>
                    <button type="button" className="btn" onClick={() => setStep(1)}>修改需求</button>
                    <button type="button" className="btn" onClick={() => setStep(2)}>调整模板</button>
                    <button type="button" className="btn primary" onClick={genOutline}>重新生成大纲</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div className="card card-body">
          <div className="deck-gen-hero">
            <div className={`deck-wire-anim ${done ? 'done' : busy ? 'running' : 'stopped'}`}>
              <Icon name={done ? 'check' : busy ? 'sparkles' : 'sliders'} size={22} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="deck-gen-title">
                {done
                  ? `已完成整份 PPT 生成（共 ${done.slides} 页）`
                  : busy
                    ? runningDeckStage
                      ? `正在${runningDeckStage.label}…`
                      : '正在组装幻灯片与版式…'
                    : aborted
                      ? '已打断 PPT 生成'
                      : '生成中断'}
              </div>
              <div className="small muted">
                {busy
                  ? `已完成 ${deckDoneCount} 个环节 · 已耗时 ${elapsedSec.toFixed(1)}s · 支持随时打断调整大纲`
                  : done
                    ? '可在三栏工作台精调排版与 1:1 导出 PPTX'
                    : '可返回调整大纲页面、模板或重新开始生成'}
              </div>
              <div className="deck-prog-track">
                <div className={`deck-prog-fill ${busy ? 'moving' : ''}`} style={{ width: `${deckProgressPct}%` }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flex: 'none' }}>
              {busy ? (
                <button type="button" className="btn danger" onClick={abortGeneration}>
                  <Icon name="x" size={14} />
                  打断调整
                </button>
              ) : done ? (
                <>
                  <button type="button" className="btn" onClick={() => setStep(3)}>返回微调大纲</button>
                  <button type="button" className="btn primary" onClick={() => navigate(`/p/${pid}`)}>
                    <Icon name="slides" size={14} />
                    打开工作台
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn" onClick={() => setStep(3)}>返回调整大纲</button>
                  <button type="button" className="btn" onClick={() => setStep(1)}>修改需求</button>
                  <button type="button" className="btn primary" onClick={genDeck}>重新生成</button>
                </>
              )}
            </div>
          </div>

          {liveStream && (busy || liveStream.thought || liveStream.text) ? (
            <div style={{ marginBottom: 14 }}>
              <StreamOutputBox streamData={liveStream} streaming={busy} />
            </div>
          ) : null}

          <Timeline log={deckLog} />
          {done?.issues ? (
            <div className="notice info" style={{ marginTop: 12 }}>
              渲染检查发现 {done.issues} 项排版提示，进入工作台后可在右侧「检查」面板一键定位处理。
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
