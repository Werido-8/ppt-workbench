/**
 * AI 评审单页：把页面截图交给视觉模型，按「汇报页面设计评审」Skill 找出看得见的问题。
 * 只给建议，不改稿；是否修复由用户勾选后决定。
 */
import { chatJson, getLlm, type LlmUsage } from '../llm';
import { mergeUsages } from '../llmPricing';
import { canvasSkillBlock, skillInstructions } from '../registry';

export interface SlideReviewIssue {
  /** redesign：建议整页换构图；polish：没有错，但可以更精致 */
  severity: 'high' | 'medium' | 'low' | 'redesign' | 'polish';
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
  issues: SlideReviewIssue[];
}

type RawIssue = Partial<SlideReviewIssue>;
type RawReview = Partial<SlideReview> & { sawImage?: boolean; redesign?: RawIssue | null; polish?: RawIssue[] };

const RANK = { high: 0, medium: 1, low: 2, redesign: 3, polish: 4 } as const;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export async function reviewCanvasSlide(opts: {
  imageBase64: string;
  mimeType: string;
  pageNumber: number;
  total: number;
  deckTitle: string;
  /** 浏览器几何自检已发现的问题，供核对 */
  knownIssues?: string[];
  /** 页面元素清单（编号、类型、文字、位置） */
  elements?: { id: string; kind: string; text: string; box: number[] }[];
  signal?: AbortSignal;
}): Promise<{ review: SlideReview; model: string; usage?: LlmUsage }> {
  const llm = getLlm('review');
  if (!llm) throw new Error('未配置大模型，请先在「模型与流程」页面配置 API Key 与默认模型');
  let usage: LlmUsage | undefined;
  const raw = await chatJson<RawReview>(
    llm,
    [
      {
        role: 'system',
        content: `你是企业汇报材料的设计评审专家。请看随附的 1280×720 页面截图，指出真正影响观感和理解的问题。

评审依据：
<skill id="slide-design-review">
${skillInstructions('slide-design-review')}
</skill>

${canvasSkillBlock('revise')}

要求：
1. 只写截图里确实看得见的问题，说清位置；没有把握的不写，不为凑数挑刺。页面已经合格时 issues 返回空数组。
2. 最多 5 条，按影响从大到小排列；同类问题合并成一条。
3. 先查内容与排版错误（溢出、重叠、贴边、孤字换行、引线没指到对应部件、图文无关、重点不明显），再按「画面融合与样式」逐项看，尤其是图片边缘是否一刀切、是否过重。
4. fix 写成可以直接执行的修改动作（改哪里、改成什么），只针对本页，不要求更换或新增图片，不编造数据。图片生硬时用现有图片处理：靠文字一侧渐隐到页面底色、降低不透明度、去掉分隔线。
5. targets 填问题涉及的元素编号，从用户给出的元素清单里选，最多 6 个；只选真正有问题的元素，问题在文字就选文字，不选它外层的区块。清单里确实没有对应元素时才改填 box（[上, 左, 下, 右]，0～1000）。涉及全页的问题两者都省略。编号不要写进 title、detail、fix。
6. 使用简体中文，写给不懂设计的人看：每条只说一件事，不堆多个并列要求。
7. issues 只放问题。另外以设计总监的眼光，按「审美与提升」判断这页好不好看，不要因为没有错误就放过平庸的构图：
   - redesign：构图平庸时给一条整页重排方案，fix 写清主角是什么、放在哪里、占多大、其余内容怎么围绕它、去掉哪些元素；构图已经出色时填 null。
   - polish：1～3 条细节提升，挑对观感影响最大的，不和 issues、redesign 重复；写明改哪个元素、改成什么（给出倍数、像素或颜色）。
   两者都沿用整套的主色与页眉页脚，不增删事实和数据，不用滤镜和混合模式；不写“更高级”“优化层次”这类没有动作的话。

输出严格 JSON：{"sawImage":true,"summary":"一句话总评，30 字以内","issues":[{"severity":"high|medium|low","title":"12 字以内","detail":"位置与现象，40 字以内","fix":"修改动作，50 字以内","targets":["E1"]}],"redesign":{"title":"12 字以内","detail":"现在为什么平庸，40 字以内","fix":"重排方案，120 字以内"},"polish":[{"title":"12 字以内","detail":"改后的效果，40 字以内","fix":"修改动作，60 字以内","targets":["E1"]}]}
如果你没有收到或无法查看图片，只返回 {"sawImage":false}。`,
      },
      {
        role: 'user',
        content: `演示文稿：${opts.deckTitle}\n当前是第 ${opts.pageNumber} 页，共 ${opts.total} 页。${
          opts.knownIssues?.length ? `\n程序测量发现（请结合截图核对）：${opts.knownIssues.join('；')}` : ''
        }${
          opts.elements?.length
            ? `\n\n元素清单（编号 类型 位置[上,左,下,右] 文字）：\n${opts.elements.map((e) => `${e.id} ${e.kind} [${e.box.join(',')}] ${e.text}`).join('\n')}`
            : ''
        }`,
        images: [{ mimeType: opts.mimeType, dataBase64: opts.imageBase64, label: `第 ${opts.pageNumber} 页截图` }],
      },
    ],
    (v) => (v?.sawImage === false || (v && typeof v.summary === 'string' && Array.isArray(v.issues)) ? null : '缺少 summary 或 issues'),
    { temperature: 0.2, maxTokens: 4000, signal: opts.signal, onUsage: (u) => (usage = mergeUsages([usage, u])) },
  );
  if (raw.sawImage === false) throw new Error('当前评审模型不支持看图，请在「模型与流程」里为“评审”换一个支持图片的模型');

  const known = new Set(opts.elements?.map((e) => e.id));
  const clean = (list: unknown, max: number, kind?: 'redesign' | 'polish') =>
    (Array.isArray(list) ? (list as RawIssue[]) : [])
      .map((x) => ({
        severity: kind ?? (x?.severity && x.severity in RANK ? x.severity : ('medium' as const)),
        title: str(x?.title, 40),
        detail: str(x?.detail, 300),
        fix: str(x?.fix, 400),
        targets: [...new Set(Array.isArray(x?.targets) ? x.targets : [])].filter((t) => known.has(t)).slice(0, 6),
        box: parseBox(x?.box),
      }))
      .filter((x) => x.title && x.fix)
      .sort((a, b) => RANK[a.severity] - RANK[b.severity])
      .slice(0, max);
  // 前端按此顺序分组：问题在前，提升建议在后
  const issues = [...clean(raw.issues, 5), ...clean([raw.redesign], 1, 'redesign'), ...clean(raw.polish, 3, 'polish')];
  return {
    review: {
      summary: str(raw.summary, 200),
      issues,
    },
    model: llm.label,
    ...(usage ? { usage } : {}),
  };
}
