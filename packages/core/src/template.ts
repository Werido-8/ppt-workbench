import type { ElementRole, MasterSpec, Slide, SlideElement, Theme } from './model';

export interface TemplateSlot {
  slotId: string;
  ooxmlId: string;
  kind: 'text' | 'image' | 'table' | 'chart';
  role: ElementRole;
  sampleText?: string;
  maxChars: number;
  group?: string;
}

export interface NativeTemplateSlide {
  index: number;
  name: string;
  archetype: string;
  description: string;
  slide: Slide;
  slots: TemplateSlot[];
  repeatable?: boolean;
}

export interface TemplateMediaAsset {
  name: string;
  url: string;
  width?: number;
  height?: number;
}

/** 模板 = 可复用设计资产，而非静态 PPT 文件 */
export interface TemplateStyle {
  /** 标题前的强调元素 */
  titleAccent: 'bar' | 'slant' | 'dot' | 'none';
  titleColor: 'text' | 'primary';
  /** 封面构图 */
  coverStyle: 'split' | 'band' | 'minimal' | 'full';
  cardStyle: 'filled' | 'outline';
  cardRadius: number; // px，0 为直角
  /** 章节页背景 */
  sectionStyle: 'primary' | 'tint' | 'minimal';
}

export interface Template {
  id: string;
  name: string;
  category: string; // 行业 / 风格分类
  description: string;
  scenarios: string[]; // 适用场景 id
  tags: string[];
  theme: Theme;
  style: TemplateStyle;
  /** 内容页母版装饰（页脚线、页脚文字、页码等） */
  master: MasterSpec;
  /** 封面额外装饰元素（叠加在封面构图之上） */
  coverDecorations?: SlideElement[];
  /** 可用版式（为空表示全部） */
  layouts?: LayoutId[];
  /** 推荐的生成流程 */
  pipelines?: string[];
  /** 页脚文字（公司名等） */
  footerText?: string;
  /** 模板类型：procedural（内置/规则）、native-pptx（原生 PPTX 底包）或 html-canvas（直出画布母版） */
  kind?: 'procedural' | 'native-pptx' | 'html-canvas';
  /** AI 直出画布沉淀的 HTML 视觉母版（含首图/内页结构与共用 CSS） */
  htmlTemplate?: {
    html: string;
    headCss?: string;
    slideCount: number;
    sourceProjectId?: string;
  };
  /** 原生底包文件名（如 custom-xxx.pptx） */
  sourcePptx?: string;
  /** 原生底包画幅尺寸 */
  slideSize?: { w: number; h: number; cx: number; cy: number };
  /** 原生 PPTX 解析出的所有真实页原型与槽位 */
  nativeSlides?: NativeTemplateSlide[];
  /** 原生 PPTX 提取的共享媒体素材清单 */
  mediaAssets?: TemplateMediaAsset[];
  version: number;
  builtin?: boolean;
  updatedAt?: string;
}

export const LAYOUT_IDS = [
  'cover',
  'agenda',
  'section',
  'bullets',
  'two-column',
  'cards',
  'process',
  'kpi',
  'image-text',
  'table',
  'quote',
  'closing',
] as const;
export type LayoutId = (typeof LAYOUT_IDS)[number];

export const LAYOUT_INFO: Record<LayoutId, { name: string; use: string }> = {
  cover: { name: '封面', use: '标题、副标题、汇报人/日期' },
  agenda: { name: '目录', use: '3-6 个章节' },
  section: { name: '章节页', use: '章节过渡，标题 + 一句话说明' },
  bullets: { name: '要点列表', use: '3-6 条要点' },
  'two-column': { name: '左右对比', use: '两组要点对比（现状/目标、问题/方案）' },
  cards: { name: '卡片', use: '2-6 个并列要点，每个有小标题和说明' },
  process: { name: '流程/步骤', use: '3-6 个有先后顺序的步骤或阶段' },
  kpi: { name: '关键数字', use: '2-4 个指标（数值 + 标签），仅用真实数据' },
  'image-text': { name: '图文', use: '一张图 + 要点' },
  table: { name: '表格', use: '结构化对比数据，不超过 6 行 5 列' },
  quote: { name: '核心结论', use: '一句话结论或观点' },
  closing: { name: '结束页', use: '致谢、联系方式、下一步' },
};

/** LLM 产出的页面内容（与几何无关），由版式引擎排版 */
export interface SlideContent {
  layout: LayoutId;
  /** 原生 PPTX 模板模式下指定的原模板页序号（0-based） */
  templateSlideIndex?: number;
  title: string;
  subtitle?: string;
  bullets?: string[];
  items?: { title: string; body?: string; value?: string }[];
  left?: { heading: string; bullets: string[] };
  right?: { heading: string; bullets: string[] };
  table?: string[][];
  image?: { src?: string; caption?: string };
  meta?: string; // 封面汇报人/日期 或 结束页联系方式
  /** 本页视觉主角规划（如「中心 3D 平台 + 四周引线」），供直出画布构图使用 */
  visual?: string;
  /** 底栏一句话核心结论 */
  takeaway?: string;
  notes?: string;
}

export interface Outline {
  title: string;
  subtitle?: string;
  slides: SlideContent[];
}
