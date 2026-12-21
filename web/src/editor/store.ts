/**
 * 编辑器状态：所有修改（手工与 AI）都以 Patch 形式进入，统一支持撤销/恢复、格式刷、缩放与自动保存。
 */
import { create } from 'zustand';
import type { Deck, EditScope, GradientFill, PatchOp, ShadowSpec, ShapeElement, Slide, SlideElement, TextPadding, TextStyle } from '@pptw/core';
import { applyPatch } from '@pptw/core';
import type { EditProposal } from '../api';

export interface HistoryEntry {
  deck: Deck;
  label: string;
}

export interface Proposal extends EditProposal {
  instruction: string;
  scope: EditScope;
  previewDeck: Deck;
}

/** 格式刷携带的视觉样式快照 */
export interface FormatBrush {
  locked?: boolean; // 双击格式刷可连续刷多个对象
  style?: Partial<TextStyle>;
  bullets?: boolean;
  padding?: TextPadding;
  fill?: string | null;
  fillOpacity?: number;
  gradient?: GradientFill | null;
  stroke?: ShapeElement['stroke'];
  shadow?: ShadowSpec | null;
}

interface EditorState {
  projectId: string;
  deck: Deck | null;
  slideId: string | null;
  selected: string[];
  past: HistoryEntry[];
  future: HistoryEntry[];
  dirty: number; // 递增计数，驱动自动保存
  proposal: Proposal | null;
  /** 拖拽/缩放进行中的快照（结束时一次性入历史） */
  transient: Deck | null;
  /** 画布缩放：'fit' 或具体比例（0.5 ~ 2.0） */
  zoom: number | 'fit';
  /** 格式刷状态 */
  formatBrush: FormatBrush | null;
  /** 剪贴板元素（供 Ribbon 与 Ctrl+C/V 共享） */
  clipboard: SlideElement[];
  /** 页面剪贴板（供左侧缩略图/大纲 Ctrl+X/C/V 共享） */
  slideClipboard: Slide | null;
  /** 最近一次复制的类型（无元素选中时决定 Ctrl+V 粘贴元素还是页面） */
  lastCopied: 'element' | 'slide' | null;
  /** 当前操作焦点区（区分画布编辑与左侧页面列表快捷键） */
  focusPane: 'slides' | 'canvas';
  init(projectId: string, deck: Deck): void;
  replaceDeck(deck: Deck, label: string): void;
  apply(ops: PatchOp[], label: string): void;
  beginTransient(): void;
  applyTransient(ops: PatchOp[]): void;
  commitTransient(label: string): void;
  undo(): void;
  redo(): void;
  selectSlide(id: string | null): void;
  select(ids: string[]): void;
  setProposal(p: Proposal | null): void;
  setZoom(z: number | 'fit'): void;
  setFormatBrush(b: FormatBrush | null): void;
  setClipboard(els: SlideElement[]): void;
  setSlideClipboard(s: Slide | null): void;
  setFocusPane(p: 'slides' | 'canvas'): void;
}

const LIMIT = 100;
/** 连续输入（同一标签、1.5 秒内）合并为一步撤销 */
let last = { label: '', at: 0, key: '' };

export const useEditor = create<EditorState>((set, get) => ({
  projectId: '',
  deck: null,
  slideId: null,
  selected: [],
  past: [],
  future: [],
  dirty: 0,
  proposal: null,
  transient: null,
  zoom: 'fit',
  formatBrush: null,
  clipboard: [],
  slideClipboard: null,
  lastCopied: null,
  focusPane: 'canvas',
  init(projectId, deck) {
    set({
      projectId,
      deck,
      slideId: deck.slides[0]?.id ?? null,
      selected: [],
      past: [],
      future: [],
      proposal: null,
      dirty: 0,
      formatBrush: null,
      focusPane: 'canvas',
    });
  },
  replaceDeck(deck, label) {
    const cur = get().deck;
    set((s) => ({
      deck,
      past: cur ? [...s.past, { deck: cur, label }].slice(-LIMIT) : s.past,
      future: [],
      dirty: s.dirty + 1,
      slideId: deck.slides.some((x) => x.id === s.slideId) ? s.slideId : deck.slides[0]?.id ?? null,
      selected: [],
    }));
  },
  apply(ops, label) {
    const cur = get().deck;
    if (!cur || !ops.length) return;
    const { deck } = applyPatch(cur, ops);
    const key = ops.map((o) => ('elementId' in o ? o.elementId : 'slideId' in o ? o.slideId : o.op)).join();
    const now = Date.now();
    const merge = /^编辑/.test(label) && last.label === label && last.key === key && now - last.at < 1500 && get().past.length > 0;
    last = { label, at: now, key };
    set((s) => {
      const prevIdx = Math.max(0, cur.slides.findIndex((x) => x.id === s.slideId));
      const nextSlideId = deck.slides.some((x) => x.id === s.slideId)
        ? s.slideId
        : deck.slides[Math.min(prevIdx, Math.max(0, deck.slides.length - 1))]?.id ?? null;
      return {
        deck,
        past: merge ? s.past : [...s.past, { deck: cur, label }].slice(-LIMIT),
        future: [],
        dirty: s.dirty + 1,
        slideId: nextSlideId,
        selected: s.selected.filter((id) => deck.slides.some((sl) => sl.elements.some((e) => e.id === id))),
      };
    });
  },
  beginTransient() {
    set({ transient: get().deck });
  },
  applyTransient(ops) {
    const cur = get().deck;
    if (!cur) return;
    set({ deck: applyPatch(cur, ops).deck });
  },
  commitTransient(label) {
    const { transient, deck } = get();
    if (transient && deck && transient !== deck) {
      set((s) => ({ past: [...s.past, { deck: transient, label }].slice(-LIMIT), future: [], dirty: s.dirty + 1 }));
    }
    set({ transient: null });
  },
  undo() {
    const { past, deck } = get();
    if (!past.length || !deck) return;
    const prev = past[past.length - 1];
    set((s) => ({
      deck: prev.deck,
      past: s.past.slice(0, -1),
      future: [{ deck, label: prev.label }, ...s.future],
      dirty: s.dirty + 1,
      selected: [],
      proposal: null,
      slideId: prev.deck.slides.some((x) => x.id === s.slideId) ? s.slideId : prev.deck.slides[0]?.id ?? null,
    }));
  },
  redo() {
    const { future, deck } = get();
    if (!future.length || !deck) return;
    const next = future[0];
    set((s) => ({
      deck: next.deck,
      future: s.future.slice(1),
      past: [...s.past, { deck, label: next.label }],
      dirty: s.dirty + 1,
      selected: [],
      proposal: null,
      slideId: next.deck.slides.some((x) => x.id === s.slideId) ? s.slideId : next.deck.slides[0]?.id ?? null,
    }));
  },
  selectSlide(id) {
    set({ slideId: id, selected: [] });
  },
  select(ids) {
    set({ selected: ids, ...(ids.length > 0 ? { focusPane: 'canvas' as const } : {}) });
  },
  setProposal(p) {
    set({ proposal: p });
  },
  setZoom(zoom) {
    set({ zoom });
  },
  setFormatBrush(formatBrush) {
    set({ formatBrush });
  },
  setClipboard(clipboard) {
    set({ clipboard, ...(clipboard.length ? { lastCopied: 'element' as const } : {}) });
  },
  setSlideClipboard(slideClipboard) {
    set({ slideClipboard, ...(slideClipboard ? { lastCopied: 'slide' as const } : {}) });
  },
  setFocusPane(focusPane) {
    set({ focusPane });
  },
}));

export function currentSlide(s: { deck: Deck | null; slideId: string | null }): Slide | null {
  return s.deck?.slides.find((x) => x.id === s.slideId) ?? null;
}

export function selectedElements(s: { deck: Deck | null; slideId: string | null; selected: string[] }): SlideElement[] {
  const sl = currentSlide(s);
  return sl ? sl.elements.filter((e) => s.selected.includes(e.id)) : [];
}

/** 提取元素样式作为格式刷载荷 */
export function extractFormatBrush(el: SlideElement, locked = false): FormatBrush {
  const brush: FormatBrush = { locked };
  if (el.type === 'text') {
    brush.style = { ...el.style };
    brush.bullets = el.bullets;
    brush.padding = el.padding ? { ...el.padding } : undefined;
    brush.fill = el.fill ?? null;
  } else if (el.type === 'shape') {
    brush.fill = el.fill ?? null;
    brush.fillOpacity = el.fillOpacity;
    brush.gradient = el.gradient ? structuredClone(el.gradient) : null;
    brush.stroke = el.stroke ? { ...el.stroke } : null;
    brush.shadow = el.shadow ? { ...el.shadow } : null;
    if (el.style) brush.style = { ...el.style };
    if (el.padding) brush.padding = { ...el.padding };
  } else if (el.type === 'table') {
    brush.style = { ...el.style };
  } else if (el.type === 'image') {
    brush.shadow = el.shadow ? { ...el.shadow } : null;
  }
  return brush;
}

/** 将格式刷载荷转换为目标元素的 Patch set */
export function buildFormatBrushSet(target: SlideElement, brush: FormatBrush): Record<string, unknown> | null {
  const set: Record<string, unknown> = {};
  if (target.type === 'text') {
    if (brush.style) set.style = brush.style;
    if (brush.bullets !== undefined) set.bullets = brush.bullets;
    if (brush.padding) set.padding = brush.padding;
    if (brush.fill !== undefined) set.fill = brush.fill;
  } else if (target.type === 'shape') {
    if (brush.fill !== undefined) set.fill = brush.fill;
    if (brush.fillOpacity !== undefined) set.fillOpacity = brush.fillOpacity;
    if (brush.gradient !== undefined) set.gradient = brush.gradient;
    if (brush.stroke !== undefined) set.stroke = brush.stroke;
    if (brush.shadow !== undefined) set.shadow = brush.shadow;
    if (brush.style && target.text) set.style = brush.style;
    if (brush.padding && target.text) set.padding = brush.padding;
  } else if (target.type === 'table') {
    if (brush.style) set.style = brush.style;
  } else if (target.type === 'image') {
    if (brush.shadow !== undefined) set.shadow = brush.shadow;
  }
  return Object.keys(set).length ? set : null;
}
