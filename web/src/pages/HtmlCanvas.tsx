import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type HtmlCanvasMessage, type HtmlCanvasVersion, type HtmlDeckState, type Project } from '../api';
import { Icon } from '../components/Icons';
import { convertHtmlSlidesToDeck } from '../canvas/htmlToDeck';
import { buildInteractiveIframeDoc, buildStandaloneExportHtml } from '../canvas/iframeShell';
import { fmtTime, navigate, toast, toastError } from '../ui';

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
}

interface HistorySnapshot {
  html: string;
  headCss: string;
  slideCount: number;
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

export function HtmlCanvas({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  const [loadingProject, setLoadingProject] = useState(true);

  const [title, setTitle] = useState('AI 直出幻灯片');
  const [editingTitle, setEditingTitle] = useState(false);
  const [html, setHtml] = useState('');
  const [headCss, setHeadCss] = useState('');
  const [slideCount, setSlideCount] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [messages, setMessages] = useState<HtmlCanvasMessage[]>([]);
  const [versions, setVersions] = useState<HtmlCanvasVersion[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string | undefined>(undefined);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [modelLabel, setModelLabel] = useState<string | null>(null);

  // iframe 重载触发器：仅全量生成或 Undo/Redo 时递增，避免原地改字/热更新闪屏
  const [docEpoch, setDocEpoch] = useState(0);
  const docHtmlRef = useRef({ html: '', headCss: '' });
  const initSlideRef = useRef(0);
  const pendingPatchMetaRef = useRef<{ instruction: string; label: string; images?: string[] } | null>(null);

  // Undo / Redo 历史栈
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  // 生成流状态（思考过程默认收起，保持画面极简高级）
  const [generating, setGenerating] = useState(false);
  const [streamThought, setStreamThought] = useState('');
  const [streamChars, setStreamChars] = useState(0);
  const [showThought, setShowThought] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const thoughtBoxRef = useRef<HTMLPreElement>(null);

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

  // 底部多模态追问输入框
  const [chatInput, setChatInput] = useState('');
  const [chatFiles, setChatFiles] = useState<File[]>([]);
  const chatFileRef = useRef<HTMLInputElement>(null);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const exportWrapRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef({ html: '', headCss: '', title: '', slideCount: 1, messages: [] as HtmlCanvasMessage[] });
  latestStateRef.current = { html, headCss, title, slideCount: Math.max(1, slideCount), messages };

  // 点击外部关闭导出下拉
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (exportWrapRef.current && !exportWrapRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // 思考区自动跟随最新内容
  useEffect(() => {
    const el = thoughtBoxRef.current;
    if (el && generating) el.scrollTop = el.scrollHeight;
  }, [streamThought, generating]);

  const pushHistory = useCallback((snap: HistorySnapshot) => {
    setHistory((prev) => {
      const base = prev.slice(0, historyIdx + 1);
      const next = [...base, snap].slice(-40);
      setHistoryIdx(next.length - 1);
      return next;
    });
  }, [historyIdx]);

  const schedulePersist = useCallback(
    (
      nextHtml: string,
      nextCss: string,
      nextCount: number,
      nextTitle?: string,
      recordVersion?: { action: 'patch' | 'restore' | 'generate' | 'append'; prompt: string; summary: string; images?: string[] },
    ) => {
      setSavedFlag(false);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(async () => {
        setSaving(true);
        try {
          const saved = await api.canvasSave(projectId, {
            title: nextTitle ?? latestStateRef.current.title,
            html: nextHtml,
            headCss: nextCss,
            slideCount: nextCount,
            messages: latestStateRef.current.messages,
            ...(recordVersion ? { recordVersion } : {}),
          });
          if (saved.htmlDeck?.versions) setVersions(saved.htmlDeck.versions);
          if (saved.htmlDeck?.activeVersionId) setActiveVersionId(saved.htmlDeck.activeVersionId);
          setSavedFlag(true);
        } catch {
          /* ignore transient save error */
        } finally {
          setSaving(false);
        }
      }, recordVersion ? 80 : 500);
    },
    [projectId],
  );

  // 加载项目并检查是否从首页自动发起首次直出
  const runGenerate = useCallback(
    async (
      promptText: string,
      opts: { currentHtml?: string; currentHeadCss?: string; extraImageUrls?: string[]; extraFileNames?: string[] } = {},
    ) => {
      if (!promptText.trim()) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      setGenerating(true);
      setSelected(null);
      setStreamThought('');
      setStreamChars(0);
      setShowThought(false);

      const optimisticUser: HtmlCanvasMessage = {
        id: `m-local-${Date.now()}`,
        role: 'user',
        content: promptText.trim(),
        ...(opts.extraImageUrls?.length ? { images: opts.extraImageUrls } : {}),
        ...(opts.extraFileNames?.length ? { files: opts.extraFileNames } : {}),
        at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);

      let completed = false;
      try {
        await api.canvasGenerateStream(
          projectId,
          {
            prompt: promptText.trim(),
            currentHtml: opts.currentHtml,
            currentHeadCss: opts.currentHeadCss,
            extraImageUrls: opts.extraImageUrls,
            extraFileNames: opts.extraFileNames,
          },
          (ev) => {
            if (ev.type === 'chunk') {
              if (ev.kind === 'thought' && ev.text) {
                setStreamThought((prev) => (prev + ev.text).slice(-8000));
              } else if (ev.kind === 'text' && ev.text) {
                setStreamChars((c) => c + ev.text!.length);
              }
            } else if (ev.type === 'result' && ev.data) {
              completed = true;
              const res = ev.data as HtmlDeckState;
              const nextCss = res.headCss || '';
              const nextFocus = typeof res.focusSlideIndex === 'number' ? Math.max(0, Math.min((res.slideCount || 1) - 1, res.focusSlideIndex)) : 0;
              setTitle(res.title || 'AI 直出幻灯片');
              setHtml(res.html);
              setHeadCss(nextCss);
              setSlideCount(res.slideCount || 1);
              setCurrentSlide(nextFocus);
              initSlideRef.current = nextFocus;
              setMessages(res.messages ?? []);
              if (res.versions) setVersions(res.versions);
              if (res.activeVersionId) setActiveVersionId(res.activeVersionId);
              if (res.model) setModelLabel(res.model);
              docHtmlRef.current = { html: res.html, headCss: nextCss };
              setDocEpoch((n) => n + 1);
              setHistory((prev) => {
                const next = [...prev.slice(0, Math.max(0, prev.length)), { html: res.html, headCss: nextCss, slideCount: res.slideCount || 1 }].slice(-40);
                setHistoryIdx(next.length - 1);
                return next;
              });
              setSavedFlag(true);
            } else if (ev.type === 'error') {
              toastError(new Error(ev.message || '直出生成失败'));
            }
          },
          ac.signal,
        );
      } catch (e) {
        if (!ac.signal.aborted) toastError(e);
      } finally {
        if (abortRef.current === ac) abortRef.current = null;
        setGenerating(false);
      }
      return completed;
    },
    [projectId],
  );

  useEffect(() => {
    let alive = true;
    setLoadingProject(true);
    api.project(projectId).then(
      (p) => {
        if (!alive) return;
        setProject(p);
        setTitle(p.htmlDeck?.title || p.title || 'AI 直出幻灯片');
        if (p.htmlDeck?.html) {
          const css = p.htmlDeck.headCss || '';
          setHtml(p.htmlDeck.html);
          setHeadCss(css);
          setSlideCount(p.htmlDeck.slideCount || 1);
          setMessages(p.htmlDeck.messages ?? []);
          setVersions(p.htmlDeck.versions ?? []);
          setActiveVersionId(p.htmlDeck.activeVersionId);
          setModelLabel(p.htmlDeck.model ?? null);
          docHtmlRef.current = { html: p.htmlDeck.html, headCss: css };
          initSlideRef.current = 0;
          setDocEpoch((n) => n + 1);
          setHistory([{ html: p.htmlDeck.html, headCss: css, slideCount: p.htmlDeck.slideCount || 1 }]);
          setHistoryIdx(0);
        }
        setLoadingProject(false);

        // 检查是否有从首页带入的自动直出指令（兼容 React StrictMode 双挂载：不立即删除，待生成真正完成后再清理）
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
              autoPayload = parsed;
            }
          }
        } catch {
          /* ignore */
        }

        if (autoPayload) {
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
        } else if (!p.htmlDeck?.html) {
          // 未从首页携带内容且项目尚未生成过幻灯片，不允许空进画布页，拦截回首页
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

  // 监听 iframe 内部元素点选、原地编辑与页码同步
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pptw:slide-state') {
        setCurrentSlide(msg.currentSlide ?? 0);
        if (typeof msg.totalSlides === 'number' && msg.totalSlides > 0) setSlideCount(msg.totalSlides);
      } else if (msg.type === 'pptw:select') {
        setSelected({
          slideIndex: msg.slideIndex ?? 0,
          elId: msg.elId ?? '',
          tag: msg.tag ?? 'div',
          label: msg.label ?? '选中元素',
          isText: !!msg.isText,
          outerHtml: msg.outerHtml ?? '',
          slideHtml: msg.slideHtml ?? '',
          rect: msg.rect ?? { left: 100, top: 100, width: 200, height: 40 },
          hasParent: !!msg.hasParent,
        });
        setPatchInput('');
        setPatchFiles([]);
      } else if (msg.type === 'pptw:rect' && msg.rect) {
        setSelected((prev) => (prev ? { ...prev, rect: msg.rect } : prev));
      } else if (msg.type === 'pptw:clear') {
        setSelected(null);
      } else if (msg.type === 'pptw:html-changed' && typeof msg.slidesHtml === 'string') {
        const nextCount = typeof msg.slideCount === 'number' && msg.slideCount > 0 ? msg.slideCount : slideCount || 1;
        setHtml(msg.slidesHtml);
        setSlideCount(nextCount);
        docHtmlRef.current = { html: msg.slidesHtml, headCss: latestStateRef.current.headCss };
        pushHistory({ html: msg.slidesHtml, headCss: latestStateRef.current.headCss, slideCount: nextCount });
        const patchMeta = msg.reason === 'patch' ? pendingPatchMetaRef.current : null;
        if (patchMeta) pendingPatchMetaRef.current = null;
        schedulePersist(
          msg.slidesHtml,
          latestStateRef.current.headCss,
          nextCount,
          undefined,
          patchMeta
            ? {
                action: 'patch',
                prompt: patchMeta.instruction,
                summary: `精改「${patchMeta.label}」· ${nextCount} 页`,
                images: patchMeta.images,
              }
            : undefined,
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [pushHistory, schedulePersist, slideCount]);

  // 构造稳定 srcDoc（仅 docEpoch 改变时刷新）
  const iframeSrcDoc = useMemo(() => {
    if (!docHtmlRef.current.html) return '';
    return buildInteractiveIframeDoc(docHtmlRef.current.html, docHtmlRef.current.headCss, {
      activeIndex: initSlideRef.current,
      darkBackdrop: darkStage,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docEpoch]);

  const sendToIframe = (payload: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(payload, '*');
  };

  const goSlide = (idx: number) => {
    const next = Math.max(0, Math.min(Math.max(0, slideCount - 1), idx));
    setCurrentSlide(next);
    setSelected(null);
    sendToIframe({ type: 'pptw:set-slide', index: next });
  };

  const toggleDarkStage = () => {
    setDarkStage((v) => {
      const next = !v;
      sendToIframe({ type: 'pptw:set-dark', dark: next });
      return next;
    });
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
      setDocEpoch((n) => n + 1);
      schedulePersist(snap.html, snap.headCss, snap.slideCount);
    },
    [schedulePersist],
  );

  const handleUndo = () => {
    if (!canUndo) return;
    applySnapshot(history[historyIdx - 1], historyIdx - 1);
  };

  const handleRedo = () => {
    if (!canRedo) return;
    applySnapshot(history[historyIdx + 1], historyIdx + 1);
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
      toast(res.mode === 'slide' ? '已联动更新当前整页' : `已精准修改「${selected.label}」`);
    } catch (e) {
      toastError(e);
    } finally {
      setPatching(false);
    }
  };

  // 底部多模态对话提交（加页 / 换风格 / 整份迭代）
  const submitChatFollowup = async () => {
    if (generating) return;
    const text = chatInput.trim();
    if (!text && chatFiles.length === 0) return;
    const effectivePrompt = text || '请结合我新上传的图片与参考资料，更新或补充当前幻灯片内容';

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
    setChatInput('');
    setChatFiles([]);
    await runGenerate(effectivePrompt, {
      currentHtml: html || undefined,
      currentHeadCss: headCss || undefined,
      extraImageUrls,
      extraFileNames,
    });
  };

  // 导出动作：1) 转入三栏工作台编辑；2) 导出可编辑 PPTX；3) 导出 PDF；4) 下载独立 HTML
  const handleTransferToWorkbench = async () => {
    if (!html || exporting) return;
    setExportOpen(false);
    setExporting('workbench');
    try {
      const deck = await convertHtmlSlidesToDeck(html, headCss, { projectId, title });
      await api.canvasToDeck(projectId, deck);
      toast('已转换为可编辑画布，正在进入三栏工作台…');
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
      const deck = await convertHtmlSlidesToDeck(html, headCss, { projectId, title });
      const { blob, filename, warning } = await api.exportCustomDeckPptx(projectId, deck, title);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(warning ? `已导出 PPTX（提示：${warning}）` : '已导出可编辑 PPTX 文件');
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
    toast('已下载独立 HTML 演示文稿');
  };

  // 计算悬浮气泡「请描述更改 ↑」相对舞台的安全位置（加上 iframe 在舞台内的 offsetTop/offsetLeft）
  const popoverPos = useMemo(() => {
    if (!selected || !stageRef.current) return null;
    const sw = stageRef.current.clientWidth || 960;
    const sh = stageRef.current.clientHeight || 560;
    const ox = iframeRef.current?.offsetLeft ?? 0;
    const oy = iframeRef.current?.offsetTop ?? 0;
    const popW = Math.min(440, sw - 24);
    const popH = 96;
    const elLeft = ox + selected.rect.left;
    const elTop = oy + selected.rect.top;
    const rawLeft = elLeft + Math.min(selected.rect.width * 0.15, 100);
    const left = Math.max(12, Math.min(sw - popW - 12, rawLeft));
    const belowTop = elTop + selected.rect.height + 10;
    const top = belowTop + popH <= sh - 8 ? belowTop : Math.max(12, elTop - popH - 10);
    return { left, top, width: popW };
  }, [selected]);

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

  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');

  if (loadingProject) {
    return (
      <div className="hc-page">
        <div className="hc-card">
          <div className="hc-shimmer-stage">
            <div className="hc-shimmer-pill">正在加载直出画布…</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`hc-page ${fullscreen ? 'is-fullscreen' : ''}`}>
      {/* 顶部对话摘要条（复刻 Gemini 居中对话流提示） */}
      {!fullscreen && (lastUserMsg || generating) ? (
        <div className="hc-convo-strip">
          {lastUserMsg ? (
            <div className="hc-user-row">
              {lastUserMsg.images?.length ? (
                <div className="hc-user-thumbs">
                  {lastUserMsg.images.map((u, idx) => (
                    <img key={idx} src={u} alt="参考图" />
                  ))}
                </div>
              ) : null}
              <div className="hc-user-bubble">{lastUserMsg.content}</div>
            </div>
          ) : null}
          <div className="hc-ai-line">
            {generating
              ? '正在根据您提供的内容与视觉结构，雕琢可编辑的演示幻灯片…'
              : lastAssistantMsg?.content || null}
          </div>
        </div>
      ) : null}

      {/* 主画布 + 可展开的创作流水线版本面板 */}
      <div className={`hc-workspace ${timelineOpen && !fullscreen ? 'with-timeline' : ''}`}>
      {/* 中央主预览与编辑卡片（1:1 对标 Gemini Canvas 卡片） */}
      <div className={`hc-card ${darkStage ? 'dark-stage' : ''}`}>
        <div className="hc-card-head">
          <div className="hc-head-left">
            <span className="hc-brand-dots" aria-hidden="true">
              <i /><i /><i />
            </span>
            {editingTitle ? (
              <input
                className="hc-title-input"
                value={title}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => {
                  setEditingTitle(false);
                  if (html) schedulePersist(html, headCss, slideCount || 1, title);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setEditingTitle(false);
                    if (html) schedulePersist(html, headCss, slideCount || 1, title);
                  }
                }}
              />
            ) : (
              <button type="button" className="hc-title-btn" onClick={() => setEditingTitle(true)} title="点击修改标题">
                {title}
              </button>
            )}
            {modelLabel ? <span className="hc-model-chip">{modelLabel}</span> : null}
          </div>

          <div className="hc-head-right">
            <span className={`hc-save-dot ${saving ? 'saving' : savedFlag ? 'saved' : ''}`} title={saving ? '保存中…' : savedFlag ? '已保存至本地项目' : '有未保存修改'}>
              <Icon name={saving ? 'loader' : 'check'} size={14} />
            </span>

            <button
              type="button"
              className={`hc-pipeline-btn ${timelineOpen ? 'active' : ''}`}
              onClick={() => setTimelineOpen((v) => !v)}
              title="查看创作流水线与历史版本回退"
            >
              <Icon name="history" size={14} />
              <span>流水线{versions.length ? ` (${versions.length})` : ''}</span>
            </button>

            <button type="button" className="hc-icon-btn" onClick={handleUndo} disabled={!canUndo || generating} title="撤销">
              <Icon name="undo" size={16} />
            </button>
            <button type="button" className="hc-icon-btn" onClick={handleRedo} disabled={!canRedo || generating} title="重做">
              <Icon name="redo" size={16} />
            </button>

            <div className="hc-export-wrap" ref={exportWrapRef}>
              <button
                type="button"
                className="hc-export-btn"
                disabled={!html || generating || !!exporting}
                onClick={() => setExportOpen((o) => !o)}
              >
                <Icon name="download" size={15} />
                <span>{exporting === 'pptx' ? '转换 PPTX…' : exporting === 'workbench' ? '转换画布…' : '导出'}</span>
                <Icon name="chevronDown" size={13} />
              </button>
              {exportOpen ? (
                <div className="hc-export-menu">
                  <button type="button" onClick={handleTransferToWorkbench}>
                    <Icon name="sliders" size={15} />
                    <div>
                      <b>转入三栏工作台编辑</b>
                      <span>转为矢量画布，使用 Ribbon 工具栏与演讲稿精编</span>
                    </div>
                  </button>
                  <button type="button" onClick={handleExportPptx}>
                    <Icon name="slides" size={15} />
                    <div>
                      <b>PPTX（可编辑演示文稿）</b>
                      <span>提取文字、卡片与高清 SVG 贴图，WPS/Office 可编辑</span>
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
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className="hc-icon-btn"
              onClick={() => setFullscreen((f) => !f)}
              title={fullscreen ? '退出全屏' : '全屏预览'}
            >
              <Icon name={fullscreen ? 'minimize' : 'maximize'} size={16} />
            </button>
            <button type="button" className="hc-icon-btn" onClick={() => navigate('/')} title="关闭并返回首页">
              <Icon name="x" size={16} />
            </button>
          </div>
        </div>

        {/* 幻灯片舞台区 */}
        <div className="hc-stage" ref={stageRef}>
          {/* 顶部悬浮翻页 + 明暗切换（与截图 4 一致） */}
          {html && !generating ? (
            <div className="hc-stage-bar">
              <div className="hc-pager-pill">
                <button type="button" disabled={currentSlide <= 0} onClick={() => goSlide(currentSlide - 1)} title="上一页">
                  <Icon name="chevronLeft" size={15} />
                </button>
                <span>{currentSlide + 1} of {Math.max(1, slideCount)}</span>
                <button type="button" disabled={currentSlide >= slideCount - 1} onClick={() => goSlide(currentSlide + 1)} title="下一页">
                  <Icon name="chevronRight" size={15} />
                </button>
              </div>
              <button type="button" className="hc-theme-fab" onClick={toggleDarkStage} title={darkStage ? '浅色舞台' : '深色舞台'}>
                <Icon name={darkStage ? 'sun' : 'moon'} size={15} />
              </button>
            </div>
          ) : null}

          {/* 生成中：Gemini 级极光流光骨架 + 弹性跃动光球 Loading + 默认收起的思考过程 */}
          {generating ? (
            <div className="hc-aurora-stage">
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
                    {/* 16:9 精致毛玻璃幻灯片底板 */}
                    <rect x="6" y="6" width="116" height="72" rx="10" fill="url(#hcDraftFrame)" stroke="rgba(15,23,42,0.12)" strokeWidth="1.2" />
                    {/* 顶部逐笔绘出的标题条 */}
                    <rect className="dl-title" x="16" y="16" width="48" height="5.5" rx="2.75" fill="#0F172A" opacity="0.82" />
                    <rect className="dl-sub" x="16" y="25" width="32" height="3" rx="1.5" fill="#64748B" opacity="0.5" />
                    {/* 左侧动态生长柱状图卡片 */}
                    <rect x="16" y="34" width="44" height="34" rx="5" fill="#F8FAFC" stroke="rgba(15,23,42,0.08)" strokeWidth="1" />
                    <rect className="dl-bar b1" x="23" y="52" width="6" height="11" rx="2" fill="#94A3B8" opacity="0.55" />
                    <rect className="dl-bar b2" x="33" y="45" width="6" height="18" rx="2" fill="url(#hcDraftAccent)" opacity="0.82" />
                    <rect className="dl-bar b3" x="43" y="40" width="6" height="23" rx="2" fill="#0F766E" />
                    {/* 右侧结构化卡片流 */}
                    <rect className="dl-card c1" x="66" y="34" width="46" height="15" rx="4.5" fill="#EFF6FF" stroke="rgba(37,99,235,0.22)" strokeWidth="1" />
                    <rect className="dl-card c2" x="66" y="53" width="46" height="15" rx="4.5" fill="#ECFDF5" stroke="rgba(15,118,110,0.22)" strokeWidth="1" />
                    {/* 精致扫光绘制线 + 笔尖星芒 */}
                    <line className="dl-scan" x1="16" y1="12" x2="16" y2="72" stroke="url(#hcDraftAccent)" strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
                    <g className="dl-spark">
                      <path d="M0 -5 L1.4 -1.4 L5 0 L1.4 1.4 L0 5 L-1.4 1.4 L-5 0 L-1.4 -1.4 Z" fill="url(#hcDraftAccent)" />
                    </g>
                  </svg>
                </div>
                <div className="hc-loader-pill">
                  <span>
                    {streamChars > 0
                      ? '正在雕琢幻灯片视觉与布局…'
                      : streamThought
                        ? '正在构思画面结构与细节…'
                        : '正在解析参考资料并启动创作…'}
                  </span>
                  {streamThought ? (
                    <button
                      type="button"
                      className="hc-thought-toggle"
                      onClick={() => setShowThought((v) => !v)}
                    >
                      {showThought ? '收起思考' : '查看思考'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="hc-stop-btn"
                    onClick={() => {
                      abortRef.current?.abort();
                      setGenerating(false);
                      toast('已中止本次生成');
                    }}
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
          ) : html ? (
            <iframe
              ref={iframeRef}
              className="hc-iframe"
              title={title}
              sandbox="allow-scripts allow-same-origin"
              srcDoc={iframeSrcDoc}
            />
          ) : (
            <div className="hc-shimmer-stage">
              <div className="hc-shimmer-pill">准备演示画布…</div>
            </div>
          )}

          {/* 选中任意元素后弹出的「请描述更改 ↑」悬浮气泡（1:1 对标截图 4 并支持所有元素） */}
          {selected && popoverPos && !generating ? (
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
      </div>

      {/* 右侧创作流水线与版本回退面板 */}
      {timelineOpen && !fullscreen ? (
        <aside className="hc-pipeline-drawer" aria-label="创作流水线与版本控制">
          <div className="hc-pipe-head">
            <div className="hc-pipe-title">
              <Icon name="history" size={15} />
              <span>创作流水线</span>
              <span className="hc-pipe-count">{versions.length} 个版本</span>
            </div>
            <button type="button" className="hc-icon-btn" onClick={() => setTimelineOpen(false)} title="收起流水线">
              <Icon name="x" size={14} />
            </button>
          </div>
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
                        <span className="hc-pipe-summary">{v.summary}</span>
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
        </aside>
      ) : null}
      </div>

      {/* 底部常驻多模态追问栏（复刻 Gemini 底部输入胶囊） */}
      {!fullscreen ? (
        <div className="hc-bottom-composer">
          {chatFiles.length > 0 ? (
            <div className="hc-bottom-files">
              {chatFiles.map((f, i) => (
                <AttachedChip key={`${f.name}-${i}`} file={f} onRemove={() => setChatFiles((p) => p.filter((_, idx) => idx !== i))} />
              ))}
            </div>
          ) : null}
          <div className="hc-bottom-row">
            <button type="button" className="hc-plus-btn" onClick={() => chatFileRef.current?.click()} title="上传参考图片或文档">
              <Icon name="plus" size={16} />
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
            <input
              className="hc-chat-input"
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
            {project?.templateId ? <span className="hc-tpl-tag">已关联母版</span> : null}
            <button
              type="button"
              className="hc-send-circle primary"
              disabled={generating || (!chatInput.trim() && chatFiles.length === 0)}
              onClick={() => void submitChatFollowup()}
              title="发送"
            >
              {generating ? <Icon name="loader" size={15} /> : <Icon name="arrowUp" size={16} />}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
