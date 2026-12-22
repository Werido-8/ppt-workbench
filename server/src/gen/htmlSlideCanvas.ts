/**
 * Gemini 同款「AI 直出 HTML+CSS+SVG 幻灯片画布」引擎：
 * - 零冗余中间流程、零后置强改样式：直接把用户原始需求 + 贴图/文档/可选模板参考图交给模型；
 * - 模型直接输出 1280×720 自包含 HTML + Flexbox + Font Awesome 图标 + 无文本内联 SVG；
 * - 支持全量/多轮对话生成（流式思考 + 实时输出）与任意 DOM 元素点选后的局部精准 Patch。
 */
import type { HtmlCanvasMessage, HtmlDeckState, ProjectRow } from '../db';
import { Assets } from '../db';
import { getLlm, type ImagePart } from '../llm';
import { getTemplate } from '../registry';
import { extractTemplateVisualDNA, loadVisualImagesFromItems } from './templateStyle';

export interface ParsedHtmlSlides {
  title: string;
  slidesHtml: string;
  headCss: string;
  slideCount: number;
}

const SLIDE_SYSTEM_PROMPT = `你是顶级演示文稿视觉设计师与前端排版专家。
请直接根据用户需求与随附的参考图片/文档，生成高审美、细节精致、可直接展示与编辑的 HTML 演示幻灯片（支持 1 页或多页）。

【输出技术约定（仅保证画布渲染与可编辑性，排版风格/配色/布局完全由你自由发挥）】
1. 每一页幻灯片使用一个独立的根容器：
   <div class="slide-container" id="slide1" style="width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;...">...</div>
   若生成多页，依次使用 id="slide1", id="slide2", ...
2. 所有可读文字放在 HTML 标签（h1/h2/h3/p/span/td/th 等）中，并给可编辑文本块加上 contenteditable="true" 属性。
3. 如需复杂示意图、等轴测插图、拓扑图、装饰图形，优先用精致的内联 <svg viewBox="..." width="..." height="..."> 绘制，并尽量保持 SVG 为**无文本纯矢量图**（把标注文字用 HTML 标签放在对应位置，以便用户直接点击编辑文字与无损导出 PPTX）。
4. 可直接使用 Font Awesome 6 图标（如 <i class="fa-solid fa-gear"></i>、<i class="fa-solid fa-diagram-project"></i>、<i class="fa-solid fa-shield-halved"></i> 等），也可复用请求中列出的本地 /assets/... 图片 URL。
5. 使用内联 style（Flexbox/Grid/渐变/阴影/圆角）或附带一个 <style>...</style> 块即可；不要输出导航栏按钮或 <script> 脚本，宿主画布会自动提供翻页、缩放与交互编辑能力。
6. 若用户提供了参考图片并要求还原/参考该图生成，请充分分析图片中的布局结构、配色层次、文字内容与插图造型，力求高度还原且清晰美观。
7. 严禁输出 Markdown 解释说明废话，直接输出包含 <div class="slide-container"...> 的 HTML 代码（可包裹在 \`\`\`html ... \`\`\` 中）。`;

const PATCH_SYSTEM_PROMPT = `你是精准的 HTML 演示幻灯片局部修改专家。
用户已在 1280×720 的 HTML 幻灯片中点选了一个具体元素（可能是文字、标题、卡片容器、内联 SVG 矢量图、表格或图标），并给出了修改指令。

请严格遵守以下规则：
1. 根据用户指令、当前页上下文与选中元素的 HTML，只输出**替换后的该目标元素完整 HTML 代码**（保持其外层布局定位与整页视觉风格协调，文字元素保留 contenteditable="true"，SVG 保持无文本纯矢量）。
2. 如果用户的指令明显需要联动修改整页（例如“把整页改成深色主题”或“重新调整全页三栏比例”），可以输出完整的更新后 <div class="slide-container"...>...</div> 替换整页。
3. 不要输出任何解释文字或 <script> 脚本，只输出纯 HTML 片段（可包裹在 \`\`\`html ... \`\`\` 中）。`;

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:html|xml)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]?.trim()) return fence[1].trim();
  return trimmed;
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

/** 从项目已上传附件 + 可选参考模板收集多模态上下文（原图 + 文档摘录 + 模板素材清单） */
function buildProjectCanvasContext(project: ProjectRow, extraImageUrls: string[] = []) {
  const assets = Assets.list(project.id);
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
        label: `用户图片: ${a.filename} (url=${url})`,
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
    const dna = extractTemplateVisualDNA(tpl, { maxVisualRefs: 4, maxTotalBytes: 3_000_000 });
    tplImages.push(...dna.slideReferenceImages.slice(0, 4));
    if (dna.assetManifestText) {
      tplAssetHint = `\n【所选母版「${tpl.name}」参考信息】\n主题色：${JSON.stringify(tpl.theme.colors)}\n可用母版图片素材：\n${dna.assetManifestText}`;
    } else {
      tplAssetHint = `\n【所选母版「${tpl.name}」参考信息】\n主题色：${JSON.stringify(tpl.theme.colors)}`;
    }
  }

  const userImageParts = loadVisualImagesFromItems(imgCandidates, {
    maxCount: 6,
    maxTotalBytes: 6_000_000,
    maxSingleBytes: 3_200_000,
  });

  const images: ImagePart[] = [...userImageParts, ...tplImages].slice(0, 8);
  const uploadedImgManifest = assets
    .filter((a) => a.kind === 'image')
    .map((a) => `- url="/assets/${project.id}/${a.stored}" (${a.filename})`)
    .join('\n');

  const contextText = [
    docSnippets.length ? docSnippets.join('\n\n') : '',
    uploadedImgManifest ? `【用户已上传图片 URL（如需直接嵌入 <img> 可使用）】\n${uploadedImgManifest}` : '',
    tplAssetHint,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { images, contextText };
}

/** 全量直出 / 多轮对话更新 HTML 幻灯片（支持流式思考与正文推送） */
export async function generateHtmlCanvasSlides(opts: {
  project: ProjectRow;
  prompt: string;
  currentHtml?: string;
  currentHeadCss?: string;
  extraImageUrls?: string[];
  signal?: AbortSignal;
  onChunk?: (chunk: { kind: 'thought' | 'text'; text: string }) => void;
}): Promise<{ parsed: ParsedHtmlSlides; model: string }> {
  const llm = getLlm('generate');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  }

  const { images, contextText } = buildProjectCanvasContext(opts.project, opts.extraImageUrls);

  const userParts: string[] = [`用户需求：${opts.prompt}`];
  if (opts.currentHtml?.trim()) {
    userParts.push(
      `当前已有的幻灯片 HTML（请基于用户的新指令在此基础上修改、增页或重绘，输出完整更新后的所有 .slide-container）：\n${opts.currentHeadCss ? `<style>\n${opts.currentHeadCss}\n</style>\n` : ''}${opts.currentHtml}`,
    );
  }
  if (contextText) {
    userParts.push(contextText);
  }

  const messages = [
    { role: 'system' as const, content: SLIDE_SYSTEM_PROMPT },
    { role: 'user' as const, content: userParts.join('\n\n'), ...(images.length ? { images } : {}) },
  ];

  const raw = await llm.chat(messages, {
    temperature: 0.45,
    maxTokens: 16000,
    signal: opts.signal,
    onChunk: opts.onChunk ? (delta, kind) => opts.onChunk?.({ kind, text: delta }) : undefined,
  });

  const parsed = parseHtmlSlides(raw, opts.project.title || 'AI 直出幻灯片');
  return { parsed, model: llm.label };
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
}): Promise<{ mode: 'element' | 'slide'; html: string; model: string }> {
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

  const userPrompt = [
    `修改指令：${opts.instruction}`,
    `选中的目标元素（${opts.elementLabel}）：\n\`\`\`html\n${opts.elementHtml}\n\`\`\``,
    `该元素所在的当前页完整 HTML（仅供理解上下文配色与布局尺寸）：\n\`\`\`html\n${opts.slideHtml.slice(0, 24000)}\n\`\`\``,
    `请直接返回替换后的目标元素完整 HTML（仅在指令要求全局修改整页时才返回完整的 <div class="slide-container"...>...</div>）。`,
  ].join('\n\n');

  const raw = await llm.chat(
    [
      { role: 'system', content: PATCH_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt, ...(extraImages.length ? { images: extraImages } : {}) },
    ],
    { temperature: 0.35, maxTokens: 10000, signal: opts.signal },
  );

  const html = stripScripts(stripCodeFence(raw));
  if (!html) throw new Error('模型未返回有效的 HTML 修改片段');

  const isFullSlide = /^\s*<div\b[^>]*class=["'][^"']*\bslide-container\b[^"']*["']/i.test(html);
  return {
    mode: isFullSlide ? 'slide' : 'element',
    html,
    model: llm.label,
  };
}

export function buildHtmlDeckState(
  prev: HtmlDeckState | null,
  parsed: ParsedHtmlSlides,
  model: string,
  userMsg: HtmlCanvasMessage,
  assistantReply: string,
): HtmlDeckState {
  const now = new Date().toISOString();
  const assistantMsg: HtmlCanvasMessage = {
    id: `m-${Date.now().toString(36)}-a`,
    role: 'assistant',
    content: assistantReply,
    at: now,
  };
  return {
    title: parsed.title,
    html: parsed.slidesHtml,
    headCss: parsed.headCss || undefined,
    slideCount: parsed.slideCount,
    messages: [...(prev?.messages ?? []), userMsg, assistantMsg].slice(-40),
    model,
    updatedAt: now,
  };
}
