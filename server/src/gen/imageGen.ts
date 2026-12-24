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
import { recordUsage } from '../usage';
import { loadModelConfig, type LlmUsage, type ProviderConfig } from '../llm';
import { buildGeminiUsage, type GeminiUsageMetadata } from '../llmPricing';
import { isSiliconFlow, siliconFlowImage, siliconFlowMaxRefs, sniffImageMime } from './siliconflowImage';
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

/** 能从文字生成图片的模型；-Edit 类必须带原图，不能用来配图 */
const isTextToImage = (m: string) => /image|banana|dall-e|flux|kolors|stable-diffusion|sdxl|sensenova/i.test(m) && !/image-edit/i.test(m);

function keyForProvider(p: ProviderConfig): string | null {
  if (p.noAuth) return '';
  if (p.apiKey?.trim()) return p.apiKey.trim();
  if (p.apiKeyEnv && process.env[p.apiKeyEnv]?.trim()) return process.env[p.apiKeyEnv]!.trim();
  return null;
}

/** Gemini 官方接口的同一个 Key 即可调用生图模型，模型列表里没勾选时默认使用它；自定义网关不猜测，需用户选择 */
const DEFAULT_GEMINI_IMAGE_MODEL = GEMINI_IMAGE_PRIORITY[0];
const isOfficialGemini = (baseUrl: string) => /^https:\/\/generativelanguage\.googleapis\.com(?:\/|$)/i.test(baseUrl.trim());

/** 自动发现可用的生图模型；configuredOnly 只认模型列表中明确配置的 */
export function resolveImageModel(opts: { configuredOnly?: boolean } = {}): { provider: ProviderConfig; model: string; key: string } | null {
  const cfg = loadModelConfig();

  // 0) 用户在「模型与流程」里明确选择的配图模型
  const [pid, ...rest] = (cfg.routing.image ?? '').split(':');
  const chosen = rest.length ? cfg.providers.find((p) => p.id === pid) : undefined;
  const chosenKey = chosen ? keyForProvider(chosen) : null;
  if (chosen && chosenKey !== null) return { provider: chosen, model: rest.join(':'), key: chosenKey };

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
    const hit = p.models.find(isTextToImage);
    if (hit) return { provider: p, model: hit, key };
  }

  // 3) 都没配置时，有 Gemini 官方 Key 就直接用默认生图模型
  if (!opts.configuredOnly) {
    for (const p of cfg.providers) {
      const key = p.type === 'gemini' && isOfficialGemini(p.baseUrl) ? keyForProvider(p) : null;
      if (key) return { provider: p, model: DEFAULT_GEMINI_IMAGE_MODEL, key };
    }
  }

  return null;
}

/** 设置页可选的配图模型：已勾选的生图模型，加上 Gemini 接口（含转发地址）常见的几款 */
export function listImageModelOptions(): { ref: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const p of loadModelConfig().providers) {
    if (p.type === 'anthropic' || keyForProvider(p) === null) continue;
    const models = p.models.filter(isTextToImage);
    if (p.type === 'gemini') models.push(...GEMINI_IMAGE_PRIORITY);
    for (const m of models) seen.set(`${p.id}:${m}`, `${p.name || p.id} · ${m}`);
  }
  return [...seen].map(([ref, label]) => ({ ref, label }));
}

export const IMAGE_ASPECT_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4'] as const;
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];

/** hero-right / isometric-white / banner-top / ambient-bg 为商业 PPT 专用构图，illustration / icon 为通用素材 */
export type ImageKind = 'hero-right' | 'isometric-white' | 'banner-top' | 'ambient-bg' | 'illustration' | 'icon';

export interface ImagePalette {
  /** 页面底色 #RRGGBB */
  background: string;
  dark: boolean;
  accents: string[];
}

function pickAspectRatio(w?: number, h?: number): ImageAspectRatio {
  if (!w || !h) return '16:9';
  const r = w / h;
  if (r >= 2.05) return '21:9';
  if (r >= 1.55) return '16:9';
  if (r >= 1.15) return '4:3';
  if (r <= 0.85) return '3:4';
  return '1:1';
}

const PREMIUM_3D_STYLE =
  'Render style: photorealistic high-end 3D render for a premium enterprise keynote, physically based materials (frosted glass, satin metal, matte ceramic) with fine bevels and rich surface detail, soft global illumination, clean studio lighting, subtle contact shadow, restrained realistic detail; not cartoonish, not toy-like, no neon glow, no lens flare.';

function compositionRule(kind: ImageKind, palette?: ImagePalette): string {
  const bg = palette?.background ?? '#FFFFFF';
  const seamless = `a perfectly seamless, uniform solid ${bg} background`;
  switch (kind) {
    case 'hero-right':
      return `${PREMIUM_3D_STYLE} Composition: cover hero visual. Place the main subject in the right two thirds; the left third fades into empty ${bg} space reserved for a headline. Blend all outer areas smoothly into ${bg}.`;
    case 'isometric-white':
      return `${PREMIUM_3D_STYLE} Composition: one complete isometric 3D model, centered, occupying about 70% of the frame, fully visible and never cropped, on ${seamless}. No horizon, no floor line, no scenery, no frame, no vignette; keep all four edges and corners empty.`;
    case 'banner-top':
      return `${PREMIUM_3D_STYLE} Composition: ultra-wide panoramic banner. Subjects spread horizontally along the upper and middle area; the lower third dissolves softly into plain ${bg}.`;
    case 'ambient-bg':
      return `Composition: very subtle abstract slide background of smooth frosted-glass curves and soft gradients based on ${bg}, extremely low contrast, large empty center for readable content, no distinct objects.`;
    case 'icon':
      return 'Asset type: single centered modern enterprise UI icon / 3D badge with generous clean margins, clean pure or subtly tinted background, sharp silhouette, suitable for a PowerPoint slide icon.';
    case 'illustration':
      return 'Asset type: modern enterprise presentation visual illustration, crisp lighting, high contrast, uncluttered composition.';
  }
}

export function buildVisualPrompt(
  rawPrompt: string,
  opts: {
    theme?: Theme;
    styleGuide?: string;
    hasRefImages?: boolean;
    kind?: ImageKind;
    palette?: ImagePalette;
    variationHint?: string;
  },
): string {
  const palette = opts.theme
    ? `Color palette: primary #${opts.theme.colors.primary}, accent #${opts.theme.colors.accent}, light clean surface #${opts.theme.colors.background}.`
    : opts.palette
      ? `Color palette: ${opts.palette.accents.length ? `accents ${opts.palette.accents.join(', ')} with neutral tones` : 'restrained cool neutral tones'}, matching a ${opts.palette.dark ? 'dark' : 'light'} slide with background ${opts.palette.background}.`
      : '';
  const kindRule = compositionRule(opts.kind ?? 'illustration', opts.palette);
  const sameMotif = opts.kind === 'hero-right' || opts.kind === 'ambient-bg' || opts.kind === 'banner-top';
  const refRule = !opts.hasRefImages
    ? ''
    : sameMotif
      ? 'STYLE REFERENCE: The new image must look like it belongs to the same series as the attached reference image(s). Keep the same main visual motif, shapes, flow, materials, colors, density and lighting, with equal richness of detail. Ignore every piece of text, logo, icon, card and page layout in the reference; never reproduce them.'
      : 'STYLE REFERENCE: Follow the attached template reference image(s) closely for artistic style, color grading, material finish, lighting, and graphic language. Create a brand-new subject matching the prompt; DO NOT copy any text, logos, or layout from the reference.';
  return [
    rawPrompt.trim(),
    opts.styleGuide ?? '',
    palette,
    kindRule,
    refRule,
    opts.variationHint ?? '',
    'STRICT: DO NOT render any text, Chinese characters, letters, numbers, labels, logos, watermarks, UI cards or UI words inside the image.',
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
  kind?: ImageKind;
  aspectRatio?: ImageAspectRatio;
  palette?: ImagePalette;
  variationHint?: string;
  signal?: AbortSignal;
}): Promise<GeneratedImageAsset | null> {
  const picked = resolveImageModel();
  if (!picked) return null;

  const { provider, model, key } = picked;
  const base = provider.baseUrl.replace(/\/+$/, '');
  const aspectRatio = opts.kind === 'icon' ? '1:1' : (opts.aspectRatio ?? pickAspectRatio(opts.width, opts.height));
  const refs = (opts.referenceImages ?? []).slice(0, 3);
  const silicon = provider.type === 'openai' && isSiliconFlow(provider);
  const fullPrompt = buildVisualPrompt(opts.prompt, {
    theme: opts.theme,
    styleGuide: opts.styleGuide,
    hasRefImages: refs.length > 0 && (provider.type === 'gemini' || (silicon && siliconFlowMaxRefs(model) > 0)),
    kind: opts.kind,
    palette: opts.palette,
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
    } else if (silicon) {
      imgBuf = await siliconFlowImage({ provider, model, key, prompt: fullPrompt, aspectRatio, refs, signal: ctrl.signal });
      mime = sniffImageMime(imgBuf) ?? mime;
    } else {
      const size = aspectRatio === '16:9' || aspectRatio === '21:9' ? '1536x1024' : aspectRatio === '3:4' ? '1024x1536' : '1024x1024';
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
    // Gemini 就算没给图也按用量收费；其他接口不报用量，只记张数
    if (imgBuf || usage) recordUsage('image', model, usage);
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
