/**
 * Gemini 同款「AI 直出 HTML+CSS+SVG 幻灯片画布」引擎：
 * - 零冗余中间流程、零后置强改样式：直接把用户原始需求 + 贴图/文档/可选模板参考图交给模型；
 * - 模型直接输出 1280×720 自包含 HTML + Flexbox + Font Awesome 图标 + 无文本内联 SVG；
 * - 支持全量/多轮对话生成（流式思考 + 实时输出）与任意 DOM 元素点选后的局部精准 Patch。
 */
import { allowsFewerPages, detectCanvasIntent, parseCanvasPage, type CanvasGenIntent, type Outline, type SlideContent } from '@pptw/core';
import type { HtmlCanvasMessage, HtmlCanvasVersion, HtmlDeckState, ProjectRow } from '../db';
import { Assets } from '../db';
import { chatJson, getLlm, type ImagePart, type LlmClient, type LlmUsage } from '../llm';
import { getTemplate } from '../registry';
import { extractExplicitPageCount } from './prompts';
import { mergeUsages } from '../llmPricing';
import { hydrateAiImageSlots, imageFailureNotice, listAiImageUrls } from './aiImageSlots';
import {
  briefForCanvas,
  buildSlideSystemPrompt,
  followupImageBudget,
  IMAGE_SLOT_PROTOCOL,
  imageQuotaForPages,
  NO_IMAGE_MODEL_NOTICE,
  maxAutoImagesPerDeck,
  planOutlineImagePages,
  wantsNoImages,
} from './canvasDesign';
import { parseRecolorTarget, recolorHtml } from './canvasRecolor';
import { generateProjectImage, resolveImageModel } from './imageGen';
import { extractTemplateVisualDNA, loadVisualImagesFromItems, type StyleReferenceImage } from './templateStyle';

export interface ParsedHtmlSlides {
  title: string;
  slidesHtml: string;
  headCss: string;
  slideCount: number;
}

const PATCH_SYSTEM_PROMPT = `你是精准的 HTML 演示幻灯片局部修改专家。
用户已在 1280×720 的 HTML 幻灯片中点选了一个具体元素（可能是文字、标题、卡片容器、内联 SVG 矢量图、表格或图标），并给出了修改指令。

请严格遵守以下规则：
1. 根据用户指令、当前页上下文与选中元素的 HTML，只输出**替换后的该目标元素完整 HTML 代码**（保持其外层布局定位与整页视觉风格协调，文字元素保留 contenteditable="true"，SVG 保持无文本纯矢量）。
2. 如果用户的指令明显需要联动修改整页（例如“把整页改成深色主题”或“重新调整全页三栏比例”），可以输出完整的更新后 <div class="slide-container"...>...</div> 替换整页。
3. 若用户要求为选中元素增加 Web 演示交互（如点击弹窗看详情、Tab 切换、节点聚焦），可直接使用声明式属性 data-pptw-modal-title="..." data-pptw-modal="..."、data-pptw-tab-group / data-pptw-tab / data-pptw-panel 或 data-pptw-focus-group / data-pptw-focus（无需写 <script>）。
4. 不要输出任何解释文字或 <script> 脚本，只输出纯 HTML 片段（可包裹在 \`\`\`html ... \`\`\` 中）。`;

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const closed = trimmed.match(/```(?:html|xml)?\s*([\s\S]*?)```/i);
  if (closed && closed[1]?.trim()) return closed[1].trim();
  // 兼容偶发未闭合的代码块围栏，避免 ```html 泄漏到页面 DOM
  return trimmed.replace(/^```(?:html|xml)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
}

/** 画布生成过程的流式片段；status 为给用户看的阶段提示（如配图进度） */
export type CanvasChunk = { kind: 'thought' | 'text' | 'status'; text: string };

export { detectCanvasIntent, type CanvasGenIntent };

export function detectAppendIntent(prompt: string, hasCurrentHtml: boolean): boolean {
  return detectCanvasIntent(prompt, hasCurrentHtml ? 1 : 0).mode === 'append';
}

/**
 * 将已有 HTML 干净拆分为独立的 .slide-container 片段，并自动剔除历史残留的 ```html 围栏与补齐未闭合 div，
 * 防止某一页曾被截断时把后续追加页“吞进”同一个容器里造成重叠。
 */
export function splitBalancedSlides(rawHtml: string): string[] {
  const cleaned = stripScripts(rawHtml)
    .replace(/```(?:html|xml)?/gi, '')
    .trim();
  if (!cleaned) return [];

  const starts: number[] = [];
  const startRe = /<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(cleaned)) !== null) {
    starts.push(m.index);
  }
  if (!starts.length) return [cleaned];

  const parts: string[] = [];
  for (let i = 0; i < starts.length; i++) {
    let seg = cleaned.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : cleaned.length).trim();
    // 去掉末尾被截断的未闭合标签（如 `<polyline points="890,120 854,12`）
    const lastLt = seg.lastIndexOf('<');
    const lastGt = seg.lastIndexOf('>');
    if (lastLt > lastGt) {
      seg = seg.slice(0, lastLt).trim();
    }
    // 闭合未结束的 HTML 注释
    const cOpen = seg.lastIndexOf('<!--');
    const cClose = seg.lastIndexOf('-->');
    if (cOpen > cClose) {
      seg += ' -->';
    }
    // 闭合截断的 <svg>（避免 SVG foreign content 吞掉后续页）
    const svgOpens = (seg.match(/<svg\b/gi) ?? []).length;
    const svgCloses = (seg.match(/<\/svg>/gi) ?? []).length;
    if (svgOpens > svgCloses) {
      seg += '</svg>'.repeat(svgOpens - svgCloses);
    }
    // 平衡 div 标签深度，防止截断页面缺少 </div> 导致后续页嵌套
    const opens = (seg.match(/<div\b/gi) ?? []).length;
    const closes = (seg.match(/<\/div>/gi) ?? []).length;
    if (opens > closes) {
      seg += '</div>'.repeat(opens - closes);
    }
    parts.push(seg);
  }
  return parts;
}

function stripScripts(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').trim();
}

function extractTagText(html: string, tag: string): string | null {
  const m = html.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!m) return null;
  const text = m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return text || null;
}

/** 从模型输出中干净提取 .slide-container 幻灯片列表、附加样式与标题 */
export function parseHtmlSlides(raw: string, fallbackTitle = '未命名幻灯片'): ParsedHtmlSlides {
  const cleaned = stripScripts(stripCodeFence(raw));
  if (!cleaned) throw new Error('模型未返回有效的 HTML 幻灯片内容');

  // 提取所有 <style> 块（剔除可能污染宿主 body/html 的全局 reset）
  const styleBlocks: string[] = [];
  const withoutStyles = cleaned.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
    const c = css.trim();
    if (c) styleBlocks.push(c);
    return '';
  });

  // 如果返回了完整 HTML 文档，先抽 <title> 和 <body>
  const docTitle = extractTagText(cleaned, 'title');
  const bodyMatch = withoutStyles.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  let bodyContent = (bodyMatch ? bodyMatch[1] : withoutStyles).trim();

  // 如果模型顺带输出了 #slideshow-wrapper，剥壳取内部内容
  const wrapperMatch = bodyContent.match(/<div\b[^>]*id=["']slideshow-wrapper["'][^>]*>([\s\S]*)<\/div>\s*$/i);
  if (wrapperMatch) {
    bodyContent = wrapperMatch[1].trim();
  }

  // 检查是否包含 class="...slide-container..."
  const slideMatches = bodyContent.match(/class=["'][^"']*\bslide-container\b[^"']*["']/gi);
  let slideCount = slideMatches ? slideMatches.length : 0;

  if (slideCount === 0) {
    // 模型可能直接输出了一页 1280×720 内容而未加 slide-container 类：自动包一层标准容器
    bodyContent = `<div class="slide-container active" id="slide1" style="width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;background:#ffffff;">\n${bodyContent}\n</div>`;
    slideCount = 1;
  }

  const h1 = extractTagText(bodyContent, 'h1');
  const h2 = extractTagText(bodyContent, 'h2');
  const title = (h1 || docTitle || h2 || fallbackTitle).slice(0, 80);

  return {
    title,
    slidesHtml: bodyContent,
    headCss: styleBlocks.join('\n'),
    slideCount,
  };
}

/**
 * 从项目已上传附件 + 可选参考模板收集多模态上下文（原图 + 文档摘录 + 模板素材清单）。
 * 文档与母版/素材分开返回：调用方只应裁剪 docText，母版规范与素材 URL 必须完整保留。
 */
export function buildProjectCanvasContext(project: ProjectRow, extraImageUrls: string[] = []) {
  // 只取用户上传的资料；AI 历史生成图与导出中间图（isReference=false）不作为参考，避免反复污染后续页面
  const assets = Assets.list(project.id).filter((a) => a.isReference);
  const docSnippets: string[] = [];
  const imgCandidates: { url: string; label?: string; priority?: number }[] = [];

  for (const url of extraImageUrls) {
    imgCandidates.push({ url, label: `本次新附图片 (url=${url})`, priority: 120 });
  }

  for (const a of assets) {
    const url = `/assets/${project.id}/${a.stored}`;
    if (a.kind === 'image') {
      imgCandidates.push({
        url,
        label:
          a.role === 'style'
            ? `风格参考图（只参考配色、质感与版式，不要嵌入页面）: ${a.filename}`
            : `用户图片: ${a.filename} (url=${url})`,
        priority: a.role === 'style' ? 105 : 95,
      });
    } else if (a.text?.trim()) {
      docSnippets.push(`【参考文档：${a.filename}】\n${a.text.slice(0, 6000)}`);
    }
  }

  const tpl = getTemplate(project.templateId ?? project.brief?.templateId);
  let tplAssetHint = '';
  const tplImages: ImagePart[] = [];
  if (tpl) {
    if (tpl.kind === 'html-canvas' && tpl.htmlTemplate?.html) {
      const tplSlides = splitBalancedSlides(tpl.htmlTemplate.html);
      const coverAnchor = extractVisualStyleAnchor(tplSlides[0], tpl.htmlTemplate.headCss);
      const coverChrome = tplSlides[0]
        ? tplSlides[0].replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '<!-- svg -->').slice(0, 2800)
        : '';
      const innerChrome = tplSlides[1] ? extractInnerSlideChrome(tplSlides[1]) : '';
      const tplMedia = (tpl.mediaAssets ?? []).map((a, i) => ({
        url: a.url,
        label: `母版素材 #${i + 1}: ${a.name} (url=${a.url})`,
        priority: 90 - i,
      }));
      if (tplMedia.length > 0) {
        tplImages.push(...loadVisualImagesFromItems(tplMedia, { maxCount: 4, maxTotalBytes: 3_000_000 }));
      }
      const mediaListText = tplMedia.length
        ? `\n可直接复用的母版图片素材 URL（仅复用纯背景/装饰图，严禁直接照搬原主题文字）：\n${tplMedia.map((m) => `- ${m.url}`).join('\n')}`
        : '';
      tplAssetHint = [
        `\n【所选直出母版「${tpl.name}」视觉与版式规范（必须高度继承其配色体系、字体层级、封面构图、内页页眉/页脚风格与留白节奏，但全部文案与内容严格替换为当前新主题）】`,
        coverAnchor,
        coverChrome ? `<!-- 封面版式结构参考 -->\n${coverChrome}` : '',
        innerChrome ? `<!-- 内页页眉与页脚结构参考 -->\n${innerChrome}` : '',
        mediaListText,
      ]
        .filter(Boolean)
        .join('\n\n');
    } else {
      const dna = extractTemplateVisualDNA(tpl, { maxVisualRefs: 4, maxTotalBytes: 3_000_000 });
      tplImages.push(...dna.slideReferenceImages.slice(0, 4));
      if (dna.assetManifestText) {
        tplAssetHint = `\n【所选母版「${tpl.name}」参考信息】\n主题色：${JSON.stringify(tpl.theme.colors)}\n可用母版图片素材：\n${dna.assetManifestText}`;
      } else {
        tplAssetHint = `\n【所选母版「${tpl.name}」参考信息】\n主题色：${JSON.stringify(tpl.theme.colors)}`;
      }
    }
  }

  const userImageParts = loadVisualImagesFromItems(imgCandidates, {
    maxCount: 6,
    maxTotalBytes: 6_000_000,
    maxSingleBytes: 3_200_000,
  });

  const images: ImagePart[] = [...userImageParts, ...tplImages].slice(0, 8);
  const uploadedImgManifest = assets
    .filter((a) => a.kind === 'image' && a.role !== 'style')
    .map((a) => `- url="/assets/${project.id}/${a.stored}" (${a.filename})`)
    .join('\n');

  const designText = [
    uploadedImgManifest
      ? `【用户已上传图片 URL（内容相关时可用 <img> 嵌入；带标题文字的整页截图或封面图只作参考，不要当背景）】\n${uploadedImgManifest}`
      : '',
    tplAssetHint.trim(),
  ]
    .filter(Boolean)
    .join('\n\n');

  return { images, docText: docSnippets.join('\n\n'), designText };
}

/** 配图风格参考：优先沿用本套已生成的首张配图，其次用户标记的风格图，让整套材质与光线一致 */
function loadImageStyleRefs(project: ProjectRow, slides: string[]): StyleReferenceImage[] {
  const existing = listAiImageUrls(slides.join('\n')).slice(0, 1);
  const urls = existing.length
    ? existing
    : Assets.list(project.id)
        .filter((a) => a.kind === 'image' && a.role === 'style')
        .map((a) => `/assets/${project.id}/${a.stored}`)
        .slice(0, 2);
  return loadVisualImagesFromItems(urls.map((url) => ({ url })), { maxCount: 2, maxTotalBytes: 4_000_000 });
}

function countSlides(html: string): number {
  const m = html.match(/class=["'][^"']*\bslide-container\b[^"']*["']/gi);
  return m ? m.length : 0;
}

/** 格式化最近几轮对话历史，让多轮追问具备稳定上下文记忆 */
function formatHistoryMemo(messages?: HtmlCanvasMessage[]): string {
  if (!messages?.length) return '';
  const recent = messages.slice(-10);
  const lines = recent.map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content.slice(0, 240)}`);
  return `【历史对话上下文（请延续之前已确定的风格与要求）】\n${lines.join('\n')}`;
}

/** 用新生成的无字纯背景图直接替换指定页的背景层（保留所有卡片与文字 100% 原样不动） */
function applyCleanBackgroundToSlide(slideHtml: string, newImgUrl: string): string {
  // 1) 移除已有 pointer-events:none 的绝对定位背景 <img>（包括多张叠加的旧背景图）
  const bgImgRe = /<img\b[^>]*style=["'][^"']*position\s*:\s*absolute[^"']*pointer-events\s*:\s*none[^"']*["'][^>]*>/gi;
  const cleaned = slideHtml.replace(bgImgRe, '');
  const bgTag = `\n  <img src="${newImgUrl}" alt="AI 纯净背景" style="position:absolute;inset:0;width:1280px;height:720px;object-fit:cover;opacity:0.42;pointer-events:none;z-index:1;">`;
  // 2) 插入到 .slide-container 开始标签之后
  return cleaned.replace(/(<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["'][^>]*>)/i, `$1${bgTag}`);
}

interface SlideTextSlot {
  index: number;
  tag: string;
  start: number;
  end: number;
  rawInner: string;
  plainText: string;
}

function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
}

/** 抽取单页 HTML 中的叶子文本槽位（h1-h4/p/span/li/td/th），供超轻量 JSON 文案补丁使用 */
function extractSlideTextSlots(slideHtml: string): SlideTextSlot[] {
  const slots: SlideTextSlot[] = [];
  const tagRe = /<(h[1-4]|p|span|li|td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(slideHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    const inner = m[3] || '';
    // 跳过包含嵌套块级元素或 SVG 的节点，仅保留纯文字/简单 br/strong 节点
    if (/<(div|svg|img|table|ul|ol|h[1-4]|p)\b/i.test(inner)) continue;
    const plain = inner
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!plain) continue;
    const openLen = m[0].indexOf('>') + 1;
    const start = m.index + openLen;
    const end = start + inner.length;
    if (attrs.includes('contenteditable') || tag.startsWith('h') || tag === 'p' || tag === 'li' || plain.length >= 2) {
      slots.push({ index: slots.length, tag, start, end, rawInner: inner, plainText: plain });
    }
  }
  return slots;
}

function applySlideTextEdits(slideHtml: string, slots: SlideTextSlot[], edits: { index: number; newText: string }[]): string {
  const valid = edits
    .filter((e) => Number.isInteger(e.index) && e.index >= 0 && e.index < slots.length && typeof e.newText === 'string' && e.newText.trim())
    .sort((a, b) => b.index - a.index);
  let out = slideHtml;
  const seen = new Set<number>();
  for (const e of valid) {
    if (seen.has(e.index)) continue;
    seen.add(e.index);
    const slot = slots[e.index];
    out = out.slice(0, slot.start) + escapeHtmlText(e.newText.trim()) + out.slice(slot.end);
  }
  return out;
}

/** 单页纯文案修改：只发文本槽位（约 600 token），返回补丁后的 HTML；没有可改文本时返回 null */
async function patchSlideTexts(o: {
  llm: LlmClient;
  slide: string;
  pageNumber: number;
  prompt: string;
  /** 整套批量改时，个别页可能本来就不需要改 */
  allowEmpty?: boolean;
  signal?: AbortSignal;
}): Promise<{ html: string; usage?: LlmUsage } | null> {
  const slots = extractSlideTextSlots(o.slide);
  if (!slots.length) return null;
  let usage: LlmUsage | undefined;
  const res = await chatJson<{ edits: { index: number; newText: string }[] }>(
    o.llm,
    [
      {
        role: 'system',
        content: `你是精准的 PPT 文案编辑专家。根据用户指令，只修改需要变动的文本槽位，返回严格 JSON：{"edits":[{"index":0,"newText":"修改后的新文案"}]}。
规则：
1. 只输出需要改动的槽位，未要求改动的槽位不要出现在 edits 中${o.allowEmpty ? '；本页无需改动时返回 {"edits":[]}' : ''}；
2. 保持原字数规模相近，确保不会破坏原版式；
3. 不编造数字与事实，不做“消除、杜绝、100%”这类绝对承诺；
4. 纯文本输出，不要带 Markdown 符号（**、# 等）。`,
      },
      {
        role: 'user',
        content: `用户修改要求：${o.prompt}\n\n当前第 ${o.pageNumber} 页文本槽位列表：\n${slots.map((s) => `[${s.index}] <${s.tag}>: ${s.plainText}`).join('\n')}`,
      },
    ],
    (v) => (!v || !Array.isArray(v.edits) || (!o.allowEmpty && v.edits.length === 0) ? `edits 必须是${o.allowEmpty ? '' : '非空'}数组` : null),
    {
      temperature: 0.4,
      maxTokens: 1500,
      reasoningEffort: 'low',
      signal: o.signal,
      onUsage: (u) => {
        usage = mergeUsages([usage, u]);
      },
    },
  );
  return { html: applySlideTextEdits(o.slide, slots, res.edits), ...(usage ? { usage } : {}) };
}

/** 只取与某页有关的 CSS：通用规则 + 该页 #slideN 规则，避免把其他页的样式一起发给模型 */
export function cssForSlide(css: string | undefined, slideHtml: string): string {
  if (!css?.trim()) return '';
  const own = slideHtml.match(/<div\b[^>]*\bslide-container\b[^>]*>/i)?.[0].match(/\bid=["'](slide\d+)["']/i)?.[1];
  const rules: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth <= 0) {
      rules.push(css.slice(from, i + 1).trim());
      from = i + 1;
      depth = 0;
    }
  }
  return rules
    .filter((r) => {
      const ids = r.match(/#slide\d+\b/gi);
      return !ids || (own ? ids.some((x) => x.slice(1).toLowerCase() === own.toLowerCase()) : false);
    })
    .join('\n')
    .slice(0, 8000);
}

function replacePagePrompt(pageNumber: number, total: number, slideHtml: string, headCss?: string): string {
  const css = cssForSlide(headCss, slideHtml);
  return `【定向重绘第 ${pageNumber} 页模式（重要）】：当前演示文稿共 ${total} 页，系统会自动保留其余页面不变，只替换第 ${pageNumber} 页。
请你**只输出重绘后的第 ${pageNumber} 页完整 <div class="slide-container" id="slide${pageNumber}" ...>...</div>**，切勿输出其他页！
要求：
1. 只改用户要求的部分，未提到的文字、数据和图片保持不变；延续整份演示文稿的视觉风格与配色。若用户要求更换背景，请使用干净纯粹的 CSS 渐变 / 几何光影 / 纯矢量 SVG 装饰，严禁复用包含封面文字的图片作为内页背景；
2. 内联 SVG 的 <defs> / linearGradient / radialGradient ID 请统一加上 s${pageNumber}_ 前缀，避免与其他页 ID 冲突。
${css ? `\n本页相关样式：\n<style>\n${css}\n</style>` : ''}
当前第 ${pageNumber} 页原 HTML（请基于此页按用户指令修改）：\n${slideHtml}`;
}

const TRUNCATED_MSG = '模型输出达到长度上限，返回内容不完整';
/** 整套修改时同时进行的页数 */
const DECK_CONCURRENCY = 3;

/**
 * 整套修改：逐页独立请求，每次只带一页 HTML，输入输出都不随总页数膨胀。
 * 前两页依次完成（定下整体样式与内页页眉），其余页并发；单页失败保留原页，不影响其他页。
 */
async function rewriteDeckPages(o: {
  llm: LlmClient;
  project: ProjectRow;
  prompt: string;
  slides: string[];
  headCss?: string;
  textOnly?: boolean;
  /** 指令中点名作为样板的页码 */
  samplePage?: number | null;
  contextText: string;
  images: ImagePart[];
  imageBudget: number;
  signal?: AbortSignal;
  onChunk?: (chunk: CanvasChunk) => void;
}): Promise<{ slides: string[]; css: string[]; failed: number[]; usage?: LlmUsage }> {
  const total = o.slides.length;
  const next = [...o.slides];
  const css: string[] = [];
  const usages: (LlmUsage | undefined)[] = [];
  const failed: number[] = [];
  let done = 0;
  // 配图名额优先给还没有 AI 配图的页面，并尽量均匀分布
  const bare = o.slides.map((s, i) => ({ i, has: listAiImageUrls(s).length > 0 })).filter((x) => !x.has).map((x) => x.i);
  const quota = Math.min(o.imageBudget, bare.length);
  const imagePages = new Set(Array.from({ length: quota }, (_, k) => bare[Math.floor((k * bare.length) / quota)]));
  const styleRefs = quota > 0 ? loadImageStyleRefs(o.project, o.slides) : [];

  const work = async (i: number) => {
    // 被点名当样板的页保持原样
    if (o.samplePage === i + 1) return;
    if (o.textOnly) {
      const r = await patchSlideTexts({ llm: o.llm, slide: o.slides[i], pageNumber: i + 1, prompt: o.prompt, allowEmpty: true, signal: o.signal });
      usages.push(r?.usage);
      if (r) next[i] = r.html;
      return;
    }
    const sampleIdx = o.samplePage && o.samplePage <= total ? o.samplePage - 1 : 0;
    const sample = i === sampleIdx ? '' : extractVisualStyleAnchor(next[sampleIdx], cssForSlide(o.headCss, next[sampleIdx]));
    const chromeIdx = o.samplePage && sampleIdx > 0 ? sampleIdx : 1;
    const chrome = i > 0 && i !== chromeIdx && (i > 1 || chromeIdx !== 1) ? extractInnerSlideChrome(next[chromeIdx]) : '';
    const budget = imagePages.has(i) ? 1 : 0;
    let truncated = false;
    const raw = await o.llm.chat(
      [
        { role: 'system', content: buildSlideSystemPrompt(budget, 'revise') },
        {
          role: 'user',
          content: [
            `用户对整套演示文稿的修改要求（每一页都要一致地执行）：${o.prompt}`,
            o.contextText,
            sample ? `【样式基准（第 ${sampleIdx + 1} 页，配色、字体、卡片质感须与其一致）】\n${sample}` : '',
            chrome ? `【统一页眉页脚（与第 ${chromeIdx + 1} 页一致，只换本页标题与页码）】\n${chrome}` : '',
            replacePagePrompt(i + 1, total, o.slides[i], o.headCss),
          ]
            .filter(Boolean)
            .join('\n\n'),
          ...(i === 0 && o.images.length ? { images: o.images } : {}),
        },
      ],
      {
        temperature: 0.4,
        maxTokens: 16000,
        signal: o.signal,
        // 并发时多页思考过程会交错，只展示第 1 页的；正文仅用于计数
        onChunk: (text, kind) => (kind === 'text' || i === 0) && o.onChunk?.({ kind, text }),
        onUsage: (u) => usages.push(u),
        onTruncated: () => {
          truncated = true;
        },
      },
    );
    if (truncated) throw new Error(TRUNCATED_MSG);
    const parsed = parseHtmlSlides(raw);
    const hydrated = await hydrateAiImageSlots({
      projectId: o.project.id,
      slides: splitBalancedSlides(parsed.slidesHtml).slice(0, 1),
      maxImages: budget,
      headCss: [o.headCss, parsed.headCss].filter(Boolean).join('\n'),
      referenceImages: styleRefs,
      signal: o.signal,
    });
    usages.push(...hydrated.usages);
    next[i] = hydrated.slides[0];
    if (parsed.headCss.trim()) css.push(parsed.headCss.trim());
  };

  let lastError: unknown;
  const run = async (i: number) => {
    o.signal?.throwIfAborted();
    try {
      await work(i);
    } catch (e) {
      if (o.signal?.aborted) throw e;
      lastError = e;
      failed.push(i + 1);
    }
    done++;
    o.onChunk?.({ kind: 'status', text: `正在逐页修改整套：已处理 ${done} / ${total} 页${failed.length ? `，${failed.length} 页失败` : ''}` });
  };
  o.onChunk?.({ kind: 'status', text: `正在逐页修改整套，共 ${total} 页…` });
  await run(0);
  // 第一页就失败多半是密钥、额度或网络问题，不再继续消耗
  if (failed.length) throw lastError;
  if (total > 1) await run(1);
  let cursor = 2;
  await Promise.all(
    Array.from({ length: DECK_CONCURRENCY }, async () => {
      while (cursor < total) await run(cursor++);
    }),
  );
  return { slides: next, css, failed: failed.sort((a, b) => a - b), usage: mergeUsages(usages) };
}

/** 全量直出 / 增量追加新页 / 定向重绘第 N 页 / 逐页修改整套 / 本地换色 / 轻量换背景（支持流式思考与正文推送） */
export async function generateHtmlCanvasSlides(opts: {
  project: ProjectRow;
  prompt: string;
  currentHtml?: string;
  currentHeadCss?: string;
  prevMessages?: HtmlCanvasMessage[];
  prevSlideCount?: number;
  currentSlideIndex?: number;
  /** 明确指定只重绘某一页（如按评审意见修复），跳过关键词意图识别，且不新增配图 */
  fixPage?: number;
  extraImageUrls?: string[];
  signal?: AbortSignal;
  onChunk?: (chunk: CanvasChunk) => void;
}): Promise<{ parsed: ParsedHtmlSlides; model: string; action: 'generate' | 'append'; focusSlideIndex: number; replacedPage?: number; notice?: string; usage?: LlmUsage }> {
  const existingSlides = opts.currentHtml?.trim() ? splitBalancedSlides(opts.currentHtml) : [];
  const prevCount = existingSlides.length;
  const fixing = Boolean(opts.fixPage && opts.fixPage <= prevCount);
  const intent: CanvasGenIntent = fixing
    ? { mode: 'replace', pageNumber: opts.fixPage! }
    : detectCanvasIntent(opts.prompt, prevCount, opts.currentSlideIndex ?? 0);

  const deckTitle = opts.project.htmlDeck?.title || opts.project.title || 'AI 直出幻灯片';
  const focusCurrent = Math.max(0, Math.min(prevCount - 1, opts.currentSlideIndex ?? 0));
  const implicitNotice =
    'implicit' in intent && intent.implicit && prevCount > 1
      ? `你没有指定页码，所以只改了当前的第 ${intent.pageNumber} 页；要改全部，请说“所有页…”或选择「修改整套」。`
      : undefined;

  // 纯换色：本地替换主色系，即时完成且零费用
  const recolorTarget = !fixing && (intent.mode === 'deck' || intent.mode === 'replace') && !opts.extraImageUrls?.length ? parseRecolorTarget(opts.prompt) : null;
  if (recolorTarget) {
    const pageIdx = intent.mode === 'replace' ? intent.pageNumber - 1 : -1;
    const source = pageIdx >= 0 ? [existingSlides[pageIdx]] : existingSlides;
    // 单页换色不能动共用 CSS；单页若依赖样式表则交给模型
    const pageCss = pageIdx >= 0 ? cssForSlide(opts.currentHeadCss, source[0]) : '';
    const recolored = pageCss ? null : recolorHtml(source, pageIdx >= 0 ? '' : opts.currentHeadCss ?? '', recolorTarget);
    if (recolored) {
      const slides = pageIdx >= 0 ? existingSlides.map((x, i) => (i === pageIdx ? recolored.slides[0] : x)) : recolored.slides;
      const hasImage = recolored.slides.some((x) => /<img\b/i.test(x));
      return {
        parsed: { title: deckTitle, slidesHtml: slides.join('\n\n'), headCss: pageIdx >= 0 ? opts.currentHeadCss ?? '' : recolored.css, slideCount: slides.length },
        model: opts.project.htmlDeck?.model || getLlm('generate')?.label || '',
        action: 'generate',
        focusSlideIndex: pageIdx >= 0 ? pageIdx : focusCurrent,
        ...(pageIdx >= 0 ? { replacedPage: pageIdx + 1 } : {}),
        notice: ['已直接替换主色，未调用模型。', hasImage ? '页面中的图片颜色不会变化。' : '', implicitNotice].filter(Boolean).join(''),
      };
    }
  }

  // 轻量换背景快速通道：用户仅要求换某页背景图且未上传新图时，直接走纯无字生图模型（~$0.04），不重跑整套 HTML、不带文字原图污染
  if (intent.mode === 'background' && !opts.extraImageUrls?.length && resolveImageModel()) {
    const targetIdx = intent.pageNumber;
    const targetSlide = existingSlides[targetIdx - 1] ?? existingSlides[0];
    if (targetSlide) {
      opts.onChunk?.({ kind: 'thought', text: `已识别为第 ${targetIdx} 页纯净背景图替换，正在调用生图模型生成无字 16:9 背景素材…` });
      // 从当前页抽取主色倾向（纯色词，不把带文字的旧图传给生图模型）
      const hexMatches = Array.from(new Set((targetSlide.match(/#[0-9a-fA-F]{6}/g) ?? []).slice(0, 6)));
      const paletteHint = hexMatches.length ? `Color palette accents: ${hexMatches.join(', ')}.` : 'Light clean white and soft ice-blue palette.';
      const bgPrompt = [
        `Pure abstract minimal 16:9 presentation slide background texture for an enterprise tech deck. User preference: ${opts.prompt}.`,
        paletteHint,
        'Soft luminous frosted-glass curves, subtle light gradient, generous clean open whitespace in the center for readable slide cards, ultra-clean studio lighting.',
        'STRICTLY NO text, NO Chinese characters, NO letters, NO numbers, NO UI cards, NO icons, NO logos, NO slide layout.',
      ].join(' ');
      const generated = await generateProjectImage({
        projectId: opts.project.id,
        prompt: bgPrompt,
        width: 1280,
        height: 720,
        kind: 'illustration',
        signal: opts.signal,
      });
      if (generated) {
        const nextSlides = [...existingSlides];
        nextSlides[targetIdx - 1] = applyCleanBackgroundToSlide(targetSlide, generated.url);
        return {
          parsed: {
            title: opts.project.htmlDeck?.title || opts.project.title || 'AI 直出幻灯片',
            slidesHtml: nextSlides.join('\n\n'),
            headCss: opts.currentHeadCss || '',
            slideCount: nextSlides.length,
          },
          model: generated.model,
          action: 'generate',
          focusSlideIndex: targetIdx - 1,
          replacedPage: targetIdx,
          ...(generated.usage ? { usage: generated.usage } : {}),
        };
      }
    }
  }

  const llm = getLlm('generate');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  }

  // 纯文案/标题微调极速省钱通道：只发本页文本列表，输出极简 JSON 补丁，费用降低 95%+
  if (intent.mode === 'text-patch' && !opts.extraImageUrls?.length) {
    const targetIdx = intent.pageNumber;
    opts.onChunk?.({ kind: 'thought', text: `已识别为第 ${targetIdx} 页纯文案微调，正在生成极简文本补丁…` });
    const patched = await patchSlideTexts({ llm, slide: existingSlides[targetIdx - 1], pageNumber: targetIdx, prompt: opts.prompt, signal: opts.signal });
    if (patched) {
      const nextSlides = [...existingSlides];
      nextSlides[targetIdx - 1] = patched.html;
      return {
        parsed: {
          title: (targetIdx === 1 && extractTagText(patched.html, 'h1')) || deckTitle,
          slidesHtml: nextSlides.join('\n\n'),
          headCss: opts.currentHeadCss || '',
          slideCount: nextSlides.length,
        },
        model: llm.label,
        action: 'generate',
        focusSlideIndex: targetIdx - 1,
        replacedPage: targetIdx,
        ...(implicitNotice ? { notice: implicitNotice } : {}),
        ...(patched.usage ? { usage: patched.usage } : {}),
      };
    }
  }

  // 非首次生成且未新上传图片、也未显式提及“参考图/原图/素材”时，不重复挂载历史图片，避免每轮白白多花 2,500+ 图像输入 token
  const needHistoricalImages =
    existingSlides.length === 0 ||
    Boolean(opts.extraImageUrls?.length) ||
    (!fixing && /参考图|原图|素材|贴图|封面图|还原.*图/i.test(opts.prompt));
  const { images: allImages, docText, designText } = buildProjectCanvasContext(opts.project, opts.extraImageUrls);
  const images = needHistoricalImages ? allImages : [];

  // 首次生成按页数配图；追问轮次仅在用户要图或要求重做视觉时配图，普通微调不产生生图费用
  const deckAiImages = listAiImageUrls(existingSlides.join('\n')).length;
  const turnMode = intent.mode === 'append' ? 'append' : intent.mode === 'full' || intent.mode === 'deck' ? 'full' : 'replace';
  const requestedPages = extractExplicitPageCount(opts.prompt);
  const imageBudget = fixing || !resolveImageModel()
    ? 0
    : prevCount === 0
      ? wantsNoImages(opts.prompt)
        ? 0
        : requestedPages
          ? imageQuotaForPages(requestedPages)
          : maxAutoImagesPerDeck()
      : followupImageBudget(opts.prompt, turnMode, deckAiImages, prevCount);
  const historyMemo = formatHistoryMemo(opts.prevMessages);

  if (intent.mode === 'deck') {
    // 每页都会重复携带这部分内容，因此只在用户提到时才附资料与素材清单
    const contextText = [
      historyMemo,
      opts.extraImageUrls?.length ? `本次新附图片 URL：${opts.extraImageUrls.join('、')}` : '',
      /资料|文档|附件|原文|数据|补充/.test(opts.prompt) ? docText.slice(0, 4000) : '',
      /母版|模板|素材|图片|logo/i.test(opts.prompt) ? designText : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const samplePage = parseCanvasPage(opts.prompt, prevCount, opts.currentSlideIndex ?? 0);
    const res = await rewriteDeckPages({
      llm,
      project: opts.project,
      prompt: opts.prompt,
      slides: existingSlides,
      headCss: opts.currentHeadCss,
      textOnly: intent.textOnly && !samplePage && !opts.extraImageUrls?.length,
      samplePage,
      contextText,
      images,
      imageBudget,
      signal: opts.signal,
      onChunk: opts.onChunk,
    });
    opts.signal?.throwIfAborted();
    return {
      parsed: {
        title: deckTitle,
        slidesHtml: res.slides.join('\n\n'),
        headCss: [opts.currentHeadCss?.trim(), ...res.css].filter(Boolean).join('\n'),
        slideCount: res.slides.length,
      },
      model: llm.label,
      action: 'generate',
      focusSlideIndex: focusCurrent,
      ...(res.failed.length ? { notice: `第 ${res.failed.join('、')} 页修改失败，已保留原样，可单独重试。` } : {}),
      ...(res.usage ? { usage: res.usage } : {}),
    };
  }

  const userParts: string[] = [];
  if (historyMemo) userParts.push(historyMemo);
  userParts.push(`本次用户需求：${opts.prompt}`);

  if (intent.mode === 'replace' || intent.mode === 'background' || intent.mode === 'text-patch') {
    userParts.push(replacePagePrompt(intent.pageNumber, prevCount, existingSlides[intent.pageNumber - 1] ?? '', opts.currentHeadCss));
  } else if (intent.mode === 'append') {
    const nextIdx = prevCount + 1;
    const styleSnippet = opts.currentHeadCss ? opts.currentHeadCss.slice(0, 2000) : '';
    const refInnerSlide = existingSlides.length >= 2 ? existingSlides[1] : undefined;
    const headerChromeRef = refInnerSlide ? extractInnerSlideChrome(refInnerSlide) : '';
    const openingHeader = (existingSlides[0] ?? '').slice(0, 1200);
    userParts.push(
      `【增量追加模式（重要）】：当前演示文稿已有 ${prevCount} 页，系统会自动保留前 ${prevCount} 页不变。
请你**只输出新增的第 ${nextIdx} 页（或新增的多页）完整 <div class="slide-container" id="slide${nextIdx}" ...>...</div>**，切勿重复输出前 ${prevCount} 页！
要求：
1. **页眉标题区与页脚风格严格一致（重要）**：除非用户明确要求改变标题样式，否则请直接沿用前序内页同一套页眉结构（左侧装饰竖条/眉标胶囊/英文副标/主标题字号与字重/副标题位置、右上角版本与页码徽章样式）以及页脚样式，只替换本页的章节编号、标题文案与页码数字（如 ${String(nextIdx).padStart(2, '0')}），避免相邻页面标题风格各异；
2. 严格延续前页的配色、字体与精致设计水准，并完整还原本次参考图片中的所有模块、编号要点、示意图、底部总结与装饰细节；
3. 新页内联 SVG 的 <defs> / linearGradient / radialGradient ID 请统一加上 s${nextIdx}_ 前缀，避免与前页 ID 冲突。
${styleSnippet ? `\n前页共用样式参考：\n<style>\n${styleSnippet}\n</style>` : ''}
${headerChromeRef ? `\n前序内页（第 2 页）页眉与页脚参考片段（请复用其标题区及周边徽章样式）：\n${headerChromeRef}` : `\n前页根容器样式参考：\n${openingHeader}`}`,
    );
  } else if (existingSlides.length > 0) {
    userParts.push(
      `当前已有的幻灯片 HTML（请基于用户的新指令在此基础上修改或重绘，输出完整更新后的所有 .slide-container）：\n${opts.currentHeadCss ? `<style>\n${opts.currentHeadCss}\n</style>\n` : ''}${existingSlides.join('\n\n')}`,
    );
  }

  if (docText) userParts.push(docText);
  if (designText) userParts.push(designText);

  const messages = [
    { role: 'system' as const, content: buildSlideSystemPrompt(imageBudget, turnMode === 'replace' ? 'revise' : 'draw') },
    { role: 'user' as const, content: userParts.join('\n\n'), ...(images.length ? { images } : {}) },
  ];

  let usage: LlmUsage | undefined;
  let truncated = false;
  const raw = await llm.chat(messages, {
    temperature: 0.45,
    maxTokens: 32000,
    signal: opts.signal,
    onChunk: opts.onChunk ? (delta, kind) => opts.onChunk?.({ kind, text: delta }) : undefined,
    onUsage: (u) => {
      usage = u;
    },
    onTruncated: () => {
      truncated = true;
    },
  });

  const newParsed = parseHtmlSlides(raw, opts.project.title || 'AI 直出幻灯片');
  // 定向重绘只会采用第一页，先裁掉多余输出，避免为丢弃的页面付费生图
  const rawSlides = splitBalancedSlides(newParsed.slidesHtml).slice(0, turnMode === 'replace' ? 1 : undefined);
  // 防丢页：结果不完整时绝不覆盖原稿；新生成的页面则只保留完整的那几页
  let notice = implicitNotice;
  if (prevCount === 0 && !resolveImageModel() && maxAutoImagesPerDeck() > 0 && !wantsNoImages(opts.prompt)) notice = NO_IMAGE_MODEL_NOTICE;
  if (truncated) {
    if (turnMode === 'replace' || (turnMode === 'full' && prevCount > 0) || rawSlides.length < 2) {
      throw new Error(`${TRUNCATED_MSG}，${prevCount > 0 ? '已保留原稿。请缩小修改范围，' : '请减少单页内容，或改为先出大纲再逐页生成，'}然后重试`);
    }
    rawSlides.pop();
    notice = `${TRUNCATED_MSG}，已保留 ${rawSlides.length} 个完整页面，可继续生成后面的页。`;
  }
  if (intent.mode === 'full' && prevCount > 0 && rawSlides.length < prevCount && !allowsFewerPages(opts.prompt)) {
    throw new Error(`模型只返回了 ${rawSlides.length} 页（原稿 ${prevCount} 页），为避免丢页已保留原稿，请重试`);
  }
  const hydrated = await hydrateAiImageSlots({
    projectId: opts.project.id,
    slides: rawSlides,
    maxImages: turnMode === 'full' ? Math.min(imageBudget, imageQuotaForPages(rawSlides.length)) : imageBudget,
    headCss: [opts.currentHeadCss, newParsed.headCss].filter(Boolean).join('\n'),
    referenceImages: imageBudget > 0 ? loadImageStyleRefs(opts.project, existingSlides) : [],
    signal: opts.signal,
    onProgress: (text) => opts.onChunk?.({ kind: 'status', text }),
  });
  opts.signal?.throwIfAborted();
  const newSlides = hydrated.slides;
  notice = [notice, imageFailureNotice(hydrated)].filter(Boolean).join('') || undefined;
  usage = mergeUsages([usage, ...hydrated.usages]);

  if (intent.mode === 'replace' || intent.mode === 'background' || intent.mode === 'text-patch') {
    const nextSlides = [...existingSlides];
    nextSlides[intent.pageNumber - 1] = newSlides[0] ?? newParsed.slidesHtml;
    const mergedCss = [opts.currentHeadCss?.trim(), newParsed.headCss?.trim()].filter(Boolean).join('\n');
    return {
      parsed: {
        title: opts.project.htmlDeck?.title || opts.project.title || newParsed.title,
        slidesHtml: nextSlides.join('\n\n'),
        headCss: mergedCss,
        slideCount: nextSlides.length,
      },
      model: llm.label,
      action: 'generate',
      focusSlideIndex: intent.pageNumber - 1,
      replacedPage: intent.pageNumber,
      ...(notice ? { notice } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  if (intent.mode === 'append') {
    const modelReturnedAll = newSlides.length > prevCount && /id=["']slide1["']/i.test(newSlides[0] ?? '');
    if (modelReturnedAll) {
      return {
        parsed: { ...newParsed, slidesHtml: newSlides.join('\n\n'), slideCount: newSlides.length },
        model: llm.label,
        action: 'append',
        focusSlideIndex: Math.max(0, newSlides.length - 1),
        ...(notice ? { notice } : {}),
      ...(usage ? { usage } : {}),
      };
    }
    const combinedSlides = [...existingSlides, ...newSlides];
    const mergedCss = [opts.currentHeadCss?.trim(), newParsed.headCss?.trim()].filter(Boolean).join('\n');
    return {
      parsed: {
        title: opts.project.htmlDeck?.title || opts.project.title || newParsed.title,
        slidesHtml: combinedSlides.join('\n\n'),
        headCss: mergedCss,
        slideCount: combinedSlides.length,
      },
      model: llm.label,
      action: 'append',
      focusSlideIndex: prevCount,
      ...(notice ? { notice } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  return {
    parsed: { ...newParsed, slidesHtml: newSlides.join('\n\n'), slideCount: newSlides.length || 1 },
    model: llm.label,
    action: 'generate',
    focusSlideIndex: 0,
    ...(notice ? { notice } : {}),
      ...(usage ? { usage } : {}),
  };
}

/** 局部元素点选修改：只改选中的 DOM 节点（或整页回退） */
export async function patchHtmlCanvasElement(opts: {
  project: ProjectRow;
  slideHtml: string;
  elementHtml: string;
  elementLabel: string;
  instruction: string;
  extraImageUrls?: string[];
  signal?: AbortSignal;
}): Promise<{ mode: 'element' | 'slide'; html: string; model: string; usage?: LlmUsage }> {
  const llm = getLlm('edit') ?? getLlm('generate');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  }

  const extraImages = opts.extraImageUrls?.length
    ? loadVisualImagesFromItems(
        opts.extraImageUrls.map((u, i) => ({ url: u, label: `局部修改参考图 #${i + 1}`, priority: 100 - i })),
        { maxCount: 3, maxTotalBytes: 3_000_000 },
      )
    : [];

  // 局部修改仅在用户明确要图时开放 1 个配图占位
  const imageBudget = resolveImageModel() && !extraImages.length ? followupImageBudget(opts.instruction, 'replace', maxAutoImagesPerDeck(), 1) : 0;

  const userPrompt = [
    `修改指令：${opts.instruction}`,
    `选中的目标元素（${opts.elementLabel}）：\n\`\`\`html\n${opts.elementHtml}\n\`\`\``,
    `该元素所在的当前页完整 HTML（仅供理解上下文配色与布局尺寸）：\n\`\`\`html\n${opts.slideHtml.slice(0, 24000)}\n\`\`\``,
    `请直接返回替换后的目标元素完整 HTML（仅在指令要求全局修改整页时才返回完整的 <div class="slide-container"...>...</div>）。`,
  ].join('\n\n');

  let usage: LlmUsage | undefined;
  let truncated = false;
  const raw = await llm.chat(
    [
      { role: 'system', content: imageBudget > 0 ? `${PATCH_SYSTEM_PROMPT}\n\n【AI 配图占位（本次最多 1 个）】\n${IMAGE_SLOT_PROTOCOL}` : PATCH_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt, ...(extraImages.length ? { images: extraImages } : {}) },
    ],
    {
      temperature: 0.35,
      maxTokens: 10000,
      signal: opts.signal,
      onTruncated: () => {
        truncated = true;
      },
      onUsage: (u) => {
        usage = u;
      },
    },
  );

  if (truncated) throw new Error(`${TRUNCATED_MSG}，未做修改，请选中更小的元素后重试`);
  const patched = stripScripts(stripCodeFence(raw));
  if (!patched) throw new Error('模型未返回有效的 HTML 修改片段');
  const hydrated = await hydrateAiImageSlots({
    projectId: opts.project.id,
    slides: [patched],
    maxImages: imageBudget,
    referenceImages: imageBudget > 0 ? loadImageStyleRefs(opts.project, [opts.slideHtml]) : [],
    signal: opts.signal,
  });
  const html = hydrated.slides[0];
  usage = mergeUsages([usage, ...hydrated.usages]);

  const isFullSlide = /^\s*<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["']/i.test(html);
  return {
    mode: isFullSlide ? 'slide' : 'element',
    html,
    model: llm.label,
    ...(usage ? { usage } : {}),
  };
}

function extractReadableText(slideHtml: string): string {
  return slideHtml
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 为单页或整份直出幻灯片生成/调试演讲稿（口播提示词），支持用户自定义风格与修改意见 */
export async function generateHtmlCanvasNotes(opts: {
  project: ProjectRow;
  mode: 'single' | 'all';
  slideIndex?: number;
  slidesHtml: string;
  existingNotes?: string[];
  instruction?: string;
}): Promise<{ notes: string[]; model: string; usage?: LlmUsage }> {
  const llm = getLlm('edit') ?? getLlm('generate');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  }

  const slides = splitBalancedSlides(opts.slidesHtml);
  if (!slides.length) throw new Error('当前画布暂无可生成演讲稿的页面');

  const slideTexts = slides.map((s, i) => `【第 ${i + 1} 页】${extractReadableText(s).slice(0, 1400)}`);
  const baseNotes = Array.from({ length: slides.length }, (_, i) => opts.existingNotes?.[i] ?? '');
  const guidance = opts.instruction?.trim();

  let usage: LlmUsage | undefined;
  if (opts.mode === 'single') {
    const idx = Math.max(0, Math.min(slides.length - 1, opts.slideIndex ?? 0));
    const curNote = baseNotes[idx]?.trim();
    const res = await chatJson<{ note: string }>(
      llm,
      [
        {
          role: 'system',
          content: `你是资深企业汇报演讲教练，擅长为 PPT 撰写自然流畅、重点突出、可直接口播的演讲稿（演讲提示词）。
只输出严格 JSON：{"note":"本页演讲稿纯文本"}，不要输出 Markdown 符号（如 **、#）。`,
        },
        {
          role: 'user',
          content: [
            `演示标题：${opts.project.htmlDeck?.title || opts.project.title}`,
            `当前需要撰写演讲稿的页面：第 ${idx + 1} 页 / 共 ${slides.length} 页`,
            `本页画面文字内容：\n${slideTexts[idx]}`,
            idx > 0 ? `上一页概要（用于自然承接）：${slideTexts[idx - 1].slice(0, 300)}` : '',
            idx + 1 < slides.length ? `下一页概要（用于自然过渡）：${slideTexts[idx + 1].slice(0, 300)}` : '',
            curNote ? `当前已有演讲稿（请结合用户意见优化重写）：\n${curNote}` : '',
            guidance ? `用户特别说明 / 修改意见：${guidance}` : '默认要求：约 80–150 字，口语自然、逻辑清晰、突出核心结论与业务价值。',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      (v) => (!v || typeof v.note !== 'string' || !v.note.trim() ? 'note 必须是非空字符串' : null),
      {
        temperature: 0.45,
        maxTokens: 2000,
        onUsage: (u) => {
          usage = u;
        },
      },
    );
    baseNotes[idx] = res.note.replace(/\*\*/g, '').trim();
    return { notes: baseNotes, model: llm.label, ...(usage ? { usage } : {}) };
  }

  const res = await chatJson<{ notes: string[] }>(
    llm,
    [
      {
        role: 'system',
        content: `你是资深企业汇报演讲教练，负责为整份演示文稿逐页撰写连贯、自然、重点突出的演讲稿（演讲提示词），页与页之间具备自然的过渡衔接。
只输出严格 JSON：{"notes":["第1页演讲稿","第2页演讲稿",...]}，数组长度必须严格等于总页数，严禁输出 Markdown 符号（如 **、#）。`,
      },
      {
        role: 'user',
        content: [
          `演示标题：${opts.project.htmlDeck?.title || opts.project.title}（共 ${slides.length} 页）`,
          `全部页面画面文字内容：\n${slideTexts.join('\n\n')}`,
          guidance ? `用户特别说明 / 风格要求：${guidance}` : '默认要求：每页约 80–140 字，口语自然流畅、紧扣画面核心观点，前后页过渡自然。',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    (v) => (!v || !Array.isArray(v.notes) || v.notes.length === 0 ? 'notes 必须是非空字符串数组' : null),
    {
      temperature: 0.45,
      maxTokens: 6000,
      onUsage: (u) => {
        usage = u;
      },
    },
  );

  const nextNotes = slides.map((_, i) => String(res.notes[i] ?? baseNotes[i] ?? '').replace(/\*\*/g, '').trim());
  return { notes: nextNotes, model: llm.label, ...(usage ? { usage } : {}) };
}

/** 从前序内页（通常为第 2 页）提取精简的页眉标题区（含装饰竖条/眉标胶囊/H1/副标题/右上角页码徽章）与页脚片段，供后续内页保持 100% 统一标题风格 */
export function extractInnerSlideChrome(innerSlideHtml?: string): string {
  if (!innerSlideHtml) return '';
  const noSvg = innerSlideHtml.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '<!-- svg -->').trim();
  const h1Idx = noSvg.search(/<h1\b/i);
  const headerEnd = h1Idx >= 0 ? Math.min(noSvg.length, h1Idx + 1250) : Math.min(noSvg.length, 2200);
  const headerSnippet = noSvg.slice(0, Math.min(headerEnd, 2600)).trim();

  const footerMatch = noSvg.match(/<footer\b[\s\S]*?<\/footer>/i);
  const footerSnippet = footerMatch
    ? footerMatch[0].slice(0, 700)
    : noSvg.length > headerEnd + 400
      ? noSvg.slice(-520).trim()
      : '';

  return [
    `<!-- 页眉与标题区结构 -->\n${headerSnippet}`,
    footerSnippet ? `<!-- 页脚结构 -->\n${footerSnippet}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 从首页 HTML 中提炼 ~350 字「视觉锚点摘要」（底色/渐变/主色板/字体），供第 2..N 页零冗余保持风格统一 */
function extractVisualStyleAnchor(slide1Html?: string, headCss?: string): string {
  if (!slide1Html) return '';
  const openTag = slide1Html.match(/<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["'][^>]*>/i)?.[0] ?? '';
  const styleAttr = openTag.match(/style=["']([^"']+)["']/i)?.[1] ?? '';
  const hexes = Array.from(new Set((slide1Html.match(/#[0-9a-fA-F]{6}/g) ?? []).map((h) => h.toUpperCase()))).slice(0, 10);
  const parts = [
    styleAttr ? `首页根容器样式：${styleAttr.slice(0, 320)}` : '',
    hexes.length ? `首页主色板：${hexes.join(', ')}` : '',
    headCss?.trim() ? `共用 CSS 片段：\n${headCss.trim().slice(0, 800)}` : '',
  ].filter(Boolean);
  return parts.join('\n');
}

function formatOutlineSlideSpec(s: SlideContent, idx: number, total: number): string {
  const lines = [
    `页码：第 ${idx + 1} 页 / 共 ${total} 页`,
    `推荐版式：${s.layout}`,
    `页面标题：${s.title}`,
  ];
  if (s.subtitle) lines.push(`副标题/导语：${s.subtitle}`);
  if (s.meta) lines.push(`署名/日期/联系方式：${s.meta}`);
  if (s.visual) lines.push(`本页视觉主角：${s.visual}`);
  if (s.bullets?.length) lines.push(`核心要点：\n${s.bullets.map((b, i) => `${i + 1}. ${b}`).join('\n')}`);
  if (s.items?.length) {
    lines.push(
      `结构化卡片/指标项：\n${s.items
        .map((it, i) => `${i + 1}. ${it.title}${it.value ? `（${it.value}）` : ''}${it.body ? `：${it.body}` : ''}`)
        .join('\n')}`,
    );
  }
  for (const [name, col] of [['左栏', s.left], ['右栏', s.right]] as const) {
    if (col && (col.heading || col.bullets.length)) {
      lines.push(`${name}「${col.heading}」：\n${col.bullets.map((b, i) => `${i + 1}. ${b}`).join('\n')}`);
    }
  }
  if (s.image?.src) lines.push(`本页指定图片：${s.image.src}`);
  if (s.image?.caption) lines.push(`配图应展示：${s.image.caption}`);
  if (s.table?.length) {
    lines.push(`数据表格：\n${s.table.map((r) => r.join(' | ')).join('\n')}`);
  }
  if (s.takeaway) lines.push(`底栏核心结论：${s.takeaway}`);
  if (s.notes) lines.push(`演讲重点参考：${s.notes.slice(0, 260)}`);
  return lines.join('\n');
}

/** 读取某页根容器上由模型标注的版式骨架名（data-layout） */
function readSlideLayout(slideHtml: string | undefined): string {
  const root = slideHtml?.match(/<div\b[^>]*\bslide-container\b[^>]*>/i)?.[0] ?? '';
  return root.match(/data-layout=["']([\w-]{2,30})["']/i)?.[1] ?? '';
}

/** 前序页面已用骨架摘要，防止逐页独立生成时连续多页构图雷同 */
export function describePreviousLayouts(slides: string[], idx: number): string {
  const used = slides
    .slice(0, idx)
    .map((s, i) => ({ page: i + 1, layout: readSlideLayout(s) }))
    .filter((x) => x.layout);
  if (!used.length) return '';
  const banned = [...new Set(used.slice(-2).map((x) => x.layout))];
  return `【版式去重】前序各页骨架：${used.map((x) => `P${x.page}=${x.layout}`).join('、')}。本页禁止再用 ${banned.join('、')}，并优先选择前面没用过的骨架。`;
}

/**
 * 大纲驱动「轻上下文逐页直出」引擎：
 * - 第 1 页（封面）：附带参考图/模板视觉 DNA 确立整套视觉风格；
 * - 第 2..N 页（内页）：绝不传前几页完整 HTML、绝不重复附带封面参考图，仅传「全局极简目录 + 首页视觉锚点 + 本页大纲要点」，
 *   输入稳定在 ~1.5k–2.5k tokens，既省 Token 又保证每页满血细节与风格统一。
 */
export async function generateHtmlSlideFromOutline(opts: {
  project: ProjectRow;
  outline: Outline;
  slideIndex: number;
  currentHtml?: string;
  currentHeadCss?: string;
  signal?: AbortSignal;
  onChunk?: (chunk: CanvasChunk) => void;
}): Promise<{
  parsed: ParsedHtmlSlides;
  model: string;
  focusSlideIndex: number;
  usage?: LlmUsage;
  notice?: string;
  slideTitle: string;
}> {
  const llm = getLlm('generate');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  }
  const total = opts.outline.slides.length;
  const idx = Math.max(0, Math.min(total - 1, opts.slideIndex));
  const slideSpec = opts.outline.slides[idx];
  if (!slideSpec) throw new Error(`大纲中不存在第 ${idx + 1} 页`);

  const existingSlides = opts.currentHtml?.trim() ? splitBalancedSlides(opts.currentHtml) : [];
  const toc = opts.outline.slides.map((s, i) => `P${i + 1}${i === idx ? '【当前】' : ''}：${s.title} (${s.layout})`).join('\n');
  const styleAnchor = idx > 0 ? extractVisualStyleAnchor(existingSlides[0], opts.currentHeadCss) : '';
  const innerChromeRef = idx >= 2 && existingSlides[1] ? extractInnerSlideChrome(existingSlides[1]) : '';

  // 第 1 页带参考图/母版视觉定调；第 2..N 页只带精简文档摘要，绝不重传封面参考图，省 Token 且杜绝文字底图污染
  const { images: allImages, docText, designText } = buildProjectCanvasContext(opts.project);
  const images = idx === 0 ? allImages : [];
  const briefText = briefForCanvas(opts.project.brief);
  const imageBudget =
    resolveImageModel() && !wantsNoImages(briefText) && planOutlineImagePages(opts.outline).has(idx) ? 1 : 0;

  const userParts = [
    `演示文稿总标题：${opts.outline.title}`,
    briefText,
    `【整份大纲目录（共 ${total} 页）】\n${toc}`,
    styleAnchor
      ? `【视觉风格锚点（严格延续第 1 页配色、字体、卡片质感与留白节奏，但严禁复用包含封面文字的图片作为背景）】\n${styleAnchor}`
      : '',
    innerChromeRef
      ? `【前序内页（第 2 页）页眉标题区与页脚规范（极其重要：除非大纲明确要求改变风格，否则请直接复用同一套页眉结构——包括左侧装饰竖条/眉标胶囊/英文副标/主标题字号与字重/副标题位置、右上角版本与页码徽章样式及页脚，仅替换本页章节号、标题文案与页码 ${String(idx + 1).padStart(2, '0')}）】\n${innerChromeRef}`
      : idx === 1
        ? `【内页版式定调提示】：本页是全套演示的第 1 个内页，请设计一套克制统一、适合后续第 3..${total} 页直接复用的顶部页眉标题区（含眉标/主标题/副标题/右上角页码徽章）与简洁页脚，呼应封面配色与视觉语言。`
        : '',
    describePreviousLayouts(existingSlides, idx),
    `【本次任务：只生成第 ${idx + 1} 页幻灯片（id="slide${idx + 1}"）】\n${formatOutlineSlideSpec(slideSpec, idx, total)}`,
    `要求：
1. 只输出第 ${idx + 1} 页完整 <div class="slide-container" id="slide${idx + 1}" style="width:1280px;height:720px;...">...</div>，切勿输出其他页！
2. 大纲是内容依据而不是排版清单：先确定本页唯一的视觉主角，再精炼文字围绕它排布，不要把每条要点都做成同样的白卡；事实与数字不得改动或编造。
3. ${imageBudget > 0 ? '本页是整套中安排配图的页面，请使用 1 个 data-ai-image 占位块作为视觉主角。' : '本页不使用 AI 配图，视觉主角用图表、架构图、主色实底中枢或特大数字承担。'}`,
    designText,
    docText.slice(0, idx === 0 ? 12000 : 2400),
  ].filter(Boolean);

  let usage: LlmUsage | undefined;
  let truncated = false;
  const raw = await llm.chat(
    [
      { role: 'system', content: buildSlideSystemPrompt(imageBudget) },
      { role: 'user', content: userParts.join('\n\n'), ...(images.length ? { images } : {}) },
    ],
    {
      temperature: 0.45,
      maxTokens: 16000,
      signal: opts.signal,
      onTruncated: () => {
        truncated = true;
      },
      onChunk: opts.onChunk ? (delta, kind) => opts.onChunk?.({ kind, text: delta }) : undefined,
      onUsage: (u) => {
        usage = u;
      },
    },
  );

  if (truncated) throw new Error(`第 ${idx + 1} 页${TRUNCATED_MSG}，未写入画布，请重试或精简本页大纲`);
  const newParsed = parseHtmlSlides(raw, opts.outline.title || opts.project.title || 'AI 直出幻灯片');
  const hydrated = await hydrateAiImageSlots({
    projectId: opts.project.id,
    slides: [splitBalancedSlides(newParsed.slidesHtml)[0] ?? newParsed.slidesHtml],
    maxImages: imageBudget,
    headCss: newParsed.headCss,
    referenceImages: imageBudget > 0 ? loadImageStyleRefs(opts.project, existingSlides) : [],
    signal: opts.signal,
    onProgress: (text) => opts.onChunk?.({ kind: 'status', text }),
  });
  opts.signal?.throwIfAborted();
  const generatedOne = hydrated.slides[0];
  usage = mergeUsages([usage, ...hydrated.usages]);

  const nextSlides = [...existingSlides];
  while (nextSlides.length < idx) {
    const pNum = nextSlides.length + 1;
    const pTitle = opts.outline.slides[pNum - 1]?.title || `第 ${pNum} 页`;
    nextSlides.push(
      `<div class="slide-container" id="slide${pNum}" style="width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;background:#f8fafc;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:20px;"><p contenteditable="true">${pTitle}（待生成）</p></div>`,
    );
  }
  nextSlides[idx] = generatedOne;

  const mergedCss = [opts.currentHeadCss?.trim(), newParsed.headCss?.trim()].filter(Boolean).join('\n');
  return {
    parsed: {
      title: opts.outline.title || opts.project.htmlDeck?.title || newParsed.title,
      slidesHtml: nextSlides.join('\n\n'),
      headCss: mergedCss,
      slideCount: nextSlides.length,
    },
    model: llm.label,
    focusSlideIndex: idx,
    ...(usage ? { usage } : {}),
    slideTitle: slideSpec.title,
    ...(idx === 0 && !resolveImageModel() && maxAutoImagesPerDeck() > 0 && !wantsNoImages(briefText) ? { notice: NO_IMAGE_MODEL_NOTICE } : hydrated.failed ? { notice: imageFailureNotice(hydrated) } : {}),
  };
}

export function buildHtmlDeckState(
  prev: HtmlDeckState | null,
  parsed: ParsedHtmlSlides,
  model: string,
  userMsg: HtmlCanvasMessage,
  assistantReply: string,
  action: 'generate' | 'append' = 'generate',
  usage?: LlmUsage,
): HtmlDeckState {
  const now = new Date().toISOString();
  const assistantMsg: HtmlCanvasMessage = {
    id: `m-${Date.now().toString(36)}-a`,
    role: 'assistant',
    content: assistantReply,
    status: 'done',
    ...(usage ? { usage } : {}),
    at: now,
  };
  const doneUserMsg: HtmlCanvasMessage = { ...userMsg, status: 'done' };
  const prevVersions = prev?.versions ?? [];
  const nextVerNum = (prevVersions[prevVersions.length - 1]?.version ?? 0) + 1;
  const verId = `v-${Date.now().toString(36)}-${nextVerNum}`;
  const versionEntry: HtmlCanvasVersion = {
    id: verId,
    version: nextVerNum,
    action,
    prompt: userMsg.content,
    summary: action === 'append' ? `追加新页 · 共 ${parsed.slideCount} 页` : prev ? `重绘更新 · 共 ${parsed.slideCount} 页` : `首次生成 · ${parsed.slideCount} 页`,
    ...(userMsg.images?.length ? { images: userMsg.images } : {}),
    html: parsed.slidesHtml,
    headCss: parsed.headCss || undefined,
    slideCount: parsed.slideCount,
    model,
    ...(usage ? { usage } : {}),
    at: now,
  };
  return {
    title: parsed.title,
    html: parsed.slidesHtml,
    headCss: parsed.headCss || undefined,
    slideCount: parsed.slideCount,
    messages: [...(prev?.messages ?? []), doneUserMsg, assistantMsg].slice(-40),
    versions: [...prevVersions, versionEntry].slice(-30),
    activeVersionId: verId,
    model,
    updatedAt: now,
  };
}
