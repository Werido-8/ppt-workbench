/**
 * 硅基流动生图接口。与 OpenAI 的差别：尺寸字段是 image_size 且各模型可选值不同，
 * 返回 images[].url（1 小时内有效，需立即下载），并且默认加可见水印。
 * 文档：https://docs.siliconflow.cn/docs/api/images-generations-post
 */
import { proxyFetch } from '../httpProxy';
import type { ProviderConfig } from '../llm';
import type { StyleReferenceImage } from './templateStyle';

export const isSiliconFlow = (p: ProviderConfig) => p.id === 'siliconflow' || /^https?:\/\/[^/]*\bsiliconflow\.(?:cn|com)(?:[:/]|$)/i.test(p.baseUrl.trim());

const FALLBACK_SIZE = '1024x1024';

/** 前五项取自官方文档；Z-Image 等文档没列尺寸的模型用最后的通用尺寸 */
const SIZES: [RegExp, string[]][] = [
  [/qwen-image/i, ['1328x1328', '1664x928', '928x1664', '1472x1140', '1140x1472', '1584x1056', '1056x1584']],
  [/moss-image/i, ['1024x1024', '832x1216', '1216x832', '896x1152', '1152x896', '768x1344', '1344x768', '1568x672']],
  [/sensenova/i, ['2720x1536', '1536x2720', '2496x1664', '1664x2496', '2336x1760', '1760x2336', '2048x2048']],
  [/kolors/i, ['1024x1024', '960x1280', '768x1024', '720x1440', '720x1280', '1280x960', '1280x720']],
  [/./, ['1024x1024', '1280x720', '1152x864', '864x1152', '1344x576']],
];

/** 选宽高比最接近的可用尺寸 */
export function siliconFlowSize(model: string, aspectRatio: string): string {
  const [w, h] = aspectRatio.split(':').map(Number);
  const off = (size: string) => {
    const [a, b] = size.split('x').map(Number);
    return Math.abs(Math.log(a / b / (w / h)));
  };
  return SIZES.find(([re]) => re.test(model))![1].reduce((best, s) => (off(s) < off(best) ? s : best));
}

/** 目前只有 SenseNova 文生图支持把模板图当风格参考 */
export const siliconFlowMaxRefs = (model: string) => (/sensenova/i.test(model) ? 4 : 0);

const NEGATIVE = 'text, letters, Chinese characters, numbers, captions, logo, UI labels, blurry, low quality, distorted';

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

export async function siliconFlowImage(opts: {
  provider: ProviderConfig;
  model: string;
  key: string;
  prompt: string;
  aspectRatio: string;
  refs: StyleReferenceImage[];
  signal: AbortSignal;
  /** 限流或繁忙时的重试间隔，测试中缩短 */
  retryDelays?: number[];
}): Promise<Buffer> {
  const { provider, model, key, signal } = opts;
  const refs = opts.refs.slice(0, siliconFlowMaxRefs(model));
  const delays = opts.retryDelays ?? [3000, 8000];
  let size = siliconFlowSize(model, opts.aspectRatio);

  for (let attempt = 0; ; ) {
    signal.throwIfAborted();
    const res = await proxyFetch(`${provider.baseUrl.replace(/\/+$/, '')}/images/generations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        // 平台默认加可见的 AI 水印。关闭后需自行在成品上标注“AI 生成”，因此只在部署者明确设置时关闭
        ...(process.env.PPTW_IMAGE_WATERMARK === '0' ? { 'X-Enable-Watermark': '0' } : {}),
        ...(provider.headers ?? {}),
      },
      body: JSON.stringify({
        model,
        prompt: opts.prompt,
        negative_prompt: NEGATIVE,
        image_size: size,
        ...(refs.length ? { images: refs.map((r) => ({ url: `data:${r.mimeType};base64,${r.dataBase64}` })) } : {}),
      }),
      signal,
    });
    const text = await res.text();
    if (res.ok) {
      const url = (JSON.parse(text) as { images?: { url?: string }[] }).images?.[0]?.url;
      if (!url) throw new Error('生图接口没有返回图片地址');
      const img = await proxyFetch(url, { signal });
      if (!img.ok) throw new Error(`图片已生成，但下载失败（${img.status}）`);
      return Buffer.from(await img.arrayBuffer());
    }
    if ([429, 503, 504].includes(res.status) && attempt < delays.length) {
      await wait(delays[attempt++], signal);
      continue;
    }
    if (res.status === 400 && /size/i.test(text) && size !== FALLBACK_SIZE) {
      size = FALLBACK_SIZE;
      continue;
    }
    throw new Error(`生图接口返回 ${res.status}: ${text.slice(0, 260)}`);
  }
}

/** 下载地址的 content-type 不一定可靠，按文件头判断 */
export function sniffImageMime(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
