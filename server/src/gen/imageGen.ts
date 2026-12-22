/**
 * 零配置 AI 配图素材生成引擎：
 * - 自动扫描已配置供应商（storage/models.json），优先选择已勾选的 Gemini 原生生图模型
 *   （gemini-3.1-flash-image / gemini-nano-banana-3 / gemini-3-pro-image 等），无需用户额外配置路由；
 * - 走 proxyFetch（自动继承 Windows / 环境变量系统代理）；
 * - 生成图片落盘到项目素材目录 /assets/<projectId>/ 并登记 Assets 表，支持 1:1 导出 PPTX。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Theme } from '@pptw/core';
import { newId } from '@pptw/core';
import { ASSET_DIR } from '../config';
import { Assets } from '../db';
import { imageSize } from '../export/imageSize';
import { formatFetchError, proxyFetch } from '../httpProxy';
import { loadModelConfig, type LlmUsage, type ProviderConfig } from '../llm';
import { buildGeminiUsage, type GeminiUsageMetadata } from '../llmPricing';
import type { StyleReferenceImage } from './templateStyle';

export interface GeneratedImageAsset {
  id: string;
  url: string;
  filename: string;
  width: number;
  height: number;
  model: string;
  usage?: LlmUsage;
}

const GEMINI_IMAGE_PRIORITY = [
  'gemini-nano-banana-3',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-image',
  'gemini-3-pro-image',
  'gemini-3-pro-image-preview',
  'gemini-3.1-flash-lite-image',
];

function keyForProvider(p: ProviderConfig): string | null {
  if (p.noAuth) return '';
  if (p.apiKey?.trim()) return p.apiKey.trim();
  if (p.apiKeyEnv && process.env[p.apiKeyEnv]?.trim()) return process.env[p.apiKeyEnv]!.trim();
  return null;
}

/** 自动发现已配置的生图模型（零手动配置） */
export function resolveImageModel(): { provider: ProviderConfig; model: string; key: string } | null {
  const cfg = loadModelConfig();

  // 1) 优先匹配 Gemini 原生生图模型（按速度和稳定度排序）
  for (const p of cfg.providers) {
    if (p.type !== 'gemini') continue;
    const key = keyForProvider(p);
    if (key === null) continue;
    const lowerModels = p.models.map((m) => ({ raw: m, low: m.toLowerCase() }));
    for (const pref of GEMINI_IMAGE_PRIORITY) {
      const hit = lowerModels.find((m) => m.low === pref || m.low.endsWith(`/${pref}`));
      if (hit) return { provider: p, model: hit.raw, key };
    }
    const fuzzy = lowerModels.find((m) => /image|banana|imagen/.test(m.low));
    if (fuzzy) return { provider: p, model: fuzzy.raw, key };
  }

  // 2) 其次匹配 OpenAI 兼容生图模型（如 gpt-image / dall-e / flux / kolors）
  for (const p of cfg.providers) {
    if (p.type !== 'openai') continue;
    const key = keyForProvider(p);
    if (key === null) continue;
    const hit = p.models.find((m) => /gpt-image|dall-e|flux|kolors|stable-diffusion|sdxl|image/i.test(m));
    if (hit) return { provider: p, model: hit, key };
  }

  return null;
}

function pickAspectRatio(w?: number, h?: number): '16:9' | '4:3' | '1:1' | '3:4' {
  if (!w || !h) return '16:9';
  const r = w / h;
  if (r >= 1.55) return '16:9';
  if (r >= 1.15) return '4:3';
  if (r <= 0.85) return '3:4';
  return '1:1';
}

function buildVisualPrompt(
  rawPrompt: string,
  opts: {
    theme?: Theme;
    styleGuide?: string;
    hasRefImages?: boolean;
    kind?: 'illustration' | 'icon';
    variationHint?: string;
  },
): string {
  const palette = opts.theme
    ? `Color palette: primary #${opts.theme.colors.primary}, accent #${opts.theme.colors.accent}, light clean surface #${opts.theme.colors.background}.`
    : '';
  const kindRule =
    opts.kind === 'icon'
      ? 'Asset type: single centered modern enterprise UI icon / 3D badge with generous clean margins, clean pure or subtly tinted background, sharp silhouette, suitable for a PowerPoint slide icon.'
      : 'Asset type: modern enterprise presentation visual illustration, crisp lighting, high contrast, uncluttered composition.';
  const refRule = opts.hasRefImages
    ? 'STYLE REFERENCE: Follow the attached template reference image(s) closely for artistic style, color grading, material finish, lighting, and graphic language. Create a brand-new subject matching the prompt; DO NOT copy any text, logos, or layout from the reference.'
    : '';
  return [
    rawPrompt.trim(),
    opts.styleGuide ?? '',
    palette,
    kindRule,
    refRule,
    opts.variationHint ?? '',
    'STRICT: DO NOT render any text, letters, numbers, labels, watermarks, or UI words inside the image.',
  ]
    .filter(Boolean)
    .join(' ');
}

export async function generateProjectImage(opts: {
  projectId: string;
  prompt: string;
  width?: number;
  height?: number;
  theme?: Theme;
  styleGuide?: string;
  referenceImages?: StyleReferenceImage[];
  kind?: 'illustration' | 'icon';
  variationHint?: string;
  signal?: AbortSignal;
}): Promise<GeneratedImageAsset | null> {
  const picked = resolveImageModel();
  if (!picked) return null;

  const { provider, model, key } = picked;
  const base = provider.baseUrl.replace(/\/+$/, '');
  const aspectRatio = opts.kind === 'icon' ? '1:1' : pickAspectRatio(opts.width, opts.height);
  const refs = (opts.referenceImages ?? []).slice(0, 3);
  const fullPrompt = buildVisualPrompt(opts.prompt, {
    theme: opts.theme,
    styleGuide: opts.styleGuide,
    hasRefImages: refs.length > 0 && provider.type === 'gemini',
    kind: opts.kind,
    variationHint: opts.variationHint,
  });
  const timeoutMs = Math.max(provider.timeoutMs ?? 90_000, 90_000);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('AI 生图请求超时')), timeoutMs);
  const onAbort = () => ctrl.abort(opts.signal?.reason);
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  let imgBuf: Buffer | null = null;
  let mime = 'image/png';
  let usage: LlmUsage | undefined;

  try {
    if (provider.type === 'gemini') {
      const cleanModel = model.replace(/^models\//, '');
      const url = `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`;
      const parts: Record<string, unknown>[] = refs.map((r) => ({
        inlineData: { mimeType: r.mimeType, data: r.dataBase64 },
      }));
      parts.push({ text: fullPrompt });
      const body: Record<string, unknown> = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['IMAGE'],
          imageConfig: { aspectRatio },
        },
      };
      const res = await proxyFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { 'x-goog-api-key': key } : {}),
          ...(provider.headers ?? {}),
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`生图接口返回 ${res.status}: ${text.slice(0, 260)}`);
      const data = JSON.parse(text) as {
        candidates?: {
          content?: {
            parts?: { inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[];
          };
        }[];
        usageMetadata?: GeminiUsageMetadata;
      };
      const builtUsage = buildGeminiUsage(cleanModel, data.usageMetadata);
      if (builtUsage) usage = builtUsage;
      for (const cand of data.candidates ?? []) {
        for (const pt of cand.content?.parts ?? []) {
          const inline = pt.inlineData ?? (pt.inline_data ? { mimeType: pt.inline_data.mime_type, data: pt.inline_data.data } : undefined);
          if (inline?.data) {
            imgBuf = Buffer.from(inline.data, 'base64');
            mime = inline.mimeType || 'image/png';
            break;
          }
        }
        if (imgBuf) break;
      }
    } else {
      const size = aspectRatio === '16:9' ? '1536x1024' : aspectRatio === '3:4' ? '1024x1536' : '1024x1024';
      const res = await proxyFetch(`${base}/images/generations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
          ...(provider.headers ?? {}),
        },
        body: JSON.stringify({ model, prompt: fullPrompt, n: 1, size, response_format: 'b64_json' }),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`生图接口返回 ${res.status}: ${text.slice(0, 260)}`);
      const data = JSON.parse(text) as { data?: { b64_json?: string; url?: string }[] };
      const first = data.data?.[0];
      if (first?.b64_json) {
        imgBuf = Buffer.from(first.b64_json, 'base64');
        mime = 'image/png';
      } else if (first?.url) {
        const imgRes = await proxyFetch(first.url, { signal: ctrl.signal });
        if (imgRes.ok) {
          imgBuf = Buffer.from(await imgRes.arrayBuffer());
          mime = imgRes.headers.get('content-type') || 'image/png';
        }
      }
    }
  } catch (e) {
    throw new Error(`AI 生图失败（${model}）：${formatFetchError(e)}`);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }

  if (!imgBuf || imgBuf.byteLength < 64) {
    throw new Error(`模型 ${model} 未返回有效图片数据`);
  }

  const ext = mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : mime.includes('webp') ? '.webp' : '.png';
  const aid = newId('a');
  const stored = `ai-${aid}${ext}`;
  const dir = path.join(ASSET_DIR, opts.projectId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, stored), imgBuf);

  const filename = `AI配图_${opts.prompt.replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 16) || aid}${ext}`;
  Assets.create({
    id: aid,
    projectId: opts.projectId,
    filename,
    stored,
    mime,
    kind: 'image',
    size: imgBuf.byteLength,
    text: null,
    isReference: false,
  });

  const dims = imageSize(imgBuf) ?? { w: 1280, h: 720 };
  return {
    id: aid,
    url: `/assets/${opts.projectId}/${stored}`,
    filename,
    width: dims.w,
    height: dims.h,
    model: `${provider.id}:${model}`,
    ...(usage ? { usage } : {}),
  };
}

const VARIATION_DIRECTIONS = [
  'Composition Variation A: balanced hero focal point, crisp studio lighting, strong foreground depth.',
  'Composition Variation B: dynamic angled isometric / architectural perspective with subtle glowing data accents.',
  'Composition Variation C: refined minimalist frosted-glass editorial aesthetic, generous clean negative space, subtle depth.',
  'Composition Variation D: sleek macro close-up geometric abstraction with luminous gradients.',
];

/** 并发生成多组差异化视觉备选（默认 3 张），供用户在画布上自由挑选替换或忽略 */
export async function generateProjectImageVariants(opts: {
  projectId: string;
  prompt: string;
  count?: number;
  width?: number;
  height?: number;
  theme?: Theme;
  styleGuide?: string;
  referenceImages?: StyleReferenceImage[];
  kind?: 'illustration' | 'icon';
  signal?: AbortSignal;
}): Promise<{ variants: GeneratedImageAsset[]; errors: string[]; model: string | null }> {
  const picked = resolveImageModel();
  if (!picked) {
    return { variants: [], errors: ['当前未检测到可用生图模型'], model: null };
  }
  const n = Math.max(1, Math.min(4, opts.count ?? 3));
  const settled = await Promise.allSettled(
    Array.from({ length: n }, (_, idx) =>
      generateProjectImage({
        projectId: opts.projectId,
        prompt: opts.prompt,
        width: opts.width,
        height: opts.height,
        theme: opts.theme,
        styleGuide: opts.styleGuide,
        referenceImages: opts.referenceImages,
        kind: opts.kind,
        variationHint: VARIATION_DIRECTIONS[idx % VARIATION_DIRECTIONS.length],
        signal: opts.signal,
      }),
    ),
  );
  const variants: GeneratedImageAsset[] = [];
  const errors: string[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) variants.push(r.value);
    else if (r.status === 'rejected') errors.push((r.reason as Error)?.message ?? String(r.reason));
  }
  return {
    variants,
    errors,
    model: `${picked.provider.id}:${picked.model}`,
  };
}
