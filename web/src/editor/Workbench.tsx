/** PPT 工作台：顶栏 + WPS 五标签功能区 + 左侧缩略图/大纲 + 中间画布/可拖拽演讲稿/状态栏 + 右侧 AI/WPS对象属性/检查 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Issue, PatchOp, ShapeElement, SlideElement, TableElement, Template, TextElement, TextStyle } from '@pptw/core';
import { SLIDE_H, SLIDE_W } from '@pptw/core';
import { api, type Project } from '../api';
import { SlideView } from '../render/SlideView';
import { Modal, confirmDialog, fmtTime, navigate, setBeforeNavigateGuard, toast, toastError, useAsync } from '../ui';
import { ThemeSwitcher } from '../theme';
import { Icon } from '../components/Icons';
import { petTaskDone, petTaskError, petTaskStart } from '../components/petStore';
import { buildFormatBrushSet, currentSlide, extractFormatBrush, useEditor } from './store';
import { formatAutoSaveLabel, useSavePrefs } from './savePrefs';
import { Ribbon, type RibbonTab } from './Ribbon';
import { Canvas } from './Canvas';
import { SlideList } from './SlideList';
import { Inspector } from './Inspector';
import { AiPanel } from './AiPanel';
import { CheckPanel } from './CheckPanel';
import { cloneElement, cloneSlide } from './factory';

type SaveState = 'saved' | 'saving' | 'dirty' | 'error' | 'conflict';

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function Workbench({ projectId, autoPresent = false }: { projectId: string; /** 从首页直接进入演示，退出后回到首页 */ autoPresent?: boolean }) {
  const [project, setProject] = useState<Project | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [template, setTemplate] = useState<Template | null>(null);
  const [ribbonTab, setRibbonTab] = useState<RibbonTab>('home');
  const [tab, setTab] = useState<'ai' | 'props' | 'check'>('ai');
  const [save, setSave] = useState<SaveState>('saved');
  const [leaveTarget, setLeaveTarget] = useState<string | null>(null);
  const [leavingSave, setLeavingSave] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [present, setPresent] = useState<number | null>(null);
  const [issueSlides, setIssueSlides] = useState<Set<string>>(new Set());
  const savePrefs = useSavePrefs();
  const saveRef = useRef<SaveState>(save);
  saveRef.current = save;
  const allowLeaveRef = useRef(false);

  // 可拖拽伸缩的底部演讲者备注栏
  const [notesOpen, setNotesOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pptw:notesOpen');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [notesHeight, setNotesHeight] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('pptw:notesHeight'));
      return Number.isFinite(n) && n >= 44 && n <= 340 ? n : 84;
    } catch {
      return 84;
    }
  });

  const updatedAt = useRef<string>('');
  const [pendingImagePrompt, setPendingImagePrompt] = useState<string | null>(null);
  const cfg = useAsync(() => api.config(), []);
  const state = useEditor();
  const { deck, dirty, past, future, proposal, zoom } = state;

  useEffect(() => {
    const onRegen = (e: Event) => {
      const prompt = (e as CustomEvent<{ prompt?: string }>).detail?.prompt || '重新生成一张贴合本页主题与参考模板风格的高质感配图';
      setTab('ai');
      setPendingImagePrompt(prompt);
    };
    window.addEventListener('pptw:ai-regen-image', onRegen);
    return () => window.removeEventListener('pptw:ai-regen-image', onRegen);
  }, []);

  const toggleNotes = () => {
    setNotesOpen((v) => {
      const next = !v;
      try {
        localStorage.setItem('pptw:notesOpen', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const startResizeNotes = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = notesHeight;
    let latestH = startH;
    const move = (ev: MouseEvent) => {
      latestH = Math.max(44, Math.min(340, startH + (startY - ev.clientY)));
      setNotesHeight(latestH);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      try {
        localStorage.setItem('pptw:notesHeight', String(Math.round(latestH)));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // 载入项目
  useEffect(() => {
    let alive = true;
    setProject(null);
    setLoadErr(null);
    api.project(projectId).then(
      (p) => {
        if (!alive) return;
        if (!p.deck) {
          navigate(`/new/${projectId}`);
          return;
        }
        setProject(p);
        updatedAt.current = p.updatedAt;
        conflict.current = false;
        allowLeaveRef.current = false;
        setSave('saved');
        useEditor.getState().init(projectId, p.deck);
        if (autoPresent) setPresent(0);
        const iss = (p.deck.meta?.issues as Issue[] | undefined) ?? [];
        setIssueSlides(new Set(iss.filter((i) => i.severity === 'high').map((i) => i.slideId)));
        if (p.deck.templateId) api.template(p.deck.templateId).then((tpl) => alive && setTemplate(tpl), () => alive && setTemplate(null));
      },
      (e) => {
        if (!alive) return;
        setLoadErr((e as Error).message || '项目加载失败');
        toastError(e);
      },
    );
    return () => {
      alive = false;
    };
  }, [projectId]);

  // 监听来自电子宠物便签的「发给 AI」指令，自动切换到右侧 AI 标签（必须置于条件 return 之前，保证 Hook 顺序恒定）
  useEffect(() => {
    const onPetAi = () => setTab('ai');
    window.addEventListener('pptw:ai-send', onPetAi);
    return () => window.removeEventListener('pptw:ai-send', onPetAi);
  }, []);

  // 自动保存（防抖 + 串行）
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

  const saveNow = useCallback(async (): Promise<boolean> => {
    const ok = await flush();
    if (ok) toast('已保存');
    return ok;
  }, [flush]);

  // 仅标记未保存状态（默认不自动保存；若在配置页设置了定时间隔，则在处于未保存状态时按固定周期自动保存）
  useEffect(() => {
    if (!dirty) return;
    setSave('dirty');
  }, [dirty]);

  useEffect(() => {
    if (savePrefs.autoSaveSec <= 0 || save !== 'dirty') return;
    const t = window.setTimeout(() => {
      void flush();
    }, savePrefs.autoSaveSec * 1000);
    return () => window.clearTimeout(t);
  }, [savePrefs.autoSaveSec, save, flush]);

  // 离开页面提示：覆盖关闭/刷新标签页 + 应用内路由跳转/浏览器后退
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (save !== 'saved') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [save]);

  useEffect(() => {
    setBeforeNavigateGuard((targetHash) => {
      if (allowLeaveRef.current || saveRef.current === 'saved') return true;
      setLeaveTarget(targetHash);
      return false;
    });
    return () => setBeforeNavigateGuard(null);
  }, [projectId]);

  // 应用 AI 预览
  useEffect(() => {
    const h = async () => {
      const p = useEditor.getState().proposal;
      if (!p) return;
      if (p.scope.type === 'deck') {
        try {
          if (await flush()) await api.saveVersion(projectId, `AI 整体修改前：${p.instruction.slice(0, 30)}`, 'ai');
        } catch {
          /* ignore */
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
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveNow();
        return;
      }
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const st = useEditor.getState();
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
      if (e.key === 'Escape' && st.formatBrush) {
        st.setFormatBrush(null);
        return;
      }
      if (st.proposal || !slide) return;
      const inAuxPane = !!t?.closest?.('.wb-right, .modal, .wb-notes');
      const hasTextSelection = (window.getSelection()?.toString().length ?? 0) > 0;
      const sel = slide.elements.filter((x) => st.selected.includes(x.id));
      const textTargets = sel.filter(
        (x): x is TextElement | ShapeElement | TableElement => x.type === 'text' || (x.type === 'shape' && !!x.style) || x.type === 'table',
      );
      const key = e.key.toLowerCase();

      const patchStyle = (patch: Partial<TextStyle>, label: string) => {
        if (!textTargets.length) return;
        st.apply(
          textTargets.map((el) => ({ op: 'update_element', slideId: slide.id, elementId: el.id, set: { style: patch } })),
          label,
        );
      };

      if (mod && e.shiftKey && key === 'c' && sel.length && !inAuxPane) {
        e.preventDefault();
        st.setFormatBrush(extractFormatBrush(sel[0], false));
        toast('已复制元素格式（选中目标后按 Ctrl+Shift+V 应用）');
        return;
      }
      if (mod && e.shiftKey && key === 'v' && sel.length && st.formatBrush && !inAuxPane) {
        e.preventDefault();
        const ops: PatchOp[] = [];
        for (const el of sel) {
          const set = buildFormatBrushSet(el, st.formatBrush);
          if (set) ops.push({ op: 'update_element', slideId: slide.id, elementId: el.id, set });
        }
        if (ops.length) {
          st.apply(ops, '粘贴格式');
          toast('已应用格式');
        }
        return;
      }

      if (mod && !e.shiftKey && (key === 'b' || key === 'i' || key === 'u') && textTargets.length && !inAuxPane) {
        e.preventDefault();
        const firstStyle = textTargets[0].style;
        if (key === 'b') patchStyle({ bold: !firstStyle?.bold }, firstStyle?.bold ? '取消加粗' : '加粗');
        else if (key === 'i') patchStyle({ italic: !firstStyle?.italic }, firstStyle?.italic ? '取消斜体' : '斜体');
        else patchStyle({ underline: !firstStyle?.underline }, firstStyle?.underline ? '取消下划线' : '下划线');
        return;
      }

      if (mod && !e.shiftKey && (key === 'e' || key === 'l') && textTargets.length && !inAuxPane) {
        e.preventDefault();
        patchStyle({ align: key === 'e' ? 'center' : 'left' }, key === 'e' ? '居中对齐' : '左对齐');
        return;
      }

      if (mod && (e.key === ']' || e.key === '[') && !inAuxPane) {
        if (e.shiftKey && sel.length === 1) {
          e.preventDefault();
          const idx = slide.elements.findIndex((x) => x.id === sel[0].id);
          const to = e.key === ']' ? slide.elements.length - 1 : 0;
          if (idx >= 0 && to !== idx) st.apply([{ op: 'reorder_element', slideId: slide.id, elementId: sel[0].id, toIndex: to }], to > idx ? '置于顶层' : '置于底层');
          return;
        }
        if (!e.shiftKey && textTargets.length) {
          e.preventDefault();
          const delta = e.key === ']' ? 2 : -2;
          st.apply(
            textTargets.map((el) => {
              const cur = (el.type === 'shape' ? el.style?.fontSize : el.style.fontSize) ?? 16;
              return { op: 'update_element', slideId: slide.id, elementId: el.id, set: { style: { fontSize: Math.max(8, Math.min(200, cur + delta)) } } };
            }),
            delta > 0 ? '增大字号' : '减小字号',
          );
          return;
        }
      }

      if (mod && key === 'a' && !inAuxPane && st.focusPane === 'canvas') {
        e.preventDefault();
        if (slide.elements.length) st.select(slide.elements.map((x) => x.id));
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !inAuxPane) {
        if (sel.length) {
          e.preventDefault();
          const del = sel.filter((x) => !x.locked);
          if (del.length < sel.length) toast('已锁定的元素不会被删除');
          if (del.length) st.apply(del.map((x) => ({ op: 'remove_element', slideId: slide.id, elementId: x.id })), '删除元素');
        } else if (st.focusPane === 'slides') {
          e.preventDefault();
          if (st.deck!.slides.length <= 1) toast('至少保留一页幻灯片');
          else st.apply([{ op: 'remove_slide', slideId: slide.id }], '删除页面');
        }
      } else if (e.key.startsWith('Arrow') && !inAuxPane) {
        if (sel.length) {
          e.preventDefault();
          const d = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
          const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
          st.apply(sel.map((x) => ({ op: 'update_element', slideId: slide.id, elementId: x.id, set: { x: x.x + dx, y: x.y + dy } })), '微调位置');
        } else if (st.focusPane === 'slides' && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          const cur = st.deck!.slides.findIndex((s) => s.id === slide.id);
          const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
          const next = Math.max(0, Math.min(st.deck!.slides.length - 1, cur + step));
          if (next !== cur) st.selectSlide(st.deck!.slides[next].id);
        }
      } else if (mod && key === 'd' && !inAuxPane) {
        if (sel.length) {
          e.preventDefault();
          const c = sel.map((x) => cloneElement(x));
          st.apply(c.map((x) => ({ op: 'add_element', slideId: slide.id, element: x })), '复制元素');
          st.select(c.map((x) => x.id));
        } else if (st.focusPane === 'slides') {
          e.preventDefault();
          const c = cloneSlide(slide);
          st.apply([{ op: 'add_slide', slide: c, afterSlideId: slide.id }], '复制页面');
          st.selectSlide(c.id);
        }
      } else if (mod && key === 'x' && !inAuxPane && !hasTextSelection) {
        if (sel.length) {
          e.preventDefault();
          st.setClipboard(sel.map((x) => structuredClone(x)));
          const del = sel.filter((x) => !x.locked);
          if (del.length < sel.length) toast('已复制，但已锁定的元素不会被剪切移除');
          if (del.length) {
            st.apply(del.map((x) => ({ op: 'remove_element', slideId: slide.id, elementId: x.id })), '剪切元素');
            toast(`已剪切 ${del.length} 个元素`);
          }
        } else if (st.focusPane === 'slides') {
          e.preventDefault();
          if (st.deck!.slides.length <= 1) toast('至少保留一页幻灯片，无法剪切最后一页');
          else {
            st.setSlideClipboard(structuredClone(slide));
            st.apply([{ op: 'remove_slide', slideId: slide.id }], '剪切页面');
            toast('已剪切当前页面');
          }
        }
      } else if (mod && key === 'c' && !inAuxPane && !hasTextSelection) {
        if (sel.length) {
          e.preventDefault();
          st.setClipboard(sel.map((x) => structuredClone(x)));
          toast(`已复制 ${sel.length} 个元素`);
        } else if (st.focusPane === 'slides') {
          e.preventDefault();
          st.setSlideClipboard(structuredClone(slide));
          toast('已复制当前页面');
        }
      } else if (mod && key === 'v' && !inAuxPane) {
        const preferSlide =
          !!st.slideClipboard &&
          ((st.focusPane === 'slides' && st.lastCopied !== 'element') || st.lastCopied === 'slide' || !st.clipboard.length);
        if (preferSlide && st.slideClipboard) {
          e.preventDefault();
          const c = cloneSlide(st.slideClipboard);
          st.apply([{ op: 'add_slide', slide: c, afterSlideId: slide.id }], '粘贴页面');
          st.selectSlide(c.id);
          toast('已粘贴页面');
        } else if (st.clipboard.length) {
          e.preventDefault();
          const c = st.clipboard.map((x) => cloneElement(x));
          st.apply(c.map((x) => ({ op: 'add_element', slideId: slide.id, element: x })), '粘贴元素');
          st.setClipboard(c.map((x) => structuredClone(x)));
          st.select(c.map((x) => x.id));
        }
      } else if (e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault();
        const cur = st.deck!.slides.findIndex((s) => s.id === slide.id);
        const next = Math.max(0, Math.min(st.deck!.slides.length - 1, cur + (e.key === 'PageDown' ? 1 : -1)));
        if (next !== cur) st.selectSlide(st.deck!.slides[next].id);
      } else if (e.key === 'Escape') st.select([]);
      else if (e.key === 'F5') {
        e.preventDefault();
        setPresent(e.shiftKey ? st.deck!.slides.indexOf(slide) : 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveNow]);

  if (loadErr) {
    return (
      <div className="wb-load-err">
        <div className="wb-load-err-card">
          <div className="wb-doc-badge" style={{ width: 42, height: 42, borderRadius: 12 }}>
            <Icon name="workbenchMark" size={22} />
          </div>
          <h3>无法打开工作台</h3>
          <p className="muted small">{loadErr}</p>
          <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
            <button type="button" className="btn" style={{ flex: 'none' }} onClick={() => navigate('/')}><Icon name="arrowLeft" size={14} />返回工作区</button>
            <button type="button" className="btn primary" style={{ flex: 'none' }} onClick={() => window.location.reload()}>重新加载</button>
          </div>
        </div>
      </div>
    );
  }

  if (!project || !deck) {
    return (
      <div className="wb wb-loading-shell" aria-busy="true" aria-label="正在加载工作台">
        <div className="wb-top">
          <div className="wb-top-left">
            <span className="wb-skel-pill" style={{ width: 54 }} />
            <span className="wb-skel-pill" style={{ width: 150 }} />
          </div>
          <div className="wb-top-center">
            <span className="wb-skel-pill" style={{ width: 220 }} />
          </div>
          <div className="wb-top-right">
            <span className="wb-skel-pill" style={{ width: 96 }} />
          </div>
        </div>
        <div className="wb-loading-ribbon">
          <span className="wb-skel-pill" style={{ width: 64 }} />
          <span className="wb-skel-pill" style={{ width: 88 }} />
          <span className="wb-skel-pill" style={{ width: 72 }} />
          <span className="wb-skel-pill" style={{ width: 108 }} />
        </div>
        <div className="wb-loading-main">
          <div className="wb-loading-side">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="wb-skel-thumb" style={{ animationDelay: `${i * 0.12}s` }} />
            ))}
          </div>
          <div className="wb-loading-stage">
            <div className="wb-loading-slide">
              <div className="wb-loading-badge">
                <Icon name="workbenchMark" size={26} />
              </div>
              <div className="wb-loading-title">正在准备演示画布与母版资源</div>
              <div className="wb-loading-bar"><span /></div>
            </div>
          </div>
          <div className="wb-loading-right">
            <span className="wb-skel-pill" style={{ width: '75%', height: 28 }} />
            <span className="wb-skel-pill" style={{ width: '100%', height: 90, borderRadius: 10 }} />
            <span className="wb-skel-pill" style={{ width: '88%', height: 18 }} />
            <span className="wb-skel-pill" style={{ width: '64%', height: 18 }} />
          </div>
        </div>
      </div>
    );
  }
  const slide = currentSlide(state);
  const slideIndex = slide ? deck.slides.indexOf(slide) : 0;

  const insert = (el: SlideElement) => {
    if (!slide) return;
    state.apply([{ op: 'add_element', slideId: slide.id, element: el }], '插入元素');
    state.select([el.id]);
    setTab('props');
  };

  const stepZoom = (delta: 1 | -1) => {
    const cur = zoom === 'fit' ? 1 : zoom;
    const next = delta > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) ?? 2 : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01) ?? 0.5;
    state.setZoom(next);
  };

  const exportPptx = async () => {
    if (save !== 'saved') {
      const ok = await confirmDialog({
        title: '导出前保存修改',
        message: '当前画布存在未保存更改，导出 PPTX 前需要先保存文稿。是否立即保存并继续导出？',
        confirmText: '保存并导出',
        cancelText: '取消',
        danger: false,
        icon: 'download',
      });
      if (!ok) return;
      if (!(await flush())) {
        toast(conflict.current ? '项目在其他窗口被修改，请先处理冲突再导出' : '保存失败，已取消导出');
        return;
      }
    }
    petTaskStart('export', '导出 PPTX', '正在打包高保真幻灯片与备注', 45);
    try {
      const { blob, filename, warning } = await api.exportProjectPptx(projectId, useEditor.getState().deck?.title ?? 'presentation');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      petTaskDone('export', 'PPTX 导出成功', filename);
      if (warning) toast(warning);
    } catch (err) {
      petTaskError('export', 'PPTX 导出', (err as Error).message);
      toastError(err);
    }
  };

  const saveLabel = {
    saved: '已保存',
    saving: '保存中…',
    dirty: '未保存',
    error: '保存失败',
    conflict: '保存冲突',
  }[save];

  return (
    <div className="wb">
      <div className="wb-top">
        <div className="wb-top-left">
          <button className="btn ghost sm" onClick={() => navigate('/')} title="返回项目列表">
            <Icon name="arrowLeft" size={14} />
            项目
          </button>
          <span className="sep" />
          <div className="wb-title-group">
            <span className="wb-doc-badge" aria-hidden="true">
              <Icon name="workbenchMark" size={14} />
            </span>
            <input
              className="title-input"
              defaultValue={deck.title}
              key={deck.title}
              title="点击重命名演示文稿"
              onBlur={(e) => e.target.value.trim() && e.target.value !== deck.title && state.apply([{ op: 'update_deck', set: { title: e.target.value.trim() } }], '修改标题')}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <button
              type="button"
              className={`save-pill ${save}`}
              onClick={() => (save === 'dirty' || save === 'error') && void saveNow()}
              title={
                save === 'dirty' || save === 'error'
                  ? `点击立即保存 (Ctrl+S) · 当前策略：${formatAutoSaveLabel(savePrefs.autoSaveSec)}`
                  : `已保存 · 当前策略：${formatAutoSaveLabel(savePrefs.autoSaveSec)}（可在配置页修改）`
              }
            >
              <span className="save-dot" />
              <span>{saveLabel}</span>
            </button>
          </div>
          {save === 'conflict' && (
            <span className="conflict-bar small">
              冲突
              <button className="btn sm" onClick={() => location.reload()}>载入</button>
              <button className="btn sm danger" onClick={() => void flush(true)}>覆盖</button>
            </span>
          )}
          <span className="sep" />
          <div className="wb-qat">
            <button
              type="button"
              className={`btn sm ${save === 'dirty' || save === 'error' ? 'primary' : 'ghost'}`}
              disabled={save === 'saved' || save === 'saving'}
              onClick={() => void saveNow()}
              title={`手动保存 (Ctrl+S) · ${formatAutoSaveLabel(savePrefs.autoSaveSec)}`}
            >
              <Icon name="save" size={13} />
              保存
            </button>
            <button className="btn sm ghost icon" disabled={!past.length || !!proposal} onClick={state.undo} title={past.length ? `撤销：${past[past.length - 1].label}（Ctrl+Z）` : '撤销 (Ctrl+Z)'}>
              <Icon name="undo" size={14} />
            </button>
            <button className="btn sm ghost icon" disabled={!future.length || !!proposal} onClick={state.redo} title={future.length ? `恢复：${future[0].label}（Ctrl+Y）` : '恢复 (Ctrl+Y)'}>
              <Icon name="redo" size={14} />
            </button>
          </div>
        </div>

        <div className="wb-top-center">
          {(
            [
              ['home', '开始'],
              ['insert', '插入'],
              ['design', '设计'],
              ['transition', '切换'],
              ['review', '审阅'],
            ] as [RibbonTab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`rb-tab ${ribbonTab === k ? 'active' : ''}`}
              onClick={() => setRibbonTab(k)}
            >
              {label}
            </button>
          ))}
          <span className="rb-tab-sep" />
          <button
            type="button"
            className={`rb-ai-pill ${tab === 'ai' ? 'active' : ''}`}
            onClick={() => setTab('ai')}
            title="打开右侧 AI 助手精改当前对象"
          >
            <Icon name="sparkles" size={12} />
            <span>AI 助手</span>
          </button>
        </div>

        <div className="wb-top-right">
          <ThemeSwitcher variant="pill" />
          <span className="sep" />
          <button className="btn sm" onClick={() => setShowVersions(true)}>
            <Icon name="history" size={13} />
            版本记录
          </button>
          <button className="btn sm" onClick={() => setPresent(slide ? deck.slides.indexOf(slide) : 0)} title="从当前页开始演示（F5 从头）">
            <Icon name="play" size={13} />
            演示
          </button>
          <button className="btn sm primary" onClick={exportPptx}>
            <Icon name="download" size={13} />
            导出 PPTX
          </button>
        </div>
      </div>

      {/* 第二行：当前选中标签对应的紧凑工具条 */}
      <Ribbon
        activeTab={ribbonTab}
        template={template}
        onInsert={insert}
        onPresent={(fromCurrent) => setPresent(fromCurrent ? slideIndex : 0)}
        onOpenVersions={() => setShowVersions(true)}
        onSwitchRightTab={(t) => setTab(t)}
      />

      <div className="wb-main">
        <SlideList
          template={template}
          issueSlides={issueSlides}
          onPresentSlide={(idx) => setPresent(idx)}
          onAiSlide={() => setTab('ai')}
        />
        <div className="wb-center">
          <Canvas onAiElement={() => setTab('ai')} />

          {/* 可上下拖拽伸缩的底部演讲者备注面板 */}
          {slide && notesOpen ? (
            <div className="notes-drawer" style={{ height: notesHeight }}>
              <div
                className="notes-resizer"
                title="上下拖拽调整演讲者备注区高度"
                onMouseDown={startResizeNotes}
              >
                <span className="notes-grip" />
              </div>
              <textarea
                placeholder="在此输入本页演讲稿 / 备注（支持多行，导出时 1:1 写入 PPTX 备注页，WPS / PowerPoint 原生显示）"
                value={slide.notes ?? ''}
                disabled={!!proposal}
                onChange={(e) => state.apply([{ op: 'update_slide', slideId: slide.id, set: { notes: e.target.value } }], '编辑备注')}
              />
            </div>
          ) : null}

          {/* WPS 风格底部状态栏：页码、备注抽屉开关、画布缩放 */}
          <div className="wb-status">
            <span className="wb-st-info">
              幻灯片 {slideIndex + 1} / {deck.slides.length}
              {slide?.transition && slide.transition.type !== 'none' ? ` · 切换：${slide.transition.type}` : ''}
            </span>
            <span style={{ flex: 1 }} />
            <button type="button" className={`wb-st-btn ${notesOpen ? 'active' : ''}`} onClick={toggleNotes}>
              <Icon name="fileText" size={12} />
              备注{slide?.notes?.trim() ? ` (${slide.notes.trim().length}字)` : ''}
            </button>
            <span className="wb-st-sep" />
            <div className="wb-zoom">
              <button type="button" className="wb-st-btn" onClick={() => stepZoom(-1)} title="缩小">−</button>
              <input
                type="range"
                min={50}
                max={200}
                step={5}
                value={zoom === 'fit' ? 100 : Math.round(zoom * 100)}
                onChange={(e) => state.setZoom(Number(e.target.value) / 100)}
              />
              <button type="button" className="wb-st-btn" onClick={() => stepZoom(1)} title="放大">+</button>
              <button
                type="button"
                className={`wb-st-btn ${zoom === 'fit' ? 'active' : ''}`}
                onClick={() => state.setZoom('fit')}
                title="适应窗口"
              >
                <Icon name="maximize" size={11} />
                {zoom === 'fit' ? '适应' : `${Math.round(zoom * 100)}%`}
              </button>
            </div>
          </div>
        </div>
        <div className="wb-right">
          <div className="tabs">
            <button className={tab === 'ai' ? 'active' : ''} onClick={() => setTab('ai')}>
              <Icon name="sparkles" size={14} />
              AI 助手
            </button>
            <button className={tab === 'props' ? 'active' : ''} onClick={() => setTab('props')}>
              <Icon name="sliders" size={14} />
              属性
            </button>
            <button className={tab === 'check' ? 'active' : ''} onClick={() => setTab('check')}>
              <Icon name="shieldCheck" size={14} />
              检查
            </button>
          </div>
          {tab === 'ai' ? (
            <AiPanel
              activeModel={cfg.data?.activeModel ?? null}
              pendingImagePrompt={pendingImagePrompt}
              onConsumeImagePrompt={() => setPendingImagePrompt(null)}
            />
          ) : null}
          {tab === 'props' ? <Inspector template={template} /> : null}
          {tab === 'check' ? <CheckPanel libreoffice={!!cfg.data?.libreoffice} onIssues={(iss) => setIssueSlides(new Set(iss.filter((i) => i.severity === 'high').map((i) => i.slideId)))} /> : null}
        </div>
      </div>
      {showVersions ? (
        <Versions
          projectId={projectId}
          onClose={() => setShowVersions(false)}
          flush={flush}
          onRestored={(d, at) => {
            updatedAt.current = at;
            useEditor.getState().replaceDeck(d, '恢复版本');
          }}
        />
      ) : null}
      {present !== null ? <Present start={present} onClose={() => (autoPresent ? navigate('/') : setPresent(null))} /> : null}
      {leaveTarget !== null ? (
        <Modal
          title="有未保存的修改"
          icon="save"
          onClose={() => !leavingSave && setLeaveTarget(null)}
          footer={
            <>
              <button type="button" className="btn" disabled={leavingSave} onClick={() => setLeaveTarget(null)}>
                <Icon name="x" size={13} />
                继续编辑
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={leavingSave}
                onClick={() => {
                  const target = leaveTarget;
                  allowLeaveRef.current = true;
                  setLeaveTarget(null);
                  navigate(target);
                }}
              >
                <Icon name="arrowLeft" size={13} />
                不保存离开
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={leavingSave}
                onClick={async () => {
                  setLeavingSave(true);
                  const ok = await flush();
                  setLeavingSave(false);
                  if (!ok) return;
                  toast('已保存');
                  const target = leaveTarget;
                  allowLeaveRef.current = true;
                  setLeaveTarget(null);
                  navigate(target);
                }}
              >
                <Icon name="save" size={13} />
                {leavingSave ? '保存中…' : '保存并离开'}
              </button>
            </>
          }
        >
          <p className="small" style={{ margin: '0 0 8px', lineHeight: 1.6 }}>
            当前演示文稿「<b>{deck.title}</b>」还有未保存的更改，直接离开将丢失这些修改。
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            当前保存策略：{formatAutoSaveLabel(savePrefs.autoSaveSec)}（可在「模型与流程」配置页调整）
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

function Versions({ projectId, onClose, flush, onRestored }: { projectId: string; onClose: () => void; flush: () => Promise<boolean>; onRestored: (d: import('@pptw/core').Deck, updatedAt: string) => void }) {
  const list = useAsync(() => api.versions(projectId), [projectId]);
  const [label, setLabel] = useState('');
  const [preview, setPreview] = useState<{ id: number; deck: import('@pptw/core').Deck } | null>(null);
  const SRC: Record<string, string> = { manual: '手动', generate: '生成', ai: 'AI 修改前', restore: '恢复前备份' };
  return (
    <Modal title="版本记录" icon="history" wide onClose={onClose}>
      <div className="field" style={{ marginBottom: 14 }}>
        <label><Icon name="tag" size={13} />新版本说明</label>
        <div className="row">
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
            <Icon name="save" size={13} />
            保存当前为新版本
          </button>
        </div>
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
  const slide = deck.slides[i];
  const tr = slide.transition;
  const trClass = tr && tr.type !== 'none' ? `present-tr-${tr.type}${tr.direction ? ` dir-${tr.direction}` : ''}` : '';
  const trStyle: React.CSSProperties = tr && tr.type !== 'none' ? { animationDuration: `${tr.durationMs ?? 500}ms` } : {};

  return (
    <div className="present" onClick={() => setI((x) => Math.min(deck.slides.length - 1, x + 1))} onContextMenu={(e) => { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }}>
      <div key={`${slide.id}-${i}`} className={`present-stage ${trClass}`} style={trStyle}>
        <SlideView deck={deck} slide={slide} index={i} width={width} />
      </div>
      <div className="hint">
        {i + 1} / {deck.slides.length} · ←/→ 翻页 · Esc 退出
      </div>
    </div>
  );
}
