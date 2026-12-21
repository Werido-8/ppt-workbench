/**
 * 结构校验：模型输出、手工保存的 Deck 在入库/应用前都要通过，避免
 * 非法类型（text: 123）、外部图片地址（数据外带）、非法坐标进入文档。
 */
import type { Deck, SlideElement } from './model';

const COLOR = /^(?:[0-9A-Fa-f]{6}|theme:(?:primary|secondary|accent|background|surface|text|textMuted|line))$/;
const SHAPES = new Set(['rect', 'roundRect', 'ellipse', 'triangle', 'line', 'chevron', 'parallelogram', 'connector', 'custom']);
const CHART_KINDS = new Set(['bar', 'column', 'line', 'pie', 'other']);
const ROLES = new Set(['title', 'subtitle', 'body', 'caption', 'kpi-value', 'kpi-label', 'item-title', 'item-body', 'decoration', 'image', 'footer', 'other']);
const TRANSITIONS = new Set(['none', 'fade', 'push', 'wipe', 'cut', 'split', 'blinds', 'dissolve']);
const DIRECTIONS = new Set(['l', 'r', 'u', 'd']);

/** 图片只允许本平台资源（本项目或共享模板素材 tpl-*）或内嵌图片，禁止任意外部 URL */
export function isAllowedImageSrc(src: unknown, projectId?: string): boolean {
  if (typeof src !== 'string') return false;
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src)) return true;
  const m = src.match(/^\/assets\/([A-Za-z0-9_-]+)\/[A-Za-z0-9_.-]+$/);
  if (!m) return false;
  if (m[1].startsWith('tpl-')) return true;
  return !projectId || m[1] === projectId;
}

const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const color = (v: unknown, nullable = false) => (nullable && (v === null || v === undefined)) || (typeof v === 'string' && COLOR.test(v));

function checkStyle(s: unknown, path: string, errs: string[]) {
  if (!s || typeof s !== 'object') return errs.push(`${path}.style 缺失`);
  const st = s as Record<string, unknown>;
  if (!num(st.fontSize) || (st.fontSize as number) < 4 || (st.fontSize as number) > 300) errs.push(`${path}.style.fontSize 非法`);
  if (!color(st.color)) errs.push(`${path}.style.color 非法`);
  if (st.lineHeight !== undefined && (!num(st.lineHeight) || (st.lineHeight as number) < 0.5 || (st.lineHeight as number) > 5)) errs.push(`${path}.style.lineHeight 非法`);
  if (st.align !== undefined && !['left', 'center', 'right', 'justify'].includes(st.align as string)) errs.push(`${path}.style.align 非法`);
  if (st.valign !== undefined && !['top', 'middle', 'bottom'].includes(st.valign as string)) errs.push(`${path}.style.valign 非法`);
  if (st.fontFamily !== undefined && (typeof st.fontFamily !== 'string' || (st.fontFamily as string).length > 60)) errs.push(`${path}.style.fontFamily 非法`);
}

function checkPadding(p: unknown, path: string, errs: string[]) {
  if (p === undefined || p === null) return;
  if (typeof p !== 'object') return errs.push(`${path}.padding 非法`);
  const pad = p as Record<string, unknown>;
  for (const k of ['top', 'right', 'bottom', 'left'] as const) {
    if (!num(pad[k]) || (pad[k] as number) < 0 || (pad[k] as number) > 300) {
      errs.push(`${path}.padding.${k} 非法`);
    }
  }
}

export function validateElement(e: SlideElement, projectId?: string, path = 'element'): string[] {
  const errs: string[] = [];
  if (!e || typeof e !== 'object') return [`${path} 不是对象`];
  if (typeof e.id !== 'string' || !e.id) errs.push(`${path}.id 缺失`);
  for (const k of ['x', 'y', 'w', 'h'] as const) if (!num(e[k])) errs.push(`${path}.${k} 不是数字`);
  if (e.rotation !== undefined && !num(e.rotation)) errs.push(`${path}.rotation 非法`);
  if (e.role !== undefined && !ROLES.has(e.role)) errs.push(`${path}.role 非法`);
  if (e.name !== undefined && typeof e.name !== 'string') errs.push(`${path}.name 非法`);
  switch (e.type) {
    case 'text':
      if (typeof e.text !== 'string') errs.push(`${path}.text 不是字符串`);
      if (e.fill !== undefined && !color(e.fill, true)) errs.push(`${path}.fill 非法`);
      checkStyle(e.style, path, errs);
      checkPadding(e.padding, path, errs);
      break;
    case 'shape':
      if (!SHAPES.has(e.shape)) errs.push(`${path}.shape 非法`);
      if (!color(e.fill, true)) errs.push(`${path}.fill 非法`);
      if (e.stroke != null && (!color(e.stroke.color) || !num(e.stroke.width))) errs.push(`${path}.stroke 非法`);
      if (e.text !== undefined && typeof e.text !== 'string') errs.push(`${path}.text 不是字符串`);
      if (e.text !== undefined && e.style) checkStyle(e.style, path, errs);
      checkPadding(e.padding, path, errs);
      break;
    case 'image':
      if (!isAllowedImageSrc(e.src, projectId)) errs.push(`${path}.src 只允许本项目上传的图片`);
      break;
    case 'table':
      if (!Array.isArray(e.rows) || !e.rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === 'string'))) errs.push(`${path}.rows 非法`);
      checkStyle(e.style, path, errs);
      break;
    case 'chart':
      if (!CHART_KINDS.has(e.chartKind)) errs.push(`${path}.chartKind 非法`);
      if (!Array.isArray(e.categories) || !e.categories.every((c) => typeof c === 'string')) errs.push(`${path}.categories 非法`);
      if (
        !Array.isArray(e.series) ||
        !e.series.every((s) => s && typeof s === 'object' && typeof s.name === 'string' && Array.isArray(s.values) && s.values.every((v) => num(v)))
      ) {
        errs.push(`${path}.series 非法`);
      }
      break;
    default:
      errs.push(`${path}.type 非法`);
  }
  return errs;
}

export function validateDeck(d: Deck, projectId?: string): string[] {
  const errs: string[] = [];
  if (!d || typeof d !== 'object' || !Array.isArray(d.slides) || !d.slides.length) return ['deck.slides 缺失'];
  if (typeof d.title !== 'string') errs.push('deck.title 非法');
  const c = d.theme?.colors as unknown as Record<string, unknown> | undefined;
  if (!c || !['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'textMuted', 'line'].every((k) => typeof c[k] === 'string' && /^[0-9A-Fa-f]{6}$/.test(c[k] as string))) errs.push('deck.theme.colors 非法');
  if (!d.theme?.fonts || typeof d.theme.fonts.heading !== 'string' || typeof d.theme.fonts.body !== 'string') errs.push('deck.theme.fonts 非法');
  const ids = new Set<string>();
  d.slides.forEach((s, i) => {
    if (typeof s.id !== 'string' || ids.has(s.id)) errs.push(`slides[${i}].id 缺失或重复`);
    ids.add(s.id);
    if (!Array.isArray(s.elements)) return errs.push(`slides[${i}].elements 非法`);
    if (s.background?.color !== undefined && !color(s.background.color)) errs.push(`slides[${i}].background 非法`);
    if (s.background?.image !== undefined && !isAllowedImageSrc(s.background.image, projectId)) errs.push(`slides[${i}].background.image 只允许本项目图片`);
    if (s.transition !== undefined && s.transition !== null) {
      if (typeof s.transition !== 'object' || !TRANSITIONS.has(s.transition.type)) errs.push(`slides[${i}].transition.type 非法`);
      if (s.transition.durationMs !== undefined && (!num(s.transition.durationMs) || s.transition.durationMs < 50 || s.transition.durationMs > 10000)) {
        errs.push(`slides[${i}].transition.durationMs 非法`);
      }
      if (s.transition.direction !== undefined && !DIRECTIONS.has(s.transition.direction)) {
        errs.push(`slides[${i}].transition.direction 非法`);
      }
    }
    s.elements.forEach((e, j) => {
      if (ids.has(e.id)) errs.push(`slides[${i}].elements[${j}].id 重复`);
      ids.add(e.id);
      errs.push(...validateElement(e, projectId, `slides[${i}].elements[${j}]`));
    });
    for (const [j, m] of (s.masterElements ?? []).entries()) {
      errs.push(...validateElement(m, projectId, `slides[${i}].masterElements[${j}]`));
    }
  });
  for (const e of d.master?.elements ?? []) errs.push(...validateElement(e, undefined, 'master'));
  return errs.slice(0, 20);
}
