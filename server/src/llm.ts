/**
 * 模型适配层：完全由页面配置与持久化（storage/models.json），不内置预设供应商，无离线模式开关。
 * 支持 OpenAI 兼容接口（硅基流动 / DeepSeek / 通义千问 / 智谱 / OpenAI / Ollama 等）与 Anthropic Messages API。
 * API 密钥仅保存在服务端配置或环境变量中，绝不明文下发至浏览器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { MODEL_CONFIG_FILE } from './config';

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
  routing: Partial<Record<Task, string>>; // "providerId:model"
  reasoningEffort?: ReasoningEffort;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOpts {
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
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

function keyFor(p: ProviderConfig): string | null {
  if (p.apiKey && p.apiKey.trim()) return p.apiKey.trim();
  if (p.apiKeyEnv) {
    const k = process.env[p.apiKeyEnv];
    if (k && k.trim()) return k.trim();
  }
  if (p.noAuth) return '';
  return null;
}

export function getRouting(): Partial<Record<Task, string>> {
  return { ...loadModelConfig().routing };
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
      baseUrl: p.baseUrl,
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
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(baseUrl)) throw new Error('Base URL 必须以 http:// 或 https:// 开头');

  const idx = cfg.providers.findIndex((p) => p.id === id);
  const prev = idx >= 0 ? cfg.providers[idx] : undefined;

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
  routing: Partial<Record<Task | 'reasoning', string | null>>,
  reasoningEffort?: ReasoningEffort,
): { routing: Partial<Record<Task, string>>; reasoningEffort: ReasoningEffort } {
  const cfg = structuredClone(loadModelConfig());
  const next: Partial<Record<Task, string>> = {};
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
  cfg.routing = next;
  saveModelConfig(cfg);
  return { routing: { ...cfg.routing }, reasoningEffort: cfg.reasoningEffort ?? 'auto' };
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`模型请求超时（${timeoutMs / 1000}s）`)), timeoutMs);
  signal?.addEventListener('abort', () => ctrl.abort(signal.reason));
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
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

function makeClient(p: ProviderConfig, model: string, key: string, globalEffort?: ReasoningEffort): LlmClient {
  const label = `${p.id}:${model}`;
  const timeout = p.timeoutMs ?? 120_000;
  const base = p.baseUrl.replace(/\/+$/, '');
  const effort = resolveEffort(p, globalEffort);
  if (p.type === 'gemini') {
    return {
      label,
      async chat(messages, o = {}) {
        const sysText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
        const contents = messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
        const generationConfig: Record<string, unknown> = {
          temperature: o.temperature ?? 0.4,
          maxOutputTokens: o.maxTokens ?? 8000,
        };
        if (o.json && p.jsonMode !== false) generationConfig.responseMimeType = 'application/json';
        if (effort === 'none') generationConfig.thinkingConfig = { thinkingBudget: 0 };
        else if (effort === 'low' || effort === 'medium' || effort === 'high') {
          generationConfig.thinkingConfig = { thinkingLevel: effort.toUpperCase() };
        }
        const body: Record<string, unknown> = { contents, generationConfig };
        if (sysText.trim()) body.systemInstruction = { parts: [{ text: sysText }] };
        const cleanModel = model.replace(/^models\//, '');
        const data = await fetchJson(
          `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(key ? { 'x-goog-api-key': key } : {}),
              ...(p.headers ?? {}),
            },
            body: JSON.stringify(body),
          },
          timeout,
          o.signal,
        );
        return (data.candidates?.[0]?.content?.parts ?? []).map((pt: { text?: string }) => pt.text ?? '').join('');
      },
    };
  }
  if (p.type === 'anthropic') {
    return {
      label,
      async chat(messages, o = {}) {
        const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
        const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
        const reqBody: Record<string, unknown> = { model, max_tokens: o.maxTokens ?? 8000, temperature: o.temperature ?? 0.4, system, messages: msgs };
        if (effort === 'low' || effort === 'medium' || effort === 'high') {
          const budget = effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 10240;
          reqBody.thinking = { type: 'enabled', budget_tokens: budget };
          reqBody.max_tokens = Math.max(Number(reqBody.max_tokens), budget + 4000);
          reqBody.temperature = 1; // Anthropic extended thinking requires temperature=1
        }
        const data = await fetchJson(
          `${base}/v1/messages`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', ...(p.headers ?? {}) },
            body: JSON.stringify(reqBody),
          },
          timeout,
          o.signal,
        );
        return (data.content ?? []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('');
      },
    };
  }
  return {
    label,
    async chat(messages, o = {}) {
      const body: Record<string, unknown> = { model, messages, temperature: o.temperature ?? 0.4, max_tokens: o.maxTokens ?? 8000 };
      if (o.json && p.jsonMode) body.response_format = { type: 'json_object' };
      if (effort !== 'auto') body.reasoning_effort = effort;
      const data = await fetchJson(
        `${base}/chat/completions`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(p.headers ?? {}) },
          body: JSON.stringify(body),
        },
        timeout,
        o.signal,
      );
      return data.choices?.[0]?.message?.content ?? '';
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
    return makeClient(p, model || p.models[0], key, globalEffort);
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
  const base = input.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/i.test(base)) throw new Error('Base URL 必须以 http:// 或 https:// 开头');
  const cfg = loadModelConfig();
  const existing = input.id ? cfg.providers.find((p) => p.id === input.id) : undefined;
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
    baseUrl: draft.baseUrl.trim(),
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
