/**
 * 模型适配层：配置驱动，支持
 *  - OpenAI 兼容接口（OpenAI / DeepSeek / 通义千问 DashScope / 智谱 GLM / Moonshot / Ollama / vLLM 等）
 *  - Anthropic Messages API
 * 按任务路由（outline / edit / review / default）。密钥仅从服务端环境变量读取。
 * 没有任何可用模型时返回 null，由各环节走"离线规则模式"（界面会明确标注，不冒充 AI）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { MODEL_CONFIG_FILE } from './config';

export type Task = 'default' | 'outline' | 'generate' | 'edit' | 'review' | 'style';

export interface ProviderConfig {
  id: string;
  name?: string;
  type: 'openai' | 'anthropic';
  baseUrl: string;
  apiKeyEnv?: string | null; // 为空表示无需密钥（如本地 Ollama）
  models: string[];
  jsonMode?: boolean; // 是否支持 response_format: json_object
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface ModelConfig {
  providers: ProviderConfig[];
  routing: Partial<Record<Task, string>>; // "providerId:model"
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
  label: string; // "deepseek:deepseek-chat"
  chat(messages: ChatMessage[], opts?: ChatOpts): Promise<string>;
}

let cached: { mtime: number; cfg: ModelConfig } | null = null;
export function loadModelConfig(): ModelConfig {
  if (!fs.existsSync(MODEL_CONFIG_FILE)) throw new Error(`模型配置文件不存在：${path.basename(MODEL_CONFIG_FILE)}（检查 PPTW_MODEL_CONFIG）`);
  const st = fs.statSync(MODEL_CONFIG_FILE);
  if (!cached || cached.mtime !== st.mtimeMs) {
    cached = { mtime: st.mtimeMs, cfg: JSON.parse(fs.readFileSync(MODEL_CONFIG_FILE, 'utf8')) as ModelConfig };
  }
  return cached.cfg;
}

function keyFor(p: ProviderConfig): string | null {
  if (!p.apiKeyEnv) return '';
  const k = process.env[p.apiKeyEnv];
  return k && k.trim() ? k.trim() : null;
}

export function providerStatus() {
  const cfg = loadModelConfig();
  return cfg.providers.map((p) => ({
    id: p.id,
    name: p.name ?? p.id,
    type: p.type,
    baseUrl: p.baseUrl,
    models: p.models,
    apiKeyEnv: p.apiKeyEnv ?? null,
    configured: keyFor(p) !== null,
  }));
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

function makeClient(p: ProviderConfig, model: string, key: string): LlmClient {
  const label = `${p.id}:${model}`;
  const timeout = p.timeoutMs ?? 120_000;
  const base = p.baseUrl.replace(/\/+$/, '');
  if (p.type === 'anthropic') {
    return {
      label,
      async chat(messages, o = {}) {
        const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
        const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
        const data = await fetchJson(
          `${base}/v1/messages`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', ...(p.headers ?? {}) },
            body: JSON.stringify({ model, max_tokens: o.maxTokens ?? 8000, temperature: o.temperature ?? 0.4, system, messages: msgs }),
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

/** 按任务取模型；返回 null 表示无可用模型（离线模式） */
export function getLlm(task: Task = 'default'): LlmClient | null {
  if (process.env.PPTW_OFFLINE === '1') return null;
  const cfg = loadModelConfig();
  const candidates = [cfg.routing[task], cfg.routing.default].filter(Boolean) as string[];
  for (const ref of candidates) {
    const [pid, ...rest] = ref.split(':');
    const model = rest.join(':');
    const p = cfg.providers.find((x) => x.id === pid);
    if (!p) continue;
    const key = keyFor(p);
    if (key === null) continue;
    return makeClient(p, model || p.models[0], key);
  }
  // 路由未命中时，取第一个已配置密钥的供应商
  for (const p of cfg.providers) {
    const key = keyFor(p);
    if (key !== null && p.apiKeyEnv) return makeClient(p, p.models[0], key);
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
  return makeClient(p, rest.join(':') || p.models[0], key);
}

/** 从模型输出中提取 JSON（兼容 ```json 代码块与前后多余文字） */
export function extractJson<T = unknown>(raw: string): T {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const start = s.search(/[[{]/);
  if (start > 0) s = s.slice(start);
  const lastObj = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (lastObj >= 0) s = s.slice(0, lastObj + 1);
  return JSON.parse(s) as T;
}

/** 请求 JSON，解析失败时把错误回传给模型重试一次 */
export async function chatJson<T>(llm: LlmClient, messages: ChatMessage[], validate?: (v: T) => string | null, opts: ChatOpts = {}): Promise<T> {
  let msgs = messages;
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await llm.chat(msgs, { ...opts, json: true });
    try {
      const v = extractJson<T>(raw);
      const err = validate?.(v) ?? null;
      if (!err) return v;
      lastErr = err;
    } catch (e) {
      lastErr = `JSON 解析失败：${(e as Error).message}`;
    }
    msgs = [...messages, { role: 'assistant', content: raw.slice(0, 4000) }, { role: 'user', content: `上面的输出不符合要求：${lastErr}。请只输出修正后的完整 JSON，不要任何解释。` }];
  }
  throw new Error(`模型输出不符合格式：${lastErr}`);
}
