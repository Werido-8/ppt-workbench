import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useIsAdmin } from '../session';
import type { Deck, Template } from '@pptw/core';
import { api, type Brief, type HtmlCoverData, type ProjectCoverData, type ProjectSummary } from '../api';
import { buildSlideThumbDoc, splitClientSlides } from '../canvas/iframeShell';
import { VISUAL_STYLE_PRESETS, type VisualStylePreset } from '../canvas/stylePresets';
import { Icon } from '../components/Icons';
import { Select } from '../components/Select';
import { SlideView } from '../render/SlideView';
import { HomeAmbientCanvas } from '../components/HomeAmbient';
import { ComposerSnowCap, HeroSnowfall } from '../components/SnowEffect';
import { useTheme } from '../theme';
import { Modal, confirmDialog, fmtTime, navigate, toast, toastError, useAsync, useWidth } from '../ui';
import { PROMPT_PRESETS, findSlots, markEmptySlots, stripEmptySlots, type PromptPreset } from './promptPresets';
import { consumeComposerFill, loadSavedPrompts, type SavedPrompt } from './promptStore';
import { useGenTasks } from '../gen/genTaskStore';
import { canvasTaskLabel, syncCanvasTasks, useCanvasTasks } from '../canvas/canvasTaskStore';
import { ShareDialog } from '../canvas/ShareDialog';
import { downloadProject } from '../projectDownload';
import { DeckActionTray, DeckContextMenu, type DeckAction } from './DeckCardActions';
import { GallerySearch } from './GallerySearch';

const tplPreviewCache = new Map<string, Deck>();
const projectCoverCache = new Map<string, ProjectCoverData>();

function TemplateMiniCover({ template }: { template: Template }) {
  const htmlMiniDoc = useMemo(() => {
    if (template.kind !== 'html-canvas' || !template.htmlTemplate?.html) return null;
    const first = splitClientSlides(template.htmlTemplate.html)[0] ?? template.htmlTemplate.html;
    return buildSlideThumbDoc(first, template.htmlTemplate.headCss || '');
  }, [template]);

  const nativeDeck = useMemo<Deck | null>(() => {
    if (template.kind === 'native-pptx' && template.nativeSlides?.length) {
      return {
        id: `preview-${template.id}`,
        title: template.name,
        theme: template.theme,
        templateId: template.id,
        nativeTemplateId: template.id,
        master: template.master,
        slides: [template.nativeSlides[0].slide],
      };
    }
    return null;
  }, [template]);

  const [fetched, setFetched] = useState<Deck | null>(() => tplPreviewCache.get(template.id) ?? null);

  useEffect(() => {
    if (htmlMiniDoc || nativeDeck || fetched) return;
    let alive = true;
    api.templatePreview(template.id).then(
      (d) => {
        tplPreviewCache.set(template.id, d);
        if (alive) setFetched(d);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [htmlMiniDoc, nativeDeck, fetched, template.id]);

  if (htmlMiniDoc) {
    return (
      <span className="pop-tpl-mini" style={{ position: 'relative', overflow: 'hidden', background: '#fff' }}>
        <iframe
          title={template.name}
          sandbox="allow-same-origin"
          srcDoc={htmlMiniDoc}
          style={{
            width: 1280,
            height: 720,
            border: 'none',
            position: 'absolute',
            top: 0,
            left: 0,
            transformOrigin: 'top left',
            transform: `scale(${72 / 1280})`,
            pointerEvents: 'none',
          }}
        />
      </span>
    );
  }

  const coverDeck = nativeDeck ?? fetched;
  if (coverDeck && coverDeck.slides[0]) {
    return (
      <span className="pop-tpl-mini">
        <SlideView deck={coverDeck} slide={coverDeck.slides[0]} index={0} width={72} />
      </span>
    );
  }
  return (
    <span
      className="pop-tpl-mini"
      style={{
        background: `linear-gradient(135deg, #${template.theme.colors.primary} 0%, #${template.theme.colors.secondary} 100%)`,
      }}
    >
      <i style={{ background: `#${template.theme.colors.accent}` }} />
    </span>
  );
}

const STATUS: Record<string, [string, string]> = {
  draft: ['填写需求中', 'warn'],
  outlined: ['待确认大纲', 'brand'],
  generated: ['已生成', 'ok'],
};

const SAMPLE_TOPICS = [
  '600MW 智能电厂 AI 监盘与异常预警改造方案',
  '集团级零售电力语义中台建设蓝图',
  'Q4 研发中心效能复盘与下季路线图',
];

const PAGE_CHOICES = [6, 8, 10, 12, 15, 20];

interface SlashCmd {
  id: string;
  cmd: string;
  label: string;
  desc: string;
  badge?: string;
}

const SLASH_COMMANDS: SlashCmd[] = [
  { id: 'prompts', cmd: '/提示词', label: '选择或管理提示词', desc: '选用常用提示词或提示词中心的场景结构模板', badge: '提示词' },
  { id: 'upload', cmd: '/上传文档', label: '上传参考文档', desc: '附加 Word / PDF / Markdown / 图片作为内容依据', badge: '文件' },
  { id: 'template', cmd: '/选择模板', label: '选择 PPT 母版', desc: '复用原 PPTX 底包或内置商务模板（也可直接输入 @）', badge: '@' },
  { id: 'scenario', cmd: '/汇报场景', label: '指定汇报场景', desc: '切换项目汇报、售前方案、产品介绍、技术方案等', badge: '场景' },
  { id: 'pages', cmd: '/页数', label: '指定目标页数', desc: '设置期望生成页数（6–20 页）', badge: '页数' },
  { id: 'blank', cmd: '/空白演示', label: '新建空白演示', desc: '跳过大纲，直接进入三栏工作台自由编辑', badge: '新建' },
  { id: 'sample', cmd: '/示例', label: '填入示例主题', desc: '快速加载一份典型汇报主题用于体验', badge: '示例' },
];

type TriggerState =
  | { kind: 'at'; start: number; end: number; query: string }
  | { kind: 'slash'; start: number; end: number; query: string }
  | null;

function parseCnNumber(raw: string): number | null {
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  if (raw === '十') return 10;
  if (raw.includes('十')) {
    const [tens, ones] = raw.split('十');
    const t = tens ? (digits[tens] ?? NaN) : 1;
    const o = ones ? (digits[ones] ?? NaN) : 0;
    const val = t * 10 + o;
    return Number.isFinite(val) ? val : null;
  }
  if (raw.length === 1 && raw in digits) return digits[raw];
  return null;
}

/** 从用户输入文本中提取明确指定的页数（如“5页”“三页”“12张”“8p”）；未明确指定则返回 null */
function extractExplicitPageCount(text: string): number | null {
  if (!text) return null;
  const m = text.match(/(?:共|约|大概|做|生成|制作|写|出|规划|准备|来)?\s*(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(?:页|张|p\b|P\b)/);
  if (!m) return null;
  const n = parseCnNumber(m[1]);
  if (!n || n < 1 || n > 40) return null;
  return n;
}

function detectTrigger(text: string, caret: number): TriggerState {
  const before = text.slice(0, caret);
  const m = before.match(/(^|\s)([@/])([^\s@/]*)$/);
  if (!m) return null;
  const symbol = m[2];
  const query = m[3] ?? '';
  const start = caret - query.length - 1;
  return { kind: symbol === '@' ? 'at' : 'slash', start, end: caret, query };
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function AttachedFilePill({ file, onRemove }: { file: File; onRemove: () => void }) {
  const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
  const [thumb, setThumb] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage) {
      setThumb(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setThumb(url);
    return () => URL.revokeObjectURL(url);
  }, [file, isImage]);

  return (
    <span className={`ctx-pill file ${isImage ? 'img' : ''}`} title={`${file.name} (${fmtBytes(file.size)})`}>
      {thumb ? (
        <img className="ctx-thumb" src={thumb} alt={file.name} />
      ) : (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
      )}
      <span className="ctx-fname">{file.name}</span>
      <span className="ctx-fsize">{fmtBytes(file.size)}</span>
      <button type="button" className="ctx-x" onClick={onRemove} title="移除文件">
        ✕
      </button>
    </span>
  );
}

function buildHtmlCoverSrcDoc(cover: HtmlCoverData): string {
  const first = splitClientSlides(cover.html)[0] ?? cover.html;
  return buildSlideThumbDoc(first, cover.headCss || '');
}

function isHtmlCover(c: ProjectCoverData | undefined): c is HtmlCoverData {
  return !!c && typeof c === 'object' && 'kind' in c && c.kind === 'html';
}

export const ProjectCover = React.memo(function ProjectCover({
  project,
  index,
  tplName,
}: {
  project: ProjectSummary;
  index: number;
  tplName: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const cacheKey = `${project.id}:${project.updatedAt}:${project.slides}:${project.templateId ?? ''}:${project.isHtmlCanvas ? 1 : 0}`;
  const [visible, setVisible] = useState(() => projectCoverCache.has(cacheKey));
  const [cover, setCover] = useState<ProjectCoverData | undefined>(() =>
    projectCoverCache.has(cacheKey) ? projectCoverCache.get(cacheKey) : undefined,
  );

  useEffect(() => {
    if (projectCoverCache.has(cacheKey)) {
      setCover(projectCoverCache.get(cacheKey));
      setVisible(true);
      return;
    }
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '220px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, cacheKey]);

  useEffect(() => {
    if (!visible) return;
    if (projectCoverCache.has(cacheKey)) {
      setCover(projectCoverCache.get(cacheKey));
      return;
    }
    let alive = true;
    api.projectCover(project.id).then(
      (d) => {
        projectCoverCache.set(cacheKey, d);
        if (alive) setCover(d);
      },
      () => {
        projectCoverCache.set(cacheKey, null);
        if (alive) setCover(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [visible, cacheKey, project.id]);

  // 1) AI 直出画布：实时首图等比缩略预览
  if (isHtmlCover(cover) && w > 0) {
    const scale = w / 1280;
    const count = project.slides || cover.slideCount || 1;
    return (
      <div className="deck-cover-live deck-cover-html" ref={ref}>
        <iframe
          className="deck-cover-html-frame"
          title={project.title}
          sandbox="allow-same-origin"
          srcDoc={buildHtmlCoverSrcDoc(cover)}
          style={{ transform: `scale(${scale})` }}
        />
        <span className="deck-cover-count">{count} 页</span>
      </div>
    );
  }

  // 2) 标准矢量画布首图
  if (cover && !isHtmlCover(cover) && cover.slides[0] && w > 0) {
    return (
      <div className="deck-cover-live" ref={ref}>
        <SlideView deck={cover} slide={cover.slides[0]} index={0} width={w} />
        {project.slides ? <span className="deck-cover-count">{project.slides} 页</span> : null}
      </div>
    );
  }

  if (cover === undefined && (project.slides > 0 || project.templateId || project.isHtmlCanvas)) {
    return (
      <div className="deck-cover-live" ref={ref}>
        <div className="tpl-cover-skel" />
      </div>
    );
  }

  // 3) AI 直出画布尚未出图时的专属高质感占位封面
  if (project.isHtmlCanvas) {
    return (
      <div className="deck-cover deck-cover-ai-placeholder" ref={ref}>
        <div className="deck-ai-ph-grid" aria-hidden="true" />
        <div className="deck-ai-ph-orb" aria-hidden="true" />
        <div className="deck-ai-ph-top">
          <span className="deck-ai-ph-badge">
            <Icon name="sparkles" size={11} />
            AI 直出画布
          </span>
          <span className="deck-ai-ph-ratio">16 : 9</span>
        </div>
        <div className="deck-ai-ph-title">{project.title}</div>
        <div className="deck-ai-ph-wire" aria-hidden="true">
          <span className="w1" />
          <span className="w2" />
          <span className="w3" />
        </div>
      </div>
    );
  }

  return (
    <div className={`deck-cover tone-${index % 4}`} ref={ref}>
      <div className="deck-cover-kicker">
        <span>{tplName}</span>
        <span>NO.{String(index + 1).padStart(2, '0')}</span>
      </div>
      <div className="deck-cover-title">{project.title}</div>
      <div className="deck-cover-foot">
        <span>{project.slides ? `${project.slides} SLIDES` : 'DRAFT'}</span>
        <span className="deck-cover-bar" />
      </div>
    </div>
  );
});

const GALLERY_GAP = 14;
/** 收起时输入区的固定高度（与 .composer-slot 的 min-height 一致） */
const COMPOSER_SLOT_H = 150;

/** 按画廊实际剩余的宽高决定几列几行：优先 3 列大卡片，放不下两行就多排一列，保证卡片不被底部遮住 */
export function fitGallery(width: number, height: number, metaHeight: number): { cols: number; rows: number } {
  const options = [3, 4, 5]
    .map((cols) => ({ cols, w: (width - GALLERY_GAP * (cols - 1)) / cols }))
    .filter((o) => o.cols === 3 || o.w >= 205)
    .map(({ cols, w }) => ({ cols, rows: Math.min(3, Math.floor((height + GALLERY_GAP) / ((w * 9) / 16 + metaHeight + 2 + GALLERY_GAP))) }));
  const hit = options.find((o) => o.rows >= 2) ?? options.find((o) => o.rows === 1) ?? options[options.length - 1];
  return { cols: hit.cols, rows: Math.max(1, hit.rows) };
}

const REST_HINTS = ['想做一份什么演示？', '写一句主题，剩下的交给 AI', '也可以把文档或参考图拖进来', '从下面选个场景，填空就能开始'];

/** 收起状态下轮换的提示语 */
function RestHint() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setI((n) => (n + 1) % REST_HINTS.length), 3600);
    return () => window.clearInterval(t);
  }, []);
  return <span key={i} className="composer-hint" aria-hidden="true">{REST_HINTS[i]}</span>;
}

export function Home() {
  const isAdmin = useIsAdmin();
  const list = useAsync(() => api.projects(), []);
  const cases = useAsync(() => api.cases(), []);
  const templates = useAsync(() => api.templates(), []);
  const scenarios = useAsync(() => api.scenarios(), []);
  const genJobs = useGenTasks((s) => s.jobs);
  const doneSignature = useMemo(
    () =>
      Object.values(genJobs)
        .filter((j) => j.status === 'done')
        .map((j) => `${j.projectId}:${j.phase}`)
        .join(','),
    [genJobs],
  );
  useEffect(() => {
    if (doneSignature) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneSignature]);
  const canvasTasks = useCanvasTasks((s) => s.running);
  const canvasFinished = useCanvasTasks((s) => s.finished);
  const seenFinished = useRef(canvasFinished);
  useEffect(() => {
    void syncCanvasTasks();
  }, []);
  useEffect(() => {
    if (canvasFinished === seenFinished.current) return;
    seenFinished.current = canvasFinished;
    list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasFinished]);
  const { theme } = useTheme();

  // 空白演示弹窗
  const [blank, setBlank] = useState(false);
  const [title, setTitle] = useState('');
  const [tpl, setTpl] = useState('');

  // Agent 智能输入框状态
  const [prompt, setPrompt] = useState('');
  const [selectedTplId, setSelectedTplId] = useState<string | null>(null);
  const [selectedScenario, setSelectedScenario] = useState<string>('project-report');
  const [pageCount, setPageCount] = useState<number>(10);
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [trigger, setTrigger] = useState<TriggerState>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [plusOpen, setPlusOpen] = useState(false);
  const [plusSub, setPlusSub] = useState<'main' | 'scenario' | 'pages'>('main');
  const [promptOpen, setPromptOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [selectedStyleId, setSelectedStyleId] = useState<string | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [savedPrompts, setSavedPrompts] = useState<SavedPrompt[]>(() => loadSavedPrompts());
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const prefill = consumeComposerFill();
    if (prefill) {
      setPrompt(prefill.content);
      if (prefill.scenarioId) setSelectedScenario(prefill.scenarioId);
      if (prefill.pages) setPageCount(prefill.pages);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, []);
  const [submitting, setSubmitting] = useState(false);

  // 直出画布大纲模式开关：auto(智能判断) | always(先出大纲) | never(直接直出)
  const [canvasOutlineMode, setCanvasOutlineMode] = useState<'auto' | 'always' | 'never'>(() => {
    try {
      const saved = localStorage.getItem('pptw:canvasOutlineMode');
      if (saved === 'always' || saved === 'never' || saved === 'auto') return saved;
    } catch {
      /* ignore */
    }
    return 'auto';
  });
  const setOutlineMode = (mode: 'auto' | 'always' | 'never') => {
    setCanvasOutlineMode(mode);
    setModeMenuOpen(false);
    try {
      localStorage.setItem('pptw:canvasOutlineMode', mode);
    } catch {
      /* ignore */
    }
  };

  // 落雪氛围开关（仅首页 Hero，默认开启，可随时关闭）
  const [snow, setSnow] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pptw:snow');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const toggleSnow = () => {
    setSnow((v) => {
      const next = !v;
      try {
        localStorage.setItem('pptw:snow', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // 画廊筛选与一屏分页（零纵向滚动 + 抽象滑块分页器）
  const [filter, setFilter] = useState<'all' | 'generated' | 'draft' | 'cases' | 'everyone'>('all');
  // 还没有自己的作品时，先看案例
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || !list.data || !cases.data) return;
    landed.current = true;
    if (!list.data.length && cases.data.length) setFilter('cases');
  }, [list.data, cases.data]);
  // 所有人的稿件只在管理员点开时才加载
  const everyone = useAsync(() => (isAdmin && filter === 'everyone' ? api.projects(true) : Promise.resolve(null)), [isAdmin, filter === 'everyone']);
  const reloadAll = () => {
    list.reload();
    cases.reload();
    if (filter === 'everyone') everyone.reload();
  };
  const [q, setQ] = useState('');
  const [cardMenu, setCardMenu] = useState<{ x: number; y: number; title: string; actions: DeckAction[] } | null>(null);
  const [shareId, setShareId] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<Set<string>>(() => new Set());
  const closeCardMenu = React.useCallback(() => setCardMenu(null), []);
  const [galleryPage, setGalleryPage] = useState(0);
  const [pageDir, setPageDir] = useState<'next' | 'prev'>('next');
  const galleryRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ cols: 3, rows: 1 });
  const pageSize = fit.cols * fit.rows;

  React.useLayoutEffect(() => {
    const el = galleryRef.current;
    if (!el) return;
    const measure = () => {
      if (!el.clientWidth) return;
      // 输入长文字时输入框会变高，这部分不算，避免边打字边重排卡片
      const grown = Math.max(0, (document.querySelector<HTMLElement>('.composer-slot')?.offsetHeight ?? 0) - COMPOSER_SLOT_H);
      const next = fitGallery(el.clientWidth, el.clientHeight + grown, el.querySelector<HTMLElement>('.deck-meta')?.offsetHeight ?? 62);
      setFit((cur) => (cur.cols === next.cols && cur.rows === next.rows ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  // 输入框收起/展开：悬浮意图明确才展开；有内容、有附件或菜单打开时保持展开
  const [hoverOpen, setHoverOpen] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  const focusedByHover = useRef(false);
  const skippedSlots = useRef(false);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  const onComposerEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      setHoverOpen(true);
      // 用户正在别处输入（如搜索框）时只展开，不抢焦点
      const cur = document.activeElement;
      if (!cur || cur === document.body) {
        focusedByHover.current = true;
        textareaRef.current?.focus({ preventScroll: true });
      }
    }, 140);
  };
  const onComposerLeave = () => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      setHoverOpen(false);
      if (focusedByHover.current && !textareaRef.current?.value && document.activeElement === textareaRef.current) {
        textareaRef.current?.blur();
      }
      focusedByHover.current = false;
    }, 450);
  };

  const selectSlot = (text: string, from = 0, back = false) => {
    const slots = findSlots(text);
    if (!slots.length) return false;
    const next = back
      ? [...slots].reverse().find((s) => s.end <= from) ?? slots[slots.length - 1]
      : slots.find((s) => s.start >= from) ?? slots[0];
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
      textareaRef.current?.setSelectionRange(next.start, next.end);
    });
    return true;
  };

  const activePreset = PROMPT_PRESETS.find((p) => prompt.startsWith(p.content.split('【')[0]) && prompt.length > 20 && selectedScenario === p.scenarioId);

  const applyPreset = async (p: PromptPreset) => {
    const draft = prompt.trim();
    const untouched = !draft || PROMPT_PRESETS.some((x) => x.content === prompt);
    let content = p.content;
    if (!untouched) {
      // 已写了一句主题：直接填进第一处；已写了较长内容：先确认再替换
      if (draft.length <= 40 && !draft.includes('\n')) content = content.replace(/【[^】]+】/, () => draft);
      else if (!(await confirmDialog({ title: '替换已写的内容？', message: `输入框里的文字会换成“${p.label}”提示词。`, confirmText: '替换', danger: false, icon: 'fileText' }))) return;
    }
    skippedSlots.current = false;
    focusedByHover.current = false;
    closeAllMenus();
    setPrompt(content);
    setSelectedScenario(p.scenarioId);
    setPageCount(p.pages);
    selectSlot(content);
  };

  const closeAllMenus = () => {
    setTrigger(null);
    setPlusOpen(false);
    setPlusSub('main');
    setPromptOpen(false);
    setStyleOpen(false);
    setModeMenuOpen(false);
  };

  // 点击浮层及触发按钮之外的任意区域（包括输入框正文、提交按钮、空白区或页面外部）均自动收起下拉浮层
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (target.closest('.composer-popover, .composer-mode-menu, [data-popover-trigger]')) {
        return;
      }
      setPlusOpen(false);
      setPlusSub('main');
      setPromptOpen(false);
      setStyleOpen(false);
      setModeMenuOpen(false);
      if (target !== textareaRef.current) {
        setTrigger(null);
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusOpen(false);
        setPlusSub('main');
        setPromptOpen(false);
        setStyleOpen(false);
        setModeMenuOpen(false);
        setTrigger(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onDocKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onDocKey);
    };
  }, []);

  // 直出母版与原生 PPTX 模板优先排序
  const sortedTemplates = useMemo<Template[]>(() => {
    const rank = (t: Template) => (t.kind === 'html-canvas' ? 0 : t.kind === 'native-pptx' ? 1 : 2);
    return [...(templates.data ?? [])].sort((a, b) => rank(a) - rank(b));
  }, [templates.data]);

  const atTemplates = useMemo(() => {
    if (trigger?.kind !== 'at') return [];
    const kw = trigger.query.trim().toLowerCase();
    return sortedTemplates.filter(
      (t) => !kw || t.name.toLowerCase().includes(kw) || t.description.toLowerCase().includes(kw) || (t.tags ?? []).some((x) => x.toLowerCase().includes(kw)),
    );
  }, [trigger, sortedTemplates]);

  const slashItems = useMemo(() => {
    if (trigger?.kind !== 'slash') return [];
    const kw = trigger.query.trim().toLowerCase();
    return SLASH_COMMANDS.filter((c) => !kw || c.cmd.toLowerCase().includes(kw) || c.label.toLowerCase().includes(kw) || c.desc.toLowerCase().includes(kw));
  }, [trigger]);

  const popoverCount = trigger?.kind === 'at' ? atTemplates.length : trigger?.kind === 'slash' ? slashItems.length : 0;

  useEffect(() => {
    setActiveIdx(0);
  }, [trigger?.kind, trigger?.query]);

  const selectedTpl = useMemo(() => sortedTemplates.find((t) => t.id === selectedTplId) ?? null, [sortedTemplates, selectedTplId]);
  const selectedStyle = useMemo<VisualStylePreset | null>(
    () => VISUAL_STYLE_PRESETS.find((s) => s.id === selectedStyleId) ?? null,
    [selectedStyleId],
  );
  const selectedScenarioObj = useMemo(() => scenarios.data?.find((s) => s.id === selectedScenario) ?? null, [scenarios.data, selectedScenario]);

  const deferredQ = useDeferredValue(q);
  const filtered = useMemo(() => {
    const items = (filter === 'cases' ? cases.data : filter === 'everyone' ? everyone.data : list.data) ?? [];
    const kw = deferredQ.trim().toLowerCase();
    return items.filter((p) => {
      if (filter === 'generated' && p.status !== 'generated') return false;
      if (filter === 'draft' && p.status === 'generated') return false;
      if (kw && !p.title.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [list.data, cases.data, everyone.data, filter, deferredQ]);

  type GallerySlot = { kind: 'project'; project: ProjectSummary; idx: number } | { kind: 'add' };
  const deleteDeck = async (p: ProjectSummary) => {
    const running = !!canvasTasks[p.id] || genJobs[p.id]?.status === 'running';
    const ok = await confirmDialog({
      title: running ? '停止生成并删除？' : '删除这个演示？',
      message: running ? `「${p.title}」正在生成。删除后模型会立即停止，已画好的页面也无法恢复。` : `「${p.title}」的内容和历史版本会一起删除，无法恢复。`,
      ...(running ? { confirmText: '停止并删除' } : {}),
    });
    if (!ok) return;
    try {
      await api.deleteProject(p.id);
      useGenTasks.getState().forgetProject(p.id);
      void syncCanvasTasks();
      toast(`已删除「${p.title}」`);
      reloadAll();
    } catch (err) {
      toastError(err);
    }
  };

  const gallerySlots = useMemo<GallerySlot[]>(() => {
    const arr: GallerySlot[] = filtered.map((project, idx) => ({ kind: 'project', project, idx }));
    if (!list.loading && filter !== 'cases' && filter !== 'everyone') arr.push({ kind: 'add' });
    return arr;
  }, [filtered, list.loading, filter]);

  const copyCase = async (p: ProjectSummary) => {
    try {
      const { id } = await api.copyProject(p.id);
      toast('已复制到你的作品里，可以随便改');
      navigate(`/canvas/${id}`);
    } catch (err) {
      toastError(err);
    }
  };
  const toggleCase = async (p: ProjectSummary) => {
    try {
      await api.setCase(p.id, !p.isCase);
      toast(p.isCase ? '已从案例里撤下' : '已设为案例，所有人都能看到');
      reloadAll();
    } catch (err) {
      toastError(err);
    }
  };

  const totalPages = Math.max(1, Math.ceil(gallerySlots.length / pageSize));
  const safePage = Math.min(galleryPage, totalPages - 1);
  const pageSlots = useMemo(
    () => gallerySlots.slice(safePage * pageSize, safePage * pageSize + pageSize),
    [gallerySlots, safePage, pageSize],
  );

  useEffect(() => {
    setGalleryPage(0);
  }, [filter, q, pageSize]);

  const goGalleryPage = (next: number) => {
    const clamped = Math.max(0, Math.min(totalPages - 1, next));
    if (clamped === safePage) return;
    setPageDir(clamped > safePage ? 'next' : 'prev');
    setGalleryPage(clamped);
  };

  const stripTriggerToken = (tr: TriggerState) => {
    if (!tr) return;
    const next = (prompt.slice(0, tr.start) + prompt.slice(tr.end)).replace(/\s{2,}/g, ' ');
    setPrompt(next);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(tr.start, tr.start);
      }
    });
  };

  const pickTemplate = (t: Template) => {
    setSelectedTplId(t.id);
    if (trigger) stripTriggerToken(trigger);
    setTrigger(null);
    setPlusOpen(false);
    textareaRef.current?.focus();
  };

  const runSlash = (cmd: SlashCmd) => {
    const prevTrigger = trigger;
    if (prevTrigger) stripTriggerToken(prevTrigger);
    setTrigger(null);
    switch (cmd.id) {
      case 'prompts':
        setSavedPrompts(loadSavedPrompts());
        setPlusOpen(false);
        setPromptOpen(true);
        break;
      case 'upload':
        fileRef.current?.click();
        break;
      case 'template':
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          const base = prevTrigger ? prompt.slice(0, prevTrigger.start) + prompt.slice(prevTrigger.end) : prompt;
          const sep = base && !/\s$/.test(base) ? ' ' : '';
          const next = `${base}${sep}@`;
          setPrompt(next);
          setTrigger({ kind: 'at', start: next.length - 1, end: next.length, query: '' });
          el.focus();
        });
        break;
      case 'scenario':
        setPlusOpen(true);
        setPlusSub('scenario');
        break;
      case 'pages':
        setPlusOpen(true);
        setPlusSub('pages');
        break;
      case 'blank':
        setBlank(true);
        break;
      case 'sample':
        setPrompt(SAMPLE_TOPICS[Math.floor(Math.random() * SAMPLE_TOPICS.length)]);
        textareaRef.current?.focus();
        break;
    }
  };

  const addFiles = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (!arr.length) return;
    setAttachedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const deduped = arr.filter((f) => !seen.has(`${f.name}:${f.size}`));
      return [...prev, ...deduped];
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement | HTMLDivElement>) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const rawFiles: File[] = [];
    const seenKeys = new Set<string>();
    const pushFile = (f: File | null) => {
      if (!f || f.size === 0) return;
      const key = `${f.name}:${f.size}:${f.type}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      rawFiles.push(f);
    };
    if (cd.items?.length) {
      for (const item of Array.from(cd.items)) {
        if (item.kind === 'file') pushFile(item.getAsFile());
      }
    }
    if (cd.files?.length) {
      for (const f of Array.from(cd.files)) pushFile(f);
    }
    if (!rawFiles.length) return;

    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const normalized = rawFiles.map((f, idx) => {
      const isGenericImg = f.type.startsWith('image/') && (!f.name || /^image\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
      if (!isGenericImg) return f;
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const uniqueName = `粘贴图片_${stamp}_${idx + 1}.${ext}`;
      return new File([f], uniqueName, { type: f.type, lastModified: Date.now() });
    });

    addFiles(normalized);
    const allImages = normalized.every((f) => f.type.startsWith('image/'));
    toast(allImages ? `已从剪贴板粘贴 ${normalized.length} 张图片` : `已从剪贴板粘贴 ${normalized.length} 份文件`);

    const plainText = cd.getData('text/plain');
    if (!plainText || !plainText.trim()) {
      e.preventDefault();
    }
  };

  const applyPromptItem = (content: string, scenarioId?: string, pages?: number) => {
    setPrompt(content);
    if (scenarioId) setSelectedScenario(scenarioId);
    if (pages) setPageCount(pages);
    setPromptOpen(false);
    setPlusOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const applyScenarioPrompt = async (scId: string, defaultPages: number) => {
    try {
      const r = await api.renderPrompt(scId, { topic: prompt.trim() || '' }, 'generic');
      applyPromptItem(r.prompt, scId, defaultPages);
    } catch (e) {
      toastError(e);
    }
  };

  const startFromComposer = async () => {
    if (submitting) return;
    const text = prompt.trim();
    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
    const isCommandPrompt =
      lines.length > 1 ||
      text.length > 32 ||
      /^(请)?(帮我|替我|给我)?(生成|制作|做|写|出|整理|设计)|的?\s*ppt(吧|呀|啊|吗)?[。！!？?]?$|[，。！？]/i.test(text);
    const topicLine = isCommandPrompt ? '' : text;
    const resolvedPageCount = extractExplicitPageCount(text) ?? pageCount;
    const draftBrief: Brief = {
      topic: topicLine,
      ...(isCommandPrompt && text ? { requirements: text } : {}),
      scenario: selectedScenario,
      pageCount: resolvedPageCount,
      templateId: selectedTplId,
      pipelineId: 'standard',
    };

    // 若用户已在首页附带本地参考文档，先建项目并上传文件，避免跨页跳转丢失 File 对象
    if (attachedFiles.length > 0) {
      setSubmitting(true);
      try {
        const created = await api.createProject(draftBrief);
        const uploaded = await api.uploadFiles(created.id, attachedFiles);
        const errs = uploaded.filter((x) => 'error' in x) as { filename: string; error: string }[];
        if (errs.length) toastError(new Error(errs.map((e) => `${e.filename}：${e.error}`).join('；')));
        else toast(`已上传 ${attachedFiles.length} 份参考资料`);
        navigate(`/new/${created.id}`);
      } catch (err) {
        toastError(err);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      window.sessionStorage.setItem('pptw:draftBrief', JSON.stringify(draftBrief));
      if (text) window.sessionStorage.setItem('pptw:draftTopic', text);
    } catch {
      /* ignore */
    }
    navigate('/new');
  };

  /** 判断直出画布是否应先进入大纲确认环节（支持智能判断 + 用户手动开关） */
  const shouldUseOutlineForCanvas = (text: string, files: File[]): boolean => {
    if (canvasOutlineMode === 'always') return true;
    if (canvasOutlineMode === 'never') return false;
    // 明确只要求 1 页（如“参考这个图生成一页”“做一张架构图”）-> 直接进画布直出
    if (/(?:生成|制作|做|画|出|还原|来)\s*(?:1|一)\s*(?:页|张)|单页|封面页|只要这一页/i.test(text)) {
      return false;
    }
    // 明确提到页数（>=3页进大纲，<=2页直接直出）
    const explicitPages = extractExplicitPageCount(text);
    if (explicitPages !== null) {
      if (explicitPages >= 3) return true;
      if (explicitPages <= 2) return false;
    }
    // 附带了非图片文档资料（PDF/Word/MD/TXT）-> 多为多页完整材料，建议先出大纲
    const hasDocFile = files.some((f) => !f.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
    if (hasDocFile) return true;
    // 仅贴图片且未要求整套汇报 -> 直接直出还原
    const hasImgOnly = files.length > 0 && !hasDocFile;
    if (hasImgOnly && !/整套|整份|完整.*ppt|多页|汇报方案|项目介绍/i.test(text)) return false;
    // 多页完整演示语义或已选用模板做整份 PPT
    if (/整套|整份|完整|全套|项目介绍|汇报\s*ppt|方案\s*ppt|答辩|述职|总结报告|商业计划/i.test(text)) return true;
    if (selectedTplId && text.length >= 16) return true;
    return false;
  };

  /** Gemini 同款直出入口：智能判断是否需要先出大纲确认（可忽略），否则零多余步骤直接进入画布直出 */
  const startHtmlCanvasFromComposer = async () => {
    closeAllMenus();
    if (submitting) return;
    const text = prompt.trim();
    if (!text && attachedFiles.length === 0) {
      toast('请先输入需求或粘贴一张参考图片');
      textareaRef.current?.focus();
      return;
    }
    // 场景提示词还有没填的地方：第一次提醒并定位，再点一次则按“未提供”处理
    const emptySlots = findSlots(prompt).length;
    if (emptySlots && !skippedSlots.current) {
      skippedSlots.current = true;
      toast(`还有 ${emptySlots} 处【】没填。补充后效果更好，再点一次可直接生成`);
      selectSlot(prompt);
      return;
    }
    const basePrompt = markEmptySlots(text) || '根据随附图片的内容与排版结构，生成一页高还原、可编辑的演示幻灯片';
    const effectivePrompt = selectedStyle ? `${basePrompt}\n\n${selectedStyle.promptHint}` : basePrompt;
    const goOutline = shouldUseOutlineForCanvas(text, attachedFiles);
    const resolvedPageCount = extractExplicitPageCount(text) ?? pageCount;
    setSubmitting(true);
    try {
      const draftBrief: Brief = {
        topic: stripEmptySlots(text).slice(0, 48) || 'AI 直出幻灯片',
        requirements: effectivePrompt,
        scenario: selectedScenario,
        pageCount: resolvedPageCount,
        templateId: selectedTplId,
        pipelineId: 'standard',
      };
      const created = await api.createProject(draftBrief);
      let extraImageUrls: string[] = [];
      let extraFileNames: string[] = [];
      if (attachedFiles.length > 0) {
        const uploaded = await api.uploadFiles(created.id, attachedFiles, 'ref');
        const errs = uploaded.filter((x) => 'error' in x) as { filename: string; error: string }[];
        if (errs.length) toastError(new Error(errs.map((e) => `${e.filename}：${e.error}`).join('；')));
        extraImageUrls = uploaded
          .filter((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x && x.kind === 'image')
          .map((x) => x.url);
        extraFileNames = uploaded
          .filter((x): x is { id: string; filename: string; kind: string; chars: number; url: string } => 'url' in x && x.kind !== 'image')
          .map((x) => x.filename);
      }
      if (goOutline) {
        try {
          window.sessionStorage.setItem(
            'pptw:canvasOutlineFlow',
            JSON.stringify({
              projectId: created.id,
              prompt: effectivePrompt,
              extraImageUrls,
              extraFileNames,
            }),
          );
        } catch {
          /* ignore */
        }
        toast('检测到多页/完整演示需求，先为你规划大纲（可随时忽略直接直出）');
        navigate(`/new/${created.id}`);
        return;
      }
      try {
        window.sessionStorage.setItem(
          'pptw:canvasAutoPrompt',
          JSON.stringify({
            projectId: created.id,
            prompt: effectivePrompt,
            extraImageUrls,
            extraFileNames,
          }),
        );
      } catch {
        /* ignore */
      }
      navigate(`/canvas/${created.id}`);
    } catch (err) {
      toastError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setPrompt(val);
    const caret = e.target.selectionStart ?? val.length;
    const detected = detectTrigger(val, caret);
    setTrigger(detected);
    if (detected) setPlusOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger && popoverCount > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % popoverCount);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + popoverCount) % popoverCount);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (trigger.kind === 'at' && atTemplates[activeIdx]) pickTemplate(atTemplates[activeIdx]);
        else if (trigger.kind === 'slash' && slashItems[activeIdx]) runSlash(slashItems[activeIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setTrigger(null);
        return;
      }
    }
    if (e.key === 'Tab' && !trigger) {
      const el = e.currentTarget;
      if (selectSlot(prompt, e.shiftKey ? el.selectionStart : el.selectionEnd, e.shiftKey)) e.preventDefault();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void startHtmlCanvasFromComposer();
    }
  };

  const toggleSymbolTrigger = (kind: 'at' | 'slash') => {
    const symbol = kind === 'at' ? '@' : '/';
    setPlusOpen(false);
    setPromptOpen(false);
    setStyleOpen(false);
    setModeMenuOpen(false);
    const el = textareaRef.current;

    // 已处于同类触发态时再次点击：关闭浮层并清理末尾空触发符，避免重复插入 @@@@@ / /////
    if (trigger?.kind === kind) {
      if (!trigger.query) stripTriggerToken(trigger);
      setTrigger(null);
      requestAnimationFrame(() => el?.focus());
      return;
    }

    // 另一类空触发符处于激活态时：直接替换为当前触发符，不叠加
    let base = prompt;
    if (trigger && !trigger.query) {
      base = (prompt.slice(0, trigger.start) + prompt.slice(trigger.end)).replace(/\s+$/, '');
    }

    // 若输入框末尾已存在同名独立触发符，直接复用而不重复追加
    const trailingRe = new RegExp(`(?:^|\\s)\\${symbol}\\s*$`);
    if (trailingRe.test(base)) {
      const trimmed = base.replace(/\s+$/, '');
      const idx = trimmed.lastIndexOf(symbol);
      setPrompt(trimmed);
      setTrigger({ kind, start: idx, end: idx + 1, query: '' });
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(trimmed.length, trimmed.length);
      });
      return;
    }

    const sep = base && !/\s$/.test(base) ? ' ' : '';
    const next = `${base}${sep}${symbol}`;
    setPrompt(next);
    setTrigger({ kind, start: next.length - 1, end: next.length, query: '' });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.length, next.length);
    });
  };

  const triggerAtPicker = () => toggleSymbolTrigger('at');
  const triggerSlashMenu = () => toggleSymbolTrigger('slash');

  const hasContextPills = !!selectedTpl || !!selectedStyle || attachedFiles.length > 0 || selectedScenario !== 'project-report' || pageCount !== 10;

  const composerOpen =
    hoverOpen || composerFocused || !!prompt || hasContextPills || dragOver || submitting || !!trigger || plusOpen || promptOpen || styleOpen || modeMenuOpen;

  return (
    <div className={`home-stage theme-${theme}`}>
      <HomeAmbientCanvas enabled />
      <div className="container home-content">
      <section className={`home-hero ${snow ? 'snow-on' : ''}`}>
        <HeroSnowfall enabled={snow} />
        <div className="home-hero-inner">
          <div className="home-kicker">
            <i />
            <span>企业母版无损继承 · 原生图表表格 · 作用域锁定精改</span>
          </div>
          <h1 className="home-title">把复杂方案，雕琢成克制有力的演示</h1>

          <div className={`composer-zone ${composerOpen ? 'is-open' : ''}`} onPointerLeave={onComposerLeave}>
          <div className="composer-slot">
          <div
            ref={composerRef}
            className={`composer-wrap ${snow ? 'has-snow' : ''}`}
            onPointerEnter={onComposerEnter}
            onPointerDown={() => { focusedByHover.current = false; }}
            onClick={() => { if (!composerOpen) textareaRef.current?.focus(); }}
            onFocus={() => setComposerFocused(true)}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setComposerFocused(false); }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
            }}
          >
            <ComposerSnowCap enabled={snow} />
            <div className={`composer ${dragOver ? 'drag-over' : ''}`}>
              {hasContextPills ? (
                <div className="composer-context">
                  {selectedTpl ? (
                    <span className="ctx-pill tpl" title={`@${selectedTpl.name}`}>
                      <span className="ctx-swatch" style={{ background: `#${selectedTpl.theme.colors.primary}` }} />
                      <span className="ctx-fname">@{selectedTpl.name}</span>
                      {selectedTpl.kind === 'html-canvas' ? (
                        <em className="ctx-badge">直出</em>
                      ) : selectedTpl.kind === 'native-pptx' ? (
                        <em className="ctx-badge">原生</em>
                      ) : null}
                      <button type="button" className="ctx-x" onClick={() => setSelectedTplId(null)} title="移除模板">
                        ✕
                      </button>
                    </span>
                  ) : null}
                  {selectedStyle ? (
                    <span className="ctx-pill" title={`风格预设：${selectedStyle.name}`}>
                      <span className="ctx-swatch" style={{ background: selectedStyle.preview.primary }} />
                      <span className="ctx-fname">风格：{selectedStyle.name}</span>
                      <button type="button" className="ctx-x" onClick={() => setSelectedStyleId(null)} title="移除风格预设">
                        ✕
                      </button>
                    </span>
                  ) : null}
                  {selectedScenario !== 'project-report' && selectedScenarioObj ? (
                    <span className="ctx-pill" title={`场景：${selectedScenarioObj.name}`}>
                      <span className="ctx-fname">场景：{selectedScenarioObj.name}</span>
                      <button type="button" className="ctx-x" onClick={() => setSelectedScenario('project-report')} title="重置场景">
                        ✕
                      </button>
                    </span>
                  ) : null}
                  {pageCount !== 10 ? (
                    <span className="ctx-pill">
                      <span>约 {pageCount} 页</span>
                      <button type="button" className="ctx-x" onClick={() => setPageCount(10)} title="重置页数">
                        ✕
                      </button>
                    </span>
                  ) : null}
                  {attachedFiles.map((f, idx) => (
                    <AttachedFilePill
                      key={`${f.name}-${f.size}-${idx}`}
                      file={f}
                      onRemove={() => setAttachedFiles((prev) => prev.filter((_, i) => i !== idx))}
                    />
                  ))}
                </div>
              ) : null}

              <div className="composer-line">
              <span className="composer-lead" aria-hidden="true"><Icon name="sparkles" size={17} /></span>
              {!composerOpen ? <RestHint /> : null}
              <textarea
                ref={textareaRef}
                rows={1}
                aria-label="描述你想做的演示"
                value={prompt}
                onChange={handleTextareaChange}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onClick={(e) => {
                  const caret = (e.target as HTMLTextAreaElement).selectionStart ?? prompt.length;
                  setTrigger(detectTrigger(prompt, caret));
                }}
                placeholder={composerOpen ? '写下主题、听众和要点，也可以直接粘贴图片或文档。输入 @ 选母版，输入 / 用命令' : ''}
              />
              <span className="composer-go" aria-hidden="true"><Icon name="arrowUp" size={16} /></span>
              </div>

              <div className="composer-bar">
                <div className="composer-plus-wrap">
                  <button
                    type="button"
                    data-popover-trigger="1"
                    className={`composer-plus ${plusOpen ? 'open' : ''}`}
                    title="添加文件、母版或参数"
                    onClick={() => {
                      setTrigger(null);
                      setPromptOpen(false);
                      setStyleOpen(false);
                      setModeMenuOpen(false);
                      setPlusOpen((o) => !o);
                      setPlusSub('main');
                    }}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                  {plusOpen ? (
                    <div className="composer-popover plus-menu">
                      {plusSub === 'main' ? (
                        <>
                          <div className="pop-head">添加上下文与参数</div>
                          <button type="button" className="pop-item" onClick={() => { setPlusOpen(false); setSavedPrompts(loadSavedPrompts()); setPromptOpen(true); }}>
                            <span className="pop-ico">📝</span>
                            <div className="pop-txt">
                              <b>选用提示词模板</b>
                              <span>从提示词中心或已存常用提示词填入</span>
                            </div>
                            <span className="pop-kbd">/提示词</span>
                          </button>
                          <button type="button" className="pop-item" onClick={() => { setPlusOpen(false); fileRef.current?.click(); }}>
                            <span className="pop-ico">📎</span>
                            <div className="pop-txt">
                              <b>上传参考文档 / 图片</b>
                              <span>Word · PDF · PPTX · Markdown · CSV · 图片</span>
                            </div>
                            <span className="pop-kbd">/上传</span>
                          </button>
                          <button type="button" className="pop-item" onClick={triggerAtPicker}>
                            <span className="pop-ico">@</span>
                            <div className="pop-txt">
                              <b>引用模板母版</b>
                              <span>{sortedTemplates.length} 套可选（支持原生 PPTX 底包）</span>
                            </div>
                            <span className="pop-kbd">@</span>
                          </button>
                          <button type="button" className="pop-item" onClick={() => setPlusSub('scenario')}>
                            <span className="pop-ico">🧭</span>
                            <div className="pop-txt">
                              <b>汇报场景</b>
                              <span>当前：{selectedScenarioObj?.name ?? '项目汇报'}</span>
                            </div>
                            <span className="pop-kbd">›</span>
                          </button>
                          <button type="button" className="pop-item" onClick={() => setPlusSub('pages')}>
                            <span className="pop-ico">#</span>
                            <div className="pop-txt">
                              <b>期望页数</b>
                              <span>当前：{pageCount} 页</span>
                            </div>
                            <span className="pop-kbd">›</span>
                          </button>
                          <div className="pop-sep" />
                          <button type="button" className="pop-item" onClick={() => { setPlusOpen(false); setBlank(true); }}>
                            <span className="pop-ico">＋</span>
                            <div className="pop-txt">
                              <b>新建空白演示</b>
                              <span>直接进入工作台自由排版</span>
                            </div>
                          </button>
                        </>
                      ) : plusSub === 'scenario' ? (
                        <>
                          <div className="pop-head">
                            <button type="button" className="pop-back" onClick={() => setPlusSub('main')}>← 返回</button>
                            <span>选择汇报场景</span>
                          </div>
                          {(scenarios.data ?? []).map((sc) => (
                            <button
                              key={sc.id}
                              type="button"
                              className={`pop-item ${selectedScenario === sc.id ? 'active' : ''}`}
                              onClick={() => {
                                setSelectedScenario(sc.id);
                                setPageCount(sc.defaultPages);
                                setPlusOpen(false);
                                setPlusSub('main');
                              }}
                            >
                              <div className="pop-txt">
                                <b>{sc.name}</b>
                                <span>{sc.description}</span>
                              </div>
                              <span className="pop-kbd">{sc.defaultPages}页</span>
                            </button>
                          ))}
                        </>
                      ) : (
                        <>
                          <div className="pop-head">
                            <button type="button" className="pop-back" onClick={() => setPlusSub('main')}>← 返回</button>
                            <span>选择期望页数</span>
                          </div>
                          <div className="pop-pages-grid">
                            {PAGE_CHOICES.map((n) => (
                              <button
                                key={n}
                                type="button"
                                className={`btn sm ${pageCount === n ? 'primary' : ''}`}
                                onClick={() => {
                                  setPageCount(n);
                                  setPlusOpen(false);
                                  setPlusSub('main');
                                }}
                              >
                                {n} 页
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>

                <input
                  ref={fileRef}
                  type="file"
                  hidden
                  multiple
                  accept=".docx,.pdf,.pptx,.md,.markdown,.txt,.csv,image/*"
                  onChange={(e) => {
                    if (e.target.files?.length) addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  data-popover-trigger="1"
                  className={`composer-icon-btn ${trigger?.kind === 'slash' ? 'active' : ''}`}
                  onClick={triggerSlashMenu}
                  title="快捷命令（输入 / 唤起）"
                  aria-label="快捷命令"
                >
                  <Icon name="terminal" size={14} />
                </button>
                <button
                  type="button"
                  className={`composer-icon-btn ${attachedFiles.length ? 'has-badge' : ''}`}
                  onClick={() => fileRef.current?.click()}
                  title="附带参考图或文档"
                  aria-label="附带资料"
                >
                  <Icon name="paperclip" size={14} />
                  {attachedFiles.length ? <em className="composer-icon-badge">{attachedFiles.length}</em> : null}
                </button>
                <button
                  type="button"
                  data-popover-trigger="1"
                  className={`composer-pill composer-tpl-pill ${trigger?.kind === 'at' || selectedTpl ? 'active' : ''}`}
                  onClick={triggerAtPicker}
                  title={selectedTpl ? selectedTpl.name : '输入 @ 选择母版'}
                >
                  <Icon name="atSign" size={13} className="pill-ico" />
                  <span className="composer-pill-txt">{selectedTpl ? selectedTpl.name : `选择母版 (${sortedTemplates.length})`}</span>
                </button>
                <button
                  type="button"
                  data-popover-trigger="1"
                  className={`composer-pill ${styleOpen || selectedStyle ? 'active' : ''}`}
                  onClick={() => {
                    setTrigger(null);
                    setPlusOpen(false);
                    setPromptOpen(false);
                    setModeMenuOpen(false);
                    setStyleOpen((v) => !v);
                  }}
                  title="看图选择去 AI 味的高级视觉风格预设"
                >
                  <Icon name="palette" size={13} className="pill-ico" />
                  <span>{selectedStyle ? selectedStyle.name : '风格'}</span>
                </button>
                <button
                  type="button"
                  data-popover-trigger="1"
                  className={`composer-pill ${promptOpen ? 'active' : ''}`}
                  onClick={() => {
                    setTrigger(null);
                    setPlusOpen(false);
                    setStyleOpen(false);
                    setModeMenuOpen(false);
                    setSavedPrompts(loadSavedPrompts());
                    setPromptOpen((v) => !v);
                  }}
                  title="从提示词中心选用模板或打开维护界面"
                >
                  <Icon name="navPrompts" size={13} className="pill-ico" />
                  <span>提示词{savedPrompts.length ? ` (${savedPrompts.length})` : ''}</span>
                </button>
                <span style={{ flex: 1, minWidth: 8 }} />
                <button
                  type="button"
                  className={`composer-snow-btn ${snow ? 'active' : ''}`}
                  onClick={toggleSnow}
                  title={snow ? '关闭顶部落雪氛围' : '开启顶部落雪氛围'}
                  aria-label="切换落雪动效"
                >
                  <Icon name="snowflake" size={14} />
                </button>
                <div className="composer-mode-wrap">
                  <div className="composer-split-primary">
                    <button
                      type="button"
                      className="btn primary sm composer-split-main"
                      disabled={submitting}
                      onClick={() => void startHtmlCanvasFromComposer()}
                      title={
                        canvasOutlineMode === 'auto'
                          ? '智能创作：单页/贴图直接出画布，多页汇报或文档先出大纲确认'
                          : canvasOutlineMode === 'always'
                            ? '先出大纲：无论几页都先梳理页面大纲，确认后再逐页直出'
                            : '直接出图：跳过大纲确认环节，直接生成幻灯片'
                      }
                    >
                      <Icon name="zap" size={13} />
                      <span>
                        {submitting
                          ? '准备中…'
                          : canvasOutlineMode === 'auto'
                            ? '智能创作'
                            : canvasOutlineMode === 'always'
                              ? '先出大纲'
                              : '直接出图'}
                      </span>
                      <span className="composer-kbd">⌘↵</span>
                    </button>
                    <button
                      type="button"
                      data-popover-trigger="1"
                      className={`btn primary sm composer-split-caret ${modeMenuOpen ? 'open' : ''}`}
                      disabled={submitting}
                      onClick={() => {
                        setTrigger(null);
                        setPlusOpen(false);
                        setPromptOpen(false);
                        setStyleOpen(false);
                        setModeMenuOpen((v) => !v);
                      }}
                      title="切换生成方式（智能判断 / 先出大纲 / 直接出图）"
                      aria-label="切换生成方式"
                    >
                      <Icon name="chevronDown" size={12} />
                    </button>
                  </div>
                  {modeMenuOpen ? (
                    <div className="composer-mode-menu">
                      <div className="pop-head">
                        <span>选择创作流程</span>
                      </div>
                      {(
                        [
                          {
                            id: 'auto',
                            title: '智能创作',
                            badge: '推荐',
                            desc: '单页/贴图直接出画布；多页汇报或上传文档时先给大纲确认',
                          },
                          {
                            id: 'always',
                            title: '先出大纲',
                            desc: '无论几页都先梳理大纲，确认后再按页逐张精绘',
                          },
                          {
                            id: 'never',
                            title: '直接出图',
                            desc: '跳过大纲确认环节，直接按当前描述生成幻灯片',
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`composer-mode-opt ${canvasOutlineMode === opt.id ? 'active' : ''}`}
                          onClick={() => setOutlineMode(opt.id)}
                        >
                          <div className="composer-mode-opt-head">
                            <b>{opt.title}</b>
                            {'badge' in opt ? <span className="tag brand">{opt.badge}</span> : null}
                            {canvasOutlineMode === opt.id ? <Icon name="check" size={13} /> : null}
                          </div>
                          <span>{opt.desc}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* @ 模板联想浮层 */}
              {trigger?.kind === 'at' ? (
                <div className="composer-popover trigger-menu">
                  <div className="pop-head">
                    <span>@ 选择模板母版</span>
                    <span className="faint">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
                  </div>
                  {atTemplates.length === 0 ? (
                    <div className="pop-empty">没有匹配「{trigger.query}」的模板</div>
                  ) : (
                    atTemplates.map((t, idx) => (
                      <button
                        key={t.id}
                        type="button"
                        className={`pop-item ${idx === activeIdx ? 'active' : ''}`}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          pickTemplate(t);
                        }}
                      >
                        <TemplateMiniCover template={t} />
                        <div className="pop-txt">
                          <b>
                            {t.name}
                            {t.kind === 'native-pptx' ? (
                              <span className="tag brand" style={{ height: 18, fontSize: 10, padding: '0 6px', marginLeft: 6 }}>
                                原生 PPTX · {t.nativeSlides?.length ?? 0} 页
                              </span>
                            ) : (
                              <span className="tag" style={{ height: 18, fontSize: 10, padding: '0 6px', marginLeft: 6 }}>
                                内置
                              </span>
                            )}
                          </b>
                          <span>{t.description}</span>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              ) : null}

              {/* 去 AI 味视觉风格预设浮层（看图选风格） */}
              {styleOpen ? (
                <div className="composer-popover style-preset-popover">
                  <div className="pop-head">
                    <span>看图选风格 · 去 AI 味视觉预设</span>
                    {selectedStyle ? (
                      <button type="button" className="pop-link-btn" onClick={() => setSelectedStyleId(null)}>
                        恢复默认
                      </button>
                    ) : (
                      <span className="faint">点选后自动注入配色与排版 DNA</span>
                    )}
                  </div>
                  <div className="style-preset-grid">
                    {VISUAL_STYLE_PRESETS.map((sp) => {
                      const active = selectedStyleId === sp.id;
                      return (
                        <button
                          key={sp.id}
                          type="button"
                          className={`style-preset-card ${active ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedStyleId(active ? null : sp.id);
                            setStyleOpen(false);
                          }}
                        >
                          <div className="sp-thumb" style={{ background: sp.preview.bg }}>
                            <span className="sp-bar" style={{ background: sp.preview.primary }} />
                            <span className="sp-title" style={{ color: sp.preview.ink }}>Aa</span>
                            <div className="sp-cards">
                              <i style={{ background: sp.preview.surface, borderColor: sp.preview.dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.08)' }} />
                              <i style={{ background: sp.preview.surface, borderColor: sp.preview.dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.08)' }} />
                            </div>
                            <span className="sp-dot" style={{ background: sp.preview.accent }} />
                          </div>
                          <div className="sp-info">
                            <div className="sp-name">
                              <b>{sp.name}</b>
                              <em>{sp.tag}</em>
                            </div>
                            <p>{sp.desc}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* 提示词选择浮层（衔接提示词中心） */}
              {promptOpen ? (
                <div className="composer-popover trigger-menu">
                  <div className="pop-head">
                    <span>提示词模板</span>
                    <button
                      type="button"
                      className="pop-link-btn"
                      onClick={() => {
                        setPromptOpen(false);
                        navigate('/prompts');
                      }}
                    >
                      去提示词中心维护 →
                    </button>
                  </div>
                  {savedPrompts.length > 0 ? (
                    <>
                      <div className="pop-subh">我的常用提示词</div>
                      {savedPrompts.map((sp) => (
                        <button
                          key={sp.id}
                          type="button"
                          className="pop-item"
                          onClick={() => applyPromptItem(sp.content, sp.scenarioId, sp.pages)}
                        >
                          <div className="pop-txt">
                            <b>{sp.name}</b>
                            <span>{sp.content.replace(/\s+/g, ' ').slice(0, 56)}…</span>
                          </div>
                          {sp.pages ? <span className="pop-kbd">{sp.pages}页</span> : null}
                        </button>
                      ))}
                      <div className="pop-sep" />
                    </>
                  ) : null}
                  <div className="pop-subh">场景提示词模板</div>
                  {(scenarios.data ?? []).map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      className={`pop-item ${selectedScenario === sc.id ? 'active' : ''}`}
                      onClick={() => void applyScenarioPrompt(sc.id, sc.defaultPages)}
                    >
                      <div className="pop-txt">
                        <b>{sc.name}</b>
                        <span>{sc.structure.slice(0, 4).join(' → ')}</span>
                      </div>
                      <span className="pop-kbd">{sc.defaultPages}页</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {/* / 命令联想浮层 */}
              {trigger?.kind === 'slash' ? (
                <div className="composer-popover trigger-menu">
                  <div className="pop-head">
                    <span>/ 快捷指令</span>
                    <span className="faint">↑↓ 选择 · Enter 执行</span>
                  </div>
                  {slashItems.length === 0 ? (
                    <div className="pop-empty">没有匹配「/{trigger.query}」的命令</div>
                  ) : (
                    slashItems.map((c, idx) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`pop-item ${idx === activeIdx ? 'active' : ''}`}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          runSlash(c);
                        }}
                      >
                        <div className="pop-txt">
                          <b>
                            <code className="pop-cmd">{c.cmd}</code> {c.label}
                          </b>
                          <span>{c.desc}</span>
                        </div>
                        {c.badge ? <span className="pop-kbd">{c.badge}</span> : null}
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          </div>

          </div>
          <div className="composer-prompts" role="group" aria-label="场景提示词">
            {PROMPT_PRESETS.map((p) => (
              <button key={p.id} type="button" className={`chip composer-scene ${activePreset?.id === p.id ? 'active' : ''}`} title={`${p.hint}（${p.pages} 页）`} onClick={() => void applyPreset(p)}>
                <Icon name={p.icon} size={13} />
                {p.label}
              </button>
            ))}
          </div>
          </div>
        </div>
      </section>

      <div className="gallery-bar">
        <button type="button" className={`gallery-tab ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
          最近演示 ({list.data?.length ?? 0})
        </button>
        <button type="button" className={`gallery-tab ${filter === 'generated' ? 'active' : ''}`} onClick={() => setFilter('generated')}>
          已生成 ({list.data?.filter((p) => p.status === 'generated').length ?? 0})
        </button>
        <button type="button" className={`gallery-tab ${filter === 'draft' ? 'active' : ''}`} onClick={() => setFilter('draft')}>
          大纲与草稿 ({list.data?.filter((p) => p.status !== 'generated').length ?? 0})
        </button>
        {cases.data?.length ? (
          <button type="button" className={`gallery-tab ${filter === 'cases' ? 'active' : ''}`} onClick={() => setFilter('cases')}>
            案例 ({cases.data.length})
          </button>
        ) : null}
        {isAdmin ? (
          <button type="button" className={`gallery-tab ${filter === 'everyone' ? 'active' : ''}`} onClick={() => setFilter('everyone')}>
            所有人{filter === 'everyone' && everyone.data ? ` (${everyone.data.length})` : ''}
          </button>
        ) : null}
        <GallerySearch value={q} onChange={setQ} />
      </div>

      {list.loading && !list.data ? <div className="empty">加载中…</div> : null}
      {!list.loading && q.trim() && filtered.length === 0 && list.data && list.data.length > 0 ? (
        <div className="card empty" style={{ marginBottom: 12, padding: '12px 16px' }}>
          没有找到标题包含「{q.trim()}」的演示项目。
          <a onClick={() => setQ('')} style={{ cursor: 'pointer', marginLeft: 6 }}>
            清空搜索 →
          </a>
        </div>
      ) : null}

      <div className="gallery-carousel-wrap" ref={galleryRef}>
        {totalPages > 1 ? (
          <button
            type="button"
            className="gallery-side-arrow prev"
            disabled={safePage <= 0}
            onClick={() => goGalleryPage(safePage - 1)}
            aria-label="上一页"
            title="上一页"
          >
            <Icon name="chevronLeft" size={18} />
          </button>
        ) : null}

        <div key={`${safePage}-${pageSize}`} className={`gallery-grid gallery-paged dir-${pageDir}`} style={{ gridTemplateColumns: `repeat(${fit.cols}, minmax(0, 1fr))` }}>
          {pageSlots.map((slot) => {
            if (slot.kind === 'add') {
              return (
                <div
                  key="ghost-add"
                  role="button"
                  tabIndex={0}
                  className="ghost-add-card"
                  onClick={() => navigate('/new')}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/new')}
                >
                  <span className="ghost-add-circle">
                    <Icon name="plus" size={20} />
                  </span>
                  <div className="ghost-add-title">新建演示文稿</div>
                  <div className="ghost-add-sub">AI 匹配企业母版生成大纲与全套幻灯片</div>
                  <div className="ghost-add-actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="btn sm" onClick={() => setBlank(true)}>
                      <Icon name="filePlus" size={12} />
                      新建空白稿
                    </button>
                  </div>
                </div>
              );
            }
            const { project: p, idx } = slot;
            const tplName = templates.data?.find((t) => t.id === p.templateId)?.name ?? '自定义风格';
            const bgJob = genJobs[p.id];
            const isRunning = bgJob?.status === 'running';
            const isBgDoneOutline = bgJob?.status === 'done' && bgJob.phase === 'outline';
            const isBgDoneDeck = bgJob?.status === 'done' && bgJob.phase === 'deck';
            const [stLabel, stTone] = isRunning
              ? [bgJob.phase === 'deck' ? '生成 PPT 中…' : '生成大纲中…', 'brand']
              : isBgDoneDeck
                ? ['已生成', 'ok']
                : isBgDoneOutline
                  ? ['待确认大纲', 'brand']
                  : STATUS[p.status] ?? [p.status, ''];
            const canvasTask = canvasTasks[p.id]?.task;
            const isCanvas = p.isHtmlCanvas || !!canvasTask;
            const canvasLabel = canvasTask
              ? `${canvasTaskLabel(canvasTask)}…`
              : p.slides > 0
                ? '直出画布'
                : p.canvasStatus === 'error'
                  ? '生成失败，可重试'
                  : p.canvasStatus === 'cancelled'
                    ? '已停止，可重试'
                    : '直出画布';
            const targetRoute = isRunning
              ? `/new/${p.id}`
              : isCanvas
                ? `/canvas/${p.id}`
                : p.status === 'generated' || isBgDoneDeck
                  ? `/p/${p.id}`
                  : `/new/${p.id}`;
            // 演示、分享、下载都需要已经有页面；在线分享目前只有画布项目支持
            // 生成中内容还会变，和画布工具栏一致，完成后再开放
            const hasPages = !isRunning && !canvasTask && (isCanvas ? p.slides > 0 : p.status === 'generated' || isBgDoneDeck);
            const download = (format: 'pptx' | 'html') => {
              setDownloading((s) => new Set(s).add(p.id));
              void downloadProject(p, format).finally(() =>
                setDownloading((s) => {
                  const next = new Set(s);
                  next.delete(p.id);
                  return next;
                }),
              );
            };
            const busy = downloading.has(p.id);
            const isCaseView = filter === 'cases';
            const show = () => void window.open(api.showUrl(p.id), '_blank', 'noopener');
            const actions: DeckAction[] = isCaseView
              ? [
                  { key: 'show', label: '从头看', icon: 'play', run: show },
                  { key: 'copy', label: '复制一份来改', icon: 'copy', run: () => void copyCase(p) },
                  ...(isAdmin ? [{ key: 'case', label: '从案例里撤下', icon: 'eyeOff' as const, menuOnly: true, run: () => void toggleCase({ ...p, isCase: true }) }] : []),
                ]
              : [
              { key: 'edit', label: isRunning || canvasTask ? '查看进度' : '编辑', icon: 'edit', run: () => navigate(targetRoute) },
              ...(hasPages && p.isHtmlCanvas ? [{ key: 'share', label: '分享', icon: 'share' as const, run: () => setShareId(p.id) }] : []),
              ...(hasPages
                ? [
                    { key: 'present', label: '演示', icon: 'play' as const, run: () => navigate(`${p.isHtmlCanvas ? '/canvas' : '/p'}/${p.id}/present`) },
                    { key: 'pptx', label: '下载 PPTX', icon: 'download' as const, busy, run: () => download('pptx') },
                  ]
                : []),
              ...(hasPages && p.isHtmlCanvas ? [{ key: 'html', label: '下载网页版', icon: 'code' as const, busy, menuOnly: true, run: () => download('html') }] : []),
              ...(isAdmin && hasPages && p.isHtmlCanvas ? [{ key: 'case', label: p.isCase ? '从案例里撤下' : '设为案例，所有人可看', icon: (p.isCase ? 'eyeOff' : 'users') as 'eyeOff' | 'users', menuOnly: true, run: () => void toggleCase(p) }] : []),
              { key: 'delete', label: '删除', icon: 'trash', danger: true, run: () => void deleteDeck(p) },
            ];
            return (
              <article
                key={p.id}
                className="deck-card"
                onClick={() => (isCaseView ? show() : navigate(targetRoute))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCardMenu({ x: e.clientX, y: e.clientY, title: p.title, actions });
                }}
              >
                <div className="deck-cover-wrap">
                  <ProjectCover project={p} index={idx} tplName={isCanvas ? 'AI 直出画布' : tplName} />
                  <DeckActionTray actions={actions} />
                </div>
                <div className="deck-meta">
                  <div className="deck-meta-text">
                    <div className="deck-meta-name">{p.title}</div>
                    <div className="deck-meta-sub">
                      {isCaseView ? '点开从头看到尾，喜欢就复制一份来改' : <>{filter === 'everyone' ? `${p.ownerName ?? '无归属'}，` : isCanvas ? '' : `${tplName} · `}更新于 {fmtTime(p.updatedAt)}</>}
                    </div>
                  </div>
                  <span className={`tag ${isCaseView || p.isCase ? 'ok' : isCanvas ? (canvasLabel.endsWith('可重试') ? 'warn' : 'brand') : stTone}`}>{isCaseView || p.isCase ? '案例' : isCanvas ? canvasLabel : stLabel}</span>
                </div>
              </article>
            );
          })}
        </div>

        {totalPages > 1 ? (
          <button
            type="button"
            className="gallery-side-arrow next"
            disabled={safePage >= totalPages - 1}
            onClick={() => goGalleryPage(safePage + 1)}
            aria-label="下一页"
            title="下一页"
          >
            <Icon name="chevronRight" size={18} />
          </button>
        ) : null}
      </div>

      {/* 极简抽象胶囊滑块分页器（无数字，支持点击滑块与左右轻点切换） */}
      {totalPages > 1 ? (
        <nav className="gallery-pager" aria-label="画廊分页">
          <button
            type="button"
            className="gallery-pager-btn"
            disabled={safePage <= 0}
            onClick={() => goGalleryPage(safePage - 1)}
            aria-label="上一页"
          >
            <Icon name="chevronLeft" size={14} />
          </button>
          <div className="gallery-pager-track">
            {Array.from({ length: totalPages }, (_, i) => (
              <button
                key={i}
                type="button"
                className={`gallery-pager-pill ${i === safePage ? 'active' : ''}`}
                onClick={() => goGalleryPage(i)}
                aria-label={`切换到第 ${i + 1} 屏`}
                aria-current={i === safePage ? 'page' : undefined}
              />
            ))}
          </div>
          <button
            type="button"
            className="gallery-pager-btn"
            disabled={safePage >= totalPages - 1}
            onClick={() => goGalleryPage(safePage + 1)}
            aria-label="下一页"
          >
            <Icon name="chevronRight" size={14} />
          </button>
        </nav>
      ) : null}

      {cardMenu ? <DeckContextMenu {...cardMenu} onClose={closeCardMenu} /> : null}
      {shareId ? <ShareDialog projectId={shareId} onClose={() => setShareId(null)} /> : null}

      {blank ? (
        <Modal
          title="新建空白演示文稿"
          icon="filePlus"
          onClose={() => setBlank(false)}
          footer={
            <>
              <button className="btn" onClick={() => setBlank(false)}>
                <Icon name="x" size={13} />
                取消
              </button>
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
                <Icon name="plus" size={13} />
                创建
              </button>
            </>
          }
        >
          <div className="field">
            <label><Icon name="type" size={13} />标题</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="未命名演示文稿" />
          </div>
          <div className="field">
            <label><Icon name="layout" size={13} />模板</label>
            <Select
              value={tpl || templates.data?.[0]?.id || ''}
              onChange={(v) => setTpl(v)}
              options={(templates.data ?? []).map((t) => ({
                value: t.id,
                label: t.name,
                badge: t.kind === 'native-pptx' ? `原生 ${t.nativeSlides?.length ?? 0} 页` : undefined,
              }))}
            />
          </div>
        </Modal>
      ) : null}
      </div>
    </div>
  );
}
