/**
 * HTML 直出画布的 System Prompt 与配图预算规则。
 * 常驻部分只放三类内容：导出与编辑离不开的技术约定、版面底线、内容底线；排版、配色和构图交给模型自由发挥。
 * 参考图、AI 配图、微交互的规则只在本次请求用得到时才拼进去。
 * CSS 部分只要求 web/src/canvas/htmlToDeck.ts 能够 1:1 导出的 CSS 能力。
 */
import type { Outline, SlideContent } from '@pptw/core';
import type { Brief } from '../db';
import { getRouting } from '../llm';

/** 单套自动配图硬上限（可用环境变量 PPTW_MAX_AUTO_IMAGES 调整，0 = 关闭自动配图） */
export function maxAutoImagesPerDeck(): number {
  if (getRouting().image === 'off') return 0;
  const raw = process.env.PPTW_MAX_AUTO_IMAGES?.trim();
  const n = raw ? Number(raw) : 4;
  return Number.isInteger(n) && n >= 0 ? Math.min(n, 12) : 4;
}

/** 按页数折算整套配图数：1 页 1 张、2-4 页 2 张、5-7 页 3 张、8 页以上 4 张 */
export function imageQuotaForPages(pages: number): number {
  return Math.min(maxAutoImagesPerDeck(), 1 + Math.ceil((Math.max(1, pages) - 1) / 3));
}

const NO_IMAGE_RE = /(?:不要|不用|无需|不需要|别用|去掉|删除|删掉|移除)[^，。,.；;\n]{0,8}(?:配图|图片|插图|插画|3D|立体图)|纯文字版/i;
const WANT_IMAGE_RE = /配图|插图|插画|3\s*D|三维|立体|等距|主视觉|图片素材|视觉素材|科技感|科技风|太素|偏素|单调/i;
const REDESIGN_RE = /重新生成|重做|重绘|重画|重新设计|丰富|优化视觉|视觉升级|更有质感|高级感/i;

/** 追问轮次的配图预算：明确要图给足额度；重绘只补整套剩余额度；调色/微调等普通修改不生图 */
export function followupImageBudget(prompt: string, mode: 'full' | 'append' | 'replace', deckAiImages: number, pages: number): number {
  const deckMax = maxAutoImagesPerDeck();
  if (deckMax === 0 || NO_IMAGE_RE.test(prompt)) return 0;
  const perTurn = mode === 'replace' ? 1 : mode === 'append' ? Math.min(2, deckMax) : imageQuotaForPages(pages);
  if (WANT_IMAGE_RE.test(prompt)) return perTurn;
  if (mode === 'append' || REDESIGN_RE.test(prompt)) return Math.min(perTurn, Math.max(0, deckMax - deckAiImages));
  return 0;
}

/** 未配置生图模型时给用户的提示，避免悄悄退化成代码画图 */
export const NO_IMAGE_MODEL_NOTICE =
  '注意：尚未配置生图模型，本次没有 AI 配图，画面图形由代码绘制，质感有限。请到「模型与流程」编辑供应商，在模型列表中加入生图模型（Gemini 用 gemini-nano-banana-3，硅基流动用 Qwen/Qwen-Image）后重新生成。';

export function wantsNoImages(text: string): boolean {
  return NO_IMAGE_RE.test(text);
}

const LAYOUT_IMAGE_SCORE: Partial<Record<SlideContent['layout'], number>> = {
  'image-text': 4,
  section: 2,
  process: 2,
  cards: 2,
  quote: 1,
  bullets: 1,
};

/** 逐页生成时各次调用互相独立，因此由服务端按大纲确定哪些页配图：封面必配，其余按内容适配度选取并避免扎堆 */
export function planOutlineImagePages(outline: Outline): Set<number> {
  const total = outline.slides.length;
  const quota = imageQuotaForPages(total);
  const picked = new Set<number>();
  if (quota === 0 || total === 0) return picked;
  picked.add(0);
  const scored = outline.slides
    .map((s, i) => ({ i, score: (LAYOUT_IMAGE_SCORE[s.layout] ?? 0) + (/3D|立体|等距|插图|配图|实景|场景/i.test(s.visual ?? '') ? 3 : 0) }))
    .filter((x) => x.i > 0 && x.score > 0);
  while (picked.size < quota && scored.length) {
    const distance = (i: number) => Math.min(...[...picked].map((p) => Math.abs(p - i)));
    // 相邻页重罚，其余按与已选页的距离轻微加分，使配图在整套中分布均匀
    const rank = (x: { i: number; score: number }) => x.score + Math.min(distance(x.i), 4) * 0.5 - (distance(x.i) <= 1 ? 3 : 0);
    scored.sort((a, b) => rank(b) - rank(a) || a.i - b.i);
    picked.add(scored.shift()!.i);
  }
  return picked;
}

/** 早期预设里写死了构图和底栏，旧项目仍存着这些句子；取用时去掉，只保留配色、材质与气质 */
const PRESET_LAYOUT_RE = /构图|底栏/;

/** 项目所选的风格预设；首页把它接在用户原始需求后面一起存进 brief.requirements */
export function stylePresetOf(brief: Brief | null | undefined): string {
  const req = brief?.requirements ?? '';
  const at = req.indexOf('【视觉风格预设');
  if (at < 0) return '';
  return (req.slice(at).trim().match(/[^。]*。|[^。]+$/g) ?? [])
    .filter((x) => !PRESET_LAYOUT_RE.test(x))
    .join('')
    .slice(0, 2400);
}

/** 用户需求与风格预设分别限长，避免长需求把末尾的风格预设截掉 */
export function briefForCanvas(brief: Brief | null | undefined): string {
  const userPart = (brief?.requirements ?? '').split('【视觉风格预设')[0].trim();
  return [
    userPart ? `【用户原始需求（风格、受众与侧重点以此为准）】\n${userPart.slice(0, 1200)}` : '',
    brief?.styleDescription?.trim() ? `【用户指定风格】\n${brief.styleDescription.trim().slice(0, 600)}` : '',
    stylePresetOf(brief),
  ]
    .filter(Boolean)
    .join('\n\n');
}

const CORE_RULES = `你是顶级演示文稿视觉设计师。请根据用户需求与随附资料，生成高审美、细节精致、可直接投影和编辑的 HTML 演示幻灯片（1 页或多页）。
排版、配色、背景和内容结构由你自由发挥。
优先级：用户明确要求与所选母版 > 所选风格预设 > 以下默认规则。

【输出技术约定】
1. 每页一个独立根容器：
   <div class="slide-container" id="slide1" data-layout="版式名" style="width:1280px;height:720px;margin:0;box-sizing:border-box;overflow:hidden;position:relative;...">...</div>
   多页依次使用 id="slide1", id="slide2", ...；data-layout 用英文短语自拟，概括本页构图；封面、章节页、大字观点页、全幅图表页固定写 cover、section、statement、chart-full。
2. 所有可读文字放在 HTML 标签（h1/h2/h3/p/span/td/th 等）中，并给文本块加 contenteditable="true"。主标题用 h1；标题区用 <header>、页脚用 <footer> 包裹，没有可省略。
3. 优先使用内联 style。若附带 <style>，每条选择器必须以本页 id 开头（如 #slide3 .card），避免各页同名类互相覆盖。不要输出导航按钮或 <script>。
4. 可使用 Font Awesome 6 图标（如 <i class="fa-solid fa-gear"></i>），也可复用请求中列出的本地 /assets/... 图片 URL；严禁编造图片 URL 或引用外链图片。
5. 画面要能 1:1 导出为 PPTX：背景与填充只用纯色或 linear-gradient；不要使用 mix-blend-mode、filter、backdrop-filter、conic-gradient、伪元素（::before/::after）来承载可见内容；半透明用 rgba 颜色，不用容器 opacity；带底色的块和文字不要旋转；强调竖条用独立的窄 div，不要用单侧 border-left；环形图、折线图等用内联 <svg>。
6. 内联 <svg> 用于数据图表、连线箭头与扁平图形，内部不放文字（文字用 HTML 叠放，便于编辑），defs/gradient ID 加 s页码_ 前缀。严禁用 SVG 拼装 3D 或等距的实物场景，也严禁手绘卡通或低幼装饰。

【版面底线】
- 关键文字与信息元素距画布左右边缘 48–56px、上下边缘不少于 36px；页码、页脚可以更靠近底边，但不小于 20px。背景、主视觉和装饰可以贴边出血。
- 除有意的图文叠加外，不得重叠、截断或溢出。落笔前先估算各区块高度；放不下就删减文字或重新分区，不要缩小字号。
- 正文不小于 15px，辅助说明不小于 12px，文字与底色对比清楚。
- 相邻两页的版式尽量错开，避免通篇只用等宽白卡平铺。整套主色、字体和材质气质保持一致。

【内容底线】
- 没有依据的数字、客户、案例和上线状态不写，“100%”“零遗漏”这类绝对承诺也不写；计划中的能力不写成已实现；示意图和示例数据注明“示意”。
- 用听众看得懂的业务语言，缩写首次出现时解释一句。用户说不要、不讲的内容不出现，要求前后矛盾时以最后一次为准。`;

const REFERENCE_RULES = `【参考图】（要嵌入页面的产品截图、Logo 等素材图，以及所选母版不适用本节）
- 默认只吸收配色、材质、视觉层级和整体气质，结合本次内容重新设计，不照搬图中的模块、卡片数量和布局；标志性的主视觉保留同类造型，不要换成别的物体。
- 用户在本次需求里明确要求还原、复刻或按图中版式做时，才高保真还原其布局、视觉细节或内容。`;

const INTERACTION_RULES = `【Web 演示微交互】（只加用户要求的；原页面已有的要保留）
- 点击弹窗：目标元素加 data-pptw-modal-title="标题" data-pptw-modal="说明文字"；
- 页内 Tab：外层加 data-pptw-tab-group，按钮加 data-pptw-tab="k1"，内容区加 data-pptw-panel="k1"；
- 节点聚焦：外层加 data-pptw-focus-group，节点加 data-pptw-focus。`;

const OUTPUT_RULE = `严禁输出 Markdown 解释说明，直接输出包含 <div class="slide-container"...> 的 HTML 代码（可包裹在 \`\`\`html ... \`\`\` 中）。`;

// data-kind 的边缘处理与 hero-right 的贴边要求由 aiImageSlots.ts 按约定执行，改动时两边要一致
export const IMAGE_SLOT_PROTOCOL = `凡是 3D、立体、写实、实物或场景画面，一律放一个空的配图占位块，不要用 SVG 或 CSS 代替，系统会自动生成图片并填入：
<div data-ai-image="true" data-kind="类型" data-ratio="比例" data-icon="fa-solid fa-cubes" data-prompt="英文画面描述" style="position:absolute;left:Xpx;top:Ypx;width:Wpx;height:Hpx;"></div>
- data-kind：hero-right（封面右侧主视觉，左缘自动渐隐；必须贴满页面上、下、右三边，如 left:560px;top:0;width:720px;height:720px，data-ratio 用 1:1，并作为根容器的第一个子元素，让标题、页码叠在它上面）| isometric-white（单个 3D 主体，底色自动贴合页面并羽化四周）| banner-top（顶部横幅，下缘自动渐隐）| ambient-bg（淡背景，自动弱化，通常铺满全页；只占半边时内侧自动渐隐，不要再加色块、描边或分隔线）| illustration（带圆角的独立插图）。
- data-ratio：21:9、16:9、4:3、1:1 或 3:4，须与占位块宽高比一致。style 必须写死 position/left/top/width/height（像素数值）。
- data-prompt：40–80 个英文单词，依次写清主体与造型、材质、主色与强调色（取自本页配色）、光线与阴影、构图与留白。主体要与本页内容直接相关，不用空泛词；不写文字、标签、界面截图或人物肖像；整套保持同一材质与光线。用户通常只给主题，由你担任美术指导补全 data-prompt；用户、母版或风格预设已描述画面时以其为准。
- data-icon：一个贴合主题的 Font Awesome 类名，仅在生图失败时作兜底。
- 占位块内部必须为空，文字不要压在主体上。`;

const REFERENCE_IMAGE_RULE = `- 用户给了参考图时，封面的 data-prompt 先如实写出参考图主视觉的造型、材质、颜色、走向、位置与光线，让新图与它像同一系列，不写图中的文字。`;

const INTERACTION_RE = /弹窗|弹出|弹层|浮层|点击[^，。；\n]{0,8}(?:展开|查看|显示|详情|切换)|\btab\b|选项卡|标签页|节点(?:高亮|聚焦)|微交互|交互(?:效果|演示|动效|功能)|(?:加|带)(?:上|点|些|一些|入)?交互/i;

/** 用户提到弹窗、Tab、节点聚焦，或要重画的页面本来就带这些交互 */
export function needsInteraction(request: string, html = ''): boolean {
  return INTERACTION_RE.test(request) || /\sdata-pptw-(?:modal|tab|panel|focus)/.test(html);
}

/** 常驻规则 + 本次用得到的规则；没用到的不发，避免模型忙着逐条满足无关要求 */
export function buildSlideSystemPrompt(o: { maxImages: number; hasReference?: boolean; interactive?: boolean }): string {
  const imageSection =
    o.maxImages > 0
      ? [
          `【AI 配图占位】\n${IMAGE_SLOT_PROTOCOL}`,
          o.hasReference ? REFERENCE_IMAGE_RULE : '',
          `- 本次最多 ${o.maxImages} 个占位块，超出的会被移除：整套包含封面时封面必须放 1 个，其余给最需要画面的内容页，每页最多 1 个；图表页、表格页不放。`,
        ]
          .filter(Boolean)
          .join('\n')
      : '【配图】本次不使用 AI 配图：不要输出 data-ai-image 占位块或空白图片框，也不要用 SVG 模拟 3D 或写实画面；已有的 /assets/... 图片如用户未要求更换请原样保留。';
  return [CORE_RULES, o.hasReference ? REFERENCE_RULES : '', imageSection, o.interactive ? INTERACTION_RULES : '', OUTPUT_RULE].filter(Boolean).join('\n\n');
}
