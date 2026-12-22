import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Outline, Template } from '@pptw/core';
import { checkDeck, validateDeck } from '@pptw/core';
import type { LlmClient } from '../src/llm';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'pptw-freeform-'));
process.env.PPTW_STORAGE_DIR = storage;
delete process.env.PPTW_MODEL_CONFIG;
process.env.LOG_LEVEL = 'silent';

// 1x1 valid PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let app: FastifyInstance;
let mockServer: http.Server;
let mockBaseUrl = '';
const seenGeminiChatCalls: { inlineCount: number; prompt: string }[] = [];

const sampleTpl: Template = {
  id: 'tpl-free-test',
  name: '蓝白科技风',
  category: '科技',
  description: '测试模板',
  scenarios: ['project-report'],
  tags: [],
  version: 1,
  theme: {
    name: '蓝白科技',
    colors: {
      primary: '1D4ED8',
      secondary: '0EA5E9',
      accent: '06B6D4',
      background: 'F8FAFC',
      surface: 'FFFFFF',
      text: '0F172A',
      textMuted: '64748B',
      line: 'E2E8F0',
    },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
  },
  style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'full', cardStyle: 'filled', cardRadius: 10, sectionStyle: 'primary' },
  master: { elements: [] },
};

beforeAll(async () => {
  mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.includes('gemini-3.1-flash-image:generateContent')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: TINY_PNG_B64 } }] } }],
          }),
        );
      }
      if (req.url?.includes('gemini-4-hydrogen:generateContent')) {
        const parsed = JSON.parse(body) as { contents?: { parts?: { text?: string; inlineData?: unknown }[] }[]; systemInstruction?: { parts?: { text?: string }[] } };
        const parts = parsed.contents?.flatMap((c) => c.parts ?? []) ?? [];
        const inlineCount = parts.filter((p) => !!p.inlineData).length;
        const prompt = `${parsed.systemInstruction?.parts?.map((p) => p.text).join('\n') ?? ''}\n${parts.map((p) => p.text ?? '').join('\n')}`;
        seenGeminiChatCalls.push({ inlineCount, prompt });

        let textOut = '正常';
        if (prompt.includes('多模态资料分析助手')) {
          textOut = '## 参考图与文档分析\n- 已结合上传参考图与文档提取核心结构';
        } else if (prompt.includes('内容策划专家')) {
          textOut = JSON.stringify({
            title: '多模态融合项目方案',
            slides: [
              { layout: 'cover', title: '多模态融合项目方案', subtitle: '参考图视觉延续' },
              { layout: 'image-text', title: '核心建设架构', bullets: ['基于参考图视觉风格生成', '兼顾文档真实指标'] },
            ],
          });
        } else if (prompt.includes('选择最接近的基础结构')) {
          textOut = JSON.stringify({
            baseTemplateId: 'default-fallback',
            theme: {
              name: '定制参考风格',
              colors: { primary: '0F766E', secondary: '14B8A6', accent: '2DD4BF', background: 'F8FAFC', surface: 'FFFFFF', text: '0F172A', textMuted: '64748B', line: 'CBD5E1' },
              fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
            },
            style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'split', cardStyle: 'filled', cardRadius: 12, sectionStyle: 'tint' },
            visualBlueprint: '深青渐变配通透圆角卡片',
            reason: '从用户参考图提取深青磨砂风格',
          });
        } else if (prompt.includes('1280×720 矢量幻灯片 JSON')) {
          textOut = JSON.stringify({
            background: { color: 'theme:background' },
            elements: [
              { type: 'text', role: 'title', x: 56, y: 40, w: 800, h: 48, text: '核心建设架构', style: { fontSize: 26, color: 'theme:text', bold: true } },
              { type: 'imageSlot', x: 680, y: 140, w: 520, h: 420, cropShape: 'roundRect', prompt: 'clean futuristic emerald architecture diagram matching reference style' },
            ],
          });
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: textOut }] } }] }));
      }
      res.writeHead(404);
      res.end('{}');
    });
  });

  await new Promise<void>((r) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address() as { port: number };
      mockBaseUrl = `http://127.0.0.1:${addr.port}/v1beta`;
      r();
    });
  });

  const { buildApp } = await import('../src/index');
  app = await buildApp();
  await app.ready();

  await app.inject({
    method: 'POST',
    url: '/api/models/providers',
    payload: {
      id: 'gemini-mock',
      name: 'Gemini Mock',
      type: 'gemini',
      baseUrl: mockBaseUrl,
      apiKey: 'AIza-test-key',
      models: ['gemini-4-hydrogen', 'gemini-3.1-flash-image'],
      jsonMode: true,
      setAsDefault: true,
    },
  });
}, 30000);

afterAll(async () => {
  await app?.close();
  await new Promise<void>((r) => mockServer?.close(() => r()));
  try {
    fs.rmSync(storage, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('AI 自由视觉设计引擎与零配置生图素材', () => {
  it('normalizeDesignedSlide 补齐缺失样式、清理 Markdown 符号、自动注入动态页码且不崩溃', async () => {
    const { normalizeDesignedSlide } = await import('../src/gen/aiSlideDesigner');
    const { slide, imageSlots } = normalizeDesignedSlide(
      {
        elements: [
          { type: 'text', role: 'title', x: 56, y: 40, w: 800, h: 48, text: '**五大运行痛点**' },
          {
            type: 'chart',
            chartKind: 'column',
            title: '运维效率提升',
            x: 60,
            y: 160,
            w: 540,
            h: 360,
            categories: ['Q1', 'Q2', 'Q3'],
            series: [{ name: '效率', values: [40, 68, 92] }],
          },
          { type: 'imageSlot', x: 660, y: 160, w: 520, h: 360, prompt: 'modern smart power substation 3d illustration' },
        ],
      },
      { layout: 'image-text', slideIndex: 3, totalSlides: 12, deckTitle: '智能厂站项目介绍' },
    );
    expect(slide.elements.some((e) => e.type === 'text' && e.text === '五大运行痛点')).toBe(true);
    expect(slide.elements.some((e) => e.type === 'chart')).toBe(true);
    expect(slide.elements.some((e) => e.type === 'text' && e.text === '04 / 12')).toBe(true);
    expect(imageSlots).toHaveLength(1);
  });

  it('零配置自动发现 Gemini 生图模型，自由设计整份 Deck 并生成可编辑图片与原生图表', async () => {
    const { designDeckWithAi } = await import('../src/gen/aiSlideDesigner');
    const { resolveImageModel } = await import('../src/gen/imageGen');
    const picked = resolveImageModel();
    expect(picked?.model).toBe('gemini-3.1-flash-image');

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '智能厂站项目介绍', designMode: 'ai-freeform', pageCount: 4 } },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    // 工作台随手 AI 生图接口也可用
    const aiImg = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/ai/image`,
      payload: { prompt: 'smart power station 3d isometric diagram' },
    });
    expect(aiImg.statusCode, JSON.stringify(aiImg.json())).toBe(200);
    expect(aiImg.json().url).toMatch(new RegExp(`^/assets/${pid}/ai-`));

    const mockLlm: LlmClient = {
      label: 'gemini-mock:gemini-4-hydrogen',
      async chat() {
        return JSON.stringify({
          background: { color: 'theme:background' },
          elements: [
            { type: 'text', role: 'title', x: 56, y: 40, w: 900, h: 48, text: '智能厂站项目介绍', style: { fontSize: 28, color: 'theme:text', bold: true } },
            { type: 'shape', shape: 'roundRect', x: 56, y: 140, w: 540, h: 460, fill: 'theme:surface', radius: 12 },
            { type: 'text', role: 'body', x: 80, y: 170, w: 490, h: 380, text: '全面打通规程知识库与设备巡检闭环', style: { fontSize: 15, color: 'theme:text' } },
            { type: 'imageSlot', x: 640, y: 140, w: 580, h: 460, cropShape: 'roundRect', prompt: 'clean 3d enterprise power grid digital twin' },
          ],
          notes: '本页介绍智能厂站核心建设目标。',
        });
      },
    };

    const outline: Outline = {
      title: '智能厂站项目介绍',
      slides: [
        { layout: 'cover', title: '智能厂站项目介绍', subtitle: '数字化运维升级' },
        { layout: 'image-text', title: '五大运行痛点与破局路径', bullets: ['痛点一', '痛点二', '痛点三', '痛点四', '痛点五'] },
      ],
    };

    const res = await designDeckWithAi(sampleTpl, outline, {
      projectId: pid,
      llm: mockLlm,
      refs: [],
      images: [],
    });

    expect(res.fallbackSlides).toEqual([]);
    expect(res.generatedImages).toBe(2);
    expect(res.deck.slides[0].elements.some((e) => e.type === 'image' && e.src.startsWith(`/assets/${pid}/ai-`))).toBe(true);
    expect(validateDeck(res.deck)).toEqual([]);
    expect(() => checkDeck(res.deck)).not.toThrow();

    // 一次性生成 3 组差异化备选配图接口（供用户挑选替换或忽略）
    const vars = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/ai/image-variants`,
      payload: { prompt: '换一张更具现代科技感与立体光效的电力数字孪生图', count: 3, width: 520, height: 460 },
    });
    expect(vars.statusCode, JSON.stringify(vars.json())).toBe(200);
    expect(vars.json().variants).toHaveLength(3);
    expect(vars.json().variants[0].url).toMatch(new RegExp(`^/assets/${pid}/ai-`));
  });

  it('提取参考模板视觉 DNA（真实封面底图、配色与风格参考图）并自动继承到自由设计封面与生图请求', async () => {
    const { extractTemplateVisualDNA } = await import('../src/gen/templateStyle');
    const { designDeckWithAi } = await import('../src/gen/aiSlideDesigner');

    // 写入一张临时模板参考图到隔离的 ASSET_DIR/tpl-emerald-test/
    const tplAssetDir = path.join(storage, 'assets', 'tpl-emerald-test');
    fs.mkdirSync(tplAssetDir, { recursive: true });
    // 构造 > 2KB 的有效 PNG Buffer（满足最小风格参考图体积阈值）
    const bigPng = Buffer.concat([Buffer.from(TINY_PNG_B64, 'base64'), Buffer.alloc(3000, 0)]);
    fs.writeFileSync(path.join(tplAssetDir, 'cover-bg.png'), bigPng);

    const nativeTpl: Template = {
      ...sampleTpl,
      id: 'emerald-test',
      name: '项目介绍通用模板_翡翠磨砂科技风',
      kind: 'native-pptx',
      mediaAssets: [{ name: 'cover-bg.png', url: '/assets/tpl-emerald-test/cover-bg.png', width: 1280, height: 720 }],
      nativeSlides: [
        {
          index: 0,
          name: '封面页',
          description: '封面',
          archetype: 'cover',
          slide: {
            id: 's0',
            background: { image: '/assets/tpl-emerald-test/cover-bg.png' },
            elements: [
              { id: 't0', type: 'text', role: 'title', x: 80, y: 200, w: 700, h: 80, text: '封面', style: { fontSize: 36, color: 'FFFFFF', bold: true } },
            ],
          },
          slots: [],
        },
      ],
    };

    const dna = extractTemplateVisualDNA(nativeTpl);
    expect(dna.coverBg?.image).toBe('/assets/tpl-emerald-test/cover-bg.png');
    expect(dna.coverBg?.textTone).toBe('light');
    expect(dna.referenceImages).toHaveLength(1);
    expect(dna.illustrationStyleGuide).toContain('emerald green');
    expect(dna.illustrationStyleGuide).toContain('frosted glassmorphism');

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '翡翠科技项目介绍', designMode: 'ai-freeform', pageCount: 4 } },
    });
    const pid = cr.json().id as string;

    let capturedImagesCount = 0;
    let capturedPrompt = '';
    const mockLlm: LlmClient = {
      label: 'gemini-mock:gemini-4-hydrogen',
      async chat(messages) {
        const userMsg = messages.find((m) => m.role === 'user');
        capturedImagesCount = userMsg?.images?.length ?? 0;
        capturedPrompt = userMsg?.content ?? '';
        return JSON.stringify({
          background: { color: 'theme:background' },
          elements: [
            { type: 'text', role: 'title', x: 56, y: 120, w: 800, h: 64, text: '翡翠科技项目介绍', style: { fontSize: 36, color: 'FFFFFF', bold: true } },
            { type: 'image', role: 'decoration', x: 900, y: 120, w: 280, h: 200, src: '/assets/tpl-emerald-test/cover-bg.png', fit: 'contain', clipShape: 'roundRect' },
          ],
        });
      },
    };

    const out = await designDeckWithAi(
      nativeTpl,
      { title: '翡翠科技项目介绍', slides: [{ layout: 'cover', title: '翡翠科技项目介绍' }] },
      { projectId: pid, llm: mockLlm, refs: [], images: [] },
    );
    expect(capturedImagesCount).toBe(1);
    expect(capturedPrompt).toContain('/assets/tpl-emerald-test/cover-bg.png');
    expect(out.deck.slides[0].background?.image).toBe('/assets/tpl-emerald-test/cover-bg.png');
    expect(out.deck.slides[0].elements.some((e) => e.type === 'image' && e.src === '/assets/tpl-emerald-test/cover-bg.png')).toBe(true);
    expect(out.deck.meta?.styleReferenceCount).toBe(1);
  });

  it('无模板模式：同时上传风格参考图与文档（?role=style / PATCH role）并完整贯穿分析、风格、大纲、生成与多模态生图', async () => {
    seenGeminiChatCalls.length = 0;
    const { runPhase } = await import('../src/gen/runner');
    const { resolveAsset } = await import('../src/routes');

    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '', requirements: '请参考附带截图与方案文档生成汇报', templateId: null, designMode: 'ai-freeform', pageCount: 4 } },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    // 使用 Node FormData + fetch/inject? 使用 app.inject 模拟 multipart 上传参考图与文档
    const boundary = '----pptwTestBoundary987';
    const refImgBuf = Buffer.concat([Buffer.from(TINY_PNG_B64, 'base64'), Buffer.alloc(1024, 0)]);
    const partStyle = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="style-shot.png"\r\nContent-Type: image/png\r\n\r\n`),
      refImgBuf,
      Buffer.from('\r\n'),
    ]);
    const partDoc = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="plan.txt"\r\nContent-Type: text/plain\r\n\r\n核心指标：设备上线率提升至 98.5%\r\n--${boundary}--\r\n`,
    );
    const upStyle = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/uploads?role=style`,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([partStyle, partDoc]),
    });
    expect(upStyle.statusCode, JSON.stringify(upStyle.json())).toBe(200);
    const uploaded = upStyle.json() as { id: string; kind: string; role: string; url: string }[];
    const styleAsset = uploaded.find((x) => x.kind === 'image');
    const docAsset = uploaded.find((x) => x.kind === 'text');
    expect(styleAsset?.role).toBe('style');
    expect(docAsset?.role).toBe('ref');

    // 验证可切换素材角色（ref <-> style）
    const sw = await app.inject({ method: 'PATCH', url: `/api/projects/${pid}/assets/${styleAsset!.id}`, payload: { role: 'ref' } });
    expect(sw.statusCode).toBe(200);
    await app.inject({ method: 'PATCH', url: `/api/projects/${pid}/assets/${styleAsset!.id}`, payload: { role: 'style' } });

    const st: import('../src/gen/runner').GenState = {
      projectId: pid,
      brief: { topic: '参考图定制PPT', templateId: null, designMode: 'ai-freeform', pageCount: 4 },
      refs: [{ name: 'plan.txt', text: '核心指标：设备上线率提升至 98.5%' }],
      images: [],
      imageItems: [],
      styleImages: [{ url: styleAsset!.url, filename: 'style-shot.png' }],
    };
    const env: import('../src/gen/runner').StageEnv = {
      emit: () => undefined,
      resolveAsset,
      saveRender: () => [],
    };

    await runPhase('outline', st, 'standard', env);
    expect(st.outline?.slides.length).toBeGreaterThanOrEqual(2);
    await runPhase('deck', st, 'standard', env);
    expect(st.deck?.slides.length).toBeGreaterThanOrEqual(2);
    // 验证大纲分析、风格提取、每页设计都真实收到了上传的风格参考图 inlineData
    const multimodalCalls = seenGeminiChatCalls.filter((c) => c.inlineCount >= 1);
    expect(multimodalCalls.length).toBeGreaterThanOrEqual(4);
    expect(st.deck?.slides.some((s) => s.elements.some((e) => e.type === 'image' && e.src.startsWith(`/assets/${pid}/ai-`)))).toBe(true);
  });

  it('后台生成任务断线不中止，支持 status/stream 断线恢复查询', async () => {
    const cr = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { brief: { topic: '可恢复后台任务测试', designMode: 'ai-freeform', pageCount: 4 } },
    });
    expect(cr.statusCode).toBe(200);
    const pid = cr.json().id as string;

    const genRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/generate/outline`,
    });
    expect(genRes.statusCode).toBe(200);
    expect(genRes.body).toContain('"type":"result"');

    const stRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${pid}/generate/status`,
    });
    expect(stRes.statusCode).toBe(200);
    expect(stRes.json().status).toBe('done');
    expect(stRes.json().phase).toBe('outline');
    expect(Array.isArray(stRes.json().log)).toBe(true);

    const streamRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${pid}/generate/stream`,
    });
    expect(streamRes.statusCode).toBe(200);
    expect(streamRes.body).toContain('"type":"snapshot"');
    expect(streamRes.body).toContain('"type":"result"');

    const activeRes = await app.inject({ method: 'GET', url: '/api/generate/active' });
    expect(activeRes.statusCode).toBe(200);
    expect(Array.isArray(activeRes.json())).toBe(true);
  });

  it('审美抛光自动升级直角线框卡片为柔和圆角浮雕卡、防 01 徽章折行，并能提取原生母版页蓝图', async () => {
    const { normalizeDesignedSlide } = await import('../src/gen/aiSlideDesigner');
    const { describeNativeSlideBlueprint } = await import('../src/gen/templateStyle');

    const { slide } = normalizeDesignedSlide(
      {
        elements: [
          { type: 'shape', shape: 'rect', x: 56, y: 150, w: 360, h: 220, fill: 'FFFFFF', stroke: { color: 'E2E8F0', width: 1.5 } },
          { type: 'shape', shape: 'roundRect', x: 72, y: 168, w: 28, h: 28, fill: 'theme:primary', text: '01', style: { fontSize: 16, color: 'FFFFFF', bold: true } },
        ],
      },
      { layout: 'cards', slideIndex: 2, totalSlides: 10, deckTitle: '测试演示' },
    );

    const card = slide.elements[0];
    expect(card.type).toBe('shape');
    if (card.type === 'shape') {
      expect(card.shape).toBe('roundRect');
      expect(card.radius).toBeGreaterThanOrEqual(8);
      expect(card.stroke?.width).toBeLessThanOrEqual(0.75);
      expect(card.shadow).toBeTruthy();
    }

    const badge = slide.elements[1];
    expect(badge.type).toBe('shape');
    if (badge.type === 'shape') {
      expect(badge.w).toBeGreaterThanOrEqual(38);
      expect(badge.h).toBeGreaterThanOrEqual(36);
      expect(badge.style?.fontSize).toBeLessThanOrEqual(13);
      expect(badge.style?.align).toBe('center');
    }

    const bp = describeNativeSlideBlueprint({
      index: 6,
      name: '四大核心业务场景',
      archetype: 'workflow',
      description: '图文沉浸式四列卡片展示',
      repeatable: true,
      slots: [],
      slide: {
        id: 'proto-7',
        layout: 'cards',
        elements: [
          { id: 'c1', type: 'shape', shape: 'roundRect', x: 60, y: 180, w: 260, h: 360, fill: 'FFFFFF', radius: 16, shadow: { color: '0F172A', opacity: 0.08, blur: 16, offsetX: 0, offsetY: 6 } },
          { id: 'c2', type: 'shape', shape: 'roundRect', x: 340, y: 220, w: 260, h: 360, fill: null, gradient: { type: 'linear', angle: 135, stops: [{ pos: 0, color: '1D4ED8' }, { pos: 1, color: '0EA5E9' }] }, radius: 16 },
          { id: 'img1', type: 'image', x: 60, y: 180, w: 260, h: 140, src: '/assets/tpl-01/image5.jpg', fit: 'cover' },
        ],
      },
    });
    expect(bp).toContain('/assets/tpl-01/image5.jpg');
    expect(bp).toContain('四大核心业务场景');
  });
});
