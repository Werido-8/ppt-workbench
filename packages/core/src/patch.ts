/**
 * 增量修改（Patch）协议：AI 修改与手工编辑都以"操作列表"表达，
 * 可预览、可校验作用范围、可撤销，不会整份重新生成。
 */
import type { Deck, Slide, SlideElement, Theme } from './model';
import { SLIDE_H, SLIDE_W } from './model';
import { newId } from './id';

export type PatchOp =
  | { op: 'update_element'; slideId: string; elementId: string; set: Record<string, unknown> }
  | { op: 'add_element'; slideId: string; element: SlideElement; index?: number }
  | { op: 'remove_element'; slideId: string; elementId: string }
  | { op: 'reorder_element'; slideId: string; elementId: string; toIndex: number }
  | { op: 'update_slide'; slideId: string; set: { background?: Slide['background']; notes?: string; layout?: string; showMaster?: boolean; transition?: Slide['transition'] | null } }
  | { op: 'replace_slide'; slideId: string; slide: Omit<Slide, 'id'> & { id?: string } }
  | { op: 'add_slide'; slide: Omit<Slide, 'id'> & { id?: string }; afterSlideId?: string | null }
  | { op: 'remove_slide'; slideId: string }
  | { op: 'move_slide'; slideId: string; toIndex: number }
  | { op: 'update_theme'; set: { name?: string; colors?: Partial<Theme['colors']>; fonts?: Partial<Theme['fonts']> } }
  | { op: 'update_deck'; set: { title?: string; templateId?: string; nativeTemplateId?: string | null; master?: Deck['master'] } };

export type EditScope =
  | { type: 'deck' }
  | { type: 'slide'; slideId: string }
  | { type: 'element'; slideId: string; elementIds: string[] };

export interface ScopeViolation {
  index: number;
  op: string;
  reason: string;
}

const SLIDE_SET_KEYS = new Set(['background', 'notes', 'layout', 'showMaster', 'transition']);
const SLIDE_OPS = new Set(['update_element', 'add_element', 'remove_element', 'reorder_element', 'update_slide', 'replace_slide']);
const FORBIDDEN_SET_KEYS = new Set(['id', 'type', 'ooxmlId']);

/** 校验操作是否越出用户选定的修改范围（服务端执行；前端应用 AI 预览前再执行一次） */
export function checkScope(deck: Deck, scope: EditScope, ops: PatchOp[]): ScopeViolation[] {
  const v: ScopeViolation[] = [];
  ops.forEach((o, index) => {
    const bad = (reason: string) => v.push({ index, op: o.op, reason });
    if (o.op === 'update_element' && Object.keys(o.set ?? {}).some((k) => FORBIDDEN_SET_KEYS.has(k))) {
      bad('不允许修改元素 id 或类型');
    }
    if (o.op === 'update_slide' && Object.keys(o.set ?? {}).some((k) => !SLIDE_SET_KEYS.has(k))) bad('update_slide 只能修改背景、备注、版式、母版显示');
    if ((o.op === 'update_element' || o.op === 'remove_element') && scope.type !== 'deck') {
      const el = deck.slides.find((x) => x.id === o.slideId)?.elements.find((e) => e.id === o.elementId);
      if (el?.locked) bad(`元素「${el.name ?? el.id}」已锁定`);
    }
    if (scope.type === 'deck') return;
    if (scope.type === 'slide') {
      if (!SLIDE_OPS.has(o.op)) return bad(`页面范围内不允许 ${o.op}`);
      if ((o as { slideId: string }).slideId !== scope.slideId) return bad('操作了未选中的页面');
      return;
    }
    // element scope
    if (o.op !== 'update_element') return bad(`元素范围内只允许 update_element，收到 ${o.op}`);
    if (o.slideId !== scope.slideId) return bad('操作了未选中的页面');
    if (!scope.elementIds.includes(o.elementId)) return bad(`操作了未选中的元素 ${o.elementId}`);
  });
  // 引用不存在的对象
  ops.forEach((o, index) => {
    if ('slideId' in o) {
      const s = deck.slides.find((x) => x.id === o.slideId);
      if (!s) v.push({ index, op: o.op, reason: `页面不存在 ${o.slideId}` });
      else if ((o.op === 'update_element' || o.op === 'remove_element' || o.op === 'reorder_element') && !s.elements.some((e) => e.id === o.elementId))
        v.push({ index, op: o.op, reason: `元素不存在 ${o.elementId}` });
    }
  });
  return v;
}

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, val] of Object.entries(patch)) {
    if (FORBIDDEN_SET_KEYS.has(k)) continue;
    if (val === undefined) continue;
    if (val === null) {
      delete out[k]; // null 表示清除该属性（如无填充、无边框）
      continue;
    }
    if (isPlainObject(val) && isPlainObject(out[k])) out[k] = deepMerge(out[k], val);
    else out[k] = val;
  }
  return out as T;
}

function clampElement(e: SlideElement): SlideElement {
  const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
  e.w = Math.max(4, Math.min(SLIDE_W * 2, n(e.w, 200)));
  e.h = Math.max(2, Math.min(SLIDE_H * 2, n(e.h, 60)));
  e.x = Math.max(-e.w + 10, Math.min(SLIDE_W - 10, n(e.x, 0)));
  e.y = Math.max(-e.h + 10, Math.min(SLIDE_H - 10, n(e.y, 0)));
  return e;
}

function collectIds(deck: Deck): Set<string> {
  const ids = new Set<string>();
  for (const s of deck.slides) {
    ids.add(s.id);
    for (const e of s.elements) ids.add(e.id);
  }
  return ids;
}

function normalizeSlide(slide: Omit<Slide, 'id'> & { id?: string }, used: Set<string>, keepId?: string): Slide {
  const id = keepId ?? (slide.id && !used.has(slide.id) ? slide.id : newId('s'));
  used.add(id);
  const elements = (slide.elements ?? []).map((e) => {
    const el = { ...e } as SlideElement;
    if (!el.id || used.has(el.id)) el.id = newId('e');
    used.add(el.id);
    return clampElement(el);
  });
  return { ...slide, id, elements };
}

export interface ApplyResult {
  deck: Deck;
  /** 受影响的元素/页面 id，用于预览高亮 */
  touched: string[];
}

/** 纯函数：返回新 deck，不修改输入 */
export function applyPatch(input: Deck, ops: PatchOp[]): ApplyResult {
  const deck: Deck = structuredClone(input);
  const used = collectIds(deck);
  const touched: string[] = [];
  const slideOf = (id: string) => deck.slides.find((s) => s.id === id);

  for (const o of ops) {
    switch (o.op) {
      case 'update_element': {
        const s = slideOf(o.slideId);
        const i = s?.elements.findIndex((e) => e.id === o.elementId) ?? -1;
        if (!s || i < 0) break;
        s.elements[i] = clampElement(deepMerge(s.elements[i], o.set ?? {}));
        touched.push(o.elementId);
        break;
      }
      case 'add_element': {
        const s = slideOf(o.slideId);
        if (!s || !o.element) break;
        const el = { ...o.element } as SlideElement;
        if (!el.id || used.has(el.id)) el.id = newId('e');
        used.add(el.id);
        const idx = o.index ?? s.elements.length;
        s.elements.splice(Math.max(0, Math.min(idx, s.elements.length)), 0, clampElement(el));
        touched.push(el.id);
        break;
      }
      case 'remove_element': {
        const s = slideOf(o.slideId);
        if (!s) break;
        s.elements = s.elements.filter((e) => e.id !== o.elementId);
        touched.push(o.slideId);
        break;
      }
      case 'reorder_element': {
        const s = slideOf(o.slideId);
        if (!s) break;
        const from = s.elements.findIndex((e) => e.id === o.elementId);
        if (from < 0) break;
        const [el] = s.elements.splice(from, 1);
        const to = Math.max(0, Math.min(o.toIndex, s.elements.length));
        s.elements.splice(to, 0, el);
        touched.push(o.elementId);
        break;
      }
      case 'update_slide': {
        const s = slideOf(o.slideId);
        if (!s) break;
        const set = o.set ?? {};
        if ('background' in set) s.background = set.background && (set.background.color || set.background.image || set.background.gradient) ? { ...set.background } : undefined;
        if (typeof set.notes === 'string') s.notes = set.notes;
        if (typeof set.layout === 'string') s.layout = set.layout;
        if (typeof set.showMaster === 'boolean') s.showMaster = set.showMaster;
        if ('transition' in set) {
          if (!set.transition || set.transition.type === 'none') delete s.transition;
          else s.transition = { ...set.transition };
        }
        touched.push(s.id);
        break;
      }
      case 'replace_slide': {
        const i = deck.slides.findIndex((s) => s.id === o.slideId);
        if (i < 0 || !o.slide) break;
        // 旧元素 id 允许在新页面中复用（表示"同一元素被修改"）
        for (const e of deck.slides[i].elements) used.delete(e.id);
        deck.slides[i] = normalizeSlide(o.slide, used, o.slideId);
        touched.push(o.slideId);
        break;
      }
      case 'add_slide': {
        if (!o.slide) break;
        const s = normalizeSlide(o.slide, used);
        const at = o.afterSlideId ? deck.slides.findIndex((x) => x.id === o.afterSlideId) + 1 : deck.slides.length;
        deck.slides.splice(at <= 0 ? deck.slides.length : at, 0, s);
        touched.push(s.id);
        break;
      }
      case 'remove_slide': {
        if (deck.slides.length <= 1) break;
        deck.slides = deck.slides.filter((s) => s.id !== o.slideId);
        break;
      }
      case 'move_slide': {
        const i = deck.slides.findIndex((s) => s.id === o.slideId);
        if (i < 0) break;
        const [s] = deck.slides.splice(i, 1);
        deck.slides.splice(Math.max(0, Math.min(o.toIndex, deck.slides.length)), 0, s);
        touched.push(s.id);
        break;
      }
      case 'update_theme': {
        deck.theme = {
          ...deck.theme,
          ...(o.set.name ? { name: o.set.name } : {}),
          colors: { ...deck.theme.colors, ...(o.set.colors ?? {}) },
          fonts: { ...deck.theme.fonts, ...(o.set.fonts ?? {}) },
        };
        touched.push('theme');
        break;
      }
      case 'update_deck': {
        if (o.set?.title) deck.title = o.set.title;
        if (o.set?.templateId) deck.templateId = o.set.templateId;
        if ('nativeTemplateId' in (o.set ?? {})) {
          if (o.set.nativeTemplateId === null) delete deck.nativeTemplateId;
          else if (typeof o.set.nativeTemplateId === 'string') deck.nativeTemplateId = o.set.nativeTemplateId;
        }
        if (o.set?.master) deck.master = structuredClone(o.set.master);
        touched.push('deck');
        break;
      }
    }
  }
  return { deck, touched };
}

/** 统计一次修改实际影响了哪些对象（用于"保留未选中内容"的可验证性） */
export function diffDecks(a: Deck, b: Deck): { changedElements: string[]; changedSlides: string[]; themeChanged: boolean } {
  const changedElements: string[] = [];
  const changedSlides: string[] = [];
  const mapA = new Map<string, string>();
  const slideA = new Map<string, Slide>();
  for (const s of a.slides) {
    slideA.set(s.id, s);
    for (const e of s.elements) mapA.set(e.id, JSON.stringify(e));
  }
  for (const s of b.slides) {
    const sa = slideA.get(s.id);
    if (!sa) {
      changedSlides.push(s.id);
      continue;
    }
    const { elements: ea, ...ra } = sa;
    const { elements: eb, ...rb } = s;
    if (JSON.stringify(ra) !== JSON.stringify(rb) || ea.map((e) => e.id).join() !== eb.map((e) => e.id).join())
      changedSlides.push(s.id);
    for (const e of s.elements) if (mapA.get(e.id) !== JSON.stringify(e)) changedElements.push(e.id);
  }
  for (const s of a.slides) if (!b.slides.some((x) => x.id === s.id)) changedSlides.push(s.id);
  return { changedElements, changedSlides, themeChanged: JSON.stringify(a.theme) !== JSON.stringify(b.theme) };
}
