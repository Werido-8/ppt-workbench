/**
 * 模型 Token 用量拆解与费用估算（仅用于前端展示，按官方 Paid Tier 公开单价估算，不含税费/汇率浮动）。
 * 严格规避 3 个计费常见误区：
 * 1. 缓存 token 不重复计费：uncachedInput = max(promptTokens - cachedTokens, 0)
 * 2. 思考 token（thoughtsTokenCount）按文字输出单价单独计入
 * 3. 生图模型从 candidatesTokensDetails 拆分 modality === 'IMAGE' 按图片输出单价结算
 */

export interface LlmUsage {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  textOutputTokens: number;
  imageOutputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  /** 估算美元成本（保留 6 位小数）；若当前模型未收录单价则为 null */
  estimatedCostUsd: number | null;
  pricingMatched: boolean;
}

export interface ModelPricingRate {
  /** 输入单价（美元 / 百万 tokens） */
  in: number;
  /** 缓存读取单价（美元 / 百万 tokens） */
  cache: number;
  /** 文字与思考输出单价（美元 / 百万 tokens） */
  out: number;
  /** 图片输出单价（美元 / 百万 tokens） */
  imgOut: number;
}

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
  candidatesTokensDetails?: { modality?: string; tokenCount?: number }[];
}

export interface OpenAiUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

export interface AnthropicUsagePayload {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

/** 标准化模型 ID（去除 providerId: 与 models/ 前缀，统一小写） */
export function normalizeModelId(model: string): string {
  const raw = model.includes(':') ? model.slice(model.indexOf(':') + 1) : model;
  return raw.replace(/^models\//i, '').trim().toLowerCase();
}

/** 查找模型单价（美元 / 百万 tokens）；支持 gemini-3.8-flash 2027-01-01 调价规则 */
export function lookupModelPricing(model: string, now: Date = new Date()): ModelPricingRate | null {
  const id = normalizeModelId(model);
  if (!id) return null;

  if (
    id === 'gemini-helium' ||
    id.startsWith('gemini-helium-') ||
    id === 'gemini-4-helium' ||
    id.startsWith('gemini-4-helium-')
  ) {
    return { in: 1.5, cache: 0.075, out: 7.5, imgOut: 0 };
  }
  if (
    id === 'gemini-hydrogen' ||
    id.startsWith('gemini-hydrogen-') ||
    id === 'gemini-4-hydrogen' ||
    id.startsWith('gemini-4-hydrogen-')
  ) {
    return { in: 2.0, cache: 0.2, out: 12.0, imgOut: 0 };
  }
  if (
    id === 'gemini-3.5-flash-lite' ||
    id.startsWith('gemini-3.5-flash-lite-') ||
    id === 'gemini-3.1-flash-lite' ||
    id.startsWith('gemini-3.1-flash-lite-')
  ) {
    return { in: 0.3, cache: 0.03, out: 2.5, imgOut: 0 };
  }
  if (id === 'gemini-3.8-flash' || id.startsWith('gemini-3.8-flash-')) {
    const is2027OrLater = now.getTime() >= Date.UTC(2027, 0, 1);
    return is2027OrLater
      ? { in: 1.5, cache: 0.15, out: 7.5, imgOut: 0 }
      : { in: 0.75, cache: 0.075, out: 3.75, imgOut: 0 };
  }
  if (id === 'gemini-nano-banana-3' || id.startsWith('gemini-nano-banana-3-')) {
    return { in: 1.5, cache: 1.5, out: 7.5, imgOut: 30.0 };
  }
  if (id === 'gemini-2.5-flash' || id.startsWith('gemini-2.5-flash-preview')) {
    return { in: 0.3, cache: 0.03, out: 2.5, imgOut: 0 };
  }
  if (id === 'gemini-2.5-pro' || id.startsWith('gemini-2.5-pro-preview')) {
    return { in: 1.25, cache: 0.125, out: 10.0, imgOut: 0 };
  }
  // 常见 OpenAI 兼容 / DeepSeek / 硅基流动主流模型公开单价参考（美元 / 百万 tokens）
  if (id === 'deepseek-chat' || id.includes('deepseek-v3')) {
    return { in: 0.27, cache: 0.07, out: 1.1, imgOut: 0 };
  }
  if (id === 'deepseek-reasoner' || id.includes('deepseek-r1')) {
    return { in: 0.55, cache: 0.14, out: 2.19, imgOut: 0 };
  }
  if (id.includes('qwen2.5-72b') || id.includes('qwen3-235b')) {
    return { in: 0.56, cache: 0.56, out: 0.56, imgOut: 0 };
  }
  if (id.includes('qwen2.5-7b') || id.includes('qwen3-8b')) {
    return { in: 0.07, cache: 0.07, out: 0.07, imgOut: 0 };
  }
  return null;
}

export function calcEstimatedCostUsd(
  model: string,
  counts: {
    promptTokens: number;
    cachedTokens: number;
    textOutputTokens: number;
    imageOutputTokens: number;
    thoughtTokens: number;
  },
  now: Date = new Date(),
): { estimatedCostUsd: number | null; pricingMatched: boolean } {
  const rate = lookupModelPricing(model, now);
  if (!rate) return { estimatedCostUsd: null, pricingMatched: false };

  const uncachedIn = Math.max(counts.promptTokens - counts.cachedTokens, 0);
  const cost =
    (uncachedIn * rate.in +
      counts.cachedTokens * rate.cache +
      (counts.textOutputTokens + counts.thoughtTokens) * rate.out +
      counts.imageOutputTokens * rate.imgOut) /
    1_000_000;

  return {
    estimatedCostUsd: Math.round(cost * 1_000_000) / 1_000_000,
    pricingMatched: true,
  };
}

export function buildGeminiUsage(model: string, meta: GeminiUsageMetadata | null | undefined, now: Date = new Date()): LlmUsage | null {
  if (!meta) return null;
  const promptTokens = Number(meta.promptTokenCount) || 0;
  const cachedTokens = Number(meta.cachedContentTokenCount) || 0;
  const candTokens = Number(meta.candidatesTokenCount) || 0;
  const thoughtTokens = Number(meta.thoughtsTokenCount) || 0;

  let imageOutputTokens = 0;
  for (const d of meta.candidatesTokensDetails ?? []) {
    if (String(d?.modality ?? '').toUpperCase() === 'IMAGE') {
      imageOutputTokens += Number(d?.tokenCount) || 0;
    }
  }
  const textOutputTokens = Math.max(candTokens - imageOutputTokens, 0);
  const totalTokens = Number(meta.totalTokenCount) || promptTokens + candTokens + thoughtTokens;
  if (totalTokens <= 0 && promptTokens <= 0 && candTokens <= 0 && thoughtTokens <= 0) return null;

  const { estimatedCostUsd, pricingMatched } = calcEstimatedCostUsd(
    model,
    { promptTokens, cachedTokens, textOutputTokens, imageOutputTokens, thoughtTokens },
    now,
  );

  return {
    model: normalizeModelId(model) || model,
    promptTokens,
    cachedTokens,
    textOutputTokens,
    imageOutputTokens,
    thoughtTokens,
    totalTokens,
    estimatedCostUsd,
    pricingMatched,
  };
}

/**
 * 合并同一次操作中的多笔用量（如 1 次文本排版 + N 张配图）。
 * 任一笔未收录单价时总价记为 null，避免把部分费用当成总费用展示。
 */
export function mergeUsages(parts: (LlmUsage | null | undefined)[]): LlmUsage | undefined {
  const list = parts.filter((u): u is LlmUsage => !!u);
  if (list.length <= 1) return list[0];
  const sum = (pick: (u: LlmUsage) => number) => list.reduce((acc, u) => acc + pick(u), 0);
  const counts = new Map<string, number>();
  for (const u of list) counts.set(u.model, (counts.get(u.model) ?? 0) + 1);
  const priced = list.every((u) => u.estimatedCostUsd !== null);
  return {
    model: [...counts].map(([m, n]) => (n > 1 ? `${m} ×${n}` : m)).join(' + '),
    promptTokens: sum((u) => u.promptTokens),
    cachedTokens: sum((u) => u.cachedTokens),
    textOutputTokens: sum((u) => u.textOutputTokens),
    imageOutputTokens: sum((u) => u.imageOutputTokens),
    thoughtTokens: sum((u) => u.thoughtTokens),
    totalTokens: sum((u) => u.totalTokens),
    estimatedCostUsd: priced ? Math.round(sum((u) => u.estimatedCostUsd ?? 0) * 1_000_000) / 1_000_000 : null,
    pricingMatched: priced,
  };
}

export function buildOpenAiUsage(model: string, usage: OpenAiUsagePayload | null | undefined, now: Date = new Date()): LlmUsage | null {
  if (!usage) return null;
  const promptTokens = Number(usage.prompt_tokens) || 0;
  const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens) || 0;
  const completionTokens = Number(usage.completion_tokens) || 0;
  const thoughtTokens = Number(usage.completion_tokens_details?.reasoning_tokens) || 0;
  const textOutputTokens = Math.max(completionTokens - thoughtTokens, 0);
  const totalTokens = Number(usage.total_tokens) || promptTokens + completionTokens;
  if (totalTokens <= 0 && promptTokens <= 0 && completionTokens <= 0) return null;

  const { estimatedCostUsd, pricingMatched } = calcEstimatedCostUsd(
    model,
    { promptTokens, cachedTokens, textOutputTokens, imageOutputTokens: 0, thoughtTokens },
    now,
  );

  return {
    model: normalizeModelId(model) || model,
    promptTokens,
    cachedTokens,
    textOutputTokens,
    imageOutputTokens: 0,
    thoughtTokens,
    totalTokens,
    estimatedCostUsd,
    pricingMatched,
  };
}

export function buildAnthropicUsage(model: string, usage: AnthropicUsagePayload | null | undefined, now: Date = new Date()): LlmUsage | null {
  if (!usage) return null;
  const uncached = Number(usage.input_tokens) || 0;
  const cachedTokens = Number(usage.cache_read_input_tokens) || 0;
  const promptTokens = uncached + cachedTokens;
  const textOutputTokens = Number(usage.output_tokens) || 0;
  const totalTokens = promptTokens + textOutputTokens;
  if (totalTokens <= 0) return null;

  const { estimatedCostUsd, pricingMatched } = calcEstimatedCostUsd(
    model,
    { promptTokens, cachedTokens, textOutputTokens, imageOutputTokens: 0, thoughtTokens: 0 },
    now,
  );

  return {
    model: normalizeModelId(model) || model,
    promptTokens,
    cachedTokens,
    textOutputTokens,
    imageOutputTokens: 0,
    thoughtTokens: 0,
    totalTokens,
    estimatedCostUsd,
    pricingMatched,
  };
}
