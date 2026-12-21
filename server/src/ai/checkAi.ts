/**
 * AI 深度质量检查：上下文错别字/别字识别、病句冗余、前后口径/数据一致性核查。
 * 返回结构化 Issue（附带可一键替换的 fix: { before, after }），不直接修改文档。
 */
import { z } from 'zod';
import type { Deck, Issue } from '@pptw/core';
import { chatJson, getLlm } from '../llm';

const AiIssueSchema = z.object({
  slideId: z.string(),
  slideIndex: z.coerce.number().int().min(0),
  elementId: z.string().optional().nullable().transform((v) => v ?? undefined),
  severity: z.enum(['high', 'medium', 'low']).default('medium'),
  code: z.enum(['typo', 'consistency', 'readability', 'placeholder', 'missing-notes']).default('typo'),
  message: z.string().min(1),
  fix: z
    .object({
      before: z.string().min(1),
      after: z.string(),
    })
    .optional()
    .nullable()
    .transform((v) => v ?? undefined),
});

const AiCheckResponseSchema = z.object({
  issues: z.array(AiIssueSchema).default([]),
});

export async function checkDeckWithAi(deck: Deck): Promise<Issue[]> {
  const llm = getLlm('review') ?? getLlm('default');
  if (!llm) {
    throw new Error('未配置大模型，请先在「模型与流程」页面配置模型后使用 AI 深度检查');
  }

  const digest = deck.slides.map((s, slideIndex) => ({
    slideId: s.id,
    slideIndex,
    layout: s.layout,
    notes: s.notes?.slice(0, 300),
    texts: s.elements
      .filter((e) => (e.type === 'text' || e.type === 'shape') && Boolean((e as { text?: string }).text?.trim()))
      .map((e) => ({
        elementId: e.id,
        role: e.role,
        text: (e as { text: string }).text.slice(0, 600),
      })),
  }));

  const res = await chatJson<z.infer<typeof AiCheckResponseSchema>>(
    llm,
    [
      {
        role: 'system',
        content: `你是企业级 PPT 质量与错别字检查专家。请通读整份 PPT 所有页面文本与演讲稿备注，重点排查以下真实问题（禁止吹毛求疵或对合理设计风格误报）：
1. "typo"（错别字 / 同音别字 / 英文拼写 / 的得地误用 / 多字漏字）：必须提供精确可替换的 "fix": {"before": "原错词", "after": "正确词"}。
2. "consistency"（前后数据/年份/名称/目录与正文数量口径不一致）：例如封面写2026正文写2024、目录4章正文只有3章、百分比或项目名称前后矛盾。
3. "readability"（明显语病、重复半句、或未改写的英文/口语占位）：如能给出明确修改，也提供 "fix": {"before": "原片段", "after": "修改后"}。
4. "placeholder"（隐蔽未替换模板示例词或待填文本）。

输出严格 JSON：{"issues":[{"slideId":"...","slideIndex":0,"elementId":"...","severity":"high|medium|low","code":"typo|consistency|readability|placeholder","message":"中文问题描述","fix":{"before":"...","after":"..."}}]}
若未发现上述问题，返回 {"issues":[]}。`,
      },
      {
        role: 'user',
        content: `演示标题：${deck.title}\n页面内容清单：\n${JSON.stringify(digest)}`,
      },
    ],
    (v) => {
      const r = AiCheckResponseSchema.safeParse(v);
      return r.success ? null : r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    },
    { temperature: 0.2, maxTokens: 4000 },
  );

  const parsed = AiCheckResponseSchema.parse(res);
  const slideMap = new Map(deck.slides.map((s, idx) => [s.id, { slide: s, idx }]));

  const out: Issue[] = [];
  for (const it of parsed.issues) {
    const matched = slideMap.get(it.slideId) ?? (deck.slides[it.slideIndex] ? { slide: deck.slides[it.slideIndex], idx: it.slideIndex } : undefined);
    if (!matched) continue;
    const validEl = it.elementId ? matched.slide.elements.find((e) => e.id === it.elementId) : undefined;
    out.push({
      slideId: matched.slide.id,
      slideIndex: matched.idx,
      ...(validEl ? { elementId: validEl.id } : {}),
      severity: it.severity,
      code: it.code,
      message: it.message,
      ...(it.fix ? { fix: it.fix } : {}),
    });
  }
  return out;
}
