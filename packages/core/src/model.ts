/**
 * 统一幻灯片数据模型（浏览器渲染、AI 修改、PPTX 导出共用）
 *
 * 坐标系：画布 1280 x 720 像素，对应 PPTX 13.333 x 7.5 英寸（96 px = 1 in）。
 * 字号一律用 pt（CSS 与 PPTX 都原生支持 pt，避免换算误差）。
 * 颜色一律为 6 位十六进制，不带 "#"（与 pptxgenjs 一致）。
 * 颜色也可以写成主题令牌，如 "theme:primary"，渲染/导出时解析为主题色。
 */

export const SLIDE_W = 1280;
export const SLIDE_H = 720;
export const PX_PER_IN = 96;

export type ColorRef = string; // "1F4E79" 或 "theme:primary"

export interface ThemeColors {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
  text: string;
  textMuted: string;
  line: string;
}

export interface ThemeFonts {
  heading: string;
  body: string;
}

export interface Theme {
  name: string;
  colors: ThemeColors;
  fonts: ThemeFonts;
}

export type ElementType = 'text' | 'shape' | 'image' | 'table';

/** 元素语义角色：帮助 AI 理解元素用途，也用于模板占位符匹配 */
export type ElementRole =
  | 'title'
  | 'subtitle'
  | 'body'
  | 'caption'
  | 'kpi-value'
  | 'kpi-label'
  | 'item-title'
  | 'item-body'
  | 'decoration'
  | 'image'
  | 'footer'
  | 'other';

export interface BaseElement {
  id: string;
  type: ElementType;
  name?: string;
  role?: ElementRole;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  locked?: boolean;
  /** 'layout' = 由版式引擎生成（重新排版时会被重建）；缺省 = 用户添加（重新排版时原样保留） */
  source?: 'layout';
}

export interface TextStyle {
  fontFamily?: string; // 缺省取主题字体
  fontSize: number; // pt
  color: ColorRef;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
  valign?: 'top' | 'middle' | 'bottom';
  lineHeight?: number; // 行距倍数，默认 1.2
  paraSpace?: number; // 段后间距 pt
}

export interface TextElement extends BaseElement {
  type: 'text';
  /** 段落用 "\n" 分隔 */
  text: string;
  style: TextStyle;
  bullets?: boolean;
  fill?: ColorRef;
}

export type ShapeKind = 'rect' | 'roundRect' | 'ellipse' | 'triangle' | 'line' | 'chevron' | 'parallelogram';

export interface ShapeElement extends BaseElement {
  type: 'shape';
  shape: ShapeKind;
  fill?: ColorRef | null; // null = 无填充
  fillOpacity?: number; // 0-1
  stroke?: { color: ColorRef; width: number } | null; // width pt
  radius?: number; // roundRect 圆角，px
  /** 形状内文字（可选） */
  text?: string;
  style?: TextStyle;
}

export interface ImageElement extends BaseElement {
  type: 'image';
  /** 资源 URL（/assets/... 或 data:） */
  src: string;
  fit?: 'cover' | 'contain' | 'stretch';
  alt?: string;
}

export interface TableElement extends BaseElement {
  type: 'table';
  rows: string[][]; // 第一行为表头
  style: TextStyle;
  headerFill?: ColorRef;
  headerColor?: ColorRef;
  borderColor?: ColorRef;
}

export type SlideElement = TextElement | ShapeElement | ImageElement | TableElement;

export interface Slide {
  id: string;
  /** 生成时使用的版式 id，便于"重新排版" */
  layout?: string;
  background?: { color?: ColorRef; image?: string };
  elements: SlideElement[];
  notes?: string;
  /** 是否显示母版装饰（页眉线、页码等），默认 true */
  showMaster?: boolean;
}

/** 母版装饰：每页都绘制、导出到 PPTX 母版（在 PowerPoint 中不可误选） */
export interface MasterSpec {
  elements: SlideElement[];
  /** 页码位置 */
  slideNumber?: { x: number; y: number; w: number; h: number; style: TextStyle } | null;
}

export interface Deck {
  id: string;
  title: string;
  theme: Theme;
  templateId?: string;
  master?: MasterSpec;
  /** 封面/章节页使用的母版（可选，无则不画装饰） */
  slides: Slide[];
  meta?: Record<string, unknown>;
}

export function isThemeColor(c: string | undefined | null): boolean {
  return !!c && c.startsWith('theme:');
}

export function resolveColor(c: ColorRef | undefined | null, theme: Theme, fallback = '000000'): string {
  if (!c) return fallback;
  if (c.startsWith('theme:')) {
    const key = c.slice(6) as keyof ThemeColors;
    return (theme.colors[key] ?? fallback).replace('#', '').toUpperCase();
  }
  return c.replace('#', '').toUpperCase();
}

export function resolveFont(style: TextStyle | undefined, theme: Theme, role?: ElementRole): string {
  if (style?.fontFamily) {
    if (style.fontFamily === 'theme:heading') return theme.fonts.heading;
    if (style.fontFamily === 'theme:body') return theme.fonts.body;
    return style.fontFamily;
  }
  return role === 'title' || role === 'subtitle' || role === 'kpi-value' ? theme.fonts.heading : theme.fonts.body;
}

export const pxToIn = (px: number) => Math.round((px / PX_PER_IN) * 10000) / 10000;
