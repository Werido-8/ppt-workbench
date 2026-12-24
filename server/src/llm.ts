/**
 * 模型适配层：完全由页面配置与持久化（storage/models.json），不内置预设供应商，无离线模式开关。
 * 支持 OpenAI 兼容接口（硅基流动 / DeepSeek / 通义千问 / 智谱 / OpenAI / Ollama 等）与 Anthropic Messages API。
 * API 密钥仅保存在服务端配置或环境变量中，绝不明文下发至浏览器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { MODEL_CONFIG_FILE } from './config';
import { formatFetchError, proxyFetch } from './httpProxy';
import { recordUsage } from './usage';
import {
  buildAnthropicUsage,
  buildGeminiUsage,
  buildOpenAiUsage,
  type AnthropicUsagePayload,
  type GeminiUsageMetadata,
  type LlmUsage,
  type OpenAiUsagePayload,
} from './llmPricing';

export type { LlmUsage };

/** 每次拿到用量都先记账，再告诉调用方 */
function report(o: ChatOpts, model: string, u: LlmUsage | null) {
  recordUsage('text', model, u);
  if (u) o.onUsage?.(u);
}

export type Task = 'default' | 'outline' | 'generate' | 'edit' | 'review' | 'style';
export type ReasoningEffort = 'auto' | 'none' | 'low' | 'medium' | 'high';

export interface ProviderConfig {
  id: string;
  name?: string;
  type: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  /** 服务端存储的 API 密钥（由页面配置写入 storage/models.json，返回前端时严格脱敏） */
  apiKey?: string | null;
  /** 可选环境变量名（优先读取 apiKey，其次读取该环境变量） */
  apiKeyEnv?: string | null;
  /** 是否为免密本地接口（如本机 Ollama / vLLM） */
  noAuth?: boolean;
  models: string[];
  jsonMode?: boolean; // 是否支持 response_format: json_object
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface ModelConfig {
  providers: ProviderConfig[];
  routing: Partial<Record<Task | 'image', string>>; // "providerId:model"；image 另可取 'off'（关闭自动配图）
  /** 主力模型的推理能力，也是其他环节的默认值 */
  reasoningEffort?: ReasoningEffort;
  /** 按环节单独指定推理能力，未设置时跟随 reasoningEffort */
  efforts?: Partial<Record<Task, ReasoningEffort>>;
}

export interface ImagePart {
  mimeType: string;
  dataBase64: string;
  label?: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ImagePart[];
}

export interface ChatOpts {
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  onChunk?: (delta: string, kind: 'thought' | 'text', reset?: boolean) => void;
  onUsage?: (usage: LlmUsage) => void;
  /** 输出因达到 token 上限被截断时回调（正文不完整） */
  onTruncated?: () => void;
}

export interface LlmClient {
  label: string; // "siliconflow:Qwen/Qwen2.5-72B-Instruct"
  chat(messages: ChatMessage[], opts?: ChatOpts): Promise<string>;
}

let cached: { file: string; mtime: number; cfg: ModelConfig } | null = null;

function emptyConfig(): ModelConfig {
  return { providers: [], routing: {} };
}

export function loadModelConfig(): ModelConfig {
  if (!fs.existsSync(MODEL_CONFIG_FILE)) {
    if (process.env.PPTW_MODEL_CONFIG) {
      throw new Error(`模型配置文件不存在：${path.basename(MODEL_CONFIG_FILE)}（检查 PPTW_MODEL_CONFIG）`);
    }
    return emptyConfig();
  }
  const st = fs.statSync(MODEL_CONFIG_FILE);
  if (!cached || cached.file !== MODEL_CONFIG_FILE || cached.mtime !== st.mtimeMs) {
    const raw = JSON.parse(fs.readFileSync(MODEL_CONFIG_FILE, 'utf8')) as Partial<ModelConfig>;
    cached = {
      file: MODEL_CONFIG_FILE,
      mtime: st.mtimeMs,
      cfg: {
        providers: Array.isArray(raw.providers) ? raw.providers : [],
        routing: raw.routing && typeof raw.routing === 'object' ? raw.routing : {},
        reasoningEffort: raw.reasoningEffort ?? 'auto',
        efforts: raw.efforts && typeof raw.efforts === 'object' ? raw.efforts : {},
      },
    };
  }
  return cached.cfg;
}

function saveModelConfig(cfg: ModelConfig): void {
  fs.mkdirSync(path.dirname(MODEL_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(MODEL_CONFIG_FILE, JSON.stringify(cfg, null, 2));
  const st = fs.statSync(MODEL_CONFIG_FILE);
  cached = { file: MODEL_CONFIG_FILE, mtime: st.mtimeMs, cfg };
}

function maskKey(raw: string): string {
  const s = raw.trim();
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

/** 转发地址的路径里带着访问密钥，等同于密码：只给页面看开头和结尾。公开的官方地址原样返回 */
export function maskBaseUrl(raw: string, type: ProviderConfig['type']): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return '••••••';
  }
  const secret = u.pathname.split('/').some((s) => s.length >= 16) || !!u.search || !!u.username || !!u.password;
  const relay = type === 'gemini' && u.hostname !== 'generativelanguage.googleapis.com';
  if (!secret && !relay) return raw;
  const last = u.pathname.split('/').filter(Boolean).at(-1) ?? '';
  return `${u.protocol}//${u.host.slice(0, 12)}••••••${last && last.length < 16 ? `/${last}` : ''}`;
}

/** 页面没改地址时会把打码后的地址原样传回，这里换回已保存的完整地址 */
function resolveBaseUrl(input: string, existing?: ProviderConfig): string {
  if (!input.includes('•')) return input;
  if (existing && input.trim() === maskBaseUrl(existing.baseUrl, existing.type)) return existing.baseUrl;
  throw new Error('请填写完整的 Base URL，或留空沿用原地址');
}

function keyFor(p: ProviderConfig): string | null {
  if (p.apiKey && p.apiKey.trim()) return p.apiKey.trim();
  if (p.apiKeyEnv) {
    const k = process.env[p.apiKeyEnv];
    if (k && k.trim()) return k.trim();
  }
  if (p.noAuth) return '';
  return null;
}

export function getRouting(): ModelConfig['routing'] {
  return { ...loadModelConfig().routing };
}

export function getEfforts(): Partial<Record<Task, ReasoningEffort>> {
  return { ...loadModelConfig().efforts };
}

export function getReasoningEffort(): ReasoningEffort {
  return loadModelConfig().reasoningEffort ?? 'auto';
}

export function providerStatus() {
  const cfg = loadModelConfig();
  return cfg.providers.map((p) => {
    const stored = p.apiKey?.trim() || '';
    const envVal = p.apiKeyEnv ? process.env[p.apiKeyEnv]?.trim() || '' : '';
    const configured = Boolean(stored || envVal || p.noAuth);
    const keyPreview = stored ? maskKey(stored) : envVal ? `ENV:${p.apiKeyEnv}` : p.noAuth ? '本地免密' : null;
    return {
      id: p.id,
      name: p.name ?? p.id,
      type: p.type,
      baseUrl: maskBaseUrl(p.baseUrl, p.type),
      baseUrlMasked: maskBaseUrl(p.baseUrl, p.type) !== p.baseUrl,
      models: p.models,
      apiKeyEnv: p.apiKeyEnv ?? null,
      noAuth: !!p.noAuth,
      jsonMode: p.jsonMode !== false,
      reasoningEffort: (p.reasoningEffort ?? 'auto') as ReasoningEffort,
      hasKey: Boolean(stored || envVal),
      keyPreview,
      configured,
    };
  });
}

export interface SaveProviderInput {
  id: string;
  name?: string;
  type: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
  apiKeyEnv?: string | null;
  noAuth?: boolean;
  models: string[];
  jsonMode?: boolean;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  setAsDefault?: boolean;
}

export function saveProvider(input: SaveProviderInput): ReturnType<typeof providerStatus>[number] {
  const cfg = structuredClone(loadModelConfig());
  const id = input.id.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-_]{1,40}$/.test(id)) {
    throw new Error('供应商 ID 只能包含字母、数字、- 和 _，且至少 2 位');
  }
  const models = Array.from(new Set(input.models.map((m) => m.trim()).filter(Boolean)));
  if (!models.length) throw new Error('至少选择或填写一个模型 ID');
  const idx = cfg.providers.findIndex((p) => p.id === id);
  const prev = idx >= 0 ? cfg.providers[idx] : undefined;
  const baseUrl = resolveBaseUrl(input.baseUrl, prev).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(baseUrl)) throw new Error('Base URL 必须以 http:// 或 https:// 开头');

  let nextApiKey: string | undefined = prev?.apiKey?.trim() || undefined;
  if (input.clearApiKey) nextApiKey = undefined;
  else if (typeof input.apiKey === 'string' && input.apiKey.trim()) nextApiKey = input.apiKey.trim();

  const next: ProviderConfig = {
    id,
    name: input.name?.trim() || id,
    type: input.type,
    baseUrl,
    models,
    jsonMode: input.jsonMode ?? true,
    ...(input.reasoningEffort && input.reasoningEffort !== 'auto' ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(nextApiKey ? { apiKey: nextApiKey } : {}),
    ...(input.apiKeyEnv?.trim() ? { apiKeyEnv: input.apiKeyEnv.trim() } : {}),
    ...(input.noAuth ? { noAuth: true } : {}),
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  };

  if (idx >= 0) cfg.providers[idx] = next;
  else cfg.providers.push(next);

  const firstRef = `${next.id}:${next.models[0]}`;
  if (input.setAsDefault || !cfg.routing.default) {
    if (keyFor(next) !== null) cfg.routing.default = firstRef;
  } else if (cfg.routing.default?.startsWith(`${next.id}:`)) {
    const [, ...rest] = cfg.routing.default.split(':');
    const curModel = rest.join(':');
    if (!next.models.includes(curModel)) cfg.routing.default = firstRef;
  }

  saveModelConfig(cfg);
  return providerStatus().find((p) => p.id === id)!;
}

export function deleteProvider(id: string): boolean {
  const cfg = structuredClone(loadModelConfig());
  const before = cfg.providers.length;
  cfg.providers = cfg.providers.filter((p) => p.id !== id);
  if (cfg.providers.length === before) return false;

  for (const [task, ref] of Object.entries(cfg.routing)) {
    if (typeof ref === 'string' && ref.startsWith(`${id}:`)) {
      delete cfg.routing[task as Task];
    }
  }
  if (!cfg.routing.default) {
    const firstValid = cfg.providers.find((p) => keyFor(p) !== null && p.models.length > 0);
    if (firstValid) cfg.routing.default = `${firstValid.id}:${firstValid.models[0]}`;
  }
  saveModelConfig(cfg);
  return true;
}

const VALID_EFFORTS = new Set<ReasoningEffort>(['auto', 'none', 'low', 'medium', 'high']);

export function saveRouting(
  routing: Partial<Record<Task | 'image' | 'reasoning', string | null>>,
  reasoningEffort?: ReasoningEffort,
  efforts?: Partial<Record<string, ReasoningEffort>>,
): { routing: ModelConfig['routing']; reasoningEffort: ReasoningEffort; efforts: Partial<Record<Task, ReasoningEffort>> } {
  const cfg = structuredClone(loadModelConfig());
  const next: ModelConfig['routing'] = {};
  for (const [k, v] of Object.entries(routing)) {
    if (k === 'reasoning') {
      if (typeof v === 'string' && VALID_EFFORTS.has(v as ReasoningEffort)) {
        cfg.reasoningEffort = v as ReasoningEffort;
      }
      continue;
    }
    if (typeof v === 'string' && v.trim()) next[k as Task] = v.trim();
  }
  if (reasoningEffort && VALID_EFFORTS.has(reasoningEffort)) {
    cfg.reasoningEffort = reasoningEffort;
  }
  if (efforts) {
    // auto 表示跟随主力模型，不落盘
    cfg.efforts = Object.fromEntries(Object.entries(efforts).filter(([, v]) => v && v !== 'auto' && VALID_EFFORTS.has(v)));
  }
  cfg.routing = next;
  saveModelConfig(cfg);
  return { routing: { ...cfg.routing }, reasoningEffort: cfg.reasoningEffort ?? 'auto', efforts: { ...cfg.efforts } };
}

async function netFetch(url: string, init: RequestInit): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      return await proxyFetch(url, init);
    } catch (e) {
      lastErr = e;
      if (init.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
      if (i === 0) await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw new Error(`网络请求失败：${formatFetchError(lastErr)}`);
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`模型请求超时（${timeoutMs / 1000}s）`)), timeoutMs);
  signal?.addEventListener('abort', () => ctrl.abort(signal.reason));
  try {
    const res = await netFetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`模型接口返回 ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function resolveEffort(p: ProviderConfig, globalEffort?: ReasoningEffort): ReasoningEffort {
  if (p.reasoningEffort && p.reasoningEffort !== 'auto') return p.reasoningEffort;
  return globalEffort && globalEffort !== 'auto' ? globalEffort : 'auto';
}

async function readSseLines(
  res: Response,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onData: (rawData: string) => void,
  ctrl: AbortController,
) {
  if (!res.body) throw new Error('模型响应流为空');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let timer = setTimeout(() => ctrl.abort(new Error(`模型流式响应超时（${timeoutMs / 1000}s 无数据）`)), timeoutMs);
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(new Error(`模型流式响应超时（${timeoutMs / 1000}s 无数据）`)), timeoutMs);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bump();
      buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let sep;
      while ((sep = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        const dataLines = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart());
        if (!dataLines.length) continue;
        const payload = dataLines.join('\n').trim();
        if (!payload || payload === '[DONE]') continue;
        onData(payload);
      }
    }
    if (buf.trim()) {
      for (const line of buf.split('\n')) {
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload && payload !== '[DONE]') onData(payload);
        }
      }
    }
  } finally {
    clearTimeout(timer);
    if (signal) void signal;
  }
}

function geminiPartsToText(
  parts: { text?: string; thought?: boolean }[] | undefined,
  onChunk?: ChatOpts['onChunk'],
): { text: string; thought: string } {
  let text = '';
  let thought = '';
  for (const pt of parts ?? []) {
    if (!pt.text) continue;
    if (pt.thought) {
      thought += pt.text;
      onChunk?.(pt.text, 'thought');
    } else {
      text += pt.text;
      onChunk?.(pt.text, 'text');
    }
  }
  return { text, thought };
}

function geminiUserParts(m: ChatMessage): Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = [];
  for (const img of m.images ?? []) {
    if (!img.dataBase64) continue;
    if (img.label) parts.push({ text: `[参考图像：${img.label}]` });
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
  }
  parts.push({ text: m.content });
  return parts;
}

function anthropicUserContent(m: ChatMessage): string | Record<string, unknown>[] {
  if (!m.images?.length) return m.content;
  const parts: Record<string, unknown>[] = [];
  for (const img of m.images) {
    if (!img.dataBase64) continue;
    if (img.label) parts.push({ type: 'text', text: `[参考图像：${img.label}]` });
    parts.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 } });
  }
  parts.push({ type: 'text', text: m.content });
  return parts;
}

function openAiUserContent(m: ChatMessage): string | Record<string, unknown>[] {
  if (!m.images?.length) return m.content;
  const parts: Record<string, unknown>[] = [{ type: 'text', text: m.content }];
  for (const img of m.images) {
    if (!img.dataBase64) continue;
    if (img.label) parts.push({ type: 'text', text: `[参考图像：${img.label}]` });
    parts.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` } });
  }
  return parts;
}

function stripImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map(({ images: _imgs, ...rest }) => rest);
}

function looksLikeVisionUnsupported(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(400|415|422)\b/.test(msg) && /(image|vision|multimodal|inlineData|image_url|content.*string|unsupported)/i.test(msg);
}

function normalizeOpenAiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/i, '');
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if ((!u.pathname || u.pathname === '/') && (host === 'api.siliconflow.cn' || host === 'api.deepseek.com' || host === 'api.openai.com')) {
      return `${trimmed}/v1`;
    }
  } catch {
    /* ignore */
  }
  return trimmed;
}

function makeClient(p: ProviderConfig, model: string, key: string, globalEffort?: ReasoningEffort, taskEffort?: ReasoningEffort): LlmClient {
  const label = `${p.id}:${model}`;
  const timeout = p.timeoutMs ?? 120_000;
  const base = p.type === 'openai' ? normalizeOpenAiBase(p.baseUrl) : p.baseUrl.replace(/\/+$/, '');
  const effort = taskEffort && taskEffort !== 'auto' ? taskEffort : resolveEffort(p, globalEffort);

  const runOnce = async (messages: ChatMessage[], o: ChatOpts): Promise<string> => {
    const callEffort = o.reasoningEffort ?? effort;
    if (p.type === 'gemini') {
      const sysText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const contents = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiUserParts(m) }));
      const baseMax = o.maxTokens ?? 8000;
      const bumpedMax =
        callEffort === 'high' ? Math.max(baseMax, 24576) : callEffort === 'medium' ? Math.max(baseMax, 16384) : callEffort === 'low' ? Math.max(baseMax, 12288) : baseMax;
      const generationConfig: Record<string, unknown> = {
        temperature: o.temperature ?? 0.4,
        maxOutputTokens: bumpedMax,
      };
      if (o.json && p.jsonMode !== false) generationConfig.responseMimeType = 'application/json';
      if (callEffort === 'none') generationConfig.thinkingConfig = { thinkingBudget: 0 };
      else if (callEffort === 'low' || callEffort === 'medium' || callEffort === 'high') {
        generationConfig.thinkingConfig = { thinkingLevel: callEffort.toUpperCase(), includeThoughts: true };
      }
      const body: Record<string, unknown> = { contents, generationConfig };
      if (sysText.trim()) body.systemInstruction = { parts: [{ text: sysText }] };
      const cleanModel = model.replace(/^models\//, '');
      const reqHeaders = {
        'content-type': 'application/json',
        ...(key ? { 'x-goog-api-key': key } : {}),
        ...(p.headers ?? {}),
      };

      if (o.onChunk) {
        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort(o.signal?.reason);
        o.signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ctrl.abort(new Error(`模型请求超时（${timeout / 1000}s）`)), timeout);
        try {
          const url = `${base}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
          const res = await netFetch(url, { method: 'POST', headers: reqHeaders, body: JSON.stringify(body), signal: ctrl.signal });
          clearTimeout(timer);
          const ctype = res.headers.get('content-type') || '';
          if (res.ok && ctype.includes('text/event-stream')) {
            let outText = '';
            let finishReason = '';
            let lastUsageMeta: GeminiUsageMetadata | null = null;
            await readSseLines(
              res,
              timeout,
              o.signal,
              (rawData) => {
                try {
                  const chunk = JSON.parse(rawData) as {
                    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
                    usageMetadata?: GeminiUsageMetadata;
                  };
                  if (chunk.usageMetadata) lastUsageMeta = chunk.usageMetadata;
                  const cand = chunk.candidates?.[0];
                  if (cand?.finishReason) finishReason = cand.finishReason;
                  const parsed = geminiPartsToText(cand?.content?.parts, o.onChunk);
                  outText += parsed.text;
                } catch {
                  /* ignore malformed SSE frame */
                }
              },
              ctrl,
            );
            const builtUsage = buildGeminiUsage(cleanModel, lastUsageMeta);
            report(o, model, builtUsage);
            if (!outText.trim() && finishReason === 'MAX_TOKENS') {
              throw new Error('模型思考过程耗尽最大输出额度（MAX_TOKENS），未生成正文。请在配置页适当下调「推理能力」后重试');
            }
            if (finishReason === 'MAX_TOKENS') o.onTruncated?.();
            return outText;
          }
          if (!res.ok && res.status !== 404 && res.status !== 400) {
            const t = await res.text();
            throw new Error(`模型接口返回 ${res.status}: ${t.slice(0, 300)}`);
          }
          if (res.ok) {
            const textBody = await res.text();
            const data = JSON.parse(textBody) as {
              candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
              usageMetadata?: GeminiUsageMetadata;
            };
            const builtUsage = buildGeminiUsage(cleanModel, data.usageMetadata);
            report(o, model, builtUsage);
            const cand = data.candidates?.[0];
            const parsed = geminiPartsToText(cand?.content?.parts, o.onChunk);
            if (!parsed.text.trim() && cand?.finishReason === 'MAX_TOKENS') {
              throw new Error('模型思考过程耗尽最大输出额度（MAX_TOKENS），未生成正文');
            }
            if (cand?.finishReason === 'MAX_TOKENS') o.onTruncated?.();
            return parsed.text;
          }
        } finally {
          clearTimeout(timer);
          o.signal?.removeEventListener('abort', onAbort);
        }
      }

      const data = await fetchJson(
        `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`,
        { method: 'POST', headers: reqHeaders, body: JSON.stringify(body) },
        timeout,
        o.signal,
      );
      const builtUsage = buildGeminiUsage(cleanModel, data?.usageMetadata as GeminiUsageMetadata | undefined);
      report(o, model, builtUsage);
      const cand = data.candidates?.[0];
      const parsed = geminiPartsToText(cand?.content?.parts, o.onChunk);
      if (!parsed.text.trim() && cand?.finishReason === 'MAX_TOKENS') {
        throw new Error('模型思考过程耗尽最大输出额度（MAX_TOKENS），未生成正文。请在配置页适当下调「推理能力」后重试');
      }
      if (cand?.finishReason === 'MAX_TOKENS') o.onTruncated?.();
      return parsed.text;
    }

    if (p.type === 'anthropic') {
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: anthropicUserContent(m) }));
      const reqBody: Record<string, unknown> = { model, max_tokens: o.maxTokens ?? 8000, temperature: o.temperature ?? 0.4, system, messages: msgs };
      if (callEffort === 'low' || callEffort === 'medium' || callEffort === 'high') {
        const budget = callEffort === 'low' ? 1024 : callEffort === 'medium' ? 4096 : 10240;
        reqBody.thinking = { type: 'enabled', budget_tokens: budget };
        reqBody.max_tokens = Math.max(Number(reqBody.max_tokens), budget + 4000);
        reqBody.temperature = 1; // Anthropic extended thinking requires temperature=1
      }
      const reqHeaders = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', ...(p.headers ?? {}) };
      if (o.onChunk) {
        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort(o.signal?.reason);
        o.signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ctrl.abort(new Error(`模型请求超时（${timeout / 1000}s）`)), timeout);
        try {
          const res = await netFetch(`${base}/v1/messages`, {
            method: 'POST',
            headers: reqHeaders,
            body: JSON.stringify({ ...reqBody, stream: true }),
            signal: ctrl.signal,
          });
          clearTimeout(timer);
          const ctype = res.headers.get('content-type') || '';
          if (res.ok && ctype.includes('text/event-stream')) {
            let outText = '';
            const anthUsage: AnthropicUsagePayload = {};
            await readSseLines(
              res,
              timeout,
              o.signal,
              (rawData) => {
                try {
                  const ev = JSON.parse(rawData) as {
                    type?: string;
                    message?: { usage?: AnthropicUsagePayload };
                    usage?: AnthropicUsagePayload;
                    delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
                  };
                  if (ev.type === 'message_start' && ev.message?.usage) {
                    if (ev.message.usage.input_tokens) anthUsage.input_tokens = ev.message.usage.input_tokens;
                    if (ev.message.usage.cache_read_input_tokens) anthUsage.cache_read_input_tokens = ev.message.usage.cache_read_input_tokens;
                  }
                  if (ev.type === 'message_delta' && ev.usage?.output_tokens) {
                    anthUsage.output_tokens = ev.usage.output_tokens;
                  }
                  if (ev.type === 'message_delta' && ev.delta?.stop_reason === 'max_tokens') o.onTruncated?.();
                  if (ev.type === 'content_block_delta' && ev.delta) {
                    if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) o.onChunk?.(ev.delta.thinking, 'thought');
                    else if (ev.delta.type === 'text_delta' && ev.delta.text) {
                      outText += ev.delta.text;
                      o.onChunk?.(ev.delta.text, 'text');
                    }
                  }
                } catch {
                  /* ignore */
                }
              },
              ctrl,
            );
            const builtUsage = buildAnthropicUsage(model, anthUsage);
            report(o, model, builtUsage);
            return outText;
          }
          if (!res.ok) {
            const t = await res.text();
            throw new Error(`模型接口返回 ${res.status}: ${t.slice(0, 300)}`);
          }
          const data = (await res.json()) as {
            content?: { type: string; text?: string; thinking?: string }[];
            usage?: AnthropicUsagePayload;
            stop_reason?: string;
          };
          if (data.stop_reason === 'max_tokens') o.onTruncated?.();
          const builtUsage = buildAnthropicUsage(model, data.usage);
          report(o, model, builtUsage);
          let outText = '';
          for (const c of data.content ?? []) {
            if (c.type === 'thinking' && c.thinking) o.onChunk?.(c.thinking, 'thought');
            if (c.type === 'text' && c.text) {
              outText += c.text;
              o.onChunk?.(c.text, 'text');
            }
          }
          return outText;
        } finally {
          clearTimeout(timer);
          o.signal?.removeEventListener('abort', onAbort);
        }
      }
      const data = await fetchJson(
        `${base}/v1/messages`,
        { method: 'POST', headers: reqHeaders, body: JSON.stringify(reqBody) },
        timeout,
        o.signal,
      );
      const builtUsage = buildAnthropicUsage(model, data?.usage as AnthropicUsagePayload | undefined);
      report(o, model, builtUsage);
      if (data?.stop_reason === 'max_tokens') o.onTruncated?.();
      return (data.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('');
    }

    const baseMax = o.maxTokens ?? 8000;
    const isOpenAiReasoningModel = /(?:^|\/)(?:o1|o3|o4|gpt-5)(?:[-_.]|$)/i.test(model);
    const explicitProviderEffort = Boolean((taskEffort && taskEffort !== 'auto') || (p.reasoningEffort && p.reasoningEffort !== 'auto'));
    const shouldSendReasoningEffort =
      callEffort !== 'auto' && callEffort !== 'none' && (isOpenAiReasoningModel || explicitProviderEffort);
    // 仅对明确支持高推理的 OpenAI 推理模型在长输出场景抬高 max_tokens；硅基流动等兼容接口常限 4096/8192，避免测试或常规调用 400
    const bumpedMax = shouldSendReasoningEffort && baseMax >= 1000 ? Math.max(baseMax, 16384) : baseMax;
    const oaiMessages = messages.map((m) => ({ role: m.role, content: openAiUserContent(m) }));
    const buildOaiBody = (safeFallback = false): Record<string, unknown> => {
      const b: Record<string, unknown> = {
        model,
        messages: oaiMessages,
        temperature: o.temperature ?? 0.4,
        max_tokens: safeFallback ? Math.min(baseMax, 4096) : bumpedMax,
      };
      if (o.json && p.jsonMode && !safeFallback) b.response_format = { type: 'json_object' };
      if (shouldSendReasoningEffort && !safeFallback) b.reasoning_effort = callEffort;
      return b;
    };
    const isOaiParamReject = (status: number, text: string) =>
      (status === 400 || status === 422) && /(max_tokens|reasoning_effort|response_format|invalid|unsupported|range|exceed)/i.test(text);
    const reqHeaders = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(p.headers ?? {}) };
    if (o.onChunk) {
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort(o.signal?.reason);
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(new Error(`模型请求超时（${timeout / 1000}s）`)), timeout);
      try {
        let res = await netFetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({ ...buildOaiBody(false), stream: true }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          const errText = await res.text();
          if (isOaiParamReject(res.status, errText)) {
            res = await netFetch(`${base}/chat/completions`, {
              method: 'POST',
              headers: reqHeaders,
              body: JSON.stringify({ ...buildOaiBody(true), stream: true }),
              signal: ctrl.signal,
            });
          } else {
            throw new Error(`模型接口返回 ${res.status}: ${errText.slice(0, 300)}`);
          }
        }
        clearTimeout(timer);
        const ctype = res.headers.get('content-type') || '';
        if (res.ok && ctype.includes('text/event-stream')) {
          let outText = '';
          let lastOaiUsage: OpenAiUsagePayload | null = null;
          await readSseLines(
            res,
            timeout,
            o.signal,
            (rawData) => {
              try {
                const chunk = JSON.parse(rawData) as {
                  choices?: { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string; reasoning?: string } }[];
                  usage?: OpenAiUsagePayload;
                };
                if (chunk.usage) lastOaiUsage = chunk.usage;
                if (chunk.choices?.[0]?.finish_reason === 'length') o.onTruncated?.();
                const d = chunk.choices?.[0]?.delta;
                const r = d?.reasoning_content || d?.reasoning;
                if (r) o.onChunk?.(r, 'thought');
                if (d?.content) {
                  outText += d.content;
                  o.onChunk?.(d.content, 'text');
                }
              } catch {
                /* ignore */
              }
            },
            ctrl,
          );
          const builtUsage = buildOpenAiUsage(model, lastOaiUsage);
          report(o, model, builtUsage);
          return outText;
        }
        if (!res.ok) {
          const t = await res.text();
          throw new Error(`模型接口返回 ${res.status}: ${t.slice(0, 300)}`);
        }
        const data = (await res.json()) as {
          choices?: { finish_reason?: string | null; message?: { content?: string; reasoning_content?: string } }[];
          usage?: OpenAiUsagePayload;
        };
        const builtUsage = buildOpenAiUsage(model, data.usage);
        report(o, model, builtUsage);
        if (data.choices?.[0]?.finish_reason === 'length') o.onTruncated?.();
        const msg = data.choices?.[0]?.message;
        if (msg?.reasoning_content) o.onChunk?.(msg.reasoning_content, 'thought');
        if (msg?.content) o.onChunk?.(msg.content, 'text');
        return msg?.content || msg?.reasoning_content || '';
      } finally {
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
      }
    }
    let data: { choices?: { finish_reason?: string | null; message?: { content?: string; reasoning_content?: string } }[]; usage?: OpenAiUsagePayload };
    try {
      data = await fetchJson(
        `${base}/chat/completions`,
        { method: 'POST', headers: reqHeaders, body: JSON.stringify(buildOaiBody(false)) },
        timeout,
        o.signal,
      );
    } catch (firstErr) {
      const em = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (/\b(400|422)\b/.test(em) && /(max_tokens|reasoning_effort|response_format|invalid|unsupported|range|exceed)/i.test(em)) {
        data = await fetchJson(
          `${base}/chat/completions`,
          { method: 'POST', headers: reqHeaders, body: JSON.stringify(buildOaiBody(true)) },
          timeout,
          o.signal,
        );
      } else {
        throw firstErr;
      }
    }
    const builtUsage = buildOpenAiUsage(model, data?.usage as OpenAiUsagePayload | undefined);
    report(o, model, builtUsage);
    if (data.choices?.[0]?.finish_reason === 'length') o.onTruncated?.();
    const msg = data.choices?.[0]?.message;
    return msg?.content || msg?.reasoning_content || '';
  };

  return {
    label,
    async chat(messages, o = {}) {
      const hasImages = messages.some((m) => m.images && m.images.length > 0);
      try {
        return await runOnce(messages, o);
      } catch (e) {
        if (hasImages && !o.signal?.aborted && looksLikeVisionUnsupported(e)) {
          return await runOnce(stripImages(messages), o);
        }
        throw e;
      }
    },
  };
}

/** 按任务取当前默认/路由模型；未配置任何可用供应商时返回 null */
export function getLlm(task: Task = 'default'): LlmClient | null {
  const cfg = loadModelConfig();
  const globalEffort = cfg.reasoningEffort;
  const candidates = [cfg.routing[task], cfg.routing.default].filter(Boolean) as string[];
  for (const ref of candidates) {
    const [pid, ...rest] = ref.split(':');
    const model = rest.join(':');
    const p = cfg.providers.find((x) => x.id === pid);
    if (!p) continue;
    const key = keyFor(p);
    if (key === null) continue;
    return makeClient(p, model || p.models[0], key, globalEffort, cfg.efforts?.[task]);
  }
  for (const p of cfg.providers) {
    const key = keyFor(p);
    if (key !== null && p.models.length > 0) return makeClient(p, p.models[0], key, globalEffort);
  }
  return null;
}

export function getLlmByRef(ref: string): LlmClient | null {
  const cfg = loadModelConfig();
  const [pid, ...rest] = ref.split(':');
  const p = cfg.providers.find((x) => x.id === pid);
  if (!p) return null;
  const key = keyFor(p);
  if (key === null) return null;
  return makeClient(p, rest.join(':') || p.models[0], key, cfg.reasoningEffort);
}

export interface DiscoveredModel {
  id: string;
  label?: string;
}

export async function discoverModels(input: {
  id?: string;
  type: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  apiKey?: string | null;
  apiKeyEnv?: string | null;
  noAuth?: boolean;
}): Promise<DiscoveredModel[]> {
  const cfg = loadModelConfig();
  const existing = input.id ? cfg.providers.find((p) => p.id === input.id) : undefined;
  const inputUrl = resolveBaseUrl(input.baseUrl, existing);
  const base = input.type === 'openai' ? normalizeOpenAiBase(inputUrl) : inputUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(base)) throw new Error('Base URL 必须以 http:// 或 https:// 开头');
  const probe: ProviderConfig = {
    id: input.id || 'discover',
    type: input.type,
    baseUrl: base,
    apiKey: input.apiKey?.trim() || existing?.apiKey,
    apiKeyEnv: input.apiKeyEnv?.trim() || existing?.apiKeyEnv,
    noAuth: input.noAuth,
    models: [],
  };
  const key = keyFor(probe);
  if (key === null) throw new Error('请先填写 API 密钥或勾选免密本地接口');

  const out: DiscoveredModel[] = [];
  if (input.type === 'gemini') {
    const data = await fetchJson(
      `${base}/models?pageSize=100`,
      { method: 'GET', headers: key ? { 'x-goog-api-key': key } : {} },
      25_000,
    );
    const arr = Array.isArray(data?.models) ? data.models : [];
    for (const m of arr) {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? (m.supportedGenerationMethods as string[]) : null;
      if (methods && !methods.includes('generateContent')) continue;
      const id = String(m?.name ?? '').replace(/^models\//, '').trim();
      if (!id) continue;
      out.push({ id, ...(m?.displayName ? { label: String(m.displayName) } : {}) });
    }
  } else if (input.type === 'anthropic') {
    const data = await fetchJson(
      `${base}/v1/models`,
      { method: 'GET', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } },
      25_000,
    );
    const arr = Array.isArray(data?.data) ? data.data : [];
    for (const m of arr) {
      const id = String(m?.id ?? '').trim();
      if (id) out.push({ id, ...(m?.display_name ? { label: String(m.display_name) } : {}) });
    }
  } else {
    const data = await fetchJson(
      `${base}/models`,
      { method: 'GET', headers: key ? { authorization: `Bearer ${key}` } : {} },
      25_000,
    );
    const arr = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    for (const m of arr) {
      const id = String(m?.id ?? m?.name ?? '').replace(/^models\//, '').trim();
      if (id) out.push({ id });
    }
  }

  const seen = new Set<string>();
  return out.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
}

export function makeDraftClient(draft: {
  id?: string;
  type: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  noAuth?: boolean;
  model: string;
  jsonMode?: boolean;
  reasoningEffort?: ReasoningEffort;
}): LlmClient | null {
  const cfg = loadModelConfig();
  const existing = draft.id ? cfg.providers.find((p) => p.id === draft.id) : undefined;
  const p: ProviderConfig = {
    id: draft.id || 'draft',
    type: draft.type,
    baseUrl: resolveBaseUrl(draft.baseUrl, existing).trim(),
    apiKey: draft.apiKey?.trim() || existing?.apiKey,
    apiKeyEnv: draft.apiKeyEnv?.trim() || existing?.apiKeyEnv,
    noAuth: draft.noAuth,
    models: [draft.model.trim()],
    jsonMode: draft.jsonMode ?? true,
    reasoningEffort: draft.reasoningEffort ?? existing?.reasoningEffort,
  };
  const key = keyFor(p);
  if (key === null || !p.baseUrl || !p.models[0]) return null;
  return makeClient(p, p.models[0], key, cfg.reasoningEffort);
}

/** 对模型输出的非严格 JSON 做温和容错修复（未转义内部双引号、字符串内裸换行、尾随逗号、括号未闭合等） */
export function repairJsonText(input: string): string {
  // 先去掉不在字符串内的尾随逗号和注释，再逐字符修复字符串内非法控制符与未转义引号
  let out = '';
  let inStr = false;
  const stack: ('{' | '[')[] = [];
  let expectColonAfterStr = false;

  const nextNonWs = (from: number) => {
    for (let j = from; j < input.length; j++) {
      const c = input[j];
      if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') return { ch: c, idx: j };
    }
    return null;
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inStr) {
      if (ch === '\\') {
        if (i + 1 < input.length) {
          out += ch + input[i + 1];
          i++;
        } else {
          out += '\\\\';
        }
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      if (ch === '"') {
        const nxt = nextNonWs(i + 1);
        const validEnd = expectColonAfterStr
          ? nxt?.ch === ':'
          : !nxt || nxt.ch === ',' || nxt.ch === '}' || nxt.ch === ']';
        if (validEnd) {
          inStr = false;
          expectColonAfterStr = false;
          out += '"';
        } else {
          out += '\\"';
        }
        continue;
      }
      out += ch;
      continue;
    }

    // 非字符串区域
    if (ch === '/' && input[i + 1] === '/') {
      while (i < input.length && input[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      i = end >= 0 ? end + 1 : input.length;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      // 判断当前引号是对象键名还是普通值：前一个有效字符为 { 或 对象内逗号
      let k = out.length - 1;
      while (k >= 0 && (out[k] === ' ' || out[k] === '\t' || out[k] === '\n' || out[k] === '\r')) k--;
      const prev = k >= 0 ? out[k] : '';
      const top = stack[stack.length - 1];
      expectColonAfterStr = top === '{' && (prev === '{' || prev === ',');
      out += '"';
      continue;
    }
    if (ch === '{' || ch === '[') {
      stack.push(ch);
      out += ch;
      continue;
    }
    if (ch === '}' || ch === ']') {
      // 去掉闭合括号前多余的尾随逗号
      let k = out.length - 1;
      while (k >= 0 && (out[k] === ' ' || out[k] === '\t' || out[k] === '\n' || out[k] === '\r')) k--;
      if (k >= 0 && out[k] === ',') {
        out = out.slice(0, k) + out.slice(k + 1);
      }
      if (stack.length) stack.pop();
      out += ch;
      continue;
    }
    out += ch;
  }

  if (inStr) out += '"';
  let k = out.length - 1;
  while (k >= 0 && (out[k] === ' ' || out[k] === '\t' || out[k] === '\n' || out[k] === '\r')) k--;
  if (k >= 0 && out[k] === ',') out = out.slice(0, k);
  while (stack.length) {
    out += stack.pop() === '{' ? '}' : ']';
  }
  return out;
}

/** 从模型输出中提取 JSON（兼容 ```json 代码块、多余前后缀与常见轻微格式错误） */
export function extractJson<T = unknown>(raw: string): T {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const start = s.search(/[[{]/);
  if (start < 0) {
    throw new Error(s ? '未找到有效 JSON 对象或数组' : '模型返回内容为空，未生成 JSON');
  }
  if (start > 0) s = s.slice(start);
  const lastObj = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (lastObj >= 0) s = s.slice(0, lastObj + 1);
  try {
    return JSON.parse(s) as T;
  } catch (strictErr) {
    try {
      return JSON.parse(repairJsonText(s)) as T;
    } catch {
      throw strictErr;
    }
  }
}

/** 请求 JSON，解析失败时定位出错片段并回传给模型自动纠错重试 */
export async function chatJson<T>(llm: LlmClient, messages: ChatMessage[], validate?: (v: T) => string | null, opts: ChatOpts = {}): Promise<T> {
  let msgs = messages;
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      opts.onChunk?.(`\n[格式校验未通过，正在自动纠错重生成（第 ${attempt + 1} 次）…]\n`, 'thought');
      opts.onChunk?.('', 'text', true);
    }
    const raw = await llm.chat(msgs, { ...opts, json: true });
    try {
      const v = extractJson<T>(raw);
      const err = validate?.(v) ?? null;
      if (!err) return v;
      lastErr = err;
    } catch (e) {
      lastErr = `JSON 解析失败：${(e as Error).message}`;
    }
    const posMatch = lastErr.match(/position\s+(\d+)/i);
    const pos = posMatch ? Number(posMatch[1]) : -1;
    const excerpt =
      pos >= 0 && raw.length > 3500
        ? `${raw.slice(0, 1500)}\n...\n[出错位置附近片段]:\n${raw.slice(Math.max(0, pos - 220), pos + 220)}`
        : raw.slice(0, 4500);
    msgs = [
      ...messages,
      { role: 'assistant', content: excerpt },
      {
        role: 'user',
        content: `上面的 JSON 输出格式有误：${lastErr}。\n请特别检查字符串内部的引号是否漏了转义（应写为 \\" 或改用中文书名号/单引号）、是否有裸换行或缺少逗号。请重新输出完整、严格合法的纯 JSON，不要任何额外解释。`,
      },
    ];
  }
  throw new Error(`模型输出不符合格式：${lastErr}`);
}
