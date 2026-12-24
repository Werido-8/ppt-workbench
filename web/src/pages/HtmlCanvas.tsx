/**
 * 直出幻灯片三栏专业工作台：
 * - 完整保留零硬约束多模态直出引擎与中间 1280×720 HTML+CSS+SVG 沙箱画布；
 * - 顶栏 + 轻量化快捷格式化工具条（实时驱动选中 DOM 样式，支持插文本框/图片）；
 * - 左侧真实 1:1 缩略图导航（支持切页、上移/下移、复制、删除、AI 重绘本页与追加新页）；
 * - 中间直出画布 + 悬浮「请描述更改 ↑」气泡 + 底部可拖拽演讲稿栏（随 PPTX 导出）与缩放状态栏；
 * - 右侧三合一专业面板：AI 对话（完整多轮记录 + 贴图输入） | 属性（实时 DOM 样式/取色/3图替换） | 流水线（V1/V2 版本回退）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { briefModelError, detectCanvasIntent, explainModelError, inferNoteAudience, NOTE_AUDIENCES, type NoteAudience, type Outline } from '@pptw/core';
import {
  api,
  type CanvasTask,
  type HtmlCanvasMessage,
  type HtmlCanvasVersion,
  type HtmlDeckState,
  type LlmUsage,
  type PresentMotion,
  type Project,
  type StreamEvent,
} from '../api';
import { Icon } from '../components/Icons';
import { ThemeSwitcher } from '../theme';
import { convertHtmlSlidesToDeck } from '../canvas/htmlToDeck';
import {
  buildScriptlessIframeDoc,
  buildSlideThumbDoc,
  buildStandaloneExportHtml,
  splitClientSlides,
  type HtmlSelectedStyle,
} from '../canvas/iframeShell';
import { attachIframeRuntime, type IframeRuntimeController } from '../canvas/iframeRuntime';
import { buildFixPrompt, defaultPicks, isUpgrade, ReviewPanel, togglePick, type PageReview } from '../canvas/ReviewPanel';
import { getReviews, updateReviews, useReviews, type PageReviews } from '../canvas/reviewStore';
import { ShareDialog } from '../canvas/ShareDialog';
import { petTaskDone, petTaskError, petTaskStart } from '../components/petStore';
import { resolveReviewBoxes } from '../canvas/reviewTargets';
import type { SlideIssue } from '../canvas/slideAudit';
import { syncCanvasTasks } from '../canvas/canvasTaskStore';
import { Modal, confirmDialog, fmtTime, navigate, toast, toastError } from '../ui';
import { useIsAdmin } from '../session';
import { Select } from '../components/Select';

const REVIEW_FIX_RE = /^第 (\d+) 页按评审意见修改：/;

interface SelectedElState {
  slideIndex: number;
  elId: string;
  tag: string;
  label: string;
  isText: boolean;
  outerHtml: string;
  slideHtml: string;
  rect: { left: number; top: number; width: number; height: number };
  hasParent: boolean;
  computedStyle: HtmlSelectedStyle;
}

interface HistorySnapshot {
  html: string;
  headCss: string;
  slideCount: number;
}

type RightTab = 'ai' | 'review' | 'props' | 'pipeline';
type ChatScope = 'auto' | 'replace' | 'append' | 'full';

const PRESET_COLORS = ['#0f172a', '#334155', '#64748b', '#ffffff', '#047857', '#0ea5e9', '#2563eb', '#7c3aed', '#e11d48', '#d97706'];

function fmtClock(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}:${ss}`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 1 : 2)}k`;
  return String(n);
}

function fmtUsd(cost: number): string {
  if (cost === 0) return '$0.0000';
  if (cost < 0.0001) return '<$0.0001';
  if (cost < 0.1) return `$${cost.toFixed(4)}`;
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

function fmtUsageInline(u: LlmUsage): string {
  const tk = `${fmtTokens(u.totalTokens)} tk`;
  return u.estimatedCostUsd !== null ? `~${fmtUsd(u.estimatedCostUsd)} · ${tk}` : tk;
}

function fmtUsageTooltip(u: LlmUsage): string {
  const lines = [
    `模型：${u.model}`,
    `输入：${u.promptTokens.toLocaleString()} tokens${u.cachedTokens > 0 ? `（含缓存 ${u.cachedTokens.toLocaleString()}）` : ''}`,
    `输出：${u.textOutputTokens.toLocaleString()} tokens${u.thoughtTokens > 0 ? ` · 思考 ${u.thoughtTokens.toLocaleString()}` : ''}`,
  ];
  if (u.imageOutputTokens > 0) {
    lines.push(`图片输出：${u.imageOutputTokens.toLocaleString()} tokens`);
  }
  lines.push(`合计：${u.totalTokens.toLocaleString()} tokens`);
  lines.push(
    u.estimatedCostUsd !== null
      ? `估算费用：约 ${fmtUsd(u.estimatedCostUsd)}（按官方公开单价估算，仅供展示参考）`
      : '估算费用：当前模型未收录公开单价，仅展示 token 用量',
  );
  return lines.join('\n');
}

function AttachedChip({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImg = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (!isImg) return;
    const u = URL.createObjectURL(file);
    setThumb(u);
    return () => URL.revokeObjectURL(u);
  }, [file, isImg]);
  return (
    <span className="hc-attach-chip" title={file.name}>
      {thumb ? <img src={thumb} alt={file.name} /> : <Icon name="fileText" size={12} />}
      <span>{file.name}</span>
      <button type="button" onClick={onRemove} title="移除">✕</button>
    </span>
  );
}

const SlideThumbCard = React.memo(function SlideThumbCard({
  slideHtml,
  headCss,
  index,
  total,
  active,
  disabled,
  busyLabel,
  reviewing,
  hasOutline,
  onSelect,
  onContextMenu,
  onViewOutline,
  onMove,
  onDuplicate,
  onRedraw,
  onDelete,
}: {
  slideHtml: string;
  headCss: string;
  index: number;
  total: number;
  active: boolean;
  disabled: boolean;
  /** 正在被 AI 修改：盖上柔光与文字，原内容仍隐约可见 */
  busyLabel?: string;
  /** AI 正在看这一页 */
  reviewing?: boolean;
  hasOutline?: boolean;
  onSelect: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onViewOutline?: () => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onRedraw: () => void;
  onDelete: () => void;
}) {
  const srcDoc = useMemo(() => buildSlideThumbDoc(slideHtml, headCss), [slideHtml, headCss]);
  // 左侧缩略图净宽 168px -> scale = 168 / 1280 = 0.13125
  const thumbScale = 168 / 1280;
  return (
    <div className={`hc-thumb-item ${active ? 'active' : ''} ${busyLabel ? 'hc-thumb-busy' : reviewing ? 'hc-thumb-scan' : ''}`} aria-busy={!!busyLabel || reviewing} onClick={onSelect} onContextMenu={onContextMenu}>
      <div className="hc-thumb-num">{String(index + 1).padStart(2, '0')}</div>
      <div className="hc-thumb-frame">
        <iframe
          className="hc-thumb-iframe"
          title={`第 ${index + 1} 页缩略图`}
          sandbox="allow-same-origin"
          srcDoc={srcDoc}
          style={{ transform: `scale(${thumbScale})` }}
        />
        {busyLabel ? (
          <div className="hc-thumb-veil">
            <i aria-hidden="true" />
            <span><Icon name="loader" size={11} className="spin" />{busyLabel}</span>
          </div>
        ) : reviewing ? (
          <div className="hc-thumb-scanner">
            <i aria-hidden="true" />
            <span><Icon name="eye" size={11} />评审中</span>
          </div>
        ) : null}
        <div className="hc-thumb-ops" onClick={(e) => e.stopPropagation()}>
          {hasOutline && onViewOutline ? (
            <button type="button" onClick={onViewOutline} title="查看/编辑本页大纲">
              <Icon name="fileText" size={11} />
            </button>
          ) : null}
          <button type="button" disabled={disabled || index === 0} onClick={() => onMove(-1)} title="上移一页">↑</button>
          <button type="button" disabled={disabled || index === total - 1} onClick={() => onMove(1)} title="下移一页">↓</button>
          <button type="button" disabled={disabled} onClick={onDuplicate} title="复制本页">
            <Icon name="copy" size={11} />
          </button>
          <button type="button" disabled={disabled} onClick={onRedraw} title="AI 重绘本页">
            <Icon name="sparkles" size={11} />
          </button>
          <button type="button" className="danger" disabled={disabled || total <= 1} onClick={onDelete} title="删除本页">
            <Icon name="trash" size={11} />
          </button>
        </div>
      </div>
    </div>
  );
});

export function HtmlCanvas({
  projectId,
  autoPresent = false,
  focus,
}: {
  projectId: string;
  /** 从首页直接进入演示，退出后回到首页 */
  autoPresent?: boolean;
  /** 从任务通知跳转过来：定位到某页的某个面板 */
  focus?: { tab: 'ai' | 'review'; page: number };
}) {
  const [project, setProject] = useState<Project | null>(null);
  const [loadingProject, setLoadingProject] = useState(true);

  const [title, setTitle] = useState('AI 直出幻灯片');
  const [editingTitle, setEditingTitle] = useState(false);
  const [html, setHtml] = useState('');
  const [headCss, setHeadCss] = useState('');
  const [slideCount, setSlideCount] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [notes, setNotes] = useState<string[]>([]);
  const [messages, setMessages] = useState<HtmlCanvasMessage[]>([]);
  const [versions, setVersions] = useState<HtmlCanvasVersion[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string | undefined>(undefined);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [modelLabel, setModelLabel] = useState<string | null>(null);

  // 大纲关联与自动连续逐页生成队列状态
  const [outline, setOutline] = useState<Outline | null>(null);
  const [queueRunning, setQueueRunning] = useState(false);
  const [thumbMenu, setThumbMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  const [outlineModalIdx, setOutlineModalIdx] = useState<number | null>(null);
  const [outlineDraft, setOutlineDraft] = useState<{ title: string; subtitle: string; bulletsText: string; notes: string } | null>(null);
  const [savingOutline, setSavingOutline] = useState(false);

  // 在线演示分享链接 & 零 Token 宿主级入场动效状态
  const [presentMotion, setPresentMotion] = useState<PresentMotion>('stagger');
  const [motionOpen, setMotionOpen] = useState(false);
  const motionWrapRef = useRef<HTMLDivElement>(null);
  const [shareOpen, setShareOpen] = useState(false);

  // 一键保存为模板弹窗状态
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [saveTplName, setSaveTplName] = useState('');
  const [saveTplCat, setSaveTplCat] = useState('自定义');
  const [saveTplDesc, setSaveTplDesc] = useState('');
  // 管理员可以直接更新一个默认模板；空字符串表示存成自己的
  const isAdmin = useIsAdmin();
  const [saveTplTo, setSaveTplTo] = useState('');
  const [defaultTpls, setDefaultTpls] = useState<{ value: string; label: string }[]>([]);
  const [savingTpl, setSavingTpl] = useState(false);

  // 右侧三合一面板状态（默认加宽至 428px，支持左边缘拖拽自由调宽）
  const [rightTab, setRightTab] = useState<RightTab>('ai');
  const [chatScope, setChatScope] = useState<ChatScope>('auto');
  const [rightWidth, setRightWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('pptw:hcRightWidth'));
      return Number.isFinite(n) && n >= 360 && n <= 620 ? n : 428;
    } catch {
      return 428;
    }
  });

  // 讲稿：讲给谁听（没选过就按需求推断）、补充要求、生成状态
  const noteAudienceKey = `pptw:noteAudience:${projectId}`;
  const [pickedAudience, setPickedAudience] = useState<NoteAudience | null>(() => {
    try {
      const saved = localStorage.getItem(noteAudienceKey);
      return NOTE_AUDIENCES.find((a) => a.id === saved)?.id ?? null;
    } catch {
      return null;
    }
  });
  const noteAudience = pickedAudience ?? inferNoteAudience(project?.brief);
  const [noteGuidance, setNoteGuidance] = useState('');
  const [noteGenMode, setNoteGenMode] = useState<'single' | 'all' | null>(null);

  // 底部演讲者备注栏（可拖拽伸缩）
  const [notesOpen, setNotesOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pptw:hcNotesOpen');
      return saved === '1';
    } catch {
      return false;
    }
  });
  const [notesHeight, setNotesHeight] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('pptw:hcNotesHeight'));
      return Number.isFinite(n) && n >= 72 && n <= 300 ? n : 168;
    } catch {
      return 168;
    }
  });

  // 缩放状态（null = 适应画布）
  const [zoom, setZoom] = useState<number | null>(null);

  // iframe 重载触发器
  const [docEpoch, setDocEpoch] = useState(0);
  const docHtmlRef = useRef({ html: '', headCss: '' });
  const initSlideRef = useRef(0);
  const pendingPatchMetaRef = useRef<{ instruction: string; label: string; images?: string[] } | null>(null);

  // Undo / Redo 历史栈
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  // 生成流状态（思考过程默认收起；支持单页生成时不阻塞查看/编辑其他页）
  const [generating, setGenerating] = useState(false);
  /** 上一次没成功的生成，用于说明原因和重试 */
  const [failedTask, setFailedTask] = useState<CanvasTask | null>(null);
  const [generatingTarget, setGeneratingTarget] = useState<CanvasTask['target'] | null>(null);
  const [streamThought, setStreamThought] = useState('');
  const [streamChars, setStreamChars] = useState(0);
  const [streamStatus, setStreamStatus] = useState('');
  const [slideIssues, setSlideIssues] = useState<SlideIssue[]>([]);
  const reviews = useReviews(projectId);
  const setReviews = useCallback((next: PageReviews | ((cur: PageReviews) => PageReviews)) => updateReviews(projectId, next), [projectId]);
  const [reviewHover, setReviewHover] = useState<number | null>(null);
  const [reviewActive, setReviewActive] = useState<number | null>(null);
  const [runtimeEpoch, setRuntimeEpoch] = useState(0);
  const [showThought, setShowThought] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const thoughtBoxRef = useRef<HTMLPreElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);

  // 舞台与工具栏状态
  const [darkStage, setDarkStage] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(true);

  // 选中元素与悬浮修改气泡
  const [selected, setSelected] = useState<SelectedElState | null>(null);
  const [patchInput, setPatchInput] = useState('');
  const [patching, setPatching] = useState(false);
  const [patchFiles, setPatchFiles] = useState<File[]>([]);
  const patchInputRef = useRef<HTMLInputElement>(null);

  // 图片/SVG AI 3组备选替换状态
  const [aiImgPrompt, setAiImgPrompt] = useState('');
  const [aiImgLoading, setAiImgLoading] = useState(false);
  const [aiImgVariants, setAiImgVariants] = useState<{ id: string; url: string; filename: string }[]>([]);
  const replaceImgFileRef = useRef<HTMLInputElement>(null);
  const insertImgFileRef = useRef<HTMLInputElement>(null);

  // 右侧 AI 对话输入框
  const [chatInput, setChatInput] = useState('');
  const [chatFiles, setChatFiles] = useState<File[]>([]);
  const chatFileRef = useRef<HTMLInputElement>(null);
  const chatTextareaRef = useRef<HTMLTextAreaElement>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const runtimeRef = useRef<IframeRuntimeController | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const exportWrapRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef({
    html: '',
    headCss: '',
    title: '',
    slideCount: 1,
    currentSlide: 0,
    fullscreen: false,
    presentMotion: 'stagger' as PresentMotion,
    darkStage: false,
    notes: [] as string[],
    messages: [] as HtmlCanvasMessage[],
  });
  latestStateRef.current = {
    html,
    headCss,
    title,
    slideCount: Math.max(1, slideCount),
    currentSlide,
    fullscreen,
    presentMotion,
    darkStage,
    notes,
    messages,
  };

  // 拆分当前每页 HTML 供左侧缩略图栏使用
  const slideHtmlList = useMemo(() => (html ? splitClientSlides(html) : []), [html]);

  // 点击外部关闭导出下拉、动效下拉与缩略图右键菜单
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (exportWrapRef.current && !exportWrapRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
      if (motionWrapRef.current && !motionWrapRef.current.contains(e.target as Node)) {
        setMotionOpen(false);
      }
      setThumbMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  useEffect(() => {
    const el = thoughtBoxRef.current;
    if (el && generating) el.scrollTop = el.scrollHeight;
  }, [streamThought, generating]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el && rightTab === 'ai') el.scrollTop = el.scrollHeight;
  }, [messages.length, generating, rightTab]);

  const pushHistory = useCallback(
    (snap: HistorySnapshot) => {
      setHistory((prev) => {
        const base = prev.slice(0, historyIdx + 1);
        const next = [...base, snap].slice(-40);
        setHistoryIdx(next.length - 1);
        return next;
      });
    },
    [historyIdx],
  );

  const schedulePersist = useCallback(
    (
      nextHtml: string,
      nextCss: string,
      nextCount: number,
      opts: {
        title?: string;
        notes?: string[];
        recordVersion?: { action: 'patch' | 'restore' | 'generate' | 'append'; prompt: string; summary: string; images?: string[] };
      } = {},
    ) => {
      setSavedFlag(false);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(async () => {
        setSaving(true);
        try {
          const saved = await api.canvasSave(projectId, {
            title: opts.title ?? latestStateRef.current.title,
            html: nextHtml,
            headCss: nextCss,
            slideCount: nextCount,
            notes: opts.notes ?? latestStateRef.current.notes,
            messages: latestStateRef.current.messages,
            ...(opts.recordVersion ? { recordVersion: opts.recordVersion } : {}),
          });
          if (saved.htmlDeck?.versions) setVersions(saved.htmlDeck.versions);
          if (saved.htmlDeck?.activeVersionId) setActiveVersionId(saved.htmlDeck.activeVersionId);
          setSavedFlag(true);
        } catch {
          /* ignore transient save error */
        } finally {
          setSaving(false);
        }
      }, opts.recordVersion ? 80 : 500);
    },
    [projectId],
  );

  const applyDeck = useCallback(
    (res: HtmlDeckState, task: CanvasTask) => {
      // 还没落盘的旧稿不能再写回去，否则会盖掉刚生成的页面
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      const target = task.target;
      const hadPages = !!docHtmlRef.current.html;
      const nextCss = res.headCss || '';
      const nextCount = res.slideCount || 1;
      const cur = latestStateRef.current.currentSlide;
      // 逐页生成时不打断用户正在看的页
      const wanted = task.kind === 'outline' && target.mode !== 'full' ? (!hadPages || cur === target.slideIndex ? target.slideIndex : cur) : (res.focusSlideIndex ?? 0);
      const nextFocus = Math.max(0, Math.min(nextCount - 1, wanted));
      // 整页重绘后旧意见作废；按评审意见修改的页面标记为已修改
      if (target.mode === 'full') setReviews({});
      else if (task.fixPage) {
        const page = task.fixPage - 1;
        const fixed = { count: task.userMsg.content.match(/^\d+\. /gm)?.length ?? 1, html: res.html };
        const pageHtml = splitClientSlides(res.html)[page];
        setReviews((all) => ({ ...all, [page]: { ...(all[page] ?? { id: Date.now(), picked: [] }), error: undefined, fixed, pageHtml } }));
      } else if (target.mode === 'replace') {
        setReviews(({ [target.slideIndex]: _old, ...rest }) => rest);
      }
      setTitle(res.title || 'AI 直出幻灯片');
      setHtml(res.html);
      setHeadCss(nextCss);
      setSlideCount(nextCount);
      setCurrentSlide(nextFocus);
      initSlideRef.current = nextFocus;
      if (res.notes) setNotes(res.notes);
      setMessages(res.messages ?? []);
      if (res.versions) setVersions(res.versions);
      if (res.activeVersionId) setActiveVersionId(res.activeVersionId);
      if (res.model) setModelLabel(res.model);
      docHtmlRef.current = { html: res.html, headCss: nextCss };
      setDocEpoch((n) => n + 1);
      setHistory((prev) => {
        const next = [...prev, { html: res.html, headCss: nextCss, slideCount: nextCount }].slice(-40);
        setHistoryIdx(next.length - 1);
        return next;
      });
      setSavedFlag(true);
    },
    [setReviews],
  );

  /**
   * 跟随一个画布任务直到结束，返回是否全部成功。任务在服务端跑，这里只订阅进度：
   * 离开页面只断开订阅；连接意外断开会自动接回。
   */
  const followTask = useCallback(
    async (open: (onEvent: (ev: StreamEvent) => void, signal: AbortSignal) => Promise<void>, pending?: HtmlCanvasMessage): Promise<boolean> => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      let task: CanvasTask | null = null;
      let ended = false;
      let completed = false;

      const resetStream = () => {
        setStreamThought('');
        setStreamChars(0);
        setStreamStatus('');
      };
      const showTask = (t: CanvasTask) => {
        task = t;
        setFailedTask(null);
        setGenerating(true);
        setGeneratingTarget(t.target);
        setQueueRunning(!!t.toEnd);
        const { target } = t;
        if (target.mode !== 'full' && (!docHtmlRef.current.html || !t.toEnd || target.slideIndex === 0)) setCurrentSlide(target.slideIndex);
        setMessages((prev) => [...prev.filter((m) => m.id !== pending?.id && m.id !== t.userMsg.id), { ...t.userMsg, status: 'pending' }]);
      };
      const fail = (status: 'error' | 'cancelled', errorMsg?: string) => {
        ended = true;
        completed = false;
        const id = task?.userMsg.id ?? pending?.id;
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status, ...(errorMsg ? { errorMsg } : {}) } : m)));
        if (task) setFailedTask({ ...task, status, error: errorMsg });
        if (status === 'error') toastError(new Error(errorMsg || '生成失败'));
      };
      const onEvent = (ev: StreamEvent) => {
        if (ac.signal.aborted) return;
        if (ev.type === 'start' && ev.task) {
          showTask(ev.task);
          resetStream();
          void syncCanvasTasks();
        } else if (ev.type === 'snapshot' && ev.task) {
          showTask(ev.task);
          setStreamThought(ev.thought ?? '');
          setStreamChars(ev.chars ?? 0);
          setStreamStatus(ev.text ?? '');
        } else if (ev.type === 'chunk' && ev.text) {
          const text = ev.text;
          if (ev.kind === 'thought') setStreamThought((prev) => (prev + text).slice(-8000));
          else if (ev.kind === 'text') setStreamChars((n) => n + text.length);
          else if (ev.kind === 'status') setStreamStatus(text);
        } else if (ev.type === 'result' && ev.data && task) {
          applyDeck(ev.data as HtmlDeckState, task);
        } else if (ev.type === 'end') {
          if (ev.status === 'done') ended = completed = true;
          else fail(ev.status === 'cancelled' ? 'cancelled' : 'error', ev.message);
        }
      };

      setGenerating(true);
      setSelected(null);
      setShowThought(false);
      resetStream();
      if (pending) setMessages((prev) => [...prev, pending]);

      try {
        let openError: Error | null = null;
        try {
          await open(onEvent, ac.signal);
        } catch (e) {
          openError = e as Error;
        }
        // 没等到结束就断开：向服务端核对，还在跑就接回去
        for (let misses = 0; !ended && !ac.signal.aborted; ) {
          try {
            const { task: now } = await api.canvasTask(projectId);
            if (ac.signal.aborted) break;
            if (now?.status === 'running') {
              await api.canvasFollow(projectId, onEvent, ac.signal);
              misses = 0;
            } else if (!task) {
              fail('error', openError?.message || '没有成功开始，请重试');
            } else if (now) {
              task = now;
              fail(now.status === 'cancelled' ? 'cancelled' : 'error', now.error);
            } else {
              const p = await api.project(projectId);
              if (ac.signal.aborted) break;
              if (p.htmlDeck) applyDeck(p.htmlDeck, task);
              ended = completed = true;
            }
          } catch {
            if (ac.signal.aborted) break;
            if (++misses >= 20) fail('error', '连接不上服务器，恢复后刷新页面可查看结果');
          }
          if (!ended && !ac.signal.aborted) await new Promise((r) => setTimeout(r, 1500));
        }
      } finally {
        // 已离开页面或被新的订阅取代时，不再改动界面状态
        if (abortRef.current === ac && !ac.signal.aborted) {
          abortRef.current = null;
          setGenerating(false);
          setGeneratingTarget(null);
          setQueueRunning(false);
          void syncCanvasTasks();
        }
      }
      return completed;
    },
    [projectId, applyDeck],
  );

  // 流式直出生成 / 追加 / 定向重绘
  const runGenerate = useCallback(
    async (
      promptText: string,
      opts: {
        currentHtml?: string;
        currentHeadCss?: string;
        extraImageUrls?: string[];
        extraFileNames?: string[];
        target?: CanvasTask['target'];
        /** 强制只重绘该页（页码从 1 开始），不做关键词意图识别 */
        fixPage?: number;
        fixImage?: string;
      } = {},
    ) => {
      const prompt = promptText.trim();
      if (!prompt) return false;
      const target = opts.target ?? { mode: 'full' as const };
      setGeneratingTarget(target);
      if (target.mode !== 'full') setCurrentSlide(target.slideIndex);
      return followTask(
        (onEvent, signal) =>
          api.canvasGenerateStream(
            projectId,
            {
              prompt,
              currentHtml: opts.currentHtml,
              currentHeadCss: opts.currentHeadCss,
              currentSlide: target.mode === 'replace' ? target.slideIndex : latestStateRef.current.currentSlide,
              extraImageUrls: opts.extraImageUrls,
              extraFileNames: opts.extraFileNames,
              fixPage: opts.fixPage,
              fixImage: opts.fixImage,
              target,
            },
            onEvent,
            signal,
          ),
        {
          id: `m-local-${Date.now()}`,
          role: 'user',
          content: prompt,
          ...(opts.extraImageUrls?.length ? { images: opts.extraImageUrls } : {}),
          ...(opts.extraFileNames?.length ? { files: opts.extraFileNames } : {}),
          status: 'pending',
          at: new Date().toISOString(),
        },
      );
    },
    [projectId, followTask],
  );

  /** 按大纲生成：只画一页，或从这一页起在后台一直画到最后 */
  const runOutline = useCallback(
    async (slideIndex: number, outlineObj: Outline, baseHtml: string, baseCss: string, toEnd = false) => {
      if (!outlineObj.slides[slideIndex]) return false;
      const mode = slideIndex >= splitClientSlides(baseHtml).length ? ('append' as const) : ('replace' as const);
      setGeneratingTarget({ mode, slideIndex });
      const ok = await followTask((onEvent, signal) =>
        api.canvasGenerateSlideStream(
          projectId,
          { slideIndex, toEnd, outline: outlineObj, currentHtml: baseHtml || undefined, currentHeadCss: baseCss || undefined },
          onEvent,
          signal,
        ),
      );
      if (ok && toEnd) toast(`全部 ${outlineObj.slides.length} 页已按大纲逐页创作完成`);
      return ok;
    },
    [projectId, followTask],
  );

  const stopTask = async (note: string) => {
    try {
      await api.canvasCancel(projectId);
      toast(note);
    } catch (e) {
      toastError(e);
    }
  };

  const openOutlineModal = (idx: number) => {
    if (!outline?.slides[idx]) return;
    const s = outline.slides[idx];
    setThumbMenu(null);
    setOutlineModalIdx(idx);
    setOutlineDraft({
      title: s.title || '',
      subtitle: s.subtitle || '',
      bulletsText: (s.bullets ?? []).join('\n'),
      notes: s.notes || '',
    });
  };

  const saveOutlineModal = async (redrawAfter: boolean) => {
    if (outlineModalIdx === null || !outline || !outlineDraft || savingOutline) return;
    setSavingOutline(true);
    try {
      const idx = outlineModalIdx;
      const prevSlide = outline.slides[idx];
      const nextBullets = outlineDraft.bulletsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const nextOutline: Outline = {
        ...outline,
        slides: outline.slides.map((s, i) =>
          i === idx
            ? {
                ...prevSlide,
                title: outlineDraft.title.trim() || prevSlide.title,
                subtitle: outlineDraft.subtitle.trim() || undefined,
                bullets: nextBullets.length ? nextBullets : undefined,
                notes: outlineDraft.notes.trim() || undefined,
              }
            : s,
        ),
      };
      await api.updateProject(projectId, { outline: nextOutline });
      setOutline(nextOutline);
      setOutlineModalIdx(null);
      setOutlineDraft(null);
      toast(`已更新第 ${idx + 1} 页大纲`);
      if (redrawAfter) {
        void runOutline(idx, nextOutline, html, headCss);
      }
    } catch (e) {
      toastError(e);
    } finally {
      setSavingOutline(false);
    }
  };

  useEffect(() => {
    let alive = true;
    setLoadingProject(true);
    api.project(projectId).then(
      (p) => {
        if (!alive) return;
        setProject(p);
        setTitle(p.htmlDeck?.title || p.outline?.title || p.title || 'AI 直出幻灯片');
        if (p.outline) setOutline(p.outline);
        if (p.htmlDeck?.html) {
          const css = p.htmlDeck.headCss || '';
          setHtml(p.htmlDeck.html);
          setHeadCss(css);
          setSlideCount(p.htmlDeck.slideCount || 1);
          setNotes(p.htmlDeck.notes ?? []);
          setMessages(p.htmlDeck.messages ?? []);
          setVersions(p.htmlDeck.versions ?? []);
          setActiveVersionId(p.htmlDeck.activeVersionId);
          setModelLabel(p.htmlDeck.model ?? null);
          if (p.htmlDeck.presentMotion) setPresentMotion(p.htmlDeck.presentMotion);
          docHtmlRef.current = { html: p.htmlDeck.html, headCss: css };
          initSlideRef.current = 0;
          setDocEpoch((n) => n + 1);
          setHistory([{ html: p.htmlDeck.html, headCss: css, slideCount: p.htmlDeck.slideCount || 1 }]);
          setHistoryIdx(0);
        }
        const task = p.canvasTask;
        if (task && task.status !== 'running') {
          const { status, error } = task;
          setFailedTask(task);
          setMessages((prev) => [...prev.filter((m) => m.id !== task.userMsg.id), { ...task.userMsg, status, errorMsg: error }]);
        }
        // 离开期间页面内容变过的，旧评审对不上，丢弃
        const pages = p.htmlDeck?.html ? splitClientSlides(p.htmlDeck.html) : [];
        setReviews((all) => {
          const kept = Object.entries(all).filter(([i, r]) => r.pageHtml === pages[Number(i)]);
          return kept.length === Object.keys(all).length ? all : Object.fromEntries(kept);
        });
        setLoadingProject(false);

        let autoOutlineQueue = false;
        try {
          const rawQ = window.sessionStorage.getItem('pptw:canvasOutlineQueue');
          if (rawQ) {
            const parsedQ = JSON.parse(rawQ) as { projectId: string; autoStart?: boolean };
            if (parsedQ.projectId === projectId && parsedQ.autoStart) {
              autoOutlineQueue = true;
              window.sessionStorage.removeItem('pptw:canvasOutlineQueue');
            }
          }
        } catch {
          /* ignore */
        }

        let autoPayload: { projectId: string; prompt: string; extraImageUrls?: string[]; extraFileNames?: string[] } | null = null;
        try {
          const rawAuto = window.sessionStorage.getItem('pptw:canvasAutoPrompt');
          if (rawAuto) {
            const parsed = JSON.parse(rawAuto) as {
              projectId: string;
              prompt: string;
              extraImageUrls?: string[];
              extraFileNames?: string[];
            };
            if (parsed.projectId === projectId && parsed.prompt) {
              // 已经开始过的不再自动重来
              if (p.canvasTask || p.htmlDeck?.html) window.sessionStorage.removeItem('pptw:canvasAutoPrompt');
              else autoPayload = parsed;
            }
          }
        } catch {
          /* ignore */
        }

        if (task?.status === 'running') {
          void followTask((onEvent, signal) => api.canvasFollow(projectId, onEvent, signal));
        } else if (autoOutlineQueue && p.outline?.slides?.length) {
          const existingCnt = p.htmlDeck?.html ? splitClientSlides(p.htmlDeck.html).length : 0;
          const startAt = existingCnt < p.outline.slides.length ? existingCnt : 0;
          void runOutline(startAt, p.outline, p.htmlDeck?.html || '', p.htmlDeck?.headCss || '', true);
        } else if (autoPayload) {
          void runGenerate(autoPayload.prompt, {
            extraImageUrls: autoPayload.extraImageUrls,
            extraFileNames: autoPayload.extraFileNames,
          }).then((ok) => {
            if (!ok) return;
            try {
              const cur = window.sessionStorage.getItem('pptw:canvasAutoPrompt');
              if (cur && JSON.parse(cur).projectId === projectId) {
                window.sessionStorage.removeItem('pptw:canvasAutoPrompt');
              }
            } catch {
              /* ignore */
            }
          });
        } else if (!p.htmlDeck?.html && !p.outline?.slides?.length && !task) {
          toast('请先在首页输入需求或附带参考素材后再开始生成');
          navigate('/');
        }
      },
      (err) => {
        if (!alive) return;
        setLoadingProject(false);
        toastError(err);
      },
    );
    return () => {
      alive = false;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // 同源无内联脚本运行时挂载：彻底免疫生产构建 CSP `script-src 'self'` 对 srcdoc 内联脚本的拦截
  const mountIframeRuntime = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe || !docHtmlRef.current.html) return;
    runtimeRef.current?.destroy();
    runtimeRef.current = null;
    const slidesArr = splitClientSlides(docHtmlRef.current.html);
    runtimeRef.current = attachIframeRuntime(
      iframe,
      slidesArr,
      {
        activeIndex: initSlideRef.current,
        darkBackdrop: latestStateRef.current.darkStage,
        presentMode: latestStateRef.current.fullscreen,
        presentMotion: latestStateRef.current.presentMotion,
        manualZoom: zoom,
      },
      {
        onSlideState: (cur, total) => {
          setCurrentSlide(cur);
          if (total > 0) setSlideCount(total);
        },
        onSelect: (sel) => {
          setSelected(sel);
          setPatchInput('');
          setPatchFiles([]);
          setAiImgVariants([]);
        },
        onRect: (rect) => {
          setSelected((prev) => (prev ? { ...prev, rect } : prev));
        },
        onClear: () => {
          setSelected(null);
        },
        onReviewMark: (n) => setReviewActive((cur) => (cur === n - 1 ? null : n - 1)),
        onExitPresent: () => {
          setFullscreen(false);
          if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {});
          }
        },
        onUndo: () => {
          setHistoryIdx((idx) => {
            if (idx <= 0) return idx;
            setHistory((hist) => {
              const snap = hist[idx - 1];
              if (snap) {
                setHtml(snap.html);
                setHeadCss(snap.headCss);
                setSlideCount(snap.slideCount);
                setSelected(null);
                docHtmlRef.current = { html: snap.html, headCss: snap.headCss };
                initSlideRef.current = Math.min(latestStateRef.current.currentSlide, Math.max(0, snap.slideCount - 1));
                setDocEpoch((n) => n + 1);
                schedulePersist(snap.html, snap.headCss, snap.slideCount);
              }
              return hist;
            });
            return idx - 1;
          });
        },
        onRedo: () => {
          setHistoryIdx((idx) => {
            let nextIdx = idx;
            setHistory((hist) => {
              if (idx >= 0 && idx < hist.length - 1) {
                nextIdx = idx + 1;
                const snap = hist[nextIdx];
                if (snap) {
                  setHtml(snap.html);
                  setHeadCss(snap.headCss);
                  setSlideCount(snap.slideCount);
                  setSelected(null);
                  docHtmlRef.current = { html: snap.html, headCss: snap.headCss };
                  initSlideRef.current = Math.min(latestStateRef.current.currentSlide, Math.max(0, snap.slideCount - 1));
                  setDocEpoch((n) => n + 1);
                  schedulePersist(snap.html, snap.headCss, snap.slideCount);
                }
              }
              return hist;
            });
            return nextIdx;
          });
        },
        onHtmlChanged: (slidesHtml, count, reason) => {
          const nextCount = count > 0 ? count : latestStateRef.current.slideCount || 1;
          setHtml(slidesHtml);
          setSlideCount(nextCount);
          docHtmlRef.current = { html: slidesHtml, headCss: latestStateRef.current.headCss };
          pushHistory({ html: slidesHtml, headCss: latestStateRef.current.headCss, slideCount: nextCount });
          const patchMeta = reason === 'patch' ? pendingPatchMetaRef.current : null;
          if (patchMeta) pendingPatchMetaRef.current = null;
          schedulePersist(slidesHtml, latestStateRef.current.headCss, nextCount, {
            recordVersion: patchMeta
              ? {
                  action: 'patch',
                  prompt: patchMeta.instruction,
                  summary: `精改「${patchMeta.label}」· ${nextCount} 页`,
                  images: patchMeta.images,
                }
              : undefined,
          });
        },
      },
    );
    setRuntimeEpoch((n) => n + 1);
  }, [pushHistory, schedulePersist, zoom]);

  useEffect(() => {
    return () => {
      runtimeRef.current?.destroy();
      runtimeRef.current = null;
    };
  }, []);

  // 评审标记随右侧「评审」标签页显示；画布重新挂载后需要重画
  const review = reviews[currentSlide];
  useEffect(() => {
    setReviewHover(null);
    setReviewActive(null);
  }, [currentSlide, review?.id]);
  useEffect(() => {
    const visible = rightTab === 'review' && !generating && !fullscreen && review && !review.fixed && (review.loading || review.data);
    const focus = reviewHover ?? reviewActive;
    runtimeRef.current?.setReviewMarks(
      visible
        ? {
            scanning: review.loading,
            active: focus === null ? null : focus + 1,
            marks: (review.data?.issues ?? []).flatMap((x, i) =>
              review.boxes?.[i]?.length ? [{ n: i + 1, severity: x.severity, boxes: review.boxes[i], muted: !review.picked.includes(i) }] : [],
            ),
          }
        : null,
    );
  }, [rightTab, generating, fullscreen, review, reviewHover, reviewActive, runtimeEpoch]);

  // 渲染稳定后做一次几何自检（纯本地测量，不调用模型）；生成与演示期间不检查
  useEffect(() => {
    setSlideIssues([]);
    if (!html || generating || fullscreen) return;
    const timer = window.setTimeout(() => {
      try {
        setSlideIssues(runtimeRef.current?.auditCurrentSlide() ?? []);
      } catch {
        /* 自检失败不影响编辑 */
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [html, currentSlide, docEpoch, generating, fullscreen]);

  const iframeSrcDoc = useMemo(() => {
    if (!docHtmlRef.current.html) return '';
    return buildScriptlessIframeDoc(docHtmlRef.current.headCss, {
      darkBackdrop: darkStage,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docEpoch]);

  const sendToIframe = (payload: Record<string, unknown>) => {
    const rt = runtimeRef.current;
    if (!rt) return;
    switch (payload.type) {
      case 'pptw:set-slide':
        if (typeof payload.index === 'number') rt.setSlide(payload.index);
        break;
      case 'pptw:set-dark':
        rt.setDark(!!payload.dark);
        break;
      case 'pptw:set-present':
        rt.setPresent(!!payload.active, typeof payload.motion === 'string' ? payload.motion : undefined);
        break;
      case 'pptw:set-motion':
        if (typeof payload.motion === 'string') rt.setMotion(payload.motion);
        break;
      case 'pptw:clear-select':
        rt.clearSelect();
        break;
      case 'pptw:select-parent':
        rt.selectParent();
        break;
      case 'pptw:apply-patch':
        rt.applyPatch({
          html: String(payload.html ?? ''),
          mode: payload.mode === 'slide' ? 'slide' : 'element',
          elId: typeof payload.elId === 'string' ? payload.elId : undefined,
        });
        break;
      case 'pptw:set-zoom':
        rt.setZoom(typeof payload.zoom === 'number' ? payload.zoom : null);
        break;
      case 'pptw:update-style':
        if (payload.style && typeof payload.style === 'object') {
          rt.updateStyle(payload.style as Record<string, string | number | null | undefined>);
        }
        break;
      case 'pptw:delete-el':
        rt.deleteEl();
        break;
      case 'pptw:duplicate-el':
        rt.duplicateEl();
        break;
      case 'pptw:insert-el':
        rt.insertEl({
          kind: payload.kind === 'image' ? 'image' : 'text',
          src: typeof payload.src === 'string' ? payload.src : undefined,
          alt: typeof payload.alt === 'string' ? payload.alt : undefined,
          text: typeof payload.text === 'string' ? payload.text : undefined,
        });
        break;
      case 'pptw:replace-image':
        if (typeof payload.src === 'string') rt.replaceImage(payload.src);
        break;
    }
  };

  const goSlideRef = useRef<(idx: number) => void>(() => {});
  const wheelStampRef = useRef(0);

  const goSlide = (idx: number) => {
    const knownCount = Math.max(slideCount, slideHtmlList.length);
    const maxIdx =
      generating && generatingTarget?.mode === 'append'
        ? Math.max(knownCount, generatingTarget.slideIndex)
        : Math.max(0, knownCount - 1);
    const next = Math.max(0, Math.min(maxIdx, idx));
    setCurrentSlide(next);
    setSelected(null);
    if (next < knownCount) {
      sendToIframe({ type: 'pptw:set-slide', index: next });
    }
  };
  goSlideRef.current = goSlide;

  const enterFullscreen = () => {
    setSelected(null);
    setFullscreen(true);
    sendToIframe({ type: 'pptw:set-present', active: true, motion: presentMotion });
    try {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    } catch {
      /* ignore */
    }
  };

  const exitFullscreen = () => {
    setFullscreen(false);
    sendToIframe({ type: 'pptw:set-present', active: false, motion: presentMotion });
    try {
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    } catch {
      /* ignore */
    }
  };

  // 同步原生全屏变化（进入全屏后补发一次重新缩放，按 Esc 退出全屏时自动退出演示模式）
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setFullscreen(false);
        sendToIframe({ type: 'pptw:set-present', active: false, motion: latestStateRef.current.presentMotion });
      } else {
        sendToIframe({ type: 'pptw:set-present', active: true, motion: latestStateRef.current.presentMotion });
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // 将演示模式与入场动效状态同步到画布 iframe（演示时禁用元素选择与悬停，支持点击/滚轮/方向键翻页与错峰动效）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      sendToIframe({ type: 'pptw:set-present', active: fullscreen, motion: presentMotion });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [fullscreen, docEpoch, presentMotion]);

  // 首页「演示」：项目载入后直接进入全屏，退出后回到首页
  const autoPresentRef = useRef<'pending' | 'playing' | 'off'>(autoPresent ? 'pending' : 'off');
  useEffect(() => {
    if (autoPresentRef.current === 'pending' && !loadingProject) {
      if (!html) {
        autoPresentRef.current = 'off';
        return;
      }
      if (fullscreen) autoPresentRef.current = 'playing';
      else enterFullscreen();
    } else if (autoPresentRef.current === 'playing' && !fullscreen) {
      autoPresentRef.current = 'off';
      navigate('/');
    }
  }, [loadingProject, html, fullscreen]);

  // 从任务通知跳转：切到对应页和面板，随后还原地址，以便下次点击仍能触发
  useEffect(() => {
    if (!focus || loadingProject) return;
    initSlideRef.current = focus.page;
    goSlide(focus.page);
    setRightTab(focus.tab);
    window.location.replace(`#/canvas/${projectId}`);
  }, [focus?.tab, focus?.page, loadingProject]);

  const openSaveTplModal = () => {
    setExportOpen(false);
    setSaveTplName((title || '自定义模板').slice(0, 40));
    setSaveTplCat('自定义');
    setSaveTplDesc('');
    setSaveTplTo('');
    setSaveTplOpen(true);
    if (isAdmin) void api.templates().then((l) => setDefaultTpls(l.filter((t) => t.shared).map((t) => ({ value: t.id, label: `更新默认模板「${t.name}」` }))), toastError);
  };

  const submitSaveTpl = async () => {
    if (savingTpl || !saveTplName.trim()) return;
    setSavingTpl(true);
    try {
      // 先确保最新编辑已持久化再保存模板
      if (html) {
        await api.canvasSave(projectId, {
          title: latestStateRef.current.title,
          html: latestStateRef.current.html,
          headCss: latestStateRef.current.headCss,
          slideCount: latestStateRef.current.slideCount,
          notes: latestStateRef.current.notes,
          messages: latestStateRef.current.messages,
        });
        setSavedFlag(true);
      }
      const saved = await api.saveProjectAsTemplate(projectId, {
        name: saveTplName.trim(),
        category: saveTplCat.trim() || '自定义',
        description: saveTplDesc.trim() || undefined,
      });
      if (saveTplTo) {
        const n = await api.replaceTemplate(saved.id, saveTplTo);
        setSaveTplOpen(false);
        toast(`已更新「${n.name}」，所有人现在用的都是新版`);
        return;
      }
      setSaveTplOpen(false);
      toast(`已存到我的模板「${saved.name}」，在首页输入 @ 就能用`);
    } catch (e) {
      toastError(e);
    } finally {
      setSavingTpl(false);
    }
  };

  const selectPresentMotion = (next: PresentMotion) => {
    setPresentMotion(next);
    setMotionOpen(false);
    sendToIframe({ type: 'pptw:set-motion', motion: next });
    void api.canvasUpdateShare(projectId, { motion: next }).catch(() => {});
  };

  const cyclePresentMotion = () => {
    const order: PresentMotion[] = ['stagger', 'fade', 'slide', 'zoom', 'none'];
    const next = order[(order.indexOf(presentMotion) + 1) % order.length];
    selectPresentMotion(next);
  };

  // 外层窗口键盘上下/左右/PageUp/PageDown 翻页（点击缩略图或空白区域时同样生效，输入框内不拦截）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (fullscreen && e.key === 'Escape') {
        e.preventDefault();
        exitFullscreen();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'PageDown' || (fullscreen && (e.key === ' ' || e.key === 'Enter'))) {
        if (currentSlide < Math.max(slideCount - 1, generating && generatingTarget?.mode === 'append' ? generatingTarget.slideIndex : 0)) {
          e.preventDefault();
          goSlideRef.current(currentSlide + 1);
        }
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'PageUp' || (fullscreen && e.key === 'Backspace')) {
        if (currentSlide > 0) {
          e.preventDefault();
          goSlideRef.current(currentSlide - 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentSlide, slideCount, generating, generatingTarget, fullscreen]);

  const toggleDarkStage = () => {
    setDarkStage((v) => {
      const next = !v;
      sendToIframe({ type: 'pptw:set-dark', dark: next });
      return next;
    });
  };

  const applyZoom = (nextZoom: number | null) => {
    setZoom(nextZoom);
    sendToIframe({ type: 'pptw:set-zoom', zoom: nextZoom });
  };

  // 实时更新选中元素 CSS 样式
  const updateElStyle = (patch: Record<string, string | null>) => {
    if (!selected) return;
    sendToIframe({ type: 'pptw:update-style', style: patch });
  };

  // 页面编排（上移/下移/复制/删除）
  const commitSlidesMutation = (nextSlides: string[], focusIdx: number, versionMeta?: { prompt: string; summary: string }) => {
    setReviews({}); // 页序可能变化，旧评审不再对应
    const nextHtml = nextSlides.join('\n\n');
    const nextCount = nextSlides.length;
    setHtml(nextHtml);
    setSlideCount(nextCount);
    const safeFocus = Math.max(0, Math.min(nextCount - 1, focusIdx));
    setCurrentSlide(safeFocus);
    initSlideRef.current = safeFocus;
    setSelected(null);
    docHtmlRef.current = { html: nextHtml, headCss };
    setDocEpoch((n) => n + 1);
    pushHistory({ html: nextHtml, headCss, slideCount: nextCount });
    schedulePersist(nextHtml, headCss, nextCount, {
      recordVersion: versionMeta ? { action: 'patch', ...versionMeta } : undefined,
    });
  };

  const handleMoveSlide = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= slideHtmlList.length) return;
    const next = [...slideHtmlList];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    const nextNotes = [...notes];
    const [movedNote] = nextNotes.splice(idx, 1);
    nextNotes.splice(target, 0, movedNote ?? '');
    setNotes(nextNotes);
    commitSlidesMutation(next, target);
  };

  const handleDuplicateSlide = (idx: number) => {
    if (!slideHtmlList[idx]) return;
    const next = [...slideHtmlList];
    next.splice(idx + 1, 0, slideHtmlList[idx]);
    const nextNotes = [...notes];
    nextNotes.splice(idx + 1, 0, notes[idx] ?? '');
    setNotes(nextNotes);
    commitSlidesMutation(next, idx + 1, { prompt: `复制第 ${idx + 1} 页`, summary: `复制页面 · 共 ${next.length} 页` });
    toast(`已复制第 ${idx + 1} 页`);
  };

  const handleDeleteSlide = async (idx: number) => {
    if (slideHtmlList.length <= 1) return;
    const ok = await confirmDialog({
      title: '删除幻灯片',
      message: `确定删除第 ${idx + 1} 页幻灯片？删除后仍可在「流水线」或撤销栈中恢复。`,
    });
    if (!ok) return;
    const next = slideHtmlList.filter((_, i) => i !== idx);
    const nextNotes = notes.filter((_, i) => i !== idx);
    setNotes(nextNotes);
    commitSlidesMutation(next, Math.min(idx, next.length - 1), {
      prompt: `删除第 ${idx + 1} 页`,
      summary: `删除页面 · 共 ${next.length} 页`,
    });
    toast(`已删除第 ${idx + 1} 页`);
  };

  const handleTriggerRedrawSlide = (idx: number) => {
    goSlide(idx);
    setRightTab('ai');
    setChatScope('replace');
    setChatInput(`第 ${idx + 1} 页重新生成，优化视觉排版与层次`);
    requestAnimationFrame(() => chatTextareaRef.current?.focus());
  };

  const patchReview = (page: number, patch: Partial<PageReview>) =>
    setReviews((all) => (all[page] ? { ...all, [page]: { ...all[page], ...patch } } : all));

  const handleReviewSlide = async () => {
    if (generating || review?.loading || !html) return;
    const page = currentSlide;
    const id = Date.now();
    setRightTab('review');
    setSelected(null);
    sendToIframe({ type: 'pptw:clear-select' });
    setReviews((all) => ({ ...all, [page]: { id, loading: true, picked: [], pageHtml: slideHtmlList[page] } }));
    // 评审期间可以翻页或离开，进度和结果由页仔播报
    const task = `review-${projectId}-${page}`;
    const nav = { route: `/canvas/${projectId}/review/${page + 1}`, actionLabel: '查看评审' };
    petTaskStart(task, `评审第 ${page + 1} 页`, 'AI 正在看这一页的画面', null, nav);
    // 等待期间页面被重绘或移动，记录会被清除，迟到的结果不再写回
    const settle = (patch: Partial<PageReview>) => {
      if (getReviews(projectId)[page]?.id !== id) {
        petTaskError(task, `第 ${page + 1} 页评审`, '页面在评审期间改动过，请重新评审', nav);
        return false;
      }
      setReviews((all) => ({ ...all, [page]: { ...all[page], loading: false, ...patch } }));
      return true;
    };
    try {
      // 刚打开页面就点评审时，画布可能还在加载（图标字体来自外网，慢时要十几秒）
      for (let i = 0; !runtimeRef.current && i < 300; i++) await new Promise((r) => setTimeout(r, 100));
      if (!runtimeRef.current) throw new Error('画布还没有加载好，请稍后重新评审');
      const targets = runtimeRef.current.collectReviewTargets();
      const image = await runtimeRef.current!.snapshotCurrentSlide();
      const res = await api.canvasReview(projectId, {
        image,
        pageNumber: page + 1,
        total: Math.max(slideCount, page + 1),
        knownIssues: slideIssues.map((x) => x.label.slice(0, 200)),
        elements: targets,
      });
      const ok = settle({
        data: res.review,
        boxes: res.review.issues.map((x) => resolveReviewBoxes(x, targets)),
        usage: res.usage,
        picked: defaultPicks(res.review.issues),
      });
      const n = res.review.issues.filter((x) => !isUpgrade(x)).length;
      const more = res.review.issues.length - n;
      if (ok) petTaskDone(task, `第 ${page + 1} 页审好了`, `${more ? `${more} 条美化建议，` : ''}${n ? `${n} 处问题` : '没有明显问题'}`, nav);
    } catch (e) {
      const msg = (e as Error).message || '评审失败';
      if (settle({ error: msg })) {
        petTaskError(task, `第 ${page + 1} 页评审`, msg, nav);
        toastError(e);
      }
    }
  };

  const runReviewFix = async (page: number, prompt: string) => {
    // 让模型看着现在的画面改；截图失败不影响修改
    const fixImage = page === currentSlide ? await runtimeRef.current?.snapshotCurrentSlide().catch(() => undefined) : undefined;
    setRightTab('ai'); // 修改过程在对话里展示
    await runGenerate(prompt, {
      currentHtml: html || undefined,
      currentHeadCss: headCss || undefined,
      target: { mode: 'replace', slideIndex: page },
      fixPage: page + 1,
      fixImage,
    });
  };

  /** 按原样重来：保留当时的附件、目标页和大纲进度 */
  const retryFailedTask = (t: CanvasTask) => {
    setMessages((prev) => prev.filter((m) => m.id !== t.userMsg.id));
    if (t.kind === 'outline' && t.target.mode !== 'full' && outline) {
      void runOutline(t.target.slideIndex, outline, html, headCss, t.toEnd);
      return;
    }
    void runGenerate(t.userMsg.content, {
      currentHtml: html || undefined,
      currentHeadCss: headCss || undefined,
      extraImageUrls: t.userMsg.images,
      extraFileNames: t.userMsg.files,
      target: t.target,
      fixPage: t.fixPage,
    });
  };

  const retryMessage = (m: HtmlCanvasMessage) => {
    if (failedTask?.userMsg.id === m.id) return retryFailedTask(failedTask);
    const fix = m.content.match(REVIEW_FIX_RE);
    void (fix ? runReviewFix(Number(fix[1]) - 1, m.content) : submitChatFollowup(m.content));
  };

  const handleFixReview = () => {
    if (!review?.data || !review.picked.length || generating) return;
    const list = review.data.issues.filter((_, i) => review.picked.includes(i));
    void runReviewFix(currentSlide, buildFixPrompt(currentSlide + 1, list));
  };

  const handleFixLocalIssues = () => {
    if (!slideIssues.length || generating) return;
    void runReviewFix(currentSlide, buildFixPrompt(currentSlide + 1, slideIssues.map((x) => ({ severity: 'high', title: x.label, detail: '', fix: x.fix }))));
  };

  const handleTriggerAppendSlide = () => {
    setRightTab('ai');
    setChatScope('append');
    setChatInput(`继续生成第 ${slideCount + 1} 页，`);
    requestAnimationFrame(() => chatTextareaRef.current?.focus());
  };

  // Undo / Redo
  const canUndo = historyIdx > 0;
  const canRedo = historyIdx >= 0 && historyIdx < history.length - 1;

  const applySnapshot = useCallback(
    (snap: HistorySnapshot, nextIdx: number) => {
      setHistoryIdx(nextIdx);
      setHtml(snap.html);
      setHeadCss(snap.headCss);
      setSlideCount(snap.slideCount);
      setSelected(null);
      docHtmlRef.current = { html: snap.html, headCss: snap.headCss };
      initSlideRef.current = Math.min(currentSlide, Math.max(0, snap.slideCount - 1));
      setDocEpoch((n) => n + 1);
      schedulePersist(snap.html, snap.headCss, snap.slideCount);
    },
    [currentSlide, schedulePersist],
  );

  const handleUndo = () => {
    if (canUndo) applySnapshot(history[historyIdx - 1], historyIdx - 1);
  };
  const handleRedo = () => {
    if (canRedo) applySnapshot(history[historyIdx + 1], historyIdx + 1);
  };

  // 剪贴板贴图通用处理
  const extractPastedFiles = (e: React.ClipboardEvent, onAdd: (files: File[]) => void) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const raw: File[] = [];
    const seen = new Set<string>();
    const push = (f: File | null) => {
      if (!f || f.size === 0) return;
      const k = `${f.name}:${f.size}:${f.type}`;
      if (seen.has(k)) return;
      seen.add(k);
      raw.push(f);
    };
    if (cd.items?.length) {
      for (const it of Array.from(cd.items)) if (it.kind === 'file') push(it.getAsFile());
    }
    if (cd.files?.length) {
      for (const f of Array.from(cd.files)) push(f);
    }
    if (!raw.length) return;
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const normalized = raw.map((f, idx) => {
      const generic = f.type.startsWith('image/') && (!f.name || /^image\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
      if (!generic) return f;
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      return new File([f], `粘贴图片_${stamp}_${idx + 1}.${ext}`, { type: f.type, lastModified: Date.now() });
    });
    onAdd(normalized);
    toast(`已粘贴 ${normalized.length} 份素材`);
    if (!cd.getData('text/plain')?.trim()) e.preventDefault();
  };

  // 提交选中元素的局部 AI 精改（「请描述更改 ↑」）
  const submitElementPatch = async () => {
    if (!selected || !patchInput.trim() || patching) return;
    setPatching(true);
    try {
      let extraImageUrls: string[] = [];
      if (patchFiles.length > 0) {
        const up = await api.uploadFiles(projectId, patchFiles, 'ref');
        extraImageUrls = up
          .filter((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x && x.kind === 'image')
          .map((x) => x.url);
      }
      const res = await api.canvasPatchElement(projectId, {
        slideHtml: selected.slideHtml,
        elementHtml: selected.outerHtml,
        elementLabel: selected.label,
        instruction: patchInput.trim(),
        extraImageUrls,
      });
      pendingPatchMetaRef.current = {
        instruction: patchInput.trim(),
        label: selected.label,
        ...(extraImageUrls.length ? { images: extraImageUrls } : {}),
      };
      sendToIframe({
        type: 'pptw:apply-patch',
        mode: res.mode,
        elId: selected.elId,
        html: res.html,
      });
      setPatchInput('');
      setPatchFiles([]);
      setSelected(null);
      const usageSuffix = res.usage ? `（${fmtUsageInline(res.usage)}）` : '';
      toast(`${res.mode === 'slide' ? '已联动更新当前整页' : `已精准修改「${selected.label}」`}${usageSuffix}`);
    } catch (e) {
      toastError(e);
    } finally {
      setPatching(false);
    }
  };

  // 插入本地图片到当前画布 / 替换选中图片或 SVG
  const handleUploadInsertImage = async (files: FileList | null, mode: 'insert' | 'replace') => {
    if (!files?.length) return;
    try {
      const up = await api.uploadFiles(projectId, [files[0]], 'ref');
      const ok = up.find((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x);
      if (!ok) {
        toastError(new Error('图片上传失败'));
        return;
      }
      if (mode === 'replace' && selected) {
        pendingPatchMetaRef.current = { instruction: `替换「${selected.label}」为本地图片`, label: selected.label, images: [ok.url] };
        sendToIframe({ type: 'pptw:replace-image', src: ok.url });
        toast('已替换图片');
      } else {
        sendToIframe({ type: 'pptw:insert-el', kind: 'image', src: ok.url, alt: ok.filename });
        toast('已插入图片到当前页');
      }
    } catch (e) {
      toastError(e);
    }
  };

  const handleGenerateImageVariants = async () => {
    if (!selected || aiImgLoading) return;
    const prompt = aiImgPrompt.trim() || `为幻灯片「${title}」生成一张精致的高清配图素材，延续当前演示文稿的配色与科技质感`;
    setAiImgLoading(true);
    setAiImgVariants([]);
    try {
      const r = await api.generateAiImageVariants(projectId, {
        prompt,
        count: 3,
        width: Math.max(256, Math.min(1024, Math.round(selected.rect.width * 2))),
        height: Math.max(256, Math.min(1024, Math.round(selected.rect.height * 2))),
        kind: selected.tag === 'i' ? 'icon' : 'illustration',
      });
      setAiImgVariants(r.variants);
    } catch (e) {
      toastError(e);
    } finally {
      setAiImgLoading(false);
    }
  };

  // 右侧 AI 对话提交
  const submitChatFollowup = async (overridePrompt?: string) => {
    if (generating) return;
    const rawText = (overridePrompt ?? chatInput).trim();
    if (!rawText && chatFiles.length === 0) return;

    // 根据选定作用域自动补齐清晰意图前缀（不加任何样式约束）
    let effectivePrompt = rawText || '请结合我新上传的图片与参考资料，更新或补充当前幻灯片内容';
    if (chatScope === 'replace' && !/第\s*\d+\s*页|第[一二三四五六七八九十]+页/.test(effectivePrompt)) {
      effectivePrompt = `第 ${currentSlide + 1} 页：${effectivePrompt}`;
    } else if (chatScope === 'append' && !/追加|继续生成|新增|下一页|第\s*\d+\s*页/.test(effectivePrompt)) {
      effectivePrompt = `继续生成第 ${slideCount + 1} 页：${effectivePrompt}`;
    } else if (chatScope === 'full' && slideCount > 0) {
      effectivePrompt = `所有页面统一修改：${effectivePrompt}`;
    }

    let extraImageUrls: string[] = [];
    let extraFileNames: string[] = [];
    if (chatFiles.length > 0) {
      try {
        const up = await api.uploadFiles(projectId, chatFiles, 'ref');
        const errs = up.filter((x) => 'error' in x) as { filename: string; error: string }[];
        if (errs.length) toastError(new Error(errs.map((e) => `${e.filename}：${e.error}`).join('；')));
        extraImageUrls = up
          .filter((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x && x.kind === 'image')
          .map((x) => x.url);
        extraFileNames = up
          .filter((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x && x.kind !== 'image')
          .map((x) => x.filename);
      } catch (e) {
        toastError(e);
        return;
      }
    }
    if (!overridePrompt) setChatInput('');
    setChatFiles([]);

    // 与服务端共用同一份意图识别，确保生成期间可随时切换查看其他页
    const existingLen = slideHtmlList.length;
    const intent = detectCanvasIntent(effectivePrompt, existingLen, currentSlide);
    const target: { mode: 'append' | 'replace'; slideIndex: number } | { mode: 'full' } =
      intent.mode === 'append'
        ? { mode: 'append', slideIndex: existingLen }
        : intent.mode === 'full' || intent.mode === 'deck'
          ? { mode: 'full' }
          : { mode: 'replace', slideIndex: intent.pageNumber - 1 };

    await runGenerate(effectivePrompt, {
      currentHtml: html || undefined,
      currentHeadCss: headCss || undefined,
      extraImageUrls,
      extraFileNames,
      target,
    });
  };

  // 演讲稿更新与拖拽调高
  const handleNoteChange = (val: string) => {
    const next = [...notes];
    while (next.length <= currentSlide) next.push('');
    next[currentSlide] = val;
    setNotes(next);
    if (html) schedulePersist(html, headCss, slideCount || 1, { notes: next });
  };

  const toggleNotes = () => {
    setNotesOpen((v) => {
      const next = !v;
      try { localStorage.setItem('pptw:hcNotesOpen', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const startResizeNotes = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = notesHeight;
    let latestH = startH;
    const onMove = (ev: MouseEvent) => {
      latestH = Math.max(72, Math.min(300, startH + (startY - ev.clientY)));
      setNotesHeight(latestH);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('pptw:hcNotesHeight', String(latestH)); } catch { /* ignore */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startResizeRight = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = rightWidth;
    let latestW = startW;
    const onMove = (ev: MouseEvent) => {
      latestW = Math.max(360, Math.min(620, startW + (startX - ev.clientX)));
      setRightWidth(latestW);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('pptw:hcRightWidth', String(latestW)); } catch { /* ignore */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleGenerateNotes = async (mode: 'single' | 'all') => {
    if (!html || noteGenMode) return;
    const page = currentSlide;
    const written = notes.filter((n) => n.trim()).length;
    if (mode === 'all' && written) {
      const ok = await confirmDialog({
        title: '重写整份讲稿？',
        message: `已有 ${written} 页写了讲稿，重写后会被新的内容替换。`,
        confirmText: '重写整份',
        icon: 'wand',
        danger: false,
      });
      if (!ok) return;
    }
    setNoteGenMode(mode);
    try {
      const res = await api.canvasGenerateNotes(projectId, {
        mode,
        slideIndex: page,
        slidesHtml: html,
        existingNotes: notes,
        instruction: noteGuidance.trim() || undefined,
        audience: noteAudience,
      });
      // 单页只换这一页，等待期间在别的页手写的内容不受影响
      setNotes((prev) => (mode === 'all' ? res.notes : res.notes.map((n, i) => (i === page ? n : prev[i] ?? n))));
      setSavedFlag(true);
      const usageSuffix = res.usage ? `（${fmtUsageInline(res.usage)}）` : '';
      toast(`${mode === 'all' ? `已写好全部 ${res.notes.length} 页讲稿` : `已写好第 ${page + 1} 页讲稿`}${usageSuffix}`);
    } catch (e) {
      toastError(e);
    } finally {
      setNoteGenMode(null);
    }
  };

  // 版本回退
  const handleRestoreVersion = async (ver: HtmlCanvasVersion) => {
    if (generating || restoringId) return;
    setRestoringId(ver.id);
    try {
      const res = await api.canvasRestoreVersion(projectId, ver.id);
      const nextCss = res.htmlDeck.headCss || '';
      setHtml(res.htmlDeck.html);
      setHeadCss(nextCss);
      setSlideCount(res.htmlDeck.slideCount || 1);
      setActiveVersionId(res.htmlDeck.activeVersionId);
      if (res.htmlDeck.versions) setVersions(res.htmlDeck.versions);
      const nextIdx = Math.min(currentSlide, Math.max(0, (res.htmlDeck.slideCount || 1) - 1));
      setCurrentSlide(nextIdx);
      initSlideRef.current = nextIdx;
      setSelected(null);
      docHtmlRef.current = { html: res.htmlDeck.html, headCss: nextCss };
      setDocEpoch((n) => n + 1);
      pushHistory({ html: res.htmlDeck.html, headCss: nextCss, slideCount: res.htmlDeck.slideCount || 1 });
      toast(`已回退至 V${ver.version}`);
    } catch (e) {
      toastError(e);
    } finally {
      setRestoringId(null);
    }
  };

  // 导出动作
  const handleTransferToWorkbench = async () => {
    if (!html || exporting) return;
    setExportOpen(false);
    setExporting('workbench');
    try {
      const deck = await convertHtmlSlidesToDeck(html, headCss, { projectId, title, notes });
      await api.canvasToDeck(projectId, deck);
      toast('已转换为矢量画布，正在打开经典工作台…');
      navigate(`/p/${projectId}`);
    } catch (e) {
      toastError(e);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPptx = async () => {
    if (!html || exporting) return;
    setExportOpen(false);
    setExporting('pptx');
    try {
      const deck = await convertHtmlSlidesToDeck(html, headCss, { projectId, title, notes });
      const { blob, filename, warning } = await api.exportCustomDeckPptx(projectId, deck, title);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(warning ? `已导出 PPTX（提示：${warning}）` : '已导出可编辑 PPTX 文件（含演讲者备注）');
    } catch (e) {
      toastError(e);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = () => {
    if (!html) return;
    setExportOpen(false);
    const fullDoc = buildStandaloneExportHtml(html, headCss, title, true);
    const w = window.open('', '_blank', 'width=1320,height=780');
    if (!w) {
      toastError(new Error('浏览器拦截了打印窗口，请允许弹窗后重试'));
      return;
    }
    w.document.open();
    w.document.write(fullDoc);
    w.document.close();
  };

  const handleExportHtml = () => {
    if (!html) return;
    setExportOpen(false);
    const fullDoc = buildStandaloneExportHtml(html, headCss, title, false);
    const blob = new Blob([fullDoc], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(title || 'presentation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('已下载独立 HTML 幻灯片');
  };

  // 计算悬浮气泡「请描述更改 ↑」相对舞台的位置
  const popoverPos = useMemo(() => {
    if (!selected || !stageRef.current) return null;
    const sw = stageRef.current.clientWidth || 960;
    const sh = stageRef.current.clientHeight || 560;
    const ox = iframeRef.current?.offsetLeft ?? 0;
    const oy = iframeRef.current?.offsetTop ?? 0;
    const popW = Math.min(430, sw - 24);
    const popH = 92;
    const elLeft = ox + selected.rect.left;
    const elTop = oy + selected.rect.top;
    const rawLeft = elLeft + Math.min(selected.rect.width * 0.15, 90);
    const left = Math.max(12, Math.min(sw - popW - 12, rawLeft));
    const belowTop = elTop + selected.rect.height + 10;
    const top = belowTop + popH <= sh - 8 ? belowTop : Math.max(12, elTop - popH - 10);
    return { left, top, width: popW };
  }, [selected]);

  if (loadingProject) {
    return (
      <div className="hc-wb-shell">
        <div className="hc-aurora-stage" style={{ minHeight: '100vh' }}>
          <div className="hc-aurora-sweep" />
          <div className="hc-loader-pill">正在加载工作台…</div>
        </div>
      </div>
    );
  }

  const cs = selected?.computedStyle;
  const curNote = notes[currentSlide] ?? '';
  const isViewingLoadingSlide =
    generating &&
    (!html ||
      !generatingTarget ||
      generatingTarget.mode === 'full' ||
      generatingTarget.slideIndex === currentSlide);
  const totalDisplaySlides =
    generating && generatingTarget?.mode === 'append'
      ? Math.max(slideHtmlList.length + 1, generatingTarget.slideIndex + 1)
      : Math.max(1, slideCount);

  return (
    <div className={`hc-wb-shell ${fullscreen ? 'is-fullscreen' : ''}`}>
      {/* ---------------- 顶部工作台主栏 ---------------- */}
      {!fullscreen ? (
        <header className="hc-wb-topbar">
          <div className="hc-wb-top-left">
            <button type="button" className="btn ghost sm" onClick={() => navigate('/')} title="返回项目画廊">
              <Icon name="arrowLeft" size={14} />
              项目
            </button>
            <span className="hc-wb-mark">
              <Icon name="workbenchMark" size={16} />
            </span>
            {editingTitle ? (
              <input
                className="hc-title-input"
                value={title}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => {
                  setEditingTitle(false);
                  if (html) schedulePersist(html, headCss, slideCount || 1, { title });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setEditingTitle(false);
                    if (html) schedulePersist(html, headCss, slideCount || 1, { title });
                  }
                }}
              />
            ) : (
              <button type="button" className="hc-title-btn" onClick={() => setEditingTitle(true)} title="点击重命名">
                {title}
              </button>
            )}
            <span className={`hc-wb-save-pill ${saving ? 'saving' : savedFlag ? 'saved' : ''}`}>
              <i />
              {saving ? '保存中…' : savedFlag ? '已保存' : '未保存'}
            </span>
            {modelLabel ? <span className="hc-model-chip">{modelLabel}</span> : null}
            {outline?.slides?.length ? (
              queueRunning ? (
                <button type="button" className="hc-queue-pill running" onClick={() => void stopTask('已暂停，可随时点「继续逐页生成」')} title="点击暂停逐页生成队列">
                  <Icon name="loader" size={12} />
                  <span>
                    逐页创作 {Math.min(slideHtmlList.length + 1, outline.slides.length)} / {outline.slides.length} · 暂停
                  </span>
                </button>
              ) : slideHtmlList.length < outline.slides.length ? (
                <button
                  type="button"
                  className="hc-queue-pill paused"
                  disabled={generating}
                  onClick={() => void runOutline(slideHtmlList.length, outline, html, headCss, true)}
                  title="从剩余大纲继续自动逐页创作"
                >
                  <Icon name="sparkles" size={12} />
                  <span>继续逐页生成（剩 {outline.slides.length - slideHtmlList.length} 页）</span>
                </button>
              ) : null
            ) : null}
          </div>

          <div className="hc-wb-top-right">
            <button type="button" className="hc-icon-btn" onClick={handleUndo} disabled={!canUndo || generating} title="撤销">
              <Icon name="undo" size={16} />
            </button>
            <button type="button" className="hc-icon-btn" onClick={handleRedo} disabled={!canRedo || generating} title="重做">
              <Icon name="redo" size={16} />
            </button>
            <span className="hc-top-sep" />
            <ThemeSwitcher />
            <div className="hc-export-wrap" ref={motionWrapRef}>
              <button
                type="button"
                className="btn ghost sm"
                disabled={!html || generating}
                onClick={() => setMotionOpen((o) => !o)}
                title="配置演示翻页与元素入场动画（本地演示与分享链接同步生效）"
              >
                <Icon name="sparkles" size={13} />
                动效：
                {presentMotion === 'stagger'
                  ? '错峰'
                  : presentMotion === 'fade'
                    ? '淡入'
                    : presentMotion === 'slide'
                      ? '推入'
                      : presentMotion === 'zoom'
                        ? '聚焦'
                        : '关闭'}
                <Icon name="chevronDown" size={12} />
              </button>
              {motionOpen ? (
                <div className="hc-export-menu" style={{ minWidth: 230 }}>
                  {(
                    [
                      ['stagger', '错峰浮现（推荐）', '标题与卡片按 75ms 递进浮现'],
                      ['fade', '轻盈淡入', '整页柔和缩放淡入切换'],
                      ['slide', '横向推入', '现代幻灯片左右平顺推入'],
                      ['zoom', '景深聚焦', '轻柔放大景深聚焦过渡'],
                      ['none', '关闭动效', '瞬间切换，无过渡动画'],
                    ] as const
                  ).map(([k, label, desc]) => (
                    <button
                      key={k}
                      type="button"
                      className={presentMotion === k ? 'active' : ''}
                      onClick={() => selectPresentMotion(k)}
                    >
                      <Icon name={presentMotion === k ? 'check' : 'sparkles'} size={14} />
                      <div>
                        <b>{label}</b>
                        <span>{desc}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="btn ghost sm"
              disabled={!html || generating}
              onClick={openSaveTplModal}
              title="将当前 PPT 的视觉风格、版式结构与素材存为模板，下次 @ 直接复用"
            >
              <Icon name="navTemplates" size={13} />
              存为模板
            </button>
            <button type="button" className="btn ghost sm" disabled={!html || generating} onClick={() => setShareOpen(true)} title="生成只读在线演示分享链接（拿链接即可大屏/手机演示）">
              <Icon name="share" size={13} />
              分享
            </button>
            <button type="button" className="btn ghost sm" disabled={!html || generating} onClick={enterFullscreen} title="全屏演示（单击/滚轮/方向键翻页，Esc 退出）">
              <Icon name="play" size={13} />
              演示
            </button>

            <div className="hc-export-wrap" ref={exportWrapRef}>
              <button
                type="button"
                className="btn primary sm"
                disabled={!html || generating || !!exporting}
                onClick={() => setExportOpen((o) => !o)}
              >
                <Icon name="download" size={14} />
                {exporting === 'pptx' ? '转换 PPTX…' : exporting === 'workbench' ? '转换中…' : '导出'}
                <Icon name="chevronDown" size={12} />
              </button>
              {exportOpen ? (
                <div className="hc-export-menu">
                  <button type="button" onClick={handleExportPptx}>
                    <Icon name="slides" size={15} />
                    <div>
                      <b>PPTX（可编辑演示文稿）</b>
                      <span>提取文字、卡片、演讲稿与高清 SVG 贴图</span>
                    </div>
                  </button>
                  <button type="button" onClick={handleExportPdf}>
                    <Icon name="fileText" size={15} />
                    <div>
                      <b>PDF（1:1 像素保真）</b>
                      <span>按 1280×720 原样打印/另存为 PDF</span>
                    </div>
                  </button>
                  <button type="button" onClick={handleExportHtml}>
                    <Icon name="code" size={15} />
                    <div>
                      <b>独立 HTML 幻灯片</b>
                      <span>单文件离线可演示，保留动效与翻页</span>
                    </div>
                  </button>
                  <button type="button" onClick={openSaveTplModal}>
                    <Icon name="navTemplates" size={15} />
                    <div>
                      <b>保存为可复用模板</b>
                      <span>沉淀封面、内页版式与素材到模板库，首页 @ 直接调用</span>
                    </div>
                  </button>
                  <button type="button" onClick={handleTransferToWorkbench}>
                    <Icon name="sliders" size={15} />
                    <div>
                      <b>转入经典矢量工作台</b>
                      <span>将页面转为独立矢量对象做深度拖拽精排</span>
                    </div>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>
      ) : null}

      {/* ---------------- 轻量化快捷格式化工具条（实时操控选中元素） ---------------- */}
      {!fullscreen ? (
        <div className="hc-wb-ribbon">
          <div className="hc-rib-group">
            <button type="button" className="hc-rib-btn" disabled={!html || generating} onClick={() => sendToIframe({ type: 'pptw:insert-el', kind: 'text' })} title="向当前页插入可编辑文本框">
              <Icon name="type" size={14} />
              <span>文本框</span>
            </button>
            <button type="button" className="hc-rib-btn" disabled={!html || generating} onClick={() => insertImgFileRef.current?.click()} title="向当前页插入本地图片">
              <Icon name="image" size={14} />
              <span>插入图片</span>
            </button>
            <input
              ref={insertImgFileRef}
              type="file"
              hidden
              accept="image/*"
              onChange={(e) => {
                void handleUploadInsertImage(e.target.files, 'insert');
                e.target.value = '';
              }}
            />
          </div>

          <span className="hc-rib-sep" />

          <div className="hc-rib-group">
            <button
              type="button"
              className="hc-rib-ico"
              disabled={!selected || !cs}
              onClick={() => cs && updateElStyle({ fontSize: `${Math.max(10, cs.fontSize - 2)}px` })}
              title="缩小字号"
            >
              A-
            </button>
            <span className="hc-rib-val">{cs ? `${cs.fontSize}px` : '—'}</span>
            <button
              type="button"
              className="hc-rib-ico"
              disabled={!selected || !cs}
              onClick={() => cs && updateElStyle({ fontSize: `${Math.min(72, cs.fontSize + 2)}px` })}
              title="增大字号"
            >
              A+
            </button>
            <button
              type="button"
              className={`hc-rib-ico ${cs?.bold ? 'active' : ''}`}
              disabled={!selected || !cs}
              onClick={() => cs && updateElStyle({ fontWeight: cs.bold ? '400' : '700' })}
              title="加粗"
            >
              <b>B</b>
            </button>
            <button
              type="button"
              className={`hc-rib-ico ${cs?.italic ? 'active' : ''}`}
              disabled={!selected || !cs}
              onClick={() => cs && updateElStyle({ fontStyle: cs.italic ? 'normal' : 'italic' })}
              title="斜体"
            >
              <i>I</i>
            </button>
            <button
              type="button"
              className={`hc-rib-ico ${cs?.underline ? 'active' : ''}`}
              disabled={!selected || !cs}
              onClick={() => cs && updateElStyle({ textDecoration: cs.underline ? 'none' : 'underline' })}
              title="下划线"
            >
              <u>U</u>
            </button>
            <label className={`hc-rib-color ${!selected ? 'disabled' : ''}`} title="文字颜色">
              <span>A</span>
              <i style={{ background: cs?.color || '#0f172a' }} />
              <input
                type="color"
                disabled={!selected}
                value={cs?.color || '#0f172a'}
                onChange={(e) => updateElStyle({ color: e.target.value })}
              />
            </label>
            <label className={`hc-rib-color ${!selected ? 'disabled' : ''}`} title="背景填充色">
              <Icon name="palette" size={13} />
              <i style={{ background: cs?.backgroundColor || '#ffffff' }} />
              <input
                type="color"
                disabled={!selected}
                value={cs?.backgroundColor || '#ffffff'}
                onChange={(e) => updateElStyle({ backgroundColor: e.target.value })}
              />
            </label>
          </div>

          <span className="hc-rib-sep" />

          <div className="hc-rib-group">
            {(['left', 'center', 'right'] as const).map((al) => (
              <button
                key={al}
                type="button"
                className={`hc-rib-ico ${cs?.textAlign === al ? 'active' : ''}`}
                disabled={!selected || !cs}
                onClick={() => updateElStyle({ textAlign: al })}
                title={al === 'left' ? '左对齐' : al === 'center' ? '居中对齐' : '右对齐'}
              >
                {al === 'left' ? '≡' : al === 'center' ? '≣' : '≢'}
              </button>
            ))}
          </div>

          <span className="hc-rib-sep" />

          <div className="hc-rib-group">
            <button
              type="button"
              className="hc-rib-btn"
              disabled={!selected?.hasParent}
              onClick={() => sendToIframe({ type: 'pptw:select-parent' })}
              title="选中外层卡片容器"
            >
              ↑ 选外层
            </button>
            <button
              type="button"
              className="hc-rib-btn"
              disabled={!selected}
              onClick={() => sendToIframe({ type: 'pptw:duplicate-el' })}
              title="复制选中元素"
            >
              <Icon name="copy" size={13} />
              <span>复制</span>
            </button>
            <button
              type="button"
              className="hc-rib-btn danger"
              disabled={!selected}
              onClick={() => sendToIframe({ type: 'pptw:delete-el' })}
              title="删除选中元素"
            >
              <Icon name="trash" size={13} />
              <span>删除</span>
            </button>
          </div>

          <span style={{ flex: 1 }} />
          {selected ? (
            <button
              type="button"
              className="hc-rib-selected-pill"
              onClick={() => setRightTab('props')}
              title="在右侧属性面板精调样式"
            >
              已选：{selected.label} · 调属性 →
            </button>
          ) : null}
          <button
            type="button"
            className="hc-rib-review"
            disabled={generating || !html}
            onClick={() => (review ? setRightTab('review') : void handleReviewSlide())}
            title={review ? '查看本页评审结果' : 'AI 看这一页的画面，标出问题并给出改法'}
          >
            <Icon name={review?.loading ? 'loader' : 'eye'} size={14} />
            {review?.loading ? '评审中' : review?.data && !review.fixed ? '查看评审' : 'AI 评审'}
          </button>
        </div>
      ) : null}

      {/* ---------------- 主体三栏工作区 ---------------- */}
      <div className="hc-wb-body">
        {/* 左侧：真实 1:1 幻灯片缩略图导航 */}
        {!fullscreen ? (
          <aside className="hc-wb-left" aria-label="幻灯片列表">
            <div className="hc-left-head">
              <Icon name="slides" size={13} />
              <span>幻灯片</span>
              <span className="hc-left-cnt">
                {outline?.slides?.length && outline.slides.length > slideHtmlList.length
                  ? `${slideHtmlList.length}/${outline.slides.length}`
                  : Math.max(0, slideHtmlList.length)}
              </span>
            </div>
            <div className="hc-left-list">
              {slideHtmlList.map((sHtml, idx) => (
                <div key={`${idx}-${sHtml.length}`}>
                  <SlideThumbCard
                    slideHtml={sHtml}
                    headCss={headCss}
                    index={idx}
                    total={slideHtmlList.length}
                    active={idx === currentSlide}
                    disabled={generating}
                    busyLabel={
                      !generating || !generatingTarget
                        ? undefined
                        : generatingTarget.mode === 'full'
                          ? '等待更新'
                          : generatingTarget.mode === 'replace' && generatingTarget.slideIndex === idx
                            ? '正在修改'
                            : undefined
                    }
                    reviewing={Boolean(reviews[idx]?.loading)}
                    hasOutline={Boolean(outline?.slides[idx])}
                    onSelect={() => goSlide(idx)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setThumbMenu({ x: e.clientX, y: e.clientY, index: idx });
                    }}
                    onViewOutline={outline?.slides[idx] ? () => openOutlineModal(idx) : undefined}
                    onMove={(d) => handleMoveSlide(idx, d)}
                    onDuplicate={() => handleDuplicateSlide(idx)}
                    onRedraw={() => handleTriggerRedrawSlide(idx)}
                    onDelete={() => void handleDeleteSlide(idx)}
                  />
                </div>
              ))}
              {outline?.slides?.slice(slideHtmlList.length).map((olSlide, offset) => {
                const idx = slideHtmlList.length + offset;
                const isThisGenerating = generating && !!generatingTarget && generatingTarget.mode !== 'full' && generatingTarget.slideIndex === idx;
                const layoutBadge =
                  olSlide.layout === 'cover'
                    ? '封面'
                    : olSlide.layout === 'closing'
                      ? '封底'
                      : olSlide.layout === 'agenda'
                        ? '目录'
                        : olSlide.layout === 'section'
                          ? '章节'
                          : olSlide.layout === 'two-column'
                            ? '双栏'
                            : olSlide.layout === 'cards'
                              ? '卡片'
                              : olSlide.layout === 'process'
                                ? '流程'
                                : olSlide.layout === 'table'
                                  ? '表格'
                                  : olSlide.layout === 'kpi'
                                    ? '指标'
                                    : '内页';
                return (
                  <div
                    key={`ol-q-${idx}`}
                    className={`hc-thumb-item hc-thumb-pending ${isThisGenerating ? 'hc-thumb-busy' : ''} ${currentSlide === idx ? 'active' : ''}`}
                    onClick={() => {
                      if (isThisGenerating) setCurrentSlide(idx);
                      else openOutlineModal(idx);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setThumbMenu({ x: e.clientX, y: e.clientY, index: idx });
                    }}
                    title="左键查看本页大纲，右键可立即生成或编辑大纲"
                  >
                    <div className="hc-thumb-num">{String(idx + 1).padStart(2, '0')}</div>
                    <div className={`hc-thumb-frame ${isThisGenerating ? 'hc-thumb-loading-frame' : 'hc-thumb-queue-frame'}`}>
                      {isThisGenerating ? <span className="hc-thumb-shimmer" aria-hidden="true" /> : null}
                      <div className="hc-thumb-queue-head">
                        <span className="hc-thumb-layout-tag">{layoutBadge}</span>
                        <span className={`hc-thumb-status-pill ${isThisGenerating ? 'is-gen' : ''}`}>
                          {isThisGenerating ? <Icon name="loader" size={10} /> : <i className="hc-thumb-dot" />}
                          <span>{isThisGenerating ? '创作中' : '排队中'}</span>
                        </span>
                      </div>
                      <div className="hc-thumb-queue-title">{olSlide.title}</div>
                      <div className="hc-thumb-wire" aria-hidden="true">
                        <span className="w1" />
                        <span className="w2" />
                      </div>
                      {isThisGenerating ? <div className="hc-thumb-progress" aria-hidden="true"><i /></div> : null}
                    </div>
                  </div>
                );
              })}
              {generating && generatingTarget?.mode === 'append' && !(outline && generatingTarget.slideIndex < outline.slides.length) ? (
                <div
                  className={`hc-thumb-item hc-thumb-pending ${currentSlide === generatingTarget.slideIndex ? 'active' : ''}`}
                  onClick={() => goSlide(generatingTarget.slideIndex)}
                >
                  <div className="hc-thumb-num">{String(generatingTarget.slideIndex + 1).padStart(2, '0')}</div>
                  <div className="hc-thumb-frame hc-thumb-loading-frame">
                    <span className="hc-thumb-shimmer" aria-hidden="true" />
                    <span className="hc-thumb-loading-label">
                      <Icon name="loader" size={12} />
                      生成中…
                    </span>
                  </div>
                </div>
              ) : null}
              <button
                type="button"
                className="hc-left-add"
                disabled={generating}
                onClick={handleTriggerAppendSlide}
              >
                <Icon name="plus" size={15} />
                <span>AI 追加新页</span>
              </button>
            </div>
          </aside>
        ) : null}

        {/* 中间：原汁原味 HTML 直出画布（不动） + 可拖拽演讲稿 + 底部状态栏 */}
        <main className={`hc-wb-center ${darkStage ? 'dark-stage' : ''}`}>
          {fullscreen ? (
            <div className="hc-fs-bar">
              <div className="hc-pager-pill">
                <button type="button" disabled={currentSlide <= 0} onClick={() => goSlide(currentSlide - 1)}>
                  <Icon name="chevronLeft" size={15} />
                </button>
                <span>{currentSlide + 1} / {Math.max(1, slideCount)}</span>
                <button type="button" disabled={currentSlide >= slideCount - 1} onClick={() => goSlide(currentSlide + 1)}>
                  <Icon name="chevronRight" size={15} />
                </button>
              </div>
              <button
                type="button"
                className="btn sm"
                onClick={cyclePresentMotion}
                title="切换入场动效（错峰 / 淡入 / 推入 / 聚焦 / 关闭）"
              >
                <Icon name="sparkles" size={13} />
                动效：
                {presentMotion === 'stagger'
                  ? '错峰'
                  : presentMotion === 'fade'
                    ? '淡入'
                    : presentMotion === 'slide'
                      ? '推入'
                      : presentMotion === 'zoom'
                        ? '聚焦'
                        : '关闭'}
              </button>
              <button type="button" className="btn sm" onClick={exitFullscreen}>
                <Icon name="minimize" size={14} />
                退出全屏
              </button>
            </div>
          ) : null}

          <div
            className="hc-wb-stage"
            ref={stageRef}
            onWheel={(e) => {
              // 在舞台空白边缘滚轮上下翻页（带 280ms 节流）
              if (e.ctrlKey || e.metaKey) return;
              if (e.target === stageRef.current && Math.abs(e.deltaY) >= 18 && slideCount > 1) {
                const now = Date.now();
                if (now - wheelStampRef.current < 280) return;
                if (e.deltaY > 0 && currentSlide < slideCount - 1) {
                  wheelStampRef.current = now;
                  goSlide(currentSlide + 1);
                } else if (e.deltaY < 0 && currentSlide > 0) {
                  wheelStampRef.current = now;
                  goSlide(currentSlide - 1);
                }
              }
            }}
          >
            {isViewingLoadingSlide ? (
              <div className={`hc-aurora-stage ${html ? 'hc-aurora-overlay' : ''}`}>
                <div className="hc-aurora-sweep" aria-hidden="true" />
                <div className="hc-aurora-skeleton" aria-hidden="true">
                  <div className="sk-row sk-top">
                    <div className="sk-col-lg">
                      <span className="sk-bar w30" />
                      <span className="sk-bar h26 w75" />
                      <span className="sk-bar w90" />
                    </div>
                    <div className="sk-col-sm">
                      <span className="sk-bar w55" />
                      <span className="sk-bar w85" />
                      <span className="sk-bar w70" />
                    </div>
                  </div>
                  <div className="sk-row sk-mid">
                    <div className="sk-card" />
                    <div className="sk-card" />
                    <div className="sk-card" />
                  </div>
                  <div className="sk-row sk-foot">
                    <span className="sk-bar h16 w65" />
                  </div>
                </div>

                <div className="hc-loader-center">
                  <div className="hc-draft-loader" aria-hidden="true">
                    <svg className="hc-draft-svg" viewBox="0 0 128 84" width="128" height="84" fill="none">
                      <defs>
                        <linearGradient id="hcDraftFrame" x1="0" y1="0" x2="128" y2="84" gradientUnits="userSpaceOnUse">
                          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
                          <stop offset="100%" stopColor="#F1F5F9" stopOpacity="0.88" />
                        </linearGradient>
                        <linearGradient id="hcDraftAccent" x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0%" stopColor="#0F766E" />
                          <stop offset="100%" stopColor="#2563EB" />
                        </linearGradient>
                      </defs>
                      <rect x="6" y="6" width="116" height="72" rx="10" fill="url(#hcDraftFrame)" stroke="rgba(15,23,42,0.12)" strokeWidth="1.2" />
                      <rect className="dl-title" x="16" y="16" width="48" height="5.5" rx="2.75" fill="#0F172A" opacity="0.82" />
                      <rect className="dl-sub" x="16" y="25" width="32" height="3" rx="1.5" fill="#64748B" opacity="0.5" />
                      <rect x="16" y="34" width="44" height="34" rx="5" fill="#F8FAFC" stroke="rgba(15,23,42,0.08)" strokeWidth="1" />
                      <rect className="dl-bar b1" x="23" y="52" width="6" height="11" rx="2" fill="#94A3B8" opacity="0.55" />
                      <rect className="dl-bar b2" x="33" y="45" width="6" height="18" rx="2" fill="url(#hcDraftAccent)" opacity="0.82" />
                      <rect className="dl-bar b3" x="43" y="40" width="6" height="23" rx="2" fill="#0F766E" />
                      <rect className="dl-card c1" x="66" y="34" width="46" height="15" rx="4.5" fill="#EFF6FF" stroke="rgba(37,99,235,0.22)" strokeWidth="1" />
                      <rect className="dl-card c2" x="66" y="53" width="46" height="15" rx="4.5" fill="#ECFDF5" stroke="rgba(15,118,110,0.22)" strokeWidth="1" />
                      <line className="dl-scan" x1="16" y1="12" x2="16" y2="72" stroke="url(#hcDraftAccent)" strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
                      <g className="dl-spark">
                        <path d="M0 -5 L1.4 -1.4 L5 0 L1.4 1.4 L0 5 L-1.4 1.4 L-5 0 L-1.4 -1.4 Z" fill="url(#hcDraftAccent)" />
                      </g>
                    </svg>
                  </div>
                  <div className="hc-loader-pill">
                    <span>
                      {streamStatus
                        ? streamStatus
                        : streamChars > 0
                        ? '正在雕琢幻灯片视觉与布局…'
                        : streamThought
                          ? '正在构思画面结构与细节…'
                          : '正在解析参考资料并启动创作…'}
                    </span>
                    {streamThought ? (
                      <button type="button" className="hc-thought-toggle" onClick={() => setShowThought((v) => !v)}>
                        {showThought ? '收起思考' : '查看思考'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="hc-stop-btn"
                      onClick={() => void stopTask('已停止本次生成')}
                    >
                      停止
                    </button>
                  </div>
                  {streamThought && showThought ? (
                    <div className="hc-thought-card">
                      <pre ref={thoughtBoxRef} className="hc-thought-body">{streamThought}</pre>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {html ? (
              <iframe
                key={docEpoch}
                ref={iframeRef}
                className="hc-iframe"
                style={isViewingLoadingSlide ? { visibility: 'hidden' } : undefined}
                title={title}
                sandbox="allow-scripts allow-same-origin"
                srcDoc={iframeSrcDoc}
                onLoad={mountIframeRuntime}
              />
            ) : !isViewingLoadingSlide && failedTask ? (
              <div className="hc-failed">
                <h3>{failedTask.status === 'cancelled' ? '已停止生成' : '这次没有生成出来'}</h3>
                {failedTask.error ? <p className="hc-failed-why">{briefModelError(failedTask.error)}</p> : null}
                <blockquote>{failedTask.userMsg.content}</blockquote>
                <div className="hc-failed-actions">
                  <button type="button" className="btn primary" onClick={() => retryFailedTask(failedTask)}>
                    重新生成
                  </button>
                  {failedTask.kind === 'prompt' ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setRightTab('ai');
                        setChatInput(failedTask.userMsg.content);
                        requestAnimationFrame(() => chatTextareaRef.current?.focus());
                      }}
                    >
                      修改需求
                    </button>
                  ) : null}
                </div>
              </div>
            ) : !isViewingLoadingSlide ? (
              <div className="hc-aurora-stage">
                <div className="hc-aurora-sweep" />
                <div className="hc-loader-pill">准备演示画布…</div>
              </div>
            ) : null}

            {/* 选中任意元素后弹出的「请描述更改 ↑」悬浮气泡（保持原体验不变） */}
            {selected && popoverPos && !isViewingLoadingSlide && !fullscreen ? (
              <div
                className="hc-patch-popover"
                style={{ left: popoverPos.left, top: popoverPos.top, width: popoverPos.width }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="hc-patch-meta">
                  <span className="hc-patch-tag">{selected.label}</span>
                  <span style={{ flex: 1 }} />
                  <div className="hc-patch-actions">
                    {selected.hasParent ? (
                      <button
                        type="button"
                        className="hc-patch-mini-btn"
                        onClick={() => sendToIframe({ type: 'pptw:select-parent' })}
                        title="向上选中外层卡片/容器"
                      >
                        ↑ 选外层
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="hc-patch-mini-btn"
                      onClick={() => setRightTab('props')}
                      title="在右侧调样式"
                    >
                      调属性
                    </button>
                    <button
                      type="button"
                      className="hc-patch-mini-btn"
                      onClick={() => {
                        setSelected(null);
                        sendToIframe({ type: 'pptw:clear-select' });
                      }}
                      title="关闭"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {patchFiles.length > 0 ? (
                  <div className="hc-patch-files">
                    {patchFiles.map((f, i) => (
                      <AttachedChip key={`${f.name}-${i}`} file={f} onRemove={() => setPatchFiles((p) => p.filter((_, idx) => idx !== i))} />
                    ))}
                  </div>
                ) : null}
                <div className="hc-patch-bar">
                  <input
                    ref={patchInputRef}
                    value={patchInput}
                    disabled={patching}
                    onChange={(e) => setPatchInput(e.target.value)}
                    onPaste={(e) => extractPastedFiles(e, (fs) => setPatchFiles((p) => [...p, ...fs]))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void submitElementPatch();
                      } else if (e.key === 'Escape') {
                        setSelected(null);
                        sendToIframe({ type: 'pptw:clear-select' });
                      }
                    }}
                    placeholder="请描述更改"
                  />
                  <button
                    type="button"
                    className="hc-send-circle"
                    disabled={patching || !patchInput.trim()}
                    onClick={() => void submitElementPatch()}
                    title="发送局部修改"
                  >
                    {patching ? <Icon name="loader" size={15} /> : <Icon name="arrowUp" size={16} />}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* 底部讲稿栏：默认为空，按听众生成单页或整份，也可手写；导出 PPTX 时写入备注 */}
          {!fullscreen && notesOpen ? (
            <div className="hc-wb-notes" style={{ height: notesHeight }}>
              <div className="hc-notes-drag" onMouseDown={startResizeNotes} title="拖拽调整讲稿区高度" />
              <div className="hc-notes-bar">
                <span className="hc-notes-label">
                  <Icon name="fileText" size={12} />
                  第 {currentSlide + 1} 页讲稿
                </span>
                <label className="hc-notes-who" title={NOTE_AUDIENCES.find((a) => a.id === noteAudience)?.hint}>
                  讲给
                  <select
                    value={noteAudience}
                    disabled={!!noteGenMode}
                    onChange={(e) => {
                      const next = e.target.value as NoteAudience;
                      setPickedAudience(next);
                      try { localStorage.setItem(noteAudienceKey, next); } catch { /* ignore */ }
                    }}
                  >
                    {NOTE_AUDIENCES.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </label>
                <input
                  className="hc-notes-guide-input"
                  value={noteGuidance}
                  disabled={!!noteGenMode}
                  onChange={(e) => setNoteGuidance(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleGenerateNotes('single');
                    }
                  }}
                  placeholder="补充要求（可不填），如：重点讲成本，控制在半分钟"
                />
                <button
                  type="button"
                  className="hc-notes-ai-btn"
                  disabled={!html || !!noteGenMode || generating}
                  onClick={() => void handleGenerateNotes('single')}
                  title="只写当前这一页"
                >
                  <Icon name={noteGenMode === 'single' ? 'loader' : 'sparkles'} size={12} />
                  {noteGenMode === 'single' ? '生成中…' : curNote.trim() ? '重写本页' : '写本页'}
                </button>
                <button
                  type="button"
                  className="hc-notes-ai-btn ghost"
                  disabled={!html || !!noteGenMode || generating}
                  onClick={() => void handleGenerateNotes('all')}
                  title="一次写完所有页，前后连贯"
                >
                  <Icon name={noteGenMode === 'all' ? 'loader' : 'wand'} size={12} />
                  {noteGenMode === 'all' ? '整份生成中…' : notes.some((n) => n.trim()) ? '重写整份' : '写整份'}
                </button>
              </div>
              <textarea
                value={curNote}
                onChange={(e) => handleNoteChange(e.target.value)}
                placeholder={'这一页还没有讲稿。选好讲给谁听，点「写本页」或「写整份」，也可以直接在这里写。导出 PPTX 时会写进备注。'}
              />
            </div>
          ) : null}

          {/* 底部状态栏 */}
          {!fullscreen ? (
            <footer className="hc-wb-status">
              <div className="hc-st-left">
                <span>幻灯片 {Math.min(currentSlide + 1, totalDisplaySlides)} / {totalDisplaySlides}</span>
                <button type="button" className="hc-st-btn" disabled={currentSlide <= 0} onClick={() => goSlide(currentSlide - 1)}>
                  <Icon name="chevronLeft" size={13} />
                </button>
                <button type="button" className="hc-st-btn" disabled={currentSlide >= totalDisplaySlides - 1} onClick={() => goSlide(currentSlide + 1)}>
                  <Icon name="chevronRight" size={13} />
                </button>
              </div>
              <div className="hc-st-right">
                {slideIssues.length > 0 ? (
                  <button
                    type="button"
                    className="hc-st-pill hc-st-issue"
                    onClick={() => setRightTab('review')}
                    title={`${slideIssues.map((x) => `· ${x.label}`).join('\n')}\n点击查看并处理`}
                  >
                    {slideIssues[0].label}
                    {slideIssues.length > 1 ? ` 等 ${slideIssues.length} 项` : ''}
                  </button>
                ) : null}
                <button type="button" className={`hc-st-pill ${notesOpen ? 'active' : ''}`} onClick={toggleNotes}>
                  <Icon name="fileText" size={12} />
                  讲稿{curNote.trim() ? ` (${curNote.trim().length}字)` : ''}
                </button>
                <button type="button" className="hc-st-btn" onClick={toggleDarkStage} title={darkStage ? '浅色舞台' : '深色舞台'}>
                  <Icon name={darkStage ? 'sun' : 'moon'} size={13} />
                </button>
                <button type="button" className="hc-st-btn" onClick={() => applyZoom(Math.max(0.4, (zoom ?? 0.75) - 0.1))} title="缩小">
                  −
                </button>
                <span className="hc-st-zoom">{zoom ? `${Math.round(zoom * 100)}%` : '适应'}</span>
                <button type="button" className="hc-st-btn" onClick={() => applyZoom(Math.min(1.5, (zoom ?? 0.75) + 0.1))} title="放大">
                  +
                </button>
                {zoom !== null ? (
                  <button type="button" className="hc-st-pill" onClick={() => applyZoom(null)}>
                    适应
                  </button>
                ) : null}
              </div>
            </footer>
          ) : null}
        </main>

        {/* 右侧：三合一专业侧边栏（AI 对话 | 属性 | 流水线，支持左边缘拖拽调宽） */}
        {!fullscreen ? (
          <aside className="hc-wb-right" style={{ width: rightWidth }} aria-label="右侧功能面板">
            <div className="hc-right-resize" onMouseDown={startResizeRight} title="拖拽调整右侧面板宽度" />
            <div className="hc-right-tabs">
              <button type="button" className={rightTab === 'ai' ? 'active' : ''} onClick={() => setRightTab('ai')}>
                <Icon name="sparkles" size={13} />
                AI 对话
              </button>
              <button type="button" className={rightTab === 'review' ? 'active' : ''} onClick={() => setRightTab('review')}>
                <Icon name="eye" size={13} />
                评审{review?.data?.issues.length && !review.fixed ? ` (${review.data.issues.length})` : ''}
              </button>
              <button type="button" className={rightTab === 'props' ? 'active' : ''} onClick={() => setRightTab('props')}>
                <Icon name="sliders" size={13} />
                属性{selected ? <em className="hc-tab-dot" /> : null}
              </button>
              <button type="button" className={rightTab === 'pipeline' ? 'active' : ''} onClick={() => setRightTab('pipeline')}>
                <Icon name="history" size={13} />
                流水线{versions.length ? ` (${versions.length})` : ''}
              </button>
            </div>

            {/* Tab 1: AI 对话（完整多轮记录 + 贴图输入） */}
            {rightTab === 'ai' ? (
              <div className="hc-right-ai">
                <div className="hc-scope-bar">
                  {(
                    [
                      ['auto', '智能识别'],
                      ['replace', `改第${currentSlide + 1}页`],
                      ['append', '追加新页'],
                      ['full', '修改整套'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={chatScope === k ? 'active' : ''}
                      onClick={() => setChatScope(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="hc-chat-feed" ref={chatScrollRef}>
                  {messages.length === 0 ? (
                    <div className="hc-chat-empty">
                      <Icon name="sparkles" size={20} />
                      <p>在下方描述你的想法或贴入参考图片，可自由增页、重绘当前页或整体调整风格。</p>
                    </div>
                  ) : (
                    messages.map((m, mIdx) => {
                      const nextMsg = messages[mIdx + 1];
                      const inferredStatus =
                        m.role === 'user'
                          ? m.status ?? (nextMsg?.role === 'assistant' ? 'done' : undefined)
                          : undefined;
                      return (
                        <div key={m.id} className={`hc-msg ${m.role}`}>
                          <span className={`hc-msg-avatar ${m.role}`} aria-hidden="true">
                            <Icon name={m.role === 'user' ? 'user' : 'sparkles'} size={13} />
                          </span>
                          <div className="hc-msg-col">
                            {m.images?.length ? (
                              <div className="hc-msg-thumbs">
                                {m.images.map((u, i) => (
                                  <img key={i} src={u} alt="参考图" />
                                ))}
                              </div>
                            ) : null}
                            <div className="hc-msg-bubble">{m.content}</div>
                            <div className="hc-msg-meta-row">
                              {m.at ? <span className="hc-msg-time">{fmtClock(m.at)}</span> : null}
                              {m.role === 'assistant' && m.usage ? (
                                <span className="hc-msg-usage" title={fmtUsageTooltip(m.usage)}>
                                  {fmtUsageInline(m.usage)}
                                </span>
                              ) : null}
                              {m.role === 'user' && inferredStatus ? (
                                <div className={`hc-msg-status st-${inferredStatus}`} title={m.errorMsg || ''}>
                                  {inferredStatus === 'done' ? (
                                    <>
                                      <Icon name="check" size={11} />
                                      <span>已回复</span>
                                    </>
                                  ) : inferredStatus === 'pending' ? (
                                    <>
                                      <Icon name="loader" size={11} />
                                      <span>生成中…</span>
                                    </>
                                  ) : inferredStatus === 'cancelled' ? (
                                    <>
                                      <span>已取消</span>
                                      <button
                                        type="button"
                                        className="hc-msg-retry"
                                        disabled={generating}
                                        onClick={() => retryMessage(m)}
                                      >
                                        重试
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <Icon name="x" size={11} />
                                      <span>{m.errorMsg ? (explainModelError(m.errorMsg)?.title ?? `异常：${m.errorMsg.slice(0, 26)}`) : '生成异常'}</span>
                                      <button
                                        type="button"
                                        className="hc-msg-retry"
                                        disabled={generating}
                                        onClick={() => retryMessage(m)}
                                      >
                                        重试
                                      </button>
                                    </>
                                  )}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                  {generating ? (
                    <div className="hc-msg assistant">
                      <span className="hc-msg-avatar assistant" aria-hidden="true">
                        <Icon name="loader" size={13} />
                      </span>
                      <div className="hc-msg-col">
                        <div className="hc-msg-bubble muted">正在创作幻灯片…</div>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="hc-quick-chips">
                  <button type="button" disabled={generating} onClick={() => void submitChatFollowup(`第 ${currentSlide + 1} 页重新生成，优化信息层级与视觉美感`)}>
                    优化本页排版
                  </button>
                  <button type="button" disabled={generating} onClick={() => void submitChatFollowup(`精简第 ${currentSlide + 1} 页文案，保留核心观点`)}>
                    精简本页文案
                  </button>
                  <button type="button" disabled={generating} onClick={handleTriggerAppendSlide}>
                    + 追加下一页
                  </button>
                </div>

                <div className="hc-right-composer">
                  {chatFiles.length > 0 ? (
                    <div className="hc-bottom-files">
                      {chatFiles.map((f, i) => (
                        <AttachedChip key={`${f.name}-${i}`} file={f} onRemove={() => setChatFiles((p) => p.filter((_, idx) => idx !== i))} />
                      ))}
                    </div>
                  ) : null}
                  <textarea
                    ref={chatTextareaRef}
                    rows={3}
                    value={chatInput}
                    disabled={generating}
                    onChange={(e) => setChatInput(e.target.value)}
                    onPaste={(e) => extractPastedFiles(e, (fs) => setChatFiles((p) => [...p, ...fs]))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void submitChatFollowup();
                      }
                    }}
                    placeholder="继续描述你的想法，或添加参考素材…"
                  />
                  <div className="hc-rc-foot">
                    <button type="button" className="hc-plus-btn" onClick={() => chatFileRef.current?.click()} title="上传参考图或文档">
                      <Icon name="paperclip" size={15} />
                    </button>
                    <input
                      ref={chatFileRef}
                      type="file"
                      hidden
                      multiple
                      accept=".docx,.pdf,.pptx,.md,.markdown,.txt,.csv,image/*"
                      onChange={(e) => {
                        if (e.target.files?.length) setChatFiles((p) => [...p, ...Array.from(e.target.files!)]);
                        e.target.value = '';
                      }}
                    />
                    <span className="hc-rc-hint">Enter 发送 · Shift+Enter 换行</span>
                    <button
                      type="button"
                      className="hc-send-circle primary"
                      disabled={generating || (!chatInput.trim() && chatFiles.length === 0)}
                      onClick={() => void submitChatFollowup()}
                      title="发送"
                    >
                      {generating ? <Icon name="loader" size={14} /> : <Icon name="arrowUp" size={15} />}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {rightTab === 'review' ? (
              <ReviewPanel
                page={currentSlide}
                slideHtml={slideHtmlList[currentSlide] ?? ''}
                headCss={headCss}
                review={review}
                localIssues={slideIssues}
                busy={generating || !html}
                fixing={generating && generatingTarget?.mode === 'replace' && generatingTarget.slideIndex === currentSlide}
                canUndoFix={canUndo && review?.fixed?.html === html}
                activeIdx={reviewActive}
                costText={review?.usage ? <span title={fmtUsageTooltip(review.usage)}>本次评审 {fmtUsageInline(review.usage)}</span> : null}
                onReview={() => void handleReviewSlide()}
                onFix={handleFixReview}
                onFixLocal={handleFixLocalIssues}
                onUndoFix={() => {
                  handleUndo();
                  patchReview(currentSlide, { fixed: undefined });
                }}
                onPick={(i, on) => patchReview(currentSlide, { picked: togglePick(review?.data?.issues ?? [], review?.picked ?? [], i, on) })}
                onHover={setReviewHover}
                onActive={setReviewActive}
              />
            ) : null}

            {/* Tab 2: 实时 DOM 属性精调面板 */}
            {rightTab === 'props' ? (
              <div className="hc-right-props">
                {!selected || !cs ? (
                  <div className="hc-props-empty">
                    <Icon name="sliders" size={22} />
                    <b>未选中页面元素</b>
                    <p>点击中间画布的任意标题、段落、卡片、图标或 SVG 插图，即可在此实时精调字号、配色、圆角、阴影或替换配图。</p>
                  </div>
                ) : (
                  <>
                    <div className="hc-prop-head">
                      <span className="hc-patch-tag">{selected.label}</span>
                      <div className="hc-prop-head-ops">
                        {selected.hasParent ? (
                          <button type="button" className="hc-patch-mini-btn" onClick={() => sendToIframe({ type: 'pptw:select-parent' })}>
                            ↑ 选外层
                          </button>
                        ) : null}
                        <button type="button" className="hc-patch-mini-btn" onClick={() => sendToIframe({ type: 'pptw:duplicate-el' })}>
                          复制
                        </button>
                        <button type="button" className="hc-patch-mini-btn danger" onClick={() => sendToIframe({ type: 'pptw:delete-el' })}>
                          删除
                        </button>
                      </div>
                    </div>

                    {/* 文字排版 */}
                    <section className="hc-prop-sec">
                      <div className="hc-prop-sec-title">文字与排版</div>
                      <div className="hc-prop-row">
                        <label>字号</label>
                        <input
                          type="range"
                          min={10}
                          max={64}
                          value={cs.fontSize}
                          onChange={(e) => updateElStyle({ fontSize: `${e.target.value}px` })}
                        />
                        <span className="hc-prop-num">{cs.fontSize}px</span>
                      </div>
                      <div className="hc-prop-row">
                        <label>行距</label>
                        <input
                          type="range"
                          min={1}
                          max={2.2}
                          step={0.05}
                          value={cs.lineHeight}
                          onChange={(e) => updateElStyle({ lineHeight: e.target.value })}
                        />
                        <span className="hc-prop-num">{cs.lineHeight.toFixed(2)}</span>
                      </div>
                      <div className="hc-prop-row">
                        <label>字形</label>
                        <div className="hc-seg-btns">
                          <button type="button" className={cs.bold ? 'active' : ''} onClick={() => updateElStyle({ fontWeight: cs.bold ? '400' : '700' })}><b>B</b></button>
                          <button type="button" className={cs.italic ? 'active' : ''} onClick={() => updateElStyle({ fontStyle: cs.italic ? 'normal' : 'italic' })}><i>I</i></button>
                          <button type="button" className={cs.underline ? 'active' : ''} onClick={() => updateElStyle({ textDecoration: cs.underline ? 'none' : 'underline' })}><u>U</u></button>
                        </div>
                        <div className="hc-seg-btns">
                          <button type="button" className={cs.textAlign === 'left' ? 'active' : ''} onClick={() => updateElStyle({ textAlign: 'left' })}>左</button>
                          <button type="button" className={cs.textAlign === 'center' ? 'active' : ''} onClick={() => updateElStyle({ textAlign: 'center' })}>中</button>
                          <button type="button" className={cs.textAlign === 'right' ? 'active' : ''} onClick={() => updateElStyle({ textAlign: 'right' })}>右</button>
                        </div>
                      </div>
                      <div className="hc-prop-row">
                        <label>字色</label>
                        <div className="hc-swatch-row">
                          <input type="color" className="hc-color-input" value={cs.color} onChange={(e) => updateElStyle({ color: e.target.value })} />
                          {PRESET_COLORS.slice(0, 8).map((c) => (
                            <button
                              key={c}
                              type="button"
                              className={`hc-swatch ${cs.color.toLowerCase() === c ? 'active' : ''}`}
                              style={{ background: c }}
                              onClick={() => updateElStyle({ color: c })}
                            />
                          ))}
                        </div>
                      </div>
                    </section>

                    {/* 外观与容器 */}
                    <section className="hc-prop-sec">
                      <div className="hc-prop-sec-title">填充与外观</div>
                      <div className="hc-prop-row">
                        <label>填充</label>
                        <div className="hc-swatch-row">
                          <input
                            type="color"
                            className="hc-color-input"
                            value={cs.backgroundColor || '#ffffff'}
                            onChange={(e) => updateElStyle({ backgroundColor: e.target.value })}
                          />
                          <button type="button" className="hc-patch-mini-btn" onClick={() => updateElStyle({ backgroundColor: 'transparent', backgroundImage: 'none' })}>
                            透明
                          </button>
                          {['#ffffff', '#f8fafc', '#ecfdf5', '#eff6ff', '#047857', '#0f172a'].map((c) => (
                            <button
                              key={c}
                              type="button"
                              className="hc-swatch"
                              style={{ background: c }}
                              onClick={() => updateElStyle({ backgroundColor: c, backgroundImage: 'none' })}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="hc-prop-row">
                        <label>圆角</label>
                        <input
                          type="range"
                          min={0}
                          max={48}
                          value={Math.min(48, cs.borderRadius)}
                          onChange={(e) => updateElStyle({ borderRadius: `${e.target.value}px` })}
                        />
                        <span className="hc-prop-num">{cs.borderRadius}px</span>
                      </div>
                      <div className="hc-prop-row">
                        <label>透明度</label>
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={cs.opacity}
                          onChange={(e) => updateElStyle({ opacity: e.target.value })}
                        />
                        <span className="hc-prop-num">{Math.round(cs.opacity * 100)}%</span>
                      </div>
                      <div className="hc-prop-row">
                        <label>阴影</label>
                        <div className="hc-seg-btns">
                          <button
                            type="button"
                            className={!cs.hasShadow ? 'active' : ''}
                            onClick={() => updateElStyle({ boxShadow: 'none' })}
                          >
                            无阴影
                          </button>
                          <button
                            type="button"
                            className={cs.hasShadow ? 'active' : ''}
                            onClick={() => updateElStyle({ boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)' })}
                          >
                            柔和阴影
                          </button>
                        </div>
                      </div>
                    </section>

                    {/* 图片 / SVG 专属替换能力 */}
                    {selected.tag === 'svg' || selected.tag === 'img' || selected.tag === 'i' ? (
                      <section className="hc-prop-sec">
                        <div className="hc-prop-sec-title">素材替换</div>
                        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                          <button type="button" className="btn sm" style={{ flex: 1 }} onClick={() => replaceImgFileRef.current?.click()}>
                            <Icon name="upload" size={13} />
                            上传替换图
                          </button>
                          <input
                            ref={replaceImgFileRef}
                            type="file"
                            hidden
                            accept="image/*"
                            onChange={(e) => {
                              void handleUploadInsertImage(e.target.files, 'replace');
                              e.target.value = '';
                            }}
                          />
                        </div>
                        <div className="hc-ai-var-box">
                          <input
                            className="input"
                            value={aiImgPrompt}
                            onChange={(e) => setAiImgPrompt(e.target.value)}
                            placeholder="描述想要的插图/图标风格…"
                            style={{ height: 30, fontSize: 12 }}
                          />
                          <button type="button" className="btn primary sm" disabled={aiImgLoading} onClick={() => void handleGenerateImageVariants()}>
                            <Icon name="sparkles" size={12} />
                            {aiImgLoading ? '生成中…' : '生成 3 组备选'}
                          </button>
                        </div>
                        {aiImgVariants.length > 0 ? (
                          <div className="hc-var-grid">
                            {aiImgVariants.map((v) => (
                              <button
                                key={v.id}
                                type="button"
                                className="hc-var-card"
                                onClick={() => {
                                  pendingPatchMetaRef.current = {
                                    instruction: `替换为 AI 生成素材`,
                                    label: selected.label,
                                    images: [v.url],
                                  };
                                  sendToIframe({ type: 'pptw:replace-image', src: v.url });
                                  setAiImgVariants([]);
                                  toast('已替换素材');
                                }}
                                title="点击替换"
                              >
                                <img src={v.url} alt={v.filename} />
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </section>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}

            {/* Tab 3: 创作流水线（无缝继承版本管控与回退） */}
            {rightTab === 'pipeline' ? (
              <div className="hc-pipe-list">
                {versions.length === 0 ? (
                  <div className="hc-pipe-empty">每次生成、追加页面或局部精改都会自动形成可回退的版本节点。</div>
                ) : (
                  [...versions].reverse().map((v) => {
                    const isActive = v.id === activeVersionId;
                    const actionLabel =
                      v.action === 'append' ? '追加新页' : v.action === 'patch' ? '局部精改' : v.action === 'restore' ? '版本回退' : '生成画布';
                    return (
                      <div key={v.id} className={`hc-pipe-node ${isActive ? 'active' : ''}`}>
                        <div className="hc-pipe-rail">
                          <span className="hc-pipe-dot" />
                          <span className="hc-pipe-line" />
                        </div>
                        <div className="hc-pipe-body">
                          <div className="hc-pipe-meta">
                            <span className="hc-pipe-ver">V{v.version}</span>
                            <span className={`hc-pipe-tag t-${v.action}`}>{actionLabel}</span>
                            <span className="hc-pipe-pages">{v.slideCount} 页</span>
                            <span className="hc-pipe-time">{fmtTime(v.at)}</span>
                          </div>
                          <div className="hc-pipe-prompt" title={v.prompt}>{v.prompt}</div>
                          {v.images?.length ? (
                            <div className="hc-pipe-thumbs">
                              {v.images.map((u, idx) => (
                                <img key={idx} src={u} alt="参考图" />
                              ))}
                            </div>
                          ) : null}
                          <div className="hc-pipe-foot">
                            <span className="hc-pipe-summary">
                              {v.summary}
                              {v.usage ? (
                                <span className="hc-pipe-usage" title={fmtUsageTooltip(v.usage)}>
                                  {' · '}
                                  {fmtUsageInline(v.usage)}
                                </span>
                              ) : null}
                            </span>
                            {isActive ? (
                              <span className="hc-pipe-cur">当前版本</span>
                            ) : (
                              <button
                                type="button"
                                className="hc-pipe-restore"
                                disabled={generating || restoringId !== null}
                                onClick={() => void handleRestoreVersion(v)}
                              >
                                {restoringId === v.id ? '回退中…' : '回退至此版本'}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>

      {/* 左侧缩略图右键菜单（支持查看/编辑本页大纲、按大纲重绘与页面编排） */}
      {thumbMenu ? (
        <div
          className="hc-thumb-ctx-menu"
          style={{ left: Math.min(thumbMenu.x, window.innerWidth - 196), top: Math.min(thumbMenu.y, window.innerHeight - 240) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {outline?.slides[thumbMenu.index] ? (
            <>
              <button type="button" onClick={() => openOutlineModal(thumbMenu.index)}>
                <Icon name="fileText" size={13} />
                查看 / 编辑本页大纲
              </button>
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  if (outline) void runOutline(idx, outline, html, headCss);
                }}
              >
                <Icon name="zap" size={13} />
                {thumbMenu.index < slideHtmlList.length ? '按大纲重绘本页' : '立即生成本页'}
              </button>
              <div className="hc-ctx-sep" />
            </>
          ) : null}
          {thumbMenu.index < slideHtmlList.length ? (
            <>
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  handleTriggerRedrawSlide(idx);
                }}
              >
                <Icon name="sparkles" size={13} />
                AI 重绘本页
              </button>
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  handleDuplicateSlide(idx);
                }}
              >
                <Icon name="copy" size={13} />
                复制本页
              </button>
              <button
                type="button"
                disabled={generating || thumbMenu.index === 0}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  handleMoveSlide(idx, -1);
                }}
              >
                <Icon name="arrowUp" size={13} />
                上移一页
              </button>
              <button
                type="button"
                disabled={generating || thumbMenu.index >= slideHtmlList.length - 1}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  handleMoveSlide(idx, 1);
                }}
              >
                <Icon name="chevronDown" size={13} />
                下移一页
              </button>
              <button
                type="button"
                className="danger"
                disabled={generating || slideHtmlList.length <= 1}
                onClick={() => {
                  const idx = thumbMenu.index;
                  setThumbMenu(null);
                  void handleDeleteSlide(idx);
                }}
              >
                <Icon name="trash" size={13} />
                删除本页
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {/* 查看 / 编辑单页大纲弹窗 */}
      {outlineModalIdx !== null && outline && outlineDraft ? (
        <Modal
          title={
            <>
              第 {outlineModalIdx + 1} 页大纲
              <span className="tag brand" style={{ marginLeft: 8, fontSize: 11 }}>
                {outline.slides[outlineModalIdx]?.layout || 'content'}
              </span>
            </>
          }
          icon="fileText"
          onClose={() => {
            setOutlineModalIdx(null);
            setOutlineDraft(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setOutlineModalIdx(null);
                  setOutlineDraft(null);
                }}
              >
                <Icon name="x" size={13} />
                取消
              </button>
              <button type="button" className="btn sm" disabled={savingOutline} onClick={() => void saveOutlineModal(false)}>
                仅保存大纲
              </button>
              <button
                type="button"
                className="btn primary sm"
                disabled={savingOutline || generating}
                onClick={() => void saveOutlineModal(true)}
              >
                <Icon name="zap" size={13} />
                {outlineModalIdx < slideHtmlList.length ? '保存并按大纲重绘本页' : '保存并立即生成本页'}
              </button>
            </>
          }
        >
          <div className="hc-outline-modal-body">
            <label className="hc-ol-field">
              <span>
                <Icon name="type" size={12} />
                页面标题
              </span>
              <input
                className="input"
                value={outlineDraft.title}
                onChange={(e) => setOutlineDraft((d) => (d ? { ...d, title: e.target.value } : d))}
              />
            </label>
            <label className="hc-ol-field">
              <span>
                <Icon name="type" size={12} />
                副标题 / 导语
              </span>
              <input
                className="input"
                value={outlineDraft.subtitle}
                onChange={(e) => setOutlineDraft((d) => (d ? { ...d, subtitle: e.target.value } : d))}
                placeholder="可选"
              />
            </label>
            <label className="hc-ol-field">
              <span>
                <Icon name="fileText" size={12} />
                核心要点（每行一条）
              </span>
              <textarea
                className="input"
                rows={5}
                value={outlineDraft.bulletsText}
                onChange={(e) => setOutlineDraft((d) => (d ? { ...d, bulletsText: e.target.value } : d))}
                placeholder="每行输入一条核心要点…"
              />
            </label>
            <label className="hc-ol-field">
              <span>
                <Icon name="fileText" size={12} />
                演讲备注参考
              </span>
              <textarea
                className="input"
                rows={2}
                value={outlineDraft.notes}
                onChange={(e) => setOutlineDraft((d) => (d ? { ...d, notes: e.target.value } : d))}
                placeholder="可选"
              />
            </label>
          </div>
        </Modal>
      ) : null}

      {/* 在线只读演示分享弹窗 */}
      {saveTplOpen ? (
        <Modal
          title="保存为可复用模板"
          onClose={() => !savingTpl && setSaveTplOpen(false)}
          footer={
            <>
              <button type="button" className="btn ghost" disabled={savingTpl} onClick={() => setSaveTplOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={savingTpl || !saveTplName.trim()}
                onClick={() => void submitSaveTpl()}
              >
                <Icon name={savingTpl ? 'loader' : 'check'} size={13} />
                {savingTpl ? '保存中…' : saveTplTo ? '更新给所有人' : '保存到我的模板'}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {defaultTpls.length ? (
              <div className="field" style={{ marginBottom: 0 }}>
                <label>保存到</label>
                <Select value={saveTplTo} onChange={setSaveTplTo} searchable={defaultTpls.length > 8} options={[{ value: '', label: '我的模板' }, ...defaultTpls]} />
              </div>
            ) : null}
            {saveTplTo ? null : <>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>模板名称</label>
              <input
                className="input"
                autoFocus
                maxLength={40}
                value={saveTplName}
                onChange={(e) => setSaveTplName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && saveTplName.trim()) void submitSaveTpl();
                }}
                placeholder="如：蓝白科技方案母版"
              />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>模板分类</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {['自定义', '科技平台', '政企汇报', '商务提案', '产品方案', '研发架构'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`btn sm ${saveTplCat === c ? 'primary' : 'ghost'}`}
                    onClick={() => setSaveTplCat(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
            </>}
            <div className="field" style={{ marginBottom: 0 }}>
              <label>模板说明（可选）</label>
              <textarea
                className="input"
                rows={2}
                maxLength={200}
                value={saveTplDesc}
                onChange={(e) => setSaveTplDesc(e.target.value)}
                placeholder="简述该模板的适用场景与视觉风格（留空自动生成）"
              />
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
              {saveTplTo
                ? '沿用原来的名称和分类，所有人马上用到新版。旧版会下架放进你的模板，已经用它做的演示不受影响。'
                : `会保存当前 ${Math.max(1, slideHtmlList.length)} 页的版式、配色和图片，只有你自己能看到。以后删掉这份演示，模板也还能用。`}
            </div>
          </div>
        </Modal>
      ) : null}

      {shareOpen ? <ShareDialog projectId={projectId} motion={presentMotion} onMotion={setPresentMotion} onClose={() => setShareOpen(false)} /> : null}
    </div>
  );
}
