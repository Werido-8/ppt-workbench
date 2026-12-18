/**
 * 编辑器状态：所有修改（手工与 AI）都以 Patch 形式进入，统一支持撤销/恢复与自动保存。
 */
import { create } from 'zustand';
import type { Deck, EditScope, PatchOp, Slide, SlideElement } from '@pptw/core';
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
  init(projectId, deck) {
    set({ projectId, deck, slideId: deck.slides[0]?.id ?? null, selected: [], past: [], future: [], proposal: null, dirty: 0 });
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
    set((s) => ({
      deck,
      past: merge ? s.past : [...s.past, { deck: cur, label }].slice(-LIMIT),
      future: [],
      dirty: s.dirty + 1,
      slideId: deck.slides.some((x) => x.id === s.slideId) ? s.slideId : deck.slides[0]?.id ?? null,
      selected: s.selected.filter((id) => deck.slides.some((sl) => sl.elements.some((e) => e.id === id))),
    }));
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
    set({ selected: ids });
  },
  setProposal(p) {
    set({ proposal: p });
  },
}));

export function currentSlide(s: { deck: Deck | null; slideId: string | null }): Slide | null {
  return s.deck?.slides.find((x) => x.id === s.slideId) ?? null;
}

export function selectedElements(s: { deck: Deck | null; slideId: string | null; selected: string[] }): SlideElement[] {
  const sl = currentSlide(s);
  return sl ? sl.elements.filter((e) => s.selected.includes(e.id)) : [];
}
