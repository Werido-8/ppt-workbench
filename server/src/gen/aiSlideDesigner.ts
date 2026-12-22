/**
 * AI 自由视觉设计引擎（Web 端级视觉构图 + 100% 可编辑矢量画布）：
 * - 不再把内容硬塞进模板的固定碎片槽位，而是按每页大纲内容与主题色板自主设计整页结构；
 * - 支持卡片网格、分层架构、流程箭头、对比栏、大数字 KPI、原生可编辑图表 (column/line/pie)、表格与 AI 自动配图；
 * - 内置严格元素归一化、防溢出字号微调、动态页码注入与失败显式降级。
 */
import type {
  ChartElement,
  Deck,
  GradientFill,
  ImageElement,
  Outline,
  ShadowSpec,
  ShapeElement,
  Slide,
  SlideContent,
  SlideElement,
  TableElement,
  Template,
  TextElement,
  Theme,
} from '@pptw/core';
import { SLIDE_H, SLIDE_W, fitFontSize, layoutSlide, measureOverflow, newId } from '@pptw/core';
import { chatJson, type ImagePart, type LlmClient } from '../llm';
import { generateProjectImage, resolveImageModel } from './imageGen';
import { fillSingleNativeSlide, matchTemplateSlide } from './nativeFill';
import {
  buildCustomVisualDNA,
  describeNativeSlideBlueprint,
  extractTemplateVisualDNA,
  loadVisualImagesFromItems,
  type TemplateBgSpec,
  type TemplateVisualDNA,
} from './templateStyle';

interface RawImageSlot {
  type: 'imageSlot';
  x: number;
  y: number;
  w: number;
  h: number;
  prompt: string;
  cropShape?: 'rect' | 'roundRect' | 'ellipse';
  name?: string;
}

interface DesignedSlideResponse {
  background?: { color?: string; gradient?: GradientFill };
  elements: Record<string, unknown>[];
  notes?: string;
}

const VALID_SHAPES = new Set<ShapeElement['shape']>([
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'line',
  'chevron',
  'parallelogram',
  'connector',
]);

const num = (v: unknown, fb: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
};

const cleanHexOrTheme = (v: unknown, fb: string): string => {
  if (typeof v !== 'string' || !v.trim()) return fb;
  const s = v.trim();
  if (s.startsWith('theme:')) return s;
  const hex = s.replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(hex) ? hex : fb;
};

function normShadow(raw: unknown): ShadowSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    color: cleanHexOrTheme(r.color, '0F172A'),
    opacity: num(r.opacity, 0.1, 0.02, 0.5),
    blur: num(r.blur, 12, 2, 32),
    offsetX: num(r.offsetX, 0, -20, 20),
    offsetY: num(r.offsetY, 4, -20, 20),
  };
}

function normGradient(raw: unknown): GradientFill | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.stops) || r.stops.length < 2) return undefined;
  const stops = r.stops
    .map((st, idx) => {
      if (!st || typeof st !== 'object') return null;
      const o = st as Record<string, unknown>;
      return {
        pos: num(o.pos, idx === 0 ? 0 : 1, 0, 1),
        color: cleanHexOrTheme(o.color, 'theme:primary'),
        ...(o.opacity !== undefined ? { opacity: num(o.opacity, 1, 0, 1) } : {}),
      };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  if (stops.length < 2) return undefined;
  return { type: 'linear', angle: num(r.angle, 135, 0, 360), stops };
}

function normTextStyle(raw: unknown, fallbackSize = 14, fallbackColor = 'theme:text'): TextElement['style'] {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const align = s.align === 'center' || s.align === 'right' ? s.align : 'left';
  const valign = s.valign === 'middle' || s.valign === 'bottom' ? s.valign : 'top';
  return {
    fontSize: num(s.fontSize, fallbackSize, 9, 64),
    color: cleanHexOrTheme(s.color, fallbackColor),
    ...(typeof s.fontFamily === 'string' && s.fontFamily.trim() ? { fontFamily: s.fontFamily.trim() } : {}),
    ...(typeof s.bold === 'boolean' ? { bold: s.bold } : {}),
    ...(typeof s.italic === 'boolean' ? { italic: s.italic } : {}),
    ...(typeof s.underline === 'boolean' ? { underline: s.underline } : {}),
    align,
    valign,
    lineHeight: num(s.lineHeight, 1.3, 1.0, 2.2),
    ...(s.paraSpace !== undefined ? { paraSpace: num(s.paraSpace, 4, 0, 32) } : {}),
  };
}

/** 归一化 AI 自由设计的单页元素，自动修复溢出字号、越界坐标并收集待生图槽位 */
export function normalizeDesignedSlide(
  raw: DesignedSlideResponse,
  meta: {
    layout: SlideContent['layout'];
    slideIndex: number;
    totalSlides: number;
    deckTitle: string;
    notes?: string;
    allowedAssetUrls?: Set<string>;
  },
): { slide: Slide; imageSlots: { elementId: string; slot: RawImageSlot }[] } {
  const elements: SlideElement[] = [];
  const imageSlots: { elementId: string; slot: RawImageSlot }[] = [];

  for (const item of (Array.isArray(raw.elements) ? raw.elements : []).slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const type = String(r.type || '');
    const x = num(r.x, 60, -20, SLIDE_W - 20);
    const y = num(r.y, 120, -20, SLIDE_H - 16);
    const w = num(r.w, 320, 4, SLIDE_W + 40);
    const h = num(r.h, 60, 2, SLIDE_H + 40);
    const id = newId('e');

    if (type === 'text') {
      const text = typeof r.text === 'string' ? r.text.replace(/\*\*/g, '').trim() : String(r.text ?? '').trim();
      if (!text) continue;
      const role = (typeof r.role === 'string' ? r.role : 'body') as SlideElement['role'];
      const style = normTextStyle(r.style ?? r, role === 'title' ? 24 : 13, 'theme:text');
      const el: TextElement = {
        id,
        type: 'text',
        role,
        name: typeof r.name === 'string' ? r.name : role === 'title' ? '标题' : '文本框',
        x,
        y,
        w: Math.min(w, SLIDE_W - Math.max(0, x) + 20),
        h: Math.min(h, SLIDE_H - Math.max(0, y) + 20),
        text,
        style,
        ...(typeof r.bullets === 'boolean' ? { bullets: r.bullets } : {}),
        ...(r.fill ? { fill: cleanHexOrTheme(r.fill, 'theme:surface') } : {}),
      };
      // 若文本明显溢出容器，自动微调字号避免裁切
      const ov = measureOverflow(el);
      if (ov.overflow && el.style.fontSize > 10) {
        const fitted = fitFontSize(el.text, el.w, el.h, el.style.fontSize, 10, {
          lineHeight: el.style.lineHeight,
          bold: el.style.bold,
          bullets: el.bullets,
          paraSpace: el.style.paraSpace,
        });
        el.style.fontSize = fitted.fontSize;
      }
      elements.push(el);
    } else if (type === 'shape') {
      let shapeKind = VALID_SHAPES.has(r.shape as ShapeElement['shape']) ? (r.shape as ShapeElement['shape']) : 'roundRect';
      const grad = normGradient(r.gradient);
      const fill = grad ? null : r.fill === null ? null : cleanHexOrTheme(r.fill, 'theme:surface');
      const strokeRaw = r.stroke && typeof r.stroke === 'object' ? (r.stroke as Record<string, unknown>) : null;
      let stroke = strokeRaw
        ? {
            color: cleanHexOrTheme(strokeRaw.color, 'theme:line'),
            width: num(strokeRaw.width, 1, 0.5, 8),
            ...(strokeRaw.dash === 'dash' || strokeRaw.dash === 'dot' ? { dash: strokeRaw.dash as 'dash' | 'dot' } : {}),
          }
        : null;
      const text = typeof r.text === 'string' ? r.text.replace(/\*\*/g, '').trim() : undefined;
      let sw = w;
      let sh = shapeKind === 'line' ? 0 : h;
      let radius = shapeKind === 'roundRect' ? num(r.radius, 12, 0, 40) : undefined;
      let shadow = normShadow(r.shadow);

      // 审美自动抛光：把生硬直角内容卡片升级为柔和大圆角 + 轻浮雕阴影，避免 Word 表格线框感
      const isFullBleed = sw >= 1180 && sh >= 640;
      const isContentCard = !isFullBleed && sw >= 160 && sh >= 80 && !text;
      if (shapeKind === 'rect' && isContentCard) {
        shapeKind = 'roundRect';
        radius = num(r.radius, 14, 8, 28);
      }
      // 细装饰条圆角化
      if (shapeKind === 'rect' && ((sh <= 6 && sw >= 100) || (sw <= 6 && sh >= 60))) {
        shapeKind = 'roundRect';
        radius = Math.max(2, Math.round(Math.min(sw, sh) / 2));
      }
      // 浅色卡片柔化硬边框并补齐轻阴影层次
      const isLightCardFill =
        fill === 'FFFFFF' || fill === 'F8FAFC' || fill === 'F1F5F9' || fill === 'theme:surface' || fill === 'theme:background';
      if (isContentCard && isLightCardFill) {
        if (stroke && stroke.width >= 1 && !stroke.dash) {
          stroke = { ...stroke, width: 0.65 };
        }
        if (!shadow) {
          shadow = { color: '0F172A', opacity: 0.06, blur: 16, offsetX: 0, offsetY: 5 };
        }
      }
      // 紧凑序号徽章（如 01/02/03）保证足够宽高与居中字号，杜绝换行裁切
      const isCompactBadge = !!text && text.length <= 4 && sw <= 60 && sh <= 60;
      let shapeStyle = text ? normTextStyle(r.style, 13, 'theme:text') : undefined;
      if (isCompactBadge && shapeStyle) {
        sw = Math.max(sw, 38);
        sh = Math.max(sh, 36);
        shapeStyle = {
          ...shapeStyle,
          fontSize: Math.min(shapeStyle.fontSize, 13),
          align: 'center',
          valign: 'middle',
        };
      }

      const el: ShapeElement = {
        id,
        type: 'shape',
        shape: shapeKind,
        role: (typeof r.role === 'string' ? r.role : 'other') as SlideElement['role'],
        name: typeof r.name === 'string' ? r.name : '形状',
        x,
        y,
        w: sw,
        h: sh,
        fill,
        ...(r.fillOpacity !== undefined ? { fillOpacity: num(r.fillOpacity, 1, 0.05, 1) } : {}),
        ...(grad ? { gradient: grad } : {}),
        stroke,
        ...(shapeKind === 'roundRect' ? { radius: radius ?? 12 } : {}),
        ...(shadow ? { shadow } : {}),
        ...(shapeKind === 'connector' ? { connector: { headEnd: 'none', tailEnd: 'arrow' } } : {}),
        ...(text && shapeStyle ? { text, style: shapeStyle } : {}),
      };
      elements.push(el);
    } else if (type === 'chart') {
      const cats = Array.isArray(r.categories) ? r.categories.map(String).filter(Boolean).slice(0, 12) : [];
      const seriesRaw = Array.isArray(r.series) ? r.series : [];
      const series = seriesRaw
        .map((s, idx) => {
          if (!s || typeof s !== 'object') return null;
          const o = s as Record<string, unknown>;
          const vals = Array.isArray(o.values) ? o.values.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)) : [];
          if (!vals.length) return null;
          return {
            name: String(o.name ?? `系列 ${idx + 1}`),
            values: vals.slice(0, cats.length || vals.length),
            color: cleanHexOrTheme(o.color, idx === 0 ? 'theme:primary' : idx === 1 ? 'theme:accent' : 'theme:secondary'),
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
      if (!cats.length || !series.length) continue;
      const chartKind = r.chartKind === 'line' || r.chartKind === 'pie' ? r.chartKind : 'column';
      const el: ChartElement = {
        id,
        type: 'chart',
        role: 'body',
        name: typeof r.title === 'string' ? r.title : '数据图表',
        chartKind,
        title: typeof r.title === 'string' ? r.title : undefined,
        x,
        y,
        w: Math.max(260, w),
        h: Math.max(180, h),
        categories: cats,
        series,
      };
      elements.push(el);
    } else if (type === 'table') {
      const rows = Array.isArray(r.rows)
        ? r.rows
            .filter(Array.isArray)
            .slice(0, 10)
            .map((row) => (row as unknown[]).slice(0, 8).map((c) => String(c ?? '').replace(/\*\*/g, '').trim()))
        : [];
      if (rows.length < 2 || !rows[0].length) continue;
      const cols = rows[0].length;
      const normRows = rows.map((row) => Array.from({ length: cols }, (_, ci) => row[ci] ?? ''));
      const el: TableElement = {
        id,
        type: 'table',
        role: 'body',
        name: typeof r.name === 'string' ? r.name : '数据表格',
        x,
        y,
        w: Math.max(320, w),
        h: Math.max(140, h),
        rows: normRows,
        style: normTextStyle(r.style, 12.5, 'theme:text'),
        headerFill: cleanHexOrTheme(r.headerFill, 'theme:primary'),
        headerColor: cleanHexOrTheme(r.headerColor, 'FFFFFF'),
        borderColor: cleanHexOrTheme(r.borderColor, 'theme:line'),
      };
      elements.push(el);
    } else if (type === 'image' && typeof r.src === 'string' && r.src.trim()) {
      const src = r.src.trim();
      const allowed = meta.allowedAssetUrls ? meta.allowedAssetUrls.has(src) : src.startsWith('/assets/');
      if (!allowed) continue;
      const clipShape =
        r.clipShape === 'ellipse' || r.clipShape === 'roundRect' || r.cropShape === 'roundRect' || r.cropShape === 'ellipse'
          ? ((r.clipShape ?? r.cropShape) as 'roundRect' | 'ellipse')
          : 'roundRect';
      const fit = r.fit === 'contain' ? 'contain' : 'cover';
      const imgEl: ImageElement = {
        id,
        type: 'image',
        role: r.role === 'decoration' ? 'decoration' : 'image',
        name: typeof r.name === 'string' ? r.name : '模板/参考图片',
        x,
        y,
        w: Math.max(24, w),
        h: Math.max(24, h),
        src,
        fit,
        clipShape,
        ...(typeof r.alt === 'string' ? { alt: r.alt.slice(0, 120) } : {}),
        ...(normShadow(r.shadow) ? { shadow: normShadow(r.shadow) } : {}),
      };
      elements.push(imgEl);
    } else if (type === 'imageSlot' && typeof r.prompt === 'string' && r.prompt.trim()) {
      const cropShape = r.cropShape === 'ellipse' || r.cropShape === 'rect' ? r.cropShape : 'roundRect';
      const placeholder: ShapeElement = {
        id,
        type: 'shape',
        shape: 'roundRect',
        role: 'decoration',
        name: typeof r.name === 'string' ? r.name : 'AI 视觉配图位',
        x,
        y,
        w: Math.max(140, w),
        h: Math.max(100, h),
        fill: null,
        gradient: {
          type: 'linear',
          angle: 135,
          stops: [
            { pos: 0, color: 'theme:primary', opacity: 0.14 },
            { pos: 1, color: 'theme:accent', opacity: 0.22 },
          ],
        },
        stroke: { color: 'theme:line', width: 1 },
        radius: 14,
      };
      elements.push(placeholder);
      imageSlots.push({
        elementId: id,
        slot: {
          type: 'imageSlot',
          x,
          y,
          w: placeholder.w,
          h: placeholder.h,
          prompt: r.prompt.trim(),
          cropShape,
          name: placeholder.name,
        },
      });
    }
  }

  // 非封面/尾页自动补充统一动态页码（避免写死如 05/10 的旧页码）
  if (meta.layout !== 'cover' && meta.layout !== 'closing') {
    const pageStr = `${String(meta.slideIndex + 1).padStart(2, '0')} / ${String(meta.totalSlides).padStart(2, '0')}`;
    elements.push(
      {
        id: newId('e'),
        type: 'text',
        role: 'footer',
        name: '页脚标题',
        x: 56,
        y: 682,
        w: 520,
        h: 22,
        text: meta.deckTitle,
        style: { fontSize: 9.5, color: 'theme:textMuted', align: 'left', valign: 'middle' },
      },
      {
        id: newId('e'),
        type: 'text',
        role: 'footer',
        name: '动态页码',
        x: 1124,
        y: 682,
        w: 100,
        h: 22,
        text: pageStr,
        style: { fontSize: 9.5, color: 'theme:textMuted', align: 'right', valign: 'middle', bold: true },
      },
    );
  }

  const bgGrad = normGradient(raw.background?.gradient);
  const bgColor = raw.background?.color ? cleanHexOrTheme(raw.background.color, 'theme:background') : undefined;
  const slide: Slide = {
    id: newId('s'),
    layout: meta.layout,
    showMaster: false,
    ...(bgGrad ? { background: { gradient: bgGrad } } : bgColor ? { background: { color: bgColor } } : { background: { color: 'theme:background' } }),
    elements,
    notes: (typeof raw.notes === 'string' && raw.notes.trim()) || meta.notes || undefined,
  };

  return { slide, imageSlots };
}

function shouldEncourageImage(content: SlideContent, idx: number, total: number): boolean {
  if (content.layout === 'cover') return true;
  if (content.layout === 'image-text') return true;
  if (idx === Math.floor(total / 2) && content.layout !== 'table' && content.layout !== 'section') return true;
  return false;
}

function pickSlideTemplateBg(layout: SlideContent['layout'], dna: TemplateVisualDNA): TemplateBgSpec | undefined {
  if (layout === 'cover' || layout === 'closing') return dna.coverBg;
  if (layout === 'section') return dna.sectionBg ?? dna.coverBg;
  return dna.contentBg;
}

async function designSingleSlide(
  llm: LlmClient,
  theme: Theme,
  content: SlideContent,
  ctx: {
    deckTitle: string;
    slideIndex: number;
    totalSlides: number;
    refsText: string;
    deckOutlineIndex: string;
    reusableAssetsPrompt: string;
    visualBlueprint?: string;
    allowImageSlot: boolean;
    visualDna: TemplateVisualDNA;
    visualParts: ImagePart[];
    allowedAssetUrls: Set<string>;
    templateBg?: TemplateBgSpec;
    matchedProtoBlueprint?: string;
    signal?: AbortSignal;
  },
): Promise<{ slide: Slide; imageSlots: { elementId: string; slot: RawImageSlot }[] }> {
  const bgNote = ctx.templateBg?.image
    ? `\n- 【参考模板真实底图已启用】：本页已应用所选参考模板的真实背景图（推荐文字明暗：${ctx.templateBg.textTone === 'light' ? '浅色/白色文字高对比，如 FFFFFF / E2E8F0' : '深色文字高对比，如 theme:text'}）。请勿用全屏不透明色块覆盖底图；用无硬边框的柔和圆角浮雕卡或半透明玻璃卡承托内容，让模板视觉风格完整透出！`
    : '';
  const protoNote = ctx.matchedProtoBlueprint ? `\n\n${ctx.matchedProtoBlueprint}` : '';
  const systemPrompt = `你是顶级企业级 PPT 视觉设计师，擅长直接输出杂志/发布会级高审美、零重叠、信息层级分明的 1280×720 矢量幻灯片 JSON。
请结合本页大纲内容与所选参考模板的设计语言自由构图，主动复用参考模板中真实的 3D 配图/场景图素材（type="image"）来营造视觉焦点，绝不留空白占位框。

【视觉风格 DNA（请直接观察随附的参考图片，严格延续其中的色彩、材质、圆角浮雕感与构图节奏）】
${ctx.visualDna.slideStyleGuide}${ctx.visualBlueprint ? `\n【视觉解析摘要】\n${ctx.visualBlueprint}` : ''}${bgNote}${protoNote}

【高审美构图法则（严格禁止以下廉价“老式表格/线框”反模式！）】
× 严禁把所有卡片做成“直角 rect + 1px 灰框 + 顶部一条 3px 彩色横杠”的千篇一律模板！
× 严禁给透明底 3D PNG 素材外面强行套灰色矩形框！应像专业模板一样直接悬浮在画布上，可配柔和光环/同心圆 ellipse（低透明度 fillOpacity:0.12 或细线描边）衬托。
× 严禁滥用笨重的实心 chevron 箭头作为多列卡片顶部条！流程阶段页优先用“高低错落交错排布的深蓝渐变卡 + 白色大圆角浮雕卡 + 底部圆形序号徽章”或“简洁横向圆点时间轴 + 轻卡片”。
× 严禁左右双栏严重失衡导致半边空白！当左右条目数不等（如左 4 右 2）时，右侧应放大为大号高亮卡片、关键说明区或配图/图表，确保左右视觉重心与底边完全对齐。

【推荐的 6 种高阶视觉语言（根据本页内容与下方匹配母版原型灵活选用，相邻页务必切换构图）】
1. **高低错落交错流程卡**（适合 3-5 阶段演进/路径）：奇数步用主色渐变 roundRect（radius:16, 白色文字），偶数步用纯白大圆角浮雕卡（radius:16, 无边框, 柔阴影），上下错落 40-60px 排布，底部配圆形序号徽章与细连接线。
2. **图文沉浸式卡片阵列**（适合 3-4 大业务场景/方案）：每张卡片上方直接嵌入参考模板里的真实场景图（type="image", clipShape:"roundRect", fit:"cover"，高约 130-160px），图片左下角叠放半透明胶囊编号（如 01/02），下方纯白圆角卡片展示标题与精炼要点。
3. **居中辐射/环绕拓扑**（适合 4-6 项核心能力/原则）：中央一个大渐变圆（ellipse）写核心定位，左右两侧对称排布 3+3 个带小圆点徽章的开放式无框要点条或轻胶囊卡，用细线指向中央，通透高级。
4. **左主右辅 Bento / 3D 视觉焦点**（适合核心亮点/架构概览）：左侧用水平进度条/渐变KPI大卡/无框要点列表，右侧直接悬浮模板 3D 立体 PNG（无边框！）或原生柱状/折线图表，虚实对比强烈。
5. **分层解耦架构图**（适合 4-6 层技术/业务架构）：每层用柔和浅底大圆角条（radius:12, 无硬框），核心层用主题蓝渐变高亮（白字），内部功能模块用白色圆角小胶囊（radius:8）整齐排列，右侧可配一条纵向深色侧边支柱（如安全/治理体系）。
6. **左深右白数据仪表盘**（适合成果/量化对比）：左侧 35% 宽主色渐变英雄卡展示核心大数字 KPI，右侧 65% 上半放原生 chart 图表，下半放 2-3 个无边框纯白大圆角指标卡。

【画布与视觉规范（1280 × 720 px）】
- 安全区：左右边距 56px（内容宽 1168px），顶部标题区 y=36~116，正文主视觉区 y=132~656（底部 y>=676 留给系统动态页码，勿放置正文）。
- 主题色令牌（优先使用以保持整份风格统一）：
  primary=#${theme.colors.primary}（主色）, secondary=#${theme.colors.secondary}（辅色）, accent=#${theme.colors.accent}（强调色）,
  background=#${theme.colors.background}（底色）, surface=#${theme.colors.surface}（卡片浅底）, text=#${theme.colors.text}（深色正文）, textMuted=#${theme.colors.textMuted}（次要说明）, line=#${theme.colors.line}（分隔线）。
- 卡片质感标准：统一使用 roundRect（radius: 14–18），浅色卡片优先**无边框或极细浅描边（stroke:null 或 width:0.65）+ 柔和投影（shadow:{color:"0F172A",opacity:0.06,blur:18,offsetX:0,offsetY:6}）**；序号徽章用 ellipse 或圆角胶囊（宽>=40, 高>=36, fontSize:12-13, align:"center", valign:"middle"），绝不挤成两行。
- 严格防重叠与可读性：
  1. 卡片之间间距 ≥ 18px，文本在卡片内四周留内边距 ≥ 16px；
  2. 标题 24–28pt 加粗（封面 38–44pt），副标题 12–13.5pt，卡片标题 14–16pt 加粗，正文 11–13pt、lineHeight 1.38，每张卡片控制在 2-3 句精炼要点，留足呼吸感；
  3. 严禁输出 Markdown 符号（如 **、##）。

【元素类型格式】
1. 形状：{"type":"shape","shape":"roundRect|ellipse|line|connector|parallelogram|triangle","x":56,"y":140,"w":360,"h":220,"fill":"FFFFFF","radius":16,"stroke":null,"shadow":{"color":"0F172A","opacity":0.06,"blur":18,"offsetX":0,"offsetY":6},"text":"可选内嵌短字","style":{"fontSize":13,"color":"FFFFFF","bold":true,"align":"center","valign":"middle"}}（支持 gradient:{"type":"linear","angle":135,"stops":[{"pos":0,"color":"theme:primary"},{"pos":1,"color":"theme:accent"}]}、fillOpacity:0.12）
2. 文本：{"type":"text","role":"title|subtitle|body|caption","x":56,"y":40,"w":900,"h":44,"text":"纯文本","bullets":false,"style":{"fontSize":26,"color":"theme:text","bold":true,"align":"left","valign":"top","lineHeight":1.35}}
3. 原生图表（适合有真实量化数据时使用）：{"type":"chart","chartKind":"column|line|pie","title":"图表标题","x":640,"y":160,"w":580,"h":440,"categories":["Q1","Q2","Q3"],"series":[{"name":"指标","values":[42,68,91],"color":"theme:primary"}]}
4. 原生表格（适合对比/排期/清单）：{"type":"table","x":56,"y":150,"w":1168,"h":420,"rows":[["维度","现状","目标"],["效率","手工","AI自动化"]]}
5. 复用已有模板/用户图片素材（**强烈鼓励在合适页面直接复用下方素材清单里的真实 3D/场景图片 url，让成稿与模板视觉浑然一体**）：{"type":"image","x":60,"y":150,"w":480,"h":360,"src":"/assets/...","fit":"contain|cover","clipShape":"roundRect"}
${ctx.allowImageSlot ? `6. AI 配图位（仅当模板素材清单中没有合适配图、需要全新主题插图时使用）：{"type":"imageSlot","x":700,"y":140,"w":520,"h":490,"cropShape":"roundRect","prompt":"detailed English visual prompt describing an enterprise illustration matching the reference visual style (${ctx.visualDna.templateName}) and this slide topic, NO text"}` : ''}

只输出严格 JSON：{"background":{"color":"theme:background"},"elements":[...],"notes":"本页演讲者口播讲稿（60-120字）"}`;

  const userPrompt = [
    `整份演示标题：${ctx.deckTitle}`,
    ctx.deckOutlineIndex ? `整份大纲脉络（仅供保持前后页连贯与版式差异化）：\n${ctx.deckOutlineIndex}` : '',
    `当前需要设计的页面：第 ${ctx.slideIndex + 1} 页 / 共 ${ctx.totalSlides} 页（建议类型：${content.layout}）`,
    `本页大纲内容：\n${JSON.stringify(content, null, 1)}`,
    ctx.reusableAssetsPrompt ? `可直接复用的模板素材与用户图片清单（可直接用 type="image" 与对应 url 插入小图标、装饰元素或内容图）：\n${ctx.reusableAssetsPrompt}` : '',
    ctx.refsText ? `参考资料相关摘录（数据必须真实引用，不可编造）：\n${ctx.refsText.slice(0, 2600)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await chatJson<DesignedSlideResponse>(
    llm,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt, ...(ctx.visualParts.length ? { images: ctx.visualParts } : {}) },
    ],
    (v) => (!v || !Array.isArray(v.elements) || v.elements.length === 0 ? 'elements 必须是非空元素数组' : null),
    { temperature: 0.45, maxTokens: 6000, signal: ctx.signal },
  );

  const normalized = normalizeDesignedSlide(res, {
    layout: content.layout,
    slideIndex: ctx.slideIndex,
    totalSlides: ctx.totalSlides,
    deckTitle: ctx.deckTitle,
    notes: content.notes,
    allowedAssetUrls: ctx.allowedAssetUrls,
  });

  if (ctx.templateBg?.image) {
    normalized.slide.background = { image: ctx.templateBg.image };
  }

  return normalized;
}

export async function designDeckWithAi(
  template: Template,
  outline: Outline,
  opts: {
    projectId: string;
    llm: LlmClient | null;
    refs: { name: string; text: string }[];
    images: string[];
    imageItems?: { url: string; filename: string }[];
    styleImages?: { url: string; filename: string }[];
    styleDescription?: string;
    visualBlueprint?: string;
    isCustomTemplate?: boolean;
    maxAutoImages?: number;
    signal?: AbortSignal;
    onProgress?: (msg: string) => void;
  },
): Promise<{ deck: Deck; generatedImages: number; fallbackSlides: number[] }> {
  const theme = template.theme;
  const contentItems = opts.imageItems?.length
    ? opts.imageItems
    : opts.images.map((url, idx) => ({ url, filename: `用户图片_${idx + 1}` }));
  const customStyleImgs = opts.styleImages?.length ? opts.styleImages : opts.isCustomTemplate ? contentItems : [];

  const visualDna = opts.isCustomTemplate
    ? buildCustomVisualDNA({
        theme,
        styleDescription: opts.styleDescription,
        styleImages: customStyleImgs,
        contentImages: contentItems,
        visualBlueprint: opts.visualBlueprint,
      })
    : extractTemplateVisualDNA(template, { maxVisualRefs: 12, maxTotalBytes: 7_500_000 });

  const extraUserParts =
    !opts.isCustomTemplate && (opts.styleImages?.length || contentItems.length)
      ? loadVisualImagesFromItems(
          [
            ...(opts.styleImages ?? []).map((s) => ({ url: s.url, label: `用户风格参考: ${s.filename}`, priority: 90 })),
            ...contentItems.map((c) => ({ url: c.url, label: `用户上传图片: ${c.filename} (url=${c.url})`, priority: 70 })),
          ],
          { maxCount: 2, maxTotalBytes: 1_200_000 },
        )
      : [];
  const visualParts: ImagePart[] = [...visualDna.slideReferenceImages, ...extraUserParts].slice(0, 6);

  const allowedAssetUrls = new Set<string>([
    ...visualDna.assetManifest.map((m) => m.url),
    ...contentItems.map((c) => c.url),
    ...(opts.styleImages ?? []).map((s) => s.url),
    ...(visualDna.coverBg?.image ? [visualDna.coverBg.image] : []),
    ...(visualDna.sectionBg?.image ? [visualDna.sectionBg.image] : []),
    ...(visualDna.contentBg?.image ? [visualDna.contentBg.image] : []),
  ]);

  const userImgLines = contentItems.map((c) => `- url="${c.url}" | ${c.filename} | 用户上传图片素材`).join('\n');
  const reusableAssetsPrompt = [visualDna.assetManifestText, userImgLines].filter(Boolean).join('\n');
  const deckOutlineIndex = outline.slides
    .map((s, idx) => `${String(idx + 1).padStart(2, '0')} [${s.layout}] ${s.title || '-'}`)
    .join(' | ');

  const total = outline.slides.length;
  const refsText = opts.refs.map((r) => `【${r.name}】${r.text.slice(0, 1200)}`).join('\n');
  const hasImageModel = !!resolveImageModel();
  const maxAutoImages = opts.maxAutoImages ?? 4;

  // 若无可用 LLM，直接用确定性版式引擎兜底
  if (!opts.llm) {
    const slides = outline.slides.map((s, i) =>
      layoutSlide(template, s, { deckTitle: outline.title, sectionIndex: i + 1 }),
    );
    return {
      deck: { id: opts.projectId, title: outline.title, theme, templateId: template.id, slides },
      generatedImages: 0,
      fallbackSlides: slides.map((_, i) => i + 1),
    };
  }

  // 为每一页预匹配最贴近的原生模板页原型（封面/章节/结束页若原型含槽位则直接 1:1 保留母版设计填槽，内容页把原型构图+素材蓝图注入 AI）
  const hasNativeSlides = !opts.isCustomTemplate && !!template.nativeSlides?.length;
  const matchedProtoIndices: (number | null)[] = new Array(total).fill(null);
  if (hasNativeSlides) {
    const usedProtoCounts = new Map<number, number>();
    for (let i = 0; i < total; i++) {
      const idxProto = matchTemplateSlide(template, outline.slides[i], usedProtoCounts);
      matchedProtoIndices[i] = idxProto;
      usedProtoCounts.set(idxProto, (usedProtoCounts.get(idxProto) ?? 0) + 1);
    }
  }

  // 并发 3 页由 AI 自由视觉设计
  const concurrency = 3;
  const designed: ({ slide: Slide; imageSlots: { elementId: string; slot: RawImageSlot }[] } | null)[] = new Array(total).fill(null);
  const fallbackSlides: number[] = [];
  let cursor = 0;
  let finished = 0;
  let imageBudgetLeft = hasImageModel ? maxAutoImages : 0;

  const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
    while (cursor < total) {
      if (opts.signal?.aborted) return;
      const idx = cursor++;
      const sc = outline.slides[idx];
      const matchedIdx = matchedProtoIndices[idx];
      const matchedProto = matchedIdx !== null ? template.nativeSlides?.[matchedIdx] : undefined;

      // 品牌门面页（封面/章节过渡/结束页）：若原生母版页具备可填槽位且角色一致，直接沿用原版精细构图与全部装饰素材填槽
      const useNativeBrandShowcase =
        !!matchedProto &&
        matchedProto.slots.length > 0 &&
        (sc.layout === 'cover' || sc.layout === 'section' || sc.layout === 'closing') &&
        (matchedProto.archetype === sc.layout || (sc.layout === 'cover' && matchedProto.index === 0));

      if (useNativeBrandShowcase && matchedIdx !== null) {
        opts.onProgress?.(
          `正在保留「${visualDna.templateName}」原版${sc.layout === 'cover' ? '封面' : sc.layout === 'section' ? '章节页' : '结束页'}视觉精排第 ${idx + 1} / ${total} 页「${sc.title || sc.layout}」…`,
        );
        try {
          const filledSlide = await fillSingleNativeSlide(template, matchedIdx, sc, {
            llm: opts.llm,
            refsText,
            deckTitle: outline.title,
          });
          designed[idx] = { slide: filledSlide, imageSlots: [] };
          finished++;
          opts.onProgress?.(`已完成 ${finished} / ${total} 页视觉构图`);
          continue;
        } catch {
          // 若原版填槽失败，平滑降级走 AI 自由设计
        }
      }

      const allowImageSlot = imageBudgetLeft > 0 && shouldEncourageImage(sc, idx, total);
      if (allowImageSlot) imageBudgetLeft--;
      const matchedProtoBlueprint = matchedProto ? describeNativeSlideBlueprint(matchedProto) : undefined;
      opts.onProgress?.(
        `正在参考「${visualDna.templateName}」${visualParts.length ? `（含 ${visualParts.length} 张参考视觉图）` : ''}设计第 ${idx + 1} / ${total} 页「${sc.title || sc.layout}」…`,
      );
      try {
        designed[idx] = await designSingleSlide(opts.llm!, theme, sc, {
          deckTitle: outline.title,
          slideIndex: idx,
          totalSlides: total,
          refsText,
          deckOutlineIndex,
          reusableAssetsPrompt,
          visualBlueprint: opts.visualBlueprint,
          allowImageSlot,
          visualDna,
          visualParts,
          allowedAssetUrls,
          templateBg: pickSlideTemplateBg(sc.layout, visualDna),
          matchedProtoBlueprint,
          signal: opts.signal,
        });
      } catch {
        fallbackSlides.push(idx + 1);
        designed[idx] = {
          slide: layoutSlide(template, sc, { deckTitle: outline.title, sectionIndex: idx + 1 }),
          imageSlots: [],
        };
      }
      finished++;
      opts.onProgress?.(`已完成 ${finished} / ${total} 页视觉构图`);
    }
  });
  await Promise.all(workers);

  const slides = designed.map((d, i) => d?.slide ?? layoutSlide(template, outline.slides[i], { deckTitle: outline.title, sectionIndex: i + 1 }));

  // 收集全部配图槽位：优先使用尚未在画布直接放置的用户图片，其次并发调用零配置 AI 生图模型填充
  const alreadyPlaced = new Set<string>();
  for (const s of slides) {
    for (const el of s.elements) if (el.type === 'image') alreadyPlaced.add(el.src);
  }
  const uploadedPool = opts.images.filter((u) => !alreadyPlaced.has(u));
  const genRefImages = [...visualDna.referenceImages, ...extraUserParts];
  const pendingAiImages: { slide: Slide; elementId: string; slot: RawImageSlot }[] = [];
  for (let i = 0; i < total; i++) {
    const d = designed[i];
    if (!d) continue;
    for (const item of d.imageSlots) {
      if (uploadedPool.length > 0 && outline.slides[i].layout !== 'cover') {
        const src = uploadedPool.shift()!;
        const idxEl = d.slide.elements.findIndex((e) => e.id === item.elementId);
        if (idxEl >= 0) {
          const imgEl: ImageElement = {
            id: item.elementId,
            type: 'image',
            role: 'image',
            name: item.slot.name || '参考图片',
            x: item.slot.x,
            y: item.slot.y,
            w: item.slot.w,
            h: item.slot.h,
            src,
            fit: 'cover',
            clipShape: item.slot.cropShape ?? 'roundRect',
          };
          d.slide.elements[idxEl] = imgEl;
        }
      } else if (hasImageModel && pendingAiImages.length < maxAutoImages) {
        pendingAiImages.push({ slide: d.slide, elementId: item.elementId, slot: item.slot });
      }
    }
  }

  let generatedImages = 0;
  if (pendingAiImages.length > 0 && !opts.signal?.aborted) {
    opts.onProgress?.(
      `正在参考「${visualDna.templateName}」视觉风格绘制 ${pendingAiImages.length} 张定制配图${genRefImages.length ? `（已挂载 ${genRefImages.length} 张视觉参考图）` : ''}…`,
    );
    await Promise.all(
      pendingAiImages.map(async (job) => {
        try {
          const asset = await generateProjectImage({
            projectId: opts.projectId,
            prompt: job.slot.prompt,
            width: job.slot.w,
            height: job.slot.h,
            theme,
            styleGuide: visualDna.illustrationStyleGuide,
            referenceImages: genRefImages,
            signal: opts.signal,
          });
          if (!asset) return;
          const idxEl = job.slide.elements.findIndex((e) => e.id === job.elementId);
          if (idxEl >= 0) {
            const imgEl: ImageElement = {
              id: job.elementId,
              type: 'image',
              role: 'image',
              name: job.slot.name || asset.filename,
              x: job.slot.x,
              y: job.slot.y,
              w: job.slot.w,
              h: job.slot.h,
              src: asset.url,
              fit: 'cover',
              clipShape: job.slot.cropShape ?? 'roundRect',
              alt: job.slot.prompt.slice(0, 120),
              shadow: { color: '0F172A', opacity: 0.14, blur: 16, offsetX: 0, offsetY: 6 },
            };
            job.slide.elements[idxEl] = imgEl;
            generatedImages++;
          }
        } catch {
          // 单张生图失败保留优雅渐变视觉块，不阻断整份 PPT
        }
      }),
    );
  }

  return {
    deck: {
      id: opts.projectId,
      title: outline.title,
      theme,
      templateId: template.id,
      slides,
      meta: {
        templateName: template.name,
        designMode: 'ai-freeform',
        generatedImages,
        styleReferenceCount: visualDna.referenceImages.length,
        generatedAt: new Date().toISOString(),
      },
    },
    generatedImages,
    fallbackSlides,
  };
}
