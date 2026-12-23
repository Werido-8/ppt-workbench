/**
 * AI 评审单页：把页面截图交给视觉模型，同时发两次独立请求：
 * 一次按评审 Skill 查看得见的问题，一次以设计总监身份出美化方案（混在一起时模型只会挑小错）。
 * 只给建议，不改稿；是否修改由用户勾选后决定。
 */
import { chatJson, getLlm, type LlmUsage } from '../llm';
import { mergeUsages } from '../llmPricing';
import { resolveImageModel } from './imageGen';
import { canvasSkillBlock, skillInstructions } from '../registry';

export interface SlideReviewIssue {
  /** redesign：换构图；restyle：保留版式、整体调轻重；polish：局部提升；image：重新生成配图；其余为问题 */
  severity: 'high' | 'medium' | 'low' | 'redesign' | 'restyle' | 'polish' | 'image';
  title: string;
  detail: string;
  fix: string;
  /** 问题涉及的页面元素编号，由前端换算成真实位置 */
  targets?: string[];
  /** 没有对应元素时的目测范围 [上, 左, 下, 右]，千分比坐标 */
  box?: [number, number, number, number];
}

function parseBox(v: unknown): SlideReviewIssue['box'] {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  const [t, l, b, r] = v.map((n: number) => Math.max(0, Math.min(1000, Math.round(n))));
  return b - t >= 8 && r - l >= 8 ? [t, l, b, r] : undefined;
}

export interface SlideReview {
  summary: string;
  /** 美化建议在前，问题在后 */
  issues: SlideReviewIssue[];
  /** 两次请求中有一次没成功时，说明缺了哪部分 */
  missing?: 'design' | 'check';
}

type RawIssue = Partial<SlideReviewIssue>;
type RawCheck = { sawImage?: boolean; summary?: string; issues?: RawIssue[] };
type RawDesign = { sawImage?: boolean; look?: string; plan?: RawIssue & { kind?: string }; polish?: RawIssue[]; image?: RawIssue | null };

const RANK = { high: 0, medium: 1, low: 2 } as const;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const BLIND = '当前评审模型不支持看图，请在「模型与流程」里为“评审”换一个支持图片的模型';

/** 按二级标题取评审 Skill 的一部分 */
const skillSections = (want: (title: string) => boolean) =>
  skillInstructions('slide-design-review')
    .split(/^(?=## )/m)
    .filter((x) => x.startsWith('## ') && want(x.slice(3).split(/\r?\n/)[0]))
    .join('')
    .trim();

const checkPrompt = () => `你是企业汇报材料的设计评审专家。请看随附的 1280×720 页面截图，指出真正影响观感和理解的问题。

评审依据：
<skill id="slide-design-review">
${skillSections((t) => /^[一二三]、/.test(t))}
</skill>

${canvasSkillBlock('review')}

要求：
1. 只写截图里确实看得见的问题，说清位置；没有把握的不写，不为凑数挑刺。页面已经合格时 issues 返回空数组。
2. 最多 4 条，按影响从大到小排列；同类问题合并成一条。
3. 先查内容与排版错误（溢出、重叠、贴边、孤字换行、引线没指到对应部件、图文无关），再按「画面融合与样式」逐项看。整页好不好看、要不要换版式由另一位同事负责，这里不提。
4. fix 写成可以直接执行的修改动作（改哪里、改成什么），只给一个做法，不写“若…则…”“或…”；只针对本页，不要求更换或新增图片，不新增文字结论，不编造数据。图片生硬时用现有图片处理：靠文字一侧渐隐到页面底色、降低不透明度、去掉分隔线。
5. targets 填问题涉及的元素编号，从用户给出的元素清单里选，最多 6 个；只选真正有问题的元素，问题在文字就选文字，不选它外层的区块。清单里确实没有对应元素时才改填 box（[上, 左, 下, 右]，0～1000）。涉及全页的问题两者都省略。编号不要写进 title、detail、fix。
6. 使用简体中文，写给不懂设计的人看：每条只说一件事，不堆多个并列要求。

输出严格 JSON：{"sawImage":true,"summary":"一句话总评，30 字以内","issues":[{"severity":"high|medium|low","title":"12 字以内","detail":"位置与现象，40 字以内","fix":"修改动作，50 字以内","targets":["E1"]}]}
如果你没有收到或无法查看图片，只返回 {"sawImage":false}。`;

/** 有生图模型时才让评审提换图，避免给出做不到的建议 */
const IMAGE_ADVICE = `7. image：判断这一页的画面素材要不要换成一张新生成的图。值得换的情况：配图和内容对不上、看不出在讲什么；画面廉价、杂乱、变形或有错字；风格和整套不一致；封面、章节页的主视觉只是随手画的线条图形，撑不起场面。多数页面不需要，不需要就填 null；只是颜色深、边缘硬，用 plan 或 polish 处理，不换图。
   - 用户提供的图片（产品截图、Logo、现场照片）和承载信息的图示（流程图、架构图、图表）不能换。
   - fix 写清：新图画什么（主体、造型、材质、颜色、光线），为什么贴合本页内容，放在哪里、占多大，替换掉现在的哪个图。画面里不要文字、界面截图和人物肖像。targets 填被替换的元素编号。`;

const designPrompt = (canImage: boolean) => `你是给企业做重要汇报材料的设计总监。随附一页 1280×720 的页面截图，你要让它明显更好看、更容易看懂。找错字、断行、对齐由另一位同事负责，你不管。

${skillSections((t) => t.startsWith('美化方案'))}

做法：
1. 先看画面：眼睛第一下落在哪里？按内容它应该落在哪里？最拖后腿的是哪一点？写进 look。
2. 拿同样的内容比较两种处理：保留版式、整体调整轻重（restyle），或换一种更能说出内容关系的构图（redesign）。选改完提升更大的一种写成 plan。每页都要给 plan，已经不错的页面也要指出怎样更进一步。
3. plan.fix 写成设计师照着就能画的说明，依次交代：主角是什么、放哪里、占多大；其余内容怎么围绕它排；深色和强调色各留在哪；去掉哪些元素。用具体位置、比例、像素或颜色，只给一个方案，不写“若…则…”“或…”，不写“更高级”“优化层次”这类空话。
4. polish 给 0～2 条局部提升，在保留现有版式的前提下也值得单独做，要一眼能看出区别；没有就给空数组。targets 从元素清单里选，编号不要写进文字。
5. 只能用页面上已有的文字、数据、例子和图片，不增删事实，不改变原有的关系和箭头含义，plan 和 polish 里不要求新图片。沿用整套的主色、字体和页眉页脚。页面会导出为 PPTX，不用滤镜、混合模式和毛玻璃。
6. 使用简体中文，写给不懂设计的人也能看懂。${canImage ? `\n${IMAGE_ADVICE}` : ''}

输出严格 JSON：{"sawImage":true,"look":"现在第一眼看到什么、问题出在哪，40 字以内","plan":{"kind":"redesign|restyle","title":"14 字以内，说出改成什么样","detail":"改完观众会有什么不同感受，40 字以内","fix":"150～260 字"},"polish":[{"title":"12 字以内","detail":"改后的效果，30 字以内","fix":"修改动作，80 字以内","targets":["E1"]}]${canImage ? ',"image":null 或 {"title":"12 字以内，说出换成什么图","detail":"现在的图哪里不合适，40 字以内","fix":"60～140 字","targets":["E1"]}' : ''}}
如果你没有收到或无法查看图片，只返回 {"sawImage":false}。`;

export async function reviewCanvasSlide(opts: {
  imageBase64: string;
  mimeType: string;
  pageNumber: number;
  total: number;
  deckTitle: string;
  /** 浏览器几何自检已发现的问题，供核对 */
  knownIssues?: string[];
  /** 页面元素清单（编号、类型、文字、位置、样式） */
  elements?: { id: string; kind: string; text: string; box: number[]; style?: string }[];
  /** 本页图片来源说明，只在能生图时使用 */
  imageNote?: string;
  signal?: AbortSignal;
}): Promise<{ review: SlideReview; model: string; usage?: LlmUsage }> {
  const llm = getLlm('review');
  if (!llm) throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  const canImage = Boolean(resolveImageModel());
  let usage: LlmUsage | undefined;
  const ask = <T extends { sawImage?: boolean }>(system: string, withStyle: boolean, validate: (v: T) => string | null, temperature: number) =>
    chatJson<T>(
      llm,
      [
        { role: 'system', content: system },
        {
          role: 'user',
          content: `演示文稿：${opts.deckTitle}\n当前是第 ${opts.pageNumber} 页，共 ${opts.total} 页。${
            !withStyle && opts.knownIssues?.length ? `\n程序测量发现（请结合截图核对）：${opts.knownIssues.join('；')}` : ''
          }${withStyle && canImage && opts.imageNote ? `\n${opts.imageNote}` : ''}${
            opts.elements?.length
              ? `\n\n元素清单（编号 类型 位置[上,左,下,右] ${withStyle ? '样式 ' : ''}文字）：\n${opts.elements
                  .map((e) => `${e.id} ${e.kind} [${e.box.join(',')}] ${withStyle && e.style ? `{${e.style}} ` : ''}${e.text}`)
                  .join('\n')}`
              : ''
          }`,
          images: [{ mimeType: opts.mimeType, dataBase64: opts.imageBase64, label: `第 ${opts.pageNumber} 页截图` }],
        },
      ],
      (v) => (v?.sawImage === false ? null : validate(v)),
      { temperature, maxTokens: 4000, signal: opts.signal, onUsage: (u) => (usage = mergeUsages(usage ? [usage, u] : [u])) },
    );

  const [check, design] = await Promise.allSettled([
    ask<RawCheck>(checkPrompt(), false, (v) => (v && typeof v.summary === 'string' && Array.isArray(v.issues) ? null : '缺少 summary 或 issues'), 0.2),
    ask<RawDesign>(designPrompt(canImage), true, (v) => (str(v?.plan?.title, 1) && str(v?.plan?.fix, 1) ? null : '缺少 plan.title 或 plan.fix'), 0.6),
  ]);
  opts.signal?.throwIfAborted();
  if ([check, design].some((r) => r.status === 'fulfilled' && r.value.sawImage === false)) throw new Error(BLIND);
  if (check.status === 'rejected' && design.status === 'rejected') throw check.reason;
  const found = check.status === 'fulfilled' ? check.value : undefined;
  const idea = design.status === 'fulfilled' ? design.value : undefined;

  const known = new Set(opts.elements?.map((e) => e.id));
  const clean = (list: unknown, max: number, kind?: 'redesign' | 'restyle' | 'polish' | 'image') =>
    (Array.isArray(list) ? (list as RawIssue[]) : [])
      .map((x) => ({
        severity: kind ?? (x?.severity && x.severity in RANK ? (x.severity as keyof typeof RANK) : ('medium' as const)),
        title: str(x?.title, 40),
        detail: str(x?.detail, 300),
        fix: str(x?.fix, 700),
        targets: [...new Set(Array.isArray(x?.targets) ? x.targets : [])].filter((t) => known.has(t)).slice(0, 6),
        box: parseBox(x?.box),
      }))
      .filter((x) => x.title && x.fix)
      .sort((a, b) => (kind ? 0 : RANK[a.severity as keyof typeof RANK] - RANK[b.severity as keyof typeof RANK]))
      .slice(0, max);
  const issues = [
    ...clean([idea?.plan], 1, idea?.plan?.kind === 'redesign' ? 'redesign' : 'restyle'),
    ...clean(idea?.polish, 2, 'polish'),
    ...(canImage ? clean([idea?.image], 1, 'image') : []),
    ...clean(found?.issues, 5),
  ];
  return {
    review: {
      summary: str(idea?.look, 200) || str(found?.summary, 200),
      issues,
      ...(!idea ? { missing: 'design' as const } : !found ? { missing: 'check' as const } : {}),
    },
    model: llm.label,
    ...(usage ? { usage } : {}),
  };
}
