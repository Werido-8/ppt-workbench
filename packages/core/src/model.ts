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

export type ElementType = 'text' | 'shape' | 'image' | 'table' | 'chart';

/** 原生 PPTX 元素初始快照：用于导出时判定是否被修改（未修改则保留原 XML 一字节不动） */
export interface OoxmlOrigin {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  text?: string;
  src?: string;
  fill?: ColorRef | null;
  fillOpacity?: number;
  strokeColor?: ColorRef | null;
  strokeWidth?: number;
  strokeDash?: string;
  fontSize?: number;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: ColorRef;
  align?: TextStyle['align'];
  valign?: TextStyle['valign'];
  lineHeight?: number;
  paraSpace?: number;
  bullets?: boolean;
  padding?: TextPadding;
  gradientHash?: string;
  shadowHash?: string;
  rowsHash?: string;
  tableStyleHash?: string;
  chartHash?: string;
}

export type TransitionType = 'none' | 'fade' | 'push' | 'wipe' | 'cut' | 'split' | 'blinds' | 'dissolve';

export interface SlideTransition {
  type: TransitionType;
  /** 过渡时长（毫秒，默认 500） */
  durationMs?: number;
  /** 方向（用于 push / wipe 等） */
  direction?: 'l' | 'r' | 'u' | 'd';
}

export interface TextPadding {
  top: number; // px
  right: number; // px
  bottom: number; // px
  left: number; // px
}

export interface GradientStop {
  pos: number; // 0..1
  color: ColorRef;
  opacity?: number; // 0..1
}

export interface GradientFill {
  type: 'linear';
  angle: number; // degrees, CSS/OOXML clockwise
  stops: GradientStop[];
}

export interface ShadowSpec {
  color: ColorRef;
  opacity: number; // 0..1
  blur: number; // px
  offsetX: number; // px
  offsetY: number; // px
}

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
  /** 绑定原 PPTX 页面中 <p:cNvPr id="...">（组合内为 "grpId/childId"） */
  ooxmlId?: string;
  /** 导入时的初始状态快照，用于导出差量判定 */
  ooxmlOrigin?: OoxmlOrigin;
  /** 内容槽位唯一 ID（供 AI 精准填槽） */
  slotId?: string;
  /** 建议最大字符数（供 AI 填槽与溢出检查） */
  maxChars?: number;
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
  /** 文本框四向内边距（px，导出 1:1 映射为 OOXML bodyPr lIns/tIns/rIns/bIns） */
  padding?: TextPadding;
}

export type ShapeKind = 'rect' | 'roundRect' | 'ellipse' | 'triangle' | 'line' | 'chevron' | 'parallelogram' | 'connector' | 'custom';

export interface ShapeElement extends BaseElement {
  type: 'shape';
  shape: ShapeKind;
  fill?: ColorRef | null; // null = 无填充
  fillOpacity?: number; // 0-1
  gradient?: GradientFill | null;
  stroke?: { color: ColorRef; width: number; dash?: 'solid' | 'dash' | 'dot' | 'dashDot'; opacity?: number } | null; // width pt
  shadow?: ShadowSpec | null;
  radius?: number; // roundRect 圆角，px
  /** 连接线端点箭头或自定义方向 */
  connector?: { flipH?: boolean; flipV?: boolean; headEnd?: 'none' | 'arrow'; tailEnd?: 'none' | 'arrow' };
  /** 形状内文字（可选） */
  text?: string;
  style?: TextStyle;
  /** 形状内文本四向内边距（px） */
  padding?: TextPadding;
}

export interface ImageElement extends BaseElement {
  type: 'image';
  /** 资源 URL（/assets/... 或 data:） */
  src: string;
  fit?: 'cover' | 'contain' | 'stretch';
  clipShape?: 'rect' | 'ellipse' | 'roundRect';
  shadow?: ShadowSpec | null;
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

export interface ChartSeries {
  name: string;
  values: number[];
  color?: ColorRef;
}

export interface ChartElement extends BaseElement {
  type: 'chart';
  chartKind: 'bar' | 'column' | 'line' | 'pie' | 'other';
  title?: string;
  categories: string[];
  series: ChartSeries[];
  chartPartPath?: string;
}

export type SlideElement = TextElement | ShapeElement | ImageElement | TableElement | ChartElement;

export interface Slide {
  id: string;
  /** 生成时使用的版式 id，便于"重新排版" */
  layout?: string;
  /** 原生 PPTX 模板溯源信息 */
  sourceTemplateId?: string;
  sourceSlideIndex?: number;
  archetype?: string;
  /** 解析时导入到 elements 的 ooxmlId 白名单（未解析的特殊节点如占位符/SmartArt/EMF 导出时不被误删） */
  parsedOoxmlIds?: string[];
  /** 解析时的初始背景色快照（用于判定页面背景是否被用户修改） */
  ooxmlBgColor?: string | null;
  background?: { color?: ColorRef; image?: string; gradient?: GradientFill };
  /** 从 slideMaster/slideLayout 继承的只读底层图形（前端渲染在底层，整页受 showMaster 控制） */
  masterElements?: SlideElement[];
  elements: SlideElement[];
  notes?: string;
  /** 幻灯片切换动效（播放演示与 1:1 导出为 OOXML <p:transition> 共用） */
  transition?: SlideTransition;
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
  /** 原生 PPTX 底包模板 ID（存在时导出走 OOXML 克隆差量回写引擎） */
  nativeTemplateId?: string;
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
