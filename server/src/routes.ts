import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Deck, EditScope, Outline, Template } from '@pptw/core';
import { briefModelError, buildDeckFromOutline, checkDeck, newId, NOTE_AUDIENCES, splitEditThenAppend, validateDeck, type NoteAudience } from '@pptw/core';
import { canReadAsset, canWriteTemplate, findForeignRef, projectOwner } from './access';
import { ASSET_DIR, MAX_UPLOAD_MB, RENDER_DIR } from './config';
import { Assets, Projects, TemplateOwners, Versions, type Brief, type GenLogEntry } from './db';
import { deleteProvider, discoverModels, getEfforts, getLlm, getLlmByRef, getReasoningEffort, getRouting, makeDraftClient, providerStatus, saveProvider, saveRouting, type LlmUsage } from './llm';
import { mergeUsages } from './llmPricing';
import {
  copyProjectAssetsToTemplate, copyTemplate, deleteUserTemplate, getFallbackTemplate, getNativeTemplatePptxPath, getPipeline, getScenario, getTemplate, listPipelines, listScenarios, listSkills, listTemplates, localizeAssets,
  saveNativeTemplateFiles, savePipeline, saveTemplate, skillDoc, STAGE_LABEL,
} from './registry';
import { exportDeckPptx, exportPptx } from './export/pptx';
import { parseReference } from './refs/parse';
import { isLibreOfficeAvailable, renderPptxToPngs } from './render/libre';
import { extractThemeFromPptx } from './templates/pptxTheme';
import { parseNativePptxTemplate } from './templates/pptxParser';
import { OutlineSchema, runPhase, type GenState, type StageEnv } from './gen/runner';
import { SAMPLE_OUTLINE } from './gen/sample';
import { renderScenarioPrompt } from './gen/prompts';
import { applyTemplateOps, proposeEdit } from './ai/edit';
import { checkDeckWithAi } from './ai/checkAi';
import { chatOutline } from './ai/outlineChat';
import { reviewCanvasSlide } from './gen/canvasReview';
import { generateHtmlCanvasNotes } from './gen/speakerNotes';
import { generateProjectImage, generateProjectImageVariants, listImageModelOptions, resolveImageModel } from './gen/imageGen';
import { buildCustomVisualDNA, extractTemplateVisualDNA } from './gen/templateStyle';
import {
  generateHtmlCanvasSlides,
  generateHtmlSlideFromOutline,
  patchHtmlCanvasElement,
  splitBalancedSlides,
} from './gen/htmlSlideCanvas';
import { cancelCanvasJob, followCanvasJob, isCanvasRunning, listCanvasTasks, newCanvasUserMsg, startCanvasJob, unfollowCanvasJob, type CanvasEvent } from './gen/canvasJobs';
import { listAiImageUrls } from './gen/aiImageSlots';
import { buildShareVeil } from './gen/shareVeil';
import { renderSharePasscodePage, renderSharePresentationPage, shareUsesAsset } from './gen/sharePage';

const SAFE = /^[A-Za-z0-9_.-]+$/;

const SHARE_IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

/** /assets/<projectId>/<file> → 本地路径（防目录穿越） */
export function resolveAsset(src: string): string | null {
  const m = src.match(/^\/assets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!m || !SAFE.test(m[2])) return null;
  const p = path.join(ASSET_DIR, m[1], m[2]);
  return p.startsWith(ASSET_DIR) ? p : null;
}

function saveRender(projectId: string, pages: Buffer[]): string[] {
  const dir = path.join(RENDER_DIR, projectId);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  return pages.map((b, i) => {
    const f = `p${stamp}-${i + 1}.png`;
    fs.writeFileSync(path.join(dir, f), b);
    return `/renders/${projectId}/${f}`;
  });
}

const ALLOWED_EXT = new Set(['.docx', '.pdf', '.pptx', '.md', '.markdown', '.txt', '.csv', '.png', '.jpg', '.jpeg', '.gif', '.webp']);

const BriefSchema = z.object({
  topic: z.string().max(200).optional().default(''),
  scenario: z.string().optional(),
  purpose: z.string().max(500).optional(),
  audience: z.string().max(200).optional(),
  requirements: z.string().max(8000).optional(),
  pageCount: z.coerce.number().int().min(1).max(40).optional(),
  templateId: z.string().nullable().optional(),
  designMode: z.enum(['ai-freeform', 'template-fill']).optional(),
  styleDescription: z.string().max(500).optional(),
  pipelineId: z.string().optional(),
  presenter: z.string().max(100).optional(),
});

const ScopeSchema: z.ZodType<EditScope> = z.union([
  z.object({ type: z.literal('deck') }),
  z.object({ type: z.literal('slide'), slideId: z.string() }),
  z.object({ type: z.literal('element'), slideId: z.string(), elementIds: z.array(z.string()).min(1) }),
]);

function sse(reply: FastifyReply) {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  return (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
}

/** 生图等静默阶段每 15 秒发一次 SSE 注释行，防止反向代理因空闲断开；返回停止函数 */
function startSseHeartbeat(raw: FastifyReply['raw']): () => void {
  const timer = setInterval(() => {
    if (!raw.writableEnded) raw.write(': ping\n\n');
  }, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * 分享页和登录后的页面同域，稿件内容又由用户自己写：只允许带一次性标记的脚本运行，
 * 稿件里夹带的脚本或 onerror 之类一律不执行，否则打开别人的链接就可能被借用登录身份。
 */
function sendSharePage(reply: FastifyReply, render: (nonce: string) => string) {
  const nonce = crypto.randomBytes(16).toString('base64');
  return reply
    .type('text/html; charset=utf-8')
    .header('content-security-policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' https://cdnjs.cloudflare.com; font-src 'self' data: https://cdnjs.cloudflare.com; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'`)
    .send(render(nonce));
}

function notFound(reply: FastifyReply, what = '项目') {
  return reply.code(404).send({ error: `${what}不存在` });
}

export async function registerRoutes(app: FastifyInstance) {
  // ---------------- 系统 ----------------
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/config', async (req) => {
    const admin = req.user.role === 'admin';
    const llm = getLlm('default');
    const imgM = resolveImageModel();
    return {
      // 接口地址和密钥尾号只给管理员看
      providers: admin ? providerStatus() : providerStatus().map((p) => ({ ...p, baseUrl: '', apiKeyEnv: null, keyPreview: null })),
      routing: getRouting(),
      reasoningEffort: getReasoningEffort(),
      efforts: getEfforts(),
      imageModels: listImageModelOptions(),
      activeModel: llm?.label ?? null,
      imageModel: imgM ? `${imgM.provider.id}:${imgM.model}` : null,
      libreoffice: await isLibreOfficeAvailable(),
      maxUploadMb: MAX_UPLOAD_MB,
      stages: { ...STAGE_LABEL, edit: 'AI 局部修改' },
    };
  });

  app.post('/api/models/providers', async (req, reply) => {
    const Body = z.object({
      id: z.string().min(2).max(42),
      name: z.string().max(60).optional(),
      type: z.enum(['openai', 'anthropic', 'gemini']),
      baseUrl: z.string().min(4),
      apiKey: z.string().nullable().optional(),
      clearApiKey: z.boolean().optional(),
      apiKeyEnv: z.string().nullable().optional(),
      noAuth: z.boolean().optional(),
      models: z.array(z.string().min(1)).min(1),
      jsonMode: z.boolean().optional(),
      reasoningEffort: z.enum(['auto', 'none', 'low', 'medium', 'high']).optional(),
      timeoutMs: z.number().int().min(5000).max(600000).optional(),
      setAsDefault: z.boolean().optional(),
    });
    try {
      const provider = saveProvider(Body.parse(req.body));
      const llm = getLlm('default');
      return { ok: true, provider, activeModel: llm?.label ?? null, routing: getRouting(), reasoningEffort: getReasoningEffort() };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete('/api/models/providers/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!deleteProvider(id)) return notFound(reply, '模型供应商');
    const llm = getLlm('default');
    return { ok: true, activeModel: llm?.label ?? null, routing: getRouting(), reasoningEffort: getReasoningEffort() };
  });

  app.put('/api/models/routing', async (req) => {
    const Body = z.object({
      routing: z.record(z.string(), z.string().nullable()),
      reasoningEffort: z.enum(['auto', 'none', 'low', 'medium', 'high']).optional(),
      efforts: z.record(z.enum(['outline', 'edit', 'review']), z.enum(['auto', 'none', 'low', 'medium', 'high'])).optional(),
    });
    const parsed = Body.parse(req.body);
    const saved = saveRouting(parsed.routing, parsed.reasoningEffort, parsed.efforts);
    const llm = getLlm('default');
    return { ok: true, routing: saved.routing, reasoningEffort: saved.reasoningEffort, efforts: saved.efforts, activeModel: llm?.label ?? null };
  });

  app.post('/api/models/test', async (req, reply) => {
    const Body = z.object({
      ref: z.string().optional(),
      draft: z
        .object({
          id: z.string().optional(),
          type: z.enum(['openai', 'anthropic', 'gemini']),
          baseUrl: z.string().min(4),
          apiKey: z.string().optional(),
          apiKeyEnv: z.string().optional(),
          noAuth: z.boolean().optional(),
          model: z.string().min(1),
          jsonMode: z.boolean().optional(),
          reasoningEffort: z.enum(['auto', 'none', 'low', 'medium', 'high']).optional(),
        })
        .optional(),
    });
    const parsed = Body.parse(req.body);
    let llm: ReturnType<typeof makeDraftClient>;
    try {
      llm = parsed.draft ? makeDraftClient(parsed.draft) : parsed.ref ? getLlmByRef(parsed.ref) : null;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    if (!llm) return reply.code(400).send({ error: '该模型未配置有效密钥' });
    const t0 = Date.now();
    try {
      const out = await llm.chat([{ role: 'user', content: '只回复两个字：正常' }], {
        maxTokens: 64,
        temperature: 0,
      });
      return { ok: true, reply: out.slice(0, 50), ms: Date.now() - t0 };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  app.post('/api/models/discover', async (req, reply) => {
    const Body = z.object({
      id: z.string().optional(),
      type: z.enum(['openai', 'anthropic', 'gemini']),
      baseUrl: z.string().min(4),
      apiKey: z.string().nullable().optional(),
      apiKeyEnv: z.string().nullable().optional(),
      noAuth: z.boolean().optional(),
    });
    try {
      const parsed = Body.parse(req.body);
      const models = await discoverModels(parsed);
      return { ok: true, models };
    } catch (e) {
      const msg = (e as Error).message;
      return reply.code(msg.includes('接口返回') ? 502 : 400).send({ error: msg });
    }
  });

  // ---------------- 模板 ----------------
  // 能不能看由 auth.ts 的关卡统一判断；shared 是所有人可见的默认模板，canEdit 决定页面上有没有编辑和删除
  const describeTemplate = (req: FastifyRequest, t: Template) => ({ ...t, shared: !TemplateOwners.get(t.id), retired: TemplateOwners.isRetired(t.id), canEdit: canWriteTemplate(req.user, t.id) });
  app.get('/api/templates', async (req) => listTemplates().filter((t) => [null, req.user.id].includes(TemplateOwners.get(t.id))).map((t) => describeTemplate(req, t)));
  app.get('/api/templates/:id', async (req, reply) => {
    const t = getTemplate((req.params as { id: string }).id);
    return t ? describeTemplate(req, t) : notFound(reply, '模板');
  });
  /** 新模板归创建的人；先登记归属再写文件，中途失败也不会变成所有人可见 */
  const claimTemplate = (req: FastifyRequest, id: string) => {
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) throw new Error('模板 id 只能包含小写字母、数字和连字符');
    if (!canWriteTemplate(req.user, id)) throw new Error('这个模板 id 已被占用，请换一个');
    if (!getTemplate(id) && !TemplateOwners.get(id)) TemplateOwners.set(id, req.user.id);
  };
  /** 设为默认模板（所有人可用），或从默认模板里下架 */
  app.put('/api/templates/:id/shared', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = z.object({ shared: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    if (!getTemplate(id)) return notFound(reply, '模板');
    if (b.data.shared) TemplateOwners.set(id, null);
    else if (!TemplateOwners.get(id)) TemplateOwners.retire(id, req.user.id);
    return { ok: true };
  });
  /**
   * 用自己的模板更新一个默认模板：新模板接替它的名称、分类和位置，所有人马上用到新的；
   * 旧的改名下架而不是覆盖，用它做过的演示照常打开和导出，需要时还能恢复
   */
  app.put('/api/templates/:id/replace', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = z.object({ targetId: z.string() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    const next = getTemplate(id);
    const old = getTemplate(b.data.targetId);
    if (!next || !old) return notFound(reply, '模板');
    if (TemplateOwners.get(id) !== req.user.id) return reply.code(400).send({ error: '只能用自己的模板来更新默认模板' });
    if (TemplateOwners.get(old.id)) return reply.code(400).send({ error: '要更新的不是默认模板' });
    const saved = saveTemplate({ ...next, name: old.name, category: old.category, scenarios: old.scenarios, pipelines: old.pipelines }, old.version + 1);
    TemplateOwners.set(id, null);
    TemplateOwners.retire(old.id, req.user.id);
    saveTemplate({ ...old, name: `${old.name.slice(0, 30)}（旧版 v${old.version}）` });
    return describeTemplate(req, saved);
  });
  /** 复制一份归自己，之后随便改 */
  app.post('/api/templates/:id/copy', async (req, reply) => {
    const src = getTemplate((req.params as { id: string }).id);
    const b = z.object({ name: z.string().trim().min(1).max(40) }).safeParse(req.body);
    if (!src) return notFound(reply, '模板');
    if (!b.success) return reply.code(400).send({ error: '请填写模板名称，最多 40 个字' });
    const id = `tpl-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    claimTemplate(req, id);
    return describeTemplate(req, copyTemplate(src, id, b.data.name));
  });
  /** 将已生成的 PPT（直出画布或经典矢量画布）一键保存为可复用模板母版 */
  app.post('/api/projects/:id/save-as-template', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);

    const Body = z.object({
      name: z.string().trim().min(1).max(40).optional(),
      category: z.string().trim().min(1).max(20).optional(),
      description: z.string().trim().max(240).optional(),
      tags: z.array(z.string().trim().min(1).max(20)).max(8).optional(),
    });
    const parsed = Body.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });

    const base = getFallbackTemplate();
    const tplId = `tpl-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
    const tplName = (parsed.data.name || p.htmlDeck?.title || p.title || '自定义模板').slice(0, 40);
    const tplCat = parsed.data.category || '自定义';
    claimTemplate(req, tplId);

    if (p.htmlDeck?.html?.trim()) {
      const copied = copyProjectAssetsToTemplate(tplId, p.id, p.htmlDeck.html, p.htmlDeck.headCss || '');
      const hexMatches = Array.from(new Set((copied.html.match(/#[0-9a-fA-F]{6}/g) ?? []).map((h) => h.slice(1).toUpperCase())));
      const pickHex = (idx: number, fallback: string) => hexMatches[idx] || fallback;
      const isDarkBg = /background[^;"]*#0[0-9a-f]{5}|#1[0-4][0-9a-f]{4}/i.test(copied.html.slice(0, 1200));
      const slideCount = Math.max(1, p.htmlDeck.slideCount || 1);
      const saved = saveTemplate({
        ...base,
        id: tplId,
        name: tplName,
        category: tplCat,
        description:
          parsed.data.description ||
          `由直出画布「${p.htmlDeck.title || p.title}」沉淀的视觉母版（共 ${slideCount} 页${copied.mediaAssets.length ? `，含 ${copied.mediaAssets.length} 项素材` : ''}）`,
        tags: Array.from(new Set(['直出母版', ...(parsed.data.tags ?? [])])),
        theme: {
          name: tplName,
          colors: {
            primary: pickHex(0, base.theme.colors.primary),
            secondary: pickHex(1, base.theme.colors.secondary),
            accent: pickHex(2, base.theme.colors.accent),
            background: isDarkBg ? '0B1120' : 'FFFFFF',
            surface: isDarkBg ? '1E293B' : 'F8FAFC',
            text: isDarkBg ? 'F8FAFC' : '0F172A',
            textMuted: isDarkBg ? '94A3B8' : '64748B',
            line: isDarkBg ? '334155' : 'E2E8F0',
          },
          fonts: base.theme.fonts,
        },
        kind: 'html-canvas',
        htmlTemplate: {
          html: copied.html,
          ...(copied.headCss ? { headCss: copied.headCss } : {}),
          slideCount,
          sourceProjectId: p.id,
        },
        ...(copied.mediaAssets.length ? { mediaAssets: copied.mediaAssets } : {}),
        builtin: undefined,
      });
      return saved;
    }

    if (p.deck?.slides?.length) {
      const saved = saveTemplate({
        ...base,
        id: tplId,
        name: tplName,
        category: tplCat,
        description: parsed.data.description || `由演示项目「${p.title}」保存的模板（共 ${p.deck.slides.length} 页）`,
        tags: Array.from(new Set(['自定义模板', ...(parsed.data.tags ?? [])])),
        theme: p.deck.theme ?? base.theme,
        master: p.deck.master ?? base.master,
        kind: 'procedural',
        builtin: undefined,
      });
      return saved;
    }

    return reply.code(400).send({ error: '该项目尚未生成任何幻灯片，无法保存为模板' });
  });

  app.get('/api/templates/:id/preview', async (req, reply) => {
    const t = getTemplate((req.params as { id: string }).id);
    if (!t) return notFound(reply, '模板');
    if (t.kind === 'native-pptx' && t.nativeSlides?.length) {
      return {
        id: `preview-${t.id}`,
        title: t.name,
        theme: t.theme,
        templateId: t.id,
        nativeTemplateId: t.id,
        slides: t.nativeSlides.map((ns) => ns.slide),
      };
    }
    return buildDeckFromOutline(t, SAMPLE_OUTLINE, `preview-${t.id}`);
  });
  app.get('/api/templates/:id/source.pptx', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const t = getTemplate(id);
    const p = getNativeTemplatePptxPath(id);
    if (!t || !p) return notFound(reply, '原 PPTX 底包');
    const name = `${(t.name || id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.pptx`;
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    reply.header('content-disposition', `attachment; filename="${id}.pptx"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return reply.send(fs.readFileSync(p));
  });
  app.put('/api/templates/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (getTemplate(id) && !canWriteTemplate(req.user, id)) return reply.code(403).send({ error: '默认模板只有管理员能改，可以另存一份再改' });
    try {
      claimTemplate(req, id);
      return describeTemplate(req, saveTemplate({ ...(req.body as object), id }));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.delete('/api/templates/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) return reply.code(400).send({ error: '模板 id 非法' });
    if (!canWriteTemplate(req.user, id)) return reply.code(403).send({ error: '默认模板只有管理员能删' });
    const referenced = Projects.isTemplateReferenced(id);
    return { result: deleteUserTemplate(id, referenced), preservedAssets: referenced };
  });
  app.get('/api/templates/:id/export', async (req, reply) => {
    const t = getTemplate((req.params as { id: string }).id);
    if (!t) return notFound(reply, '模板');
    const { builtin: _b, ...pkg } = t;
    reply.header('content-disposition', `attachment; filename="template-${t.id}.json"`);
    return pkg;
  });
  /** 导入：.json 模板包，或 .pptx/.potx（默认原生底包深度解析，可选 theme-only 仅提配色与字体） */
  app.post('/api/templates/import', async (req, reply) => {
    const fields: Record<string, string> = {};
    let file: { name: string; buf: Buffer } | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'file') file = { name: part.filename, buf: await part.toBuffer() };
      else fields[part.fieldname] = String(part.value);
    }
    if (!file) return reply.code(400).send({ error: '请上传 .json 或 .pptx 文件' });
    try {
      const ext = path.extname(file.name).toLowerCase();
      if (ext === '.json') {
        const pkg = JSON.parse(file.buf.toString('utf8')) as { id?: unknown };
        const bad = findForeignRef(req.user, pkg);
        if (bad) throw new Error(bad);
        claimTemplate(req, String(pkg.id ?? ''));
        return describeTemplate(req, saveTemplate(pkg));
      }
      if (ext === '.pptx' || ext === '.potx') {
        const denied = findForeignRef(req.user, fields);
        if (denied) throw new Error(denied);
        const base = getTemplate(fields.baseTemplateId) ?? getFallbackTemplate();
        const name = (fields.name || path.basename(file.name, ext)).slice(0, 40);
        const id = fields.id || `custom-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
        claimTemplate(req, id);
        const mode = fields.mode === 'theme-only' ? 'theme-only' : 'native';

        if (mode === 'native') {
          const parsed = await parseNativePptxTemplate(file.buf, id);
          if (parsed.kind === 'native') {
            saveNativeTemplateFiles(id, file.buf, parsed.mediaFiles);
            const saved = saveTemplate({
              ...base,
              id,
              name,
              category: '导入',
              description: `原生 PPTX 模板底包（来自 ${file.name}，共 ${parsed.nativeSlides.length} 页、${parsed.mediaAssets.length} 项素材）`,
              tags: ['原生PPTX', '导入'],
              theme: parsed.theme,
              kind: 'native-pptx',
              sourcePptx: `${id}.pptx`,
              slideSize: parsed.slideSize,
              nativeSlides: parsed.nativeSlides,
              mediaAssets: parsed.mediaAssets,
              builtin: undefined,
            });
            return { ...saved, importMode: 'native' };
          }
          // 0-slide .potx graceful fallback to theme-only
          const saved = saveTemplate({
            ...base,
            id,
            name,
            category: '导入',
            description: `从 ${file.name} 导入主题色与字体，版式风格基于「${base.name}」`,
            tags: ['导入'],
            theme: parsed.theme,
            kind: 'procedural',
            builtin: undefined,
          });
          return { ...saved, importMode: 'theme-only', notice: parsed.reason };
        }

        const th = await extractThemeFromPptx(file.buf);
        const saved = saveTemplate({
          ...base,
          id,
          name,
          category: '导入',
          description: `从 ${file.name} 导入主题色与字体，版式风格基于「${base.name}」`,
          tags: ['导入'],
          theme: { name: th.name || name, colors: th.colors, fonts: th.fonts },
          kind: 'procedural',
          builtin: undefined,
        });
        return { ...saved, importMode: 'theme-only' };
      }
      return reply.code(400).send({ error: '仅支持 .json 模板包或 .pptx/.potx 文件' });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // ---------------- Skills / 流程 / 场景 / 提示词 ----------------
  app.get('/api/skills', async () => listSkills());
  app.get('/api/skills/:id/doc', async (req, reply) => {
    const d = skillDoc((req.params as { id: string }).id);
    return d === null ? notFound(reply, 'Skill') : { doc: d };
  });
  app.get('/api/pipelines', async () => listPipelines());
  app.put('/api/pipelines/:id', async (req, reply) => {
    try {
      return savePipeline({ ...(req.body as object), id: (req.params as { id: string }).id });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.get('/api/scenarios', async () => listScenarios());
  app.post('/api/prompts/render', async (req, reply) => {
    const b = z.object({ scenarioId: z.string(), values: z.record(z.string(), z.string()).default({}), target: z.enum(['platform', 'generic']).default('generic') }).parse(req.body);
    try {
      return { prompt: renderScenarioPrompt(b.scenarioId, b.values, b.target) };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  // ---------------- 项目 ----------------
  // 默认只列自己的；管理员可以用 scope=all 看所有人的
  app.get('/api/projects', async (req, reply) => {
    if ((req.query as { scope?: string }).scope !== 'all') return Projects.list({ ownerId: req.user.id });
    if (req.user.role !== 'admin') return reply.code(403).send({ error: '只有管理员能看所有人的演示' });
    return Projects.list();
  });
  app.get('/api/cases', async () => Projects.list({ cases: true }).map(({ id, title, slides, isHtmlCanvas, status, createdAt, updatedAt }) => ({ id, title, slides, isHtmlCanvas, status, templateId: null, createdAt, updatedAt, isCase: true })));
  /** 设为内置案例（所有人可看、可复制），或取消 */
  app.put('/api/projects/:id/case', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = z.object({ on: z.boolean() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    const deck = Projects.get(id)?.htmlDeck;
    if (b.data.on) {
      if (!deck?.html) return reply.code(400).send({ error: '只有做好的画布稿能设为案例' });
      // 图片都收进自己的目录，之后别的项目删了也不会缺图
      const own = localizeAssets(id, { html: deck.html, headCss: deck.headCss });
      if (own.html !== deck.html || own.headCss !== deck.headCss) Projects.update(id, { htmlDeck: { ...deck, ...own } });
    }
    Projects.setCase(id, b.data.on);
    return { ok: true };
  });
  /** 复制一份归自己：只带画面和讲稿，不带对话、历史版本和原作者的参考资料 */
  app.post('/api/projects/:id/copy', async (req, reply) => {
    const src = Projects.get((req.params as { id: string }).id);
    if (!src?.htmlDeck?.html) return reply.code(400).send({ error: '只有做好的画布稿能复制' });
    const id = newId('p').replace('p_', 'p');
    const d = src.htmlDeck;
    const own = localizeAssets(id, { html: d.html, headCss: d.headCss });
    Projects.create(id, src.title, null, req.user.id);
    Projects.update(id, {
      status: 'generated',
      htmlDeck: { title: d.title, ...own, slideCount: d.slideCount, ...(d.notes ? { notes: d.notes } : {}), messages: [], ...(d.presentMotion ? { presentMotion: d.presentMotion } : {}), updatedAt: new Date().toISOString() },
    });
    return { id };
  });
  /** 只读放映页：案例不用复制也能从头看到尾 */
  app.get('/api/projects/:id/show', async (req, reply) => {
    const p = Projects.get((req.params as { id: string }).id);
    if (!p?.htmlDeck?.html) return notFound(reply);
    return sendSharePage(reply, (nonce) => renderSharePresentationPage({ assetBase: '/assets/', nonce, title: p.htmlDeck!.title || p.title, htmlDeck: { ...p.htmlDeck!, shareNotes: false } }));
  });
  app.post('/api/projects', async (req, reply) => {
    const body = (req.body ?? {}) as { brief?: unknown; title?: string; blank?: boolean; templateId?: string };
    const id = newId('p').replace('p_', 'p');
    if (body.blank) {
      const t = getTemplate(body.templateId) ?? listTemplates().find((x) => !TemplateOwners.get(x.id)) ?? getFallbackTemplate();
      const title = body.title?.trim() || '未命名演示文稿';
      Projects.create(id, title, null, req.user.id);
      let deck: Deck;
      if (t.kind === 'native-pptx' && t.nativeSlides?.length) {
        const coverProto = structuredClone(t.nativeSlides[0].slide);
        coverProto.id = newId('s');
        coverProto.elements = coverProto.elements.map((e) => ({ ...e, id: newId('e') }));
        const titleEl = coverProto.elements.find((e) => e.role === 'title' && (e.type === 'text' || e.type === 'shape'));
        if (titleEl && (titleEl.type === 'text' || titleEl.type === 'shape')) titleEl.text = title;
        deck = { id, title, theme: t.theme, templateId: t.id, nativeTemplateId: t.id, slides: [coverProto] };
      } else {
        deck = buildDeckFromOutline(t, { title, slides: [{ layout: 'cover', title, subtitle: '' }] }, id);
      }
      Projects.update(id, { deck, status: 'generated', templateId: t.id });
      return Projects.get(id);
    }
    const parsed = BriefSchema.safeParse(body.brief);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const initTitle = parsed.data.topic.trim() || parsed.data.requirements?.trim().replace(/\s+/g, ' ').slice(0, 36) || '待拟定主题 PPT';
    return Projects.create(id, initTitle, parsed.data as Brief, req.user.id);
  });
  app.get('/api/projects/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    return {
      ...p,
      assets: Assets.list(id).map(({ text, ...a }) => ({
        ...a,
        role: a.role ?? 'ref',
        url: `/assets/${id}/${a.stored}`,
        chars: text?.length ?? 0,
      })),
    };
  });
  app.get('/api/projects/:id/cover', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    if (p.htmlDeck?.html) {
      const firstSlide = splitBalancedSlides(p.htmlDeck.html)[0] ?? p.htmlDeck.html;
      return {
        kind: 'html' as const,
        html: firstSlide,
        headCss: p.htmlDeck.headCss ?? '',
        slideCount: p.htmlDeck.slideCount ?? 1,
      };
    }
    if (p.deck?.slides?.length) {
      return { ...p.deck, slides: [p.deck.slides[0]] };
    }
    const tid = p.templateId ?? p.brief?.templateId;
    if (tid) {
      const t = getTemplate(tid);
      if (t?.kind === 'native-pptx' && t.nativeSlides?.length) {
        const cover = structuredClone(t.nativeSlides[0].slide);
        const titleEl = cover.elements.find((e) => e.role === 'title' && (e.type === 'text' || e.type === 'shape'));
        if (titleEl && (titleEl.type === 'text' || titleEl.type === 'shape') && p.title) titleEl.text = p.title;
        return { id: p.id, title: p.title, theme: t.theme, templateId: t.id, nativeTemplateId: t.id, slides: [cover] };
      }
      if (t) {
        return buildDeckFromOutline(t, { title: p.title, slides: [{ layout: 'cover', title: p.title, subtitle: p.brief?.purpose ?? '' }] }, p.id);
      }
    }
    return null;
  });
  app.patch('/api/projects/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = (req.body ?? {}) as { brief?: unknown; title?: string; deck?: Deck; outline?: Outline; baseUpdatedAt?: string };
    // 乐观并发：防止两个标签页互相覆盖
    if (b.baseUpdatedAt && b.baseUpdatedAt !== p.updatedAt) return reply.code(409).send({ error: '项目已在其他窗口被修改，请刷新后再编辑', updatedAt: p.updatedAt });
    const patch: Parameters<typeof Projects.update>[1] = {};
    if (b.brief) {
      const r = BriefSchema.safeParse(b.brief);
      if (!r.success) return reply.code(400).send({ error: r.error.issues[0]?.message });
      patch.brief = r.data as Brief;
      patch.templateId = r.data.templateId ?? null;
      patch.pipelineId = r.data.pipelineId ?? null;
    }
    if (b.outline) {
      const r = OutlineSchema.safeParse(b.outline);
      if (!r.success) return reply.code(400).send({ error: '大纲格式错误：' + r.error.issues[0]?.message });
      patch.outline = r.data as Outline;
    }
    if (b.deck) {
      const errs = validateDeck(b.deck, id);
      if (errs.length) return reply.code(400).send({ error: 'deck 格式错误：' + errs.slice(0, 3).join('；') });
      patch.deck = { ...b.deck, id };
      patch.title = b.deck.title;
    }
    if (b.title) patch.title = b.title;
    const updatedAt = Projects.update(id, patch);
    return { ok: true, updatedAt };
  });
  app.delete('/api/projects/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    await cancelCanvasJob(id);
    // 大纲和矢量 PPT 的生成也一并停掉，避免删除后模型还在后台计费
    const gen = activeJobs.get(id);
    if (gen) {
      if (gen.status === 'running') {
        gen.status = 'cancelled';
        gen.ac.abort();
      }
      activeJobs.delete(id);
    }
    Projects.delete(id);
    fs.rmSync(path.join(ASSET_DIR, id), { recursive: true, force: true });
    fs.rmSync(path.join(RENDER_DIR, id), { recursive: true, force: true });
    return { ok: true };
  });

  // ---------------- 上传参考资料 / 素材 / 风格参考图 ----------------
  app.post('/api/projects/:id/uploads', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!Projects.get(id)) return notFound(reply);
    const qRole = (req.query as { role?: string })?.role;
    const role: 'ref' | 'style' = qRole === 'style' ? 'style' : 'ref';
    const out: unknown[] = [];
    const dir = path.join(ASSET_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    for await (const part of req.files()) {
      const ext = path.extname(part.filename).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) {
        out.push({ filename: part.filename, error: `不支持的文件类型 ${ext}` });
        part.file.resume();
        continue;
      }
      const buf = await part.toBuffer();
      const aid = newId('a');
      const stored = `${aid}${ext}`;
      fs.writeFileSync(path.join(dir, stored), buf);
      try {
        const parsed = await parseReference(buf, part.filename, part.mimetype);
        const effRole: 'ref' | 'style' = role === 'style' && parsed.kind === 'image' ? 'style' : 'ref';
        Assets.create({
          id: aid,
          projectId: id,
          filename: part.filename,
          stored,
          mime: part.mimetype,
          kind: parsed.kind,
          size: buf.length,
          text: parsed.text,
          isReference: true,
          role: effRole,
        });
        out.push({ id: aid, filename: part.filename, kind: parsed.kind, role: effRole, chars: parsed.text.length, truncated: parsed.truncated, url: `/assets/${id}/${stored}` });
      } catch (e) {
        fs.rmSync(path.join(dir, stored), { force: true });
        out.push({ filename: part.filename, error: (e as Error).message });
      }
    }
    return out;
  });
  app.patch('/api/projects/:id/assets/:aid', async (req, reply) => {
    const { id, aid } = req.params as { id: string; aid: string };
    const b = z.object({ role: z.enum(['ref', 'style']) }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    if (!Assets.setRole(id, aid, b.data.role)) return notFound(reply, '素材');
    return { ok: true };
  });
  app.delete('/api/projects/:id/assets/:aid', async (req) => {
    const { id, aid } = req.params as { id: string; aid: string };
    const stored = Assets.delete(id, aid);
    if (stored && SAFE.test(stored)) fs.rmSync(path.join(ASSET_DIR, id, stored), { force: true });
    return { ok: true };
  });

  // ---------------- 生成（后台常驻任务 + SSE 实时广播 + 断线续传 + 主动打断） ----------------
  interface GenJob {
    projectId: string;
    phase: 'outline' | 'deck';
    status: 'running' | 'done' | 'error' | 'cancelled';
    ac: AbortController;
    startedAt: number;
    log: GenLogEntry[];
    liveStage: { stage: string; label: string; model?: string; thought: string; text: string } | null;
    result?: unknown;
    error?: string;
    listeners: Set<{ send: (d: unknown) => void; end: () => void }>;
    expireTimer?: ReturnType<typeof setTimeout>;
  }
  const activeJobs = new Map<string, GenJob>();

  function upsertJobLog(log: GenLogEntry[], e: GenLogEntry): GenLogEntry[] {
    const i = log.findIndex((x) => x.stage === e.stage && x.status === 'running');
    if (i >= 0) {
      const next = [...log];
      next[i] = e;
      return next;
    }
    return [...log, e];
  }

  function attachJobSse(job: GenJob, req: { raw: NodeJS.EventEmitter }, reply: FastifyReply, replaySnapshot: boolean) {
    const safeSend = sse(reply);
    const sub = {
      send: (d: unknown) => {
        if (!reply.raw.writableEnded) safeSend(d);
      },
      end: () => {
        if (!reply.raw.writableEnded) reply.raw.end();
      },
    };
    const cleanup = () => {
      job.listeners.delete(sub);
    };
    req.raw.on('close', cleanup);

    if (replaySnapshot) {
      sub.send({
        type: 'snapshot',
        data: {
          phase: job.phase,
          status: job.status,
          startedAt: job.startedAt,
          log: job.log,
          liveStream: job.liveStage,
          result: job.result,
          error: job.error,
        },
      });
    }

    if (job.status === 'running') {
      job.listeners.add(sub);
    } else {
      if (job.status === 'done' && job.result !== undefined) sub.send({ type: 'result', data: job.result });
      else if (job.status === 'error' && job.error) sub.send({ type: 'error', message: job.error });
      req.raw.off('close', cleanup);
      sub.end();
    }
  }

  function startGenJob(phase: 'outline' | 'deck', id: string, req: { raw: NodeJS.EventEmitter }, reply: FastifyReply) {
    const p = Projects.get(id);
    if (!p?.brief) return reply.code(400).send({ error: '项目缺少需求信息' });
    if (phase === 'deck' && !p.outline) return reply.code(400).send({ error: '请先生成并确认大纲' });
    const existing = activeJobs.get(id);
    if (existing?.status === 'running') return reply.code(409).send({ error: '该项目正在生成中' });
    if (existing?.expireTimer) clearTimeout(existing.expireTimer);

    const prevLog = phase === 'deck' ? p.genLog.filter((l) => ['understand', 'analyze_refs', 'outline'].includes(l.stage)) : [];
    const job: GenJob = {
      projectId: id,
      phase,
      status: 'running',
      ac: new AbortController(),
      startedAt: Date.now(),
      log: phase === 'deck' ? [...prevLog] : [],
      liveStage: null,
      listeners: new Set(),
    };
    activeJobs.set(id, job);

    const broadcast = (d: unknown) => {
      for (const sub of [...job.listeners]) {
        try {
          sub.send(d);
        } catch {
          job.listeners.delete(sub);
        }
      }
    };

    const closeAllListeners = () => {
      for (const sub of [...job.listeners]) {
        try {
          sub.end();
        } catch {
          /* ignore */
        }
      }
      job.listeners.clear();
    };

    const send: StageEnv['emit'] = (d) => {
      if (job.ac.signal.aborted) return;
      if (d.type === 'stage' && d.entry) {
        job.log = upsertJobLog(job.log, d.entry);
        if (d.entry.status === 'running') {
          job.liveStage = { stage: d.entry.stage, label: d.entry.label, model: d.entry.model, thought: '', text: '' };
        } else {
          // 实时将阶段进度落盘，避免途中切页/刷新丢失阶段记录
          try {
            Projects.update(id, { genLog: job.log });
          } catch {
            /* ignore if project deleted */
          }
        }
      } else if (d.type === 'chunk' && d.stage) {
        const cur =
          job.liveStage && job.liveStage.stage === d.stage
            ? job.liveStage
            : { stage: d.stage, label: job.liveStage?.label || d.stage, model: job.liveStage?.model, thought: '', text: '' };
        if (d.reset) {
          job.liveStage = {
            ...cur,
            thought: d.kind === 'thought' ? (d.text ?? '') : cur.thought,
            text: d.kind === 'text' ? (d.text ?? '') : '',
          };
        } else {
          const cap = (s: string) => (s.length > 50_000 ? s.slice(-45_000) : s);
          job.liveStage = {
            ...cur,
            thought: d.kind === 'thought' ? cap(cur.thought + (d.text ?? '')) : cur.thought,
            text: d.kind === 'text' ? cap(cur.text + (d.text ?? '')) : cur.text,
          };
        }
      }
      broadcast(d);
    };

    // 先挂载发起者的 SSE（断开页面连接只解除订阅，不终止后台生成）
    attachJobSse(job, req, reply, false);

    const assets = Assets.list(id);
    const imgAssets = assets.filter((a) => a.kind === 'image');
    const contentImgAssets = imgAssets.filter((a) => a.role !== 'style');
    const styleImgAssets = imgAssets.filter((a) => a.role === 'style');
    const st: GenState = {
      projectId: id,
      brief: p.brief,
      refs: assets.filter((a) => a.isReference && a.text).map((a) => ({ name: a.filename, text: a.text! })),
      images: contentImgAssets.map((a) => `/assets/${id}/${a.stored}`),
      imageItems: contentImgAssets.map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename })),
      styleImages: styleImgAssets.map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename })),
      outline: phase === 'deck' ? structuredClone(p.outline!) : undefined,
    };
    const env: StageEnv = { emit: send, resolveAsset, saveRender, signal: job.ac.signal };

    void (async () => {
      try {
        const log = await runPhase(phase, st, p.brief!.pipelineId, env);
        const genLog: GenLogEntry[] = [...prevLog, ...log];
        job.log = genLog;
        if (phase === 'outline') {
          const rawTopic = p.brief!.topic?.trim() ?? '';
          const looksConversational = !rawTopic || /^(请)?(帮我|替我|给我)?(生成|制作|做|写|整理|设计)|的?\s*ppt(吧|呀|啊)?[。！!？?]?$/i.test(rawTopic);
          const distilled = st.outline!.title;
          const nextBrief = looksConversational && distilled ? { ...p.brief!, topic: distilled } : p.brief!;
          Projects.update(id, { outline: st.outline!, status: 'outlined', genLog, title: distilled, brief: nextBrief });
          job.status = 'done';
          job.result = { outline: st.outline, brief: nextBrief };
          broadcast({ type: 'result', data: job.result });
        } else {
          const deck = { ...st.deck!, id };
          deck.meta = { ...(deck.meta ?? {}), issues: st.issues, renders: st.renders, review: st.review };
          Projects.update(id, { deck, status: 'generated', genLog, templateId: st.template?.id ?? null, title: deck.title });
          Versions.create(id, '生成初稿', 'generate', deck);
          job.status = 'done';
          job.result = { deck, issues: st.issues, renders: st.renders };
          broadcast({ type: 'result', data: job.result });
        }
      } catch (e) {
        const errObj = e as { log?: GenLogEntry[]; aborted?: boolean; message: string };
        const log = errObj.log ?? [];
        job.log = [...prevLog, ...log];
        try {
          Projects.update(id, { genLog: job.log });
        } catch {
          /* ignore */
        }
        if (errObj.aborted || job.ac.signal.aborted) {
          job.status = 'cancelled';
        } else {
          job.status = 'error';
          job.error = errObj.message;
          broadcast({ type: 'error', message: errObj.message });
        }
      } finally {
        closeAllListeners();
        job.expireTimer = setTimeout(() => {
          if (activeJobs.get(id) === job) activeJobs.delete(id);
        }, 5 * 60_000);
      }
    })();
  }

  app.post('/api/projects/:id/generate/outline', async (req, reply) => startGenJob('outline', (req.params as { id: string }).id, req, reply));
  app.post('/api/projects/:id/generate/deck', async (req, reply) => startGenJob('deck', (req.params as { id: string }).id, req, reply));
  app.get('/api/projects/:id/generate/status', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const job = activeJobs.get(id);
    if (job) {
      return {
        active: job.status === 'running',
        phase: job.phase,
        status: job.status,
        startedAt: job.startedAt,
        log: job.log,
        liveStream: job.liveStage,
        result: job.result,
        error: job.error,
      };
    }
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    return {
      active: false,
      phase: p.deck ? 'deck' : p.outline ? 'outline' : undefined,
      status: p.status === 'generated' ? 'done' : p.outline ? 'outlined' : 'idle',
      log: p.genLog,
    };
  });
  app.get('/api/projects/:id/generate/stream', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const job = activeJobs.get(id);
    if (!job) return reply.code(404).send({ error: '当前没有可恢复的生成任务' });
    attachJobSse(job, req, reply, true);
  });
  app.get('/api/generate/active', async (req) => {
    return [...activeJobs.values()]
      .filter((j) => j.status === 'running' && Projects.access(j.projectId)?.ownerId === req.user.id)
      .map((j) => {
        const p = Projects.get(j.projectId);
        return {
          projectId: j.projectId,
          title: p?.title ?? '未命名演示',
          phase: j.phase,
          startedAt: j.startedAt,
          log: j.log,
        };
      });
  });
  app.post('/api/projects/:id/generate/cancel', async (req) => {
    const id = (req.params as { id: string }).id;
    const job = activeJobs.get(id);
    if (job?.status === 'running') {
      job.status = 'cancelled';
      job.ac.abort();
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  // ---------------- 大纲互动精修对话（限定 PPT 与当前主题） ----------------
  app.post('/api/projects/:id/outline/chat', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        message: z.string().min(1).max(2000),
        outline: OutlineSchema.optional().nullable(),
        history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })).optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    try {
      const r = await chatOutline({
        project: p,
        message: b.data.message,
        outline: (b.data.outline as Outline | null | undefined) ?? undefined,
        history: b.data.history,
      });
      if (!r.refused && r.outline) {
        Projects.update(id, { outline: r.outline, title: r.outline.title, status: p.status === 'generated' ? 'generated' : 'outlined' });
      }
      return { ok: true, ...r };
    } catch (e) {
      const msg = (e as Error).message;
      return reply.code(msg.includes('未配置大模型') ? 400 : 502).send({ error: msg });
    }
  });

  // ---------------- 工作台 AI 生成配图素材 ----------------
  app.post('/api/projects/:id/ai/image', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        prompt: z.string().min(2, '请输入画面描述').max(1000),
        width: z.coerce.number().int().min(128).max(2048).optional(),
        height: z.coerce.number().int().min(128).max(2048).optional(),
        kind: z.enum(['illustration', 'icon']).optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    if (!resolveImageModel()) {
      return reply.code(400).send({ error: '当前未检测到可用生图模型（如 gemini-3.1-flash-image / gemini-nano-banana-3），请在配置页勾选后重试' });
    }
    try {
      const tpl = getTemplate(p.deck?.templateId ?? p.templateId ?? p.brief?.templateId);
      const projAssets = Assets.list(id).filter((a) => a.kind === 'image');
      const styleImgs = projAssets.filter((a) => a.role === 'style').map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename }));
      const fallbackImgs = styleImgs.length
        ? styleImgs
        : projAssets.filter((a) => a.isReference).map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename }));
      const dna = tpl
        ? extractTemplateVisualDNA(tpl)
        : fallbackImgs.length && p.deck?.theme
          ? buildCustomVisualDNA({ theme: p.deck.theme, styleDescription: p.brief?.styleDescription, styleImages: fallbackImgs })
          : null;
      const asset = await generateProjectImage({
        projectId: id,
        prompt: b.data.prompt,
        width: b.data.width ?? 640,
        height: b.data.height ?? 360,
        theme: p.deck?.theme ?? tpl?.theme,
        styleGuide: dna?.illustrationStyleGuide,
        referenceImages: dna?.referenceImages,
        kind: b.data.kind,
      });
      if (!asset) return reply.code(502).send({ error: '生图模型未返回有效图片' });
      return { ok: true, ...asset };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  /** 为选中的图片/图标元素并发生成 3 组差异化备选（自动继承参考模板视觉风格），供用户挑选替换或忽略 */
  app.post('/api/projects/:id/ai/image-variants', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        prompt: z.string().min(2, '请输入画面描述').max(1200),
        count: z.coerce.number().int().min(1).max(4).default(3),
        width: z.coerce.number().int().min(64).max(2048).optional(),
        height: z.coerce.number().int().min(64).max(2048).optional(),
        kind: z.enum(['illustration', 'icon']).optional(),
        templateId: z.string().optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    if (!resolveImageModel()) {
      return reply.code(400).send({ error: '当前未检测到可用生图模型（如 gemini-3.1-flash-image / gemini-nano-banana-3），请在配置页勾选后重试' });
    }
    try {
      const tpl = getTemplate(b.data.templateId ?? p.deck?.templateId ?? p.templateId ?? p.brief?.templateId);
      const projAssets = Assets.list(id).filter((a) => a.kind === 'image');
      const styleImgs = projAssets.filter((a) => a.role === 'style').map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename }));
      const fallbackImgs = styleImgs.length
        ? styleImgs
        : projAssets.filter((a) => a.isReference).map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename }));
      const dna = tpl
        ? extractTemplateVisualDNA(tpl)
        : fallbackImgs.length && p.deck?.theme
          ? buildCustomVisualDNA({ theme: p.deck.theme, styleDescription: p.brief?.styleDescription, styleImages: fallbackImgs })
          : null;
      const res = await generateProjectImageVariants({
        projectId: id,
        prompt: b.data.prompt,
        count: b.data.count,
        width: b.data.width ?? 640,
        height: b.data.height ?? 360,
        theme: p.deck?.theme ?? tpl?.theme,
        styleGuide: dna?.illustrationStyleGuide,
        referenceImages: dna?.referenceImages,
        kind: b.data.kind,
      });
      if (!res.variants.length) {
        return reply.code(502).send({ error: res.errors[0] || '生图模型未返回有效图片，请重试' });
      }
      return {
        ok: true,
        variants: res.variants,
        errors: res.errors,
        model: res.model,
        templateName: tpl?.name ?? null,
      };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  // ---------------- AI 局部修改 ----------------
  app.post('/api/projects/:id/ai/edit', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        scope: ScopeSchema,
        instruction: z.string().min(1).max(4000),
        deck: z.any().optional(),
        attachments: z
          .array(
            z.object({
              id: z.string().optional(),
              filename: z.string().max(180),
              kind: z.enum(['image', 'text']),
              url: z.string().optional(),
              excerpt: z.string().max(20000).optional(),
            }),
          )
          .optional(),
      })
      .safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message });
    const deck = b.data.deck ? { ...(b.data.deck as Deck), id } : p.deck;
    if (!deck) return reply.code(400).send({ error: '项目还没有幻灯片' });
    try {
      const allAssets = Assets.list(id);
      const assets = allAssets.filter((a) => a.kind === 'image').map((a) => ({ url: `/assets/${id}/${a.stored}`, filename: a.filename }));
      const resolvedAttachments = (b.data.attachments ?? []).map((att) => {
        const matched = att.id ? allAssets.find((a) => a.id === att.id) : undefined;
        return {
          filename: att.filename,
          kind: att.kind,
          url: att.url ?? (matched ? `/assets/${id}/${matched.stored}` : undefined),
          excerpt: att.excerpt ?? matched?.text ?? undefined,
        };
      });
      return await proposeEdit({
        deck,
        scope: b.data.scope,
        instruction: b.data.instruction,
        assets,
        attachments: resolvedAttachments,
        projectId: id,
      });
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });
  /** 整份套用模板：返回确定性 Patch（前端预览后应用，可撤销） */
  app.post('/api/projects/:id/apply-template', async (req, reply) => {
    const b = z.object({ templateId: z.string(), deck: z.any() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: '参数错误' });
    if (!getTemplate(b.data.templateId)) return notFound(reply, '模板');
    try {
      return { ops: applyTemplateOps({ ...(b.data.deck as Deck), id: (req.params as { id: string }).id }, b.data.templateId) };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  const getNativePptx = async (templateId: string) => {
    const p = getNativeTemplatePptxPath(templateId);
    if (!p) return null;
    const t = getTemplate(templateId);
    return {
      buf: fs.readFileSync(p),
      slideSize: t?.slideSize ? { cx: t.slideSize.cx, cy: t.slideSize.cy } : { cx: 12192000, cy: 6858000 },
    };
  };

  // ---------------- 检查 / 渲染 / 导出 ----------------
  app.post('/api/projects/:id/check', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    const deck = ((req.body as { deck?: Deck })?.deck ?? p?.deck) as Deck | undefined;
    if (!deck) return notFound(reply);
    const issues = checkDeck(deck);
    const q = req.query as { render?: string; ai?: string };
    let renders: string[] | undefined;
    let renderError: string | undefined;
    let aiIssues: ReturnType<typeof checkDeck> | undefined;
    let aiError: string | undefined;
    if (q.render === '1') {
      const { buffer } = await exportDeckPptx(deck, { resolveAsset, getNativePptx });
      const r = await renderPptxToPngs(buffer, { dpi: 48 });
      if (r.ok) renders = saveRender(id, r.pages);
      else renderError = r.error;
    }
    if (q.ai === '1') {
      try {
        aiIssues = await checkDeckWithAi(deck);
      } catch (e) {
        aiError = (e as Error).message;
      }
    }
    return { issues, renders, renderError, aiIssues, aiError };
  });
  app.get('/api/projects/:id/export.pptx', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p?.deck) return notFound(reply);
    const { buffer, warning } = await exportDeckPptx(p.deck, { resolveAsset, getNativePptx });
    const name = `${(p.deck.title || 'presentation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.pptx`;
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    reply.header('content-disposition', `attachment; filename="presentation.pptx"; filename*=UTF-8''${encodeURIComponent(name)}`);
    if (warning) reply.header('x-pptw-export-warning', encodeURIComponent(warning));
    return reply.send(buffer);
  });

  // ---------------- Gemini 同款：AI 直出 HTML 幻灯片画布 ----------------
  Projects.interruptCanvasTasks();

  /** 把画布任务的进度推给页面；页面断开只取消订阅，任务继续在后台跑 */
  function openCanvasSse(projectId: string, reply: FastifyReply): (ev: CanvasEvent) => void {
    const write = sse(reply);
    const stopHeartbeat = startSseHeartbeat(reply.raw);
    const send = (ev: CanvasEvent) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      write(ev);
      if (ev.type === 'end') reply.raw.end();
    };
    // 注意：Node 20+ 中 req.raw 在请求体读取完毕后即会触发 close，必须监听 reply.raw 的 close 来判断客户端真实断连
    reply.raw.on('close', () => {
      stopHeartbeat();
      unfollowCanvasJob(projectId, send);
    });
    return send;
  }

  const TargetSchema = z.union([
    z.object({ mode: z.literal('full') }),
    z.object({ mode: z.enum(['append', 'replace']), slideIndex: z.number().int().min(0).max(100) }),
  ]);

  app.post('/api/projects/:id/canvas/generate', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!Projects.get(id)) return notFound(reply);
    const b = z
      .object({
        prompt: z.string().min(1, '请输入演示主题或指令').max(12000),
        currentHtml: z.string().max(800000).optional(),
        currentHeadCss: z.string().max(100000).optional(),
        currentSlide: z.number().int().min(0).max(100).optional(),
        fixPage: z.number().int().min(1).max(100).optional(),
        fixImage: z.string().max(8_000_000).regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/, '截图格式不正确').optional(),
        target: TargetSchema.optional(),
        extraImageUrls: z.array(z.string().max(300)).max(8).optional(),
        extraFileNames: z.array(z.string().max(200)).max(12).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    if (isCanvasRunning(id)) return reply.code(409).send({ error: '这个项目正在生成中，请等它完成或先停止' });
    const d = b.data;

    startCanvasJob(
      id,
      [
        {
          task: {
            kind: 'prompt',
            userMsg: newCanvasUserMsg(d.prompt, d.extraImageUrls, d.extraFileNames),
            target: d.target ?? { mode: 'full' },
            ...(d.fixPage ? { fixPage: d.fixPage } : {}),
          },
          run: async (p, signal, onChunk) => {
            // 「第 1 页配图不好看，继续生成第 2 页」：先改旧页，再追加；旧页没改成也不耽误新页
            const both = d.fixPage || !d.currentHtml ? null : splitEditThenAppend(d.prompt, splitBalancedSlides(d.currentHtml).length);
            let base = { html: d.currentHtml, css: d.currentHeadCss };
            let editNote = '';
            let editUsage: LlmUsage | undefined;
            if (both) {
              onChunk({ kind: 'status', text: `先修改第 ${both.page} 页，再生成新页…` });
              try {
                const r = await generateHtmlCanvasSlides({
                  project: p,
                  prompt: both.edit,
                  currentHtml: d.currentHtml,
                  currentHeadCss: d.currentHeadCss,
                  prevMessages: p.htmlDeck?.messages,
                  currentSlideIndex: both.page - 1,
                  editPage: both.page,
                  extraImageUrls: d.extraImageUrls,
                  signal,
                  onChunk,
                });
                base = { html: r.parsed.slidesHtml, css: r.parsed.headCss };
                editUsage = r.usage;
                editNote = `已按要求修改第 ${both.page} 页。${r.notice ?? ''}`;
              } catch (e) {
                signal.throwIfAborted();
                editNote = `第 ${both.page} 页没有改成功（${briefModelError((e as Error).message)}），可以单独重试。`;
              }
              onChunk({ kind: 'status', text: '正在生成新页…' });
            }
            const { parsed, model, action, focusSlideIndex, replacedPage, notice, usage } = await generateHtmlCanvasSlides({
              project: p,
              prompt: both?.append ?? d.prompt,
              currentHtml: base.html,
              currentHeadCss: base.css,
              prevMessages: p.htmlDeck?.messages,
              prevSlideCount: p.htmlDeck?.slideCount,
              currentSlideIndex: d.currentSlide,
              fixPage: d.fixPage,
              fixImage: d.fixImage,
              extraImageUrls: d.extraImageUrls,
              signal,
              onChunk,
            });
            const text = replacedPage
              ? `已为你更新第 ${replacedPage} 页（当前共 ${parsed.slideCount} 页）。`
              : action === 'append'
                ? `已为你追加新页面，当前共 ${parsed.slideCount} 页。`
                : d.currentHtml
                  ? `已根据你的要求更新幻灯片（共 ${parsed.slideCount} 页）。`
                  : `已为你生成 ${parsed.slideCount} 页演示幻灯片「${parsed.title}」。`;
            return { parsed, model, action, focusSlideIndex, usage: mergeUsages([editUsage, usage]), reply: `${editNote}${text}${notice ?? ''}`, changedPage: replacedPage ? replacedPage - 1 : undefined };
          },
        },
      ],
      openCanvasSse(id, reply),
    );
  });

  /** 大纲驱动：逐页轻上下文生成（页 1 定调，页 2..N 仅传目录+视觉锚点+本页大纲）；toEnd 时在后台一直画到最后一页 */
  app.post('/api/projects/:id/canvas/generate-slide', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        slideIndex: z.number().int().min(0).max(60),
        toEnd: z.boolean().optional(),
        outline: z.any().optional(),
        currentHtml: z.string().max(1600000).optional(),
        currentHeadCss: z.string().max(200000).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });

    const outline = (b.data.outline as Outline | undefined) ?? p.outline;
    if (!outline || !Array.isArray(outline.slides) || outline.slides.length === 0) {
      return reply.code(400).send({ error: '该项目尚无大纲，无法按大纲逐页生成' });
    }
    if (isCanvasRunning(id)) return reply.code(409).send({ error: '这个项目正在生成中，请等它完成或先停止' });
    if (b.data.outline) {
      Projects.update(id, { outline, title: outline.title || p.title });
    }

    const { slideIndex: first, toEnd } = b.data;
    const total = outline.slides.length;
    const existing = splitBalancedSlides(b.data.currentHtml ?? p.htmlDeck?.html ?? '').length;
    const pages = toEnd ? Array.from({ length: Math.max(1, total - first) }, (_, i) => first + i) : [first];
    startCanvasJob(
      id,
      pages.map((idx) => {
        const slideTitle = outline.slides[idx]?.title ?? `第 ${idx + 1} 页`;
        return {
          task: {
            kind: 'outline' as const,
            userMsg: newCanvasUserMsg(`按大纲创作第 ${idx + 1} 页：${slideTitle}`),
            target: { mode: idx >= existing ? ('append' as const) : ('replace' as const), slideIndex: idx },
            ...(toEnd ? { toEnd, total } : {}),
          },
          run: async (project, signal, onChunk) => {
            // 第一页用页面上的稿子（可能有还没保存的修改），后面的页都以已保存的最新稿为准
            const fromPage = idx === first;
            const { parsed, model, focusSlideIndex, notice, usage } = await generateHtmlSlideFromOutline({
              project,
              outline,
              slideIndex: idx,
              currentHtml: (fromPage ? b.data.currentHtml : undefined) ?? project.htmlDeck?.html,
              currentHeadCss: (fromPage ? b.data.currentHeadCss : undefined) ?? project.htmlDeck?.headCss,
              signal,
              onChunk,
            });
            return {
              parsed,
              model,
              focusSlideIndex,
              usage,
              action: idx > 0 && idx >= (project.htmlDeck?.slideCount ?? 0) ? 'append' : 'generate',
              changedPage: idx,
              reply: `已完成第 ${idx + 1} / ${total} 页「${slideTitle}」。${notice ?? ''}`,
            };
          },
        };
      }),
      openCanvasSse(id, reply),
    );
  });

  /** 重新接上正在跑的画布任务 */
  app.get('/api/projects/:id/canvas/follow', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isCanvasRunning(id)) return reply.code(404).send({ error: '当前没有正在进行的生成' });
    followCanvasJob(id, openCanvasSse(id, reply));
  });
  app.get('/api/projects/:id/canvas/task', async (req, reply) => {
    const p = Projects.get((req.params as { id: string }).id);
    if (!p) return notFound(reply);
    return { task: p.canvasTask, title: p.title, slideCount: p.htmlDeck?.slideCount ?? 0 };
  });
  app.post('/api/projects/:id/canvas/cancel', async (req) => ({ ok: true, cancelled: await cancelCanvasJob((req.params as { id: string }).id) }));
  app.get('/api/canvas/tasks', async (req) => listCanvasTasks().filter((t) => Projects.access(t.projectId)?.ownerId === req.user.id));

  /** AI 评审单页：前端上传本页截图，返回问题清单，不改稿 */
  app.post('/api/projects/:id/canvas/review', async (req, reply) => {
    const p = Projects.get((req.params as { id: string }).id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        image: z.string().max(8_000_000).regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/, '截图格式不正确'),
        pageNumber: z.number().int().min(1).max(100),
        total: z.number().int().min(1).max(100),
        knownIssues: z.array(z.string().max(200)).max(8).optional(),
        elements: z
          .array(z.object({ id: z.string().regex(/^E\d{1,3}$/), kind: z.string().max(4), text: z.string().max(40), box: z.array(z.number().int().min(0).max(1000)).length(4), style: z.string().max(80).optional() }))
          .max(120)
          .optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    const [head, imageBase64] = b.data.image.split(',');
    const slideHtml = splitBalancedSlides(p.htmlDeck?.html ?? '')[b.data.pageNumber - 1] ?? '';
    const aiImages = listAiImageUrls(slideHtml);
    const ownImages = new Set(slideHtml.match(/\/assets\/[\w-]+\/[\w.-]+/g) ?? []).size - aiImages.length;
    const ac = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) ac.abort();
    });
    try {
      return await reviewCanvasSlide({
        imageBase64,
        mimeType: head.slice(5, head.indexOf(';')),
        pageNumber: b.data.pageNumber,
        total: b.data.total,
        deckTitle: p.htmlDeck?.title || p.title,
        knownIssues: b.data.knownIssues,
        elements: b.data.elements,
        imageNote: `本页图片：AI 生成的 ${aiImages.length} 张${ownImages > 0 ? `，用户提供的 ${ownImages} 张（不能换）` : ''}。`,
        signal: ac.signal,
      });
    } catch (e) {
      const msg = (e as Error).message;
      return reply.code(msg.includes('未配置大模型') ? 400 : 502).send({ error: msg });
    }
  });

  app.post('/api/projects/:id/canvas/patch', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        slideHtml: z.string().min(10).max(400000),
        elementHtml: z.string().min(2).max(200000),
        elementLabel: z.string().max(80).default('选中元素'),
        instruction: z.string().min(1, '请输入修改要求').max(4000),
        extraImageUrls: z.array(z.string().max(300)).max(4).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    try {
      const res = await patchHtmlCanvasElement({
        project: p,
        slideHtml: b.data.slideHtml,
        elementHtml: b.data.elementHtml,
        elementLabel: b.data.elementLabel,
        instruction: b.data.instruction,
        extraImageUrls: b.data.extraImageUrls,
      });
      return { ok: true, ...res };
    } catch (e) {
      const msg = (e as Error).message;
      return reply.code(msg.includes('未配置大模型') ? 400 : 502).send({ error: msg });
    }
  });

  app.patch('/api/projects/:id/canvas', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        title: z.string().min(1).max(120).optional(),
        html: z.string().min(1).max(1600000),
        headCss: z.string().max(200000).optional(),
        slideCount: z.number().int().min(1).max(100).optional(),
        notes: z.array(z.string().max(8000)).max(100).optional(),
        messages: z.array(z.any()).max(60).optional(),
        recordVersion: z
          .object({
            action: z.enum(['patch', 'restore', 'generate', 'append']),
            prompt: z.string().max(2000),
            summary: z.string().max(120),
            images: z.array(z.string()).max(6).optional(),
          })
          .optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    const nowIso = new Date().toISOString();
    const prev = p.htmlDeck;
    const prevVersions = prev?.versions ?? [];
    let versions = prevVersions;
    let activeVersionId = prev?.activeVersionId;
    if (b.data.recordVersion) {
      const nextNum = (prevVersions[prevVersions.length - 1]?.version ?? 0) + 1;
      const vid = `v-${Date.now().toString(36)}-${nextNum}`;
      versions = [
        ...prevVersions,
        {
          id: vid,
          version: nextNum,
          action: b.data.recordVersion.action,
          prompt: b.data.recordVersion.prompt,
          summary: b.data.recordVersion.summary,
          ...(b.data.recordVersion.images?.length ? { images: b.data.recordVersion.images } : {}),
          html: b.data.html,
          headCss: b.data.headCss ?? prev?.headCss,
          slideCount: b.data.slideCount ?? prev?.slideCount ?? 1,
          model: prev?.model,
          at: nowIso,
        },
      ].slice(-30);
      activeVersionId = vid;
    }
    const next = {
      title: b.data.title ?? prev?.title ?? p.title,
      html: b.data.html,
      headCss: b.data.headCss ?? prev?.headCss,
      slideCount: b.data.slideCount ?? prev?.slideCount ?? 1,
      notes: b.data.notes ?? prev?.notes,
      messages: b.data.messages ?? prev?.messages ?? [],
      versions,
      activeVersionId,
      model: prev?.model,
      ...(prev?.presentMotion ? { presentMotion: prev.presentMotion } : {}),
      ...(prev?.shareNotes ? { shareNotes: true } : {}),
      updatedAt: nowIso,
    };
    const updatedAt = Projects.update(id, { htmlDeck: next, title: next.title, status: 'generated' });
    return { ok: true, updatedAt, htmlDeck: next };
  });

  app.post('/api/projects/:id/canvas/versions/:vid/restore', async (req, reply) => {
    const { id, vid } = req.params as { id: string; vid: string };
    const p = Projects.get(id);
    const prev = p?.htmlDeck;
    if (!p || !prev) return notFound(reply);
    const target = (prev.versions ?? []).find((v) => v.id === vid);
    if (!target) return notFound(reply, '历史版本');
    const nowIso = new Date().toISOString();
    const next = {
      ...prev,
      html: target.html,
      headCss: target.headCss,
      slideCount: target.slideCount,
      activeVersionId: target.id,
      updatedAt: nowIso,
    };
    const updatedAt = Projects.update(id, { htmlDeck: next, status: 'generated' });
    return { ok: true, updatedAt, htmlDeck: next };
  });

  app.post('/api/projects/:id/canvas/notes', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        mode: z.enum(['single', 'all']),
        slideIndex: z.number().int().min(0).max(100).optional(),
        slidesHtml: z.string().min(10).max(1600000).optional(),
        existingNotes: z.array(z.string().max(8000)).max(100).optional(),
        instruction: z.string().max(2000).optional(),
        audience: z.enum(NOTE_AUDIENCES.map((a) => a.id) as [NoteAudience, ...NoteAudience[]]).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });
    const slidesHtml = b.data.slidesHtml || p.htmlDeck?.html;
    if (!slidesHtml) return reply.code(400).send({ error: '当前画布暂无幻灯片内容' });
    try {
      const res = await generateHtmlCanvasNotes({
        project: p,
        mode: b.data.mode,
        slideIndex: b.data.slideIndex,
        slidesHtml,
        existingNotes: b.data.existingNotes ?? p.htmlDeck?.notes,
        instruction: b.data.instruction,
        audience: b.data.audience,
      });
      // 生成要十几秒，期间页面可能已被修改：以最新稿为底，只写讲稿
      const latest = Projects.get(id)?.htmlDeck;
      if (latest) {
        const page = res.changedPage;
        const notes = page === undefined ? res.notes : Array.from({ length: Math.max(res.notes.length, latest.notes?.length ?? 0) }, (_, i) => (i === page ? res.notes[i] : latest.notes?.[i] ?? res.notes[i] ?? ''));
        Projects.update(id, { htmlDeck: { ...latest, notes, updatedAt: new Date().toISOString() } });
      }
      return { ok: true, ...res };
    } catch (e) {
      const msg = (e as Error).message;
      return reply.code(msg.includes('未配置大模型') ? 400 : 502).send({ error: msg });
    }
  });

  /** 分享管理：列出所有正在分享的项目 */
  app.get('/api/shares', async (req) => Projects.listShares(req.user.role === 'admin' ? undefined : req.user.id));

  /** 删除分享：清掉地址和口令，旧链接永久失效；以后再分享会生成新链接 */
  app.delete('/api/projects/:id/canvas/share', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!Projects.title(id)) return notFound(reply);
    Projects.setShare(id, { enabled: false, token: null, passcode: null });
    return { ok: true };
  });

  /** 在线只读演示分享配置（开启/关闭、口令保护、重置链接、默认入场动效） */
  app.get('/api/projects/:id/canvas/share', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    return {
      enabled: p.shareEnabled,
      token: p.shareToken,
      url: p.shareToken ? `/s/${p.shareToken}` : null,
      hasPasscode: Boolean(p.sharePasscode),
      motion: p.htmlDeck?.presentMotion ?? 'stagger',
      notes: p.htmlDeck?.shareNotes ?? false,
    };
  });

  app.post('/api/projects/:id/canvas/share', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const b = z
      .object({
        enabled: z.boolean().optional(),
        regenerate: z.boolean().optional(),
        passcode: z.string().max(40).nullable().optional(),
        motion: z.enum(['none', 'fade', 'stagger', 'slide', 'zoom']).optional(),
        notes: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? '参数错误' });

    const nextEnabled = b.data.enabled ?? p.shareEnabled;
    const needNewToken = b.data.regenerate || (nextEnabled && !p.shareToken);
    const nextToken = needNewToken ? crypto.randomBytes(8).toString('base64url') : p.shareToken;
    const updated = Projects.setShare(id, {
      enabled: nextEnabled,
      ...(needNewToken ? { token: nextToken } : {}),
      ...(b.data.passcode !== undefined ? { passcode: b.data.passcode?.trim() || null } : {}),
    });
    if ((b.data.motion || b.data.notes !== undefined) && updated?.htmlDeck) {
      Projects.update(id, {
        htmlDeck: {
          ...updated.htmlDeck,
          ...(b.data.motion ? { presentMotion: b.data.motion } : {}),
          ...(b.data.notes !== undefined ? { shareNotes: b.data.notes } : {}),
          updatedAt: new Date().toISOString(),
        },
      });
    }
    return {
      enabled: updated?.shareEnabled ?? false,
      token: updated?.shareToken ?? null,
      url: updated?.shareToken ? `/s/${updated.shareToken}` : null,
      hasPasscode: Boolean(updated?.sharePasscode),
      motion: b.data.motion ?? updated?.htmlDeck?.presentMotion ?? 'stagger',
      notes: b.data.notes ?? updated?.htmlDeck?.shareNotes ?? false,
    };
  });

  /** 公开在线只读演示页（拿到链接即可大屏/桌面/手机打开演示，无需登录工作台） */
  /** 分享出去的图片也只限稿件主人自己看得到的 */
  const ownedAsset = (projectId: string, src: string): string | null => {
    const m = /^\/assets\/([^/]+)\/([^/]+)$/.exec(src);
    const owner = projectOwner(projectId);
    return m && owner && canReadAsset(owner, m[1], m[2]) ? resolveAsset(src) : null;
  };
  /** 没设口令，或已用口令解锁过 */
  const shareUnlocked = (token: string, passcode: string | null | undefined, cookies: string | undefined) => {
    if (!passcode) return true;
    const cookieKey = `pptw_s_${token.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const match = new RegExp(`(?:^|;\\s*)${cookieKey}=([^;]+)`).exec(cookies ?? '');
    return match?.[1] === crypto.createHash('sha256').update(`${token}:${passcode}`).digest('hex').slice(0, 24);
  };

  /** 分享页里的图片：只放行该稿件用到的素材，关闭分享或口令未解锁时一并失效 */
  app.get('/s/:token/assets/:dir/:file', async (req, reply) => {
    const { token, dir, file } = req.params as { token: string; dir: string; file: string };
    const p = Projects.getByShareToken(token);
    const local = p && ownedAsset(p.id, `/assets/${dir}/${file}`);
    if (!p?.htmlDeck || !local || !shareUnlocked(token, p.sharePasscode, req.headers.cookie)) return notFound(reply);
    if (!shareUsesAsset(p.htmlDeck, `${dir}/${file}`) || !fs.existsSync(local)) return notFound(reply);
    const type = SHARE_IMAGE_TYPES[path.extname(file).toLowerCase()];
    if (!type) return notFound(reply);
    return reply
      .type(type)
      .header('cache-control', 'private, max-age=3600')
      .header('content-security-policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
      .send(fs.createReadStream(local));
  });

  app.get('/s/:token', async (req, reply) => {
    const token = (req.params as { token: string }).token;
    const p = Projects.getByShareToken(token);
    if (!p || !p.htmlDeck?.html) {
      return reply.code(404).type('text/html; charset=utf-8').send(
        '<!DOCTYPE html><html lang="zh-CN"><meta charset="UTF-8"><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0f17;color:#94a3b8;font-family:sans-serif;">该在线演示链接不存在或已被作者关闭。</body></html>',
      );
    }
    if (!shareUnlocked(token, p.sharePasscode, req.headers.cookie)) {
      const deck = p.htmlDeck;
      return sendSharePage(reply, (nonce) => renderSharePasscodePage(deck.title || p.title, token, buildShareVeil(deck, (src) => ownedAsset(p.id, src)), nonce));
    }
    const deck = p.htmlDeck;
    return sendSharePage(reply, (nonce) => renderSharePresentationPage({ assetBase: `/s/${token}/assets/`, nonce, title: deck.title || p.title, htmlDeck: deck }));
  });

  app.post('/s/:token/unlock', async (req, reply) => {
    const token = (req.params as { token: string }).token;
    const p = Projects.getByShareToken(token);
    if (!p || !p.htmlDeck?.html) return reply.code(404).send('链接无效');
    const rawBody = req.body as Record<string, unknown> | string | undefined;
    let passcode = '';
    if (typeof rawBody === 'string') {
      passcode = new URLSearchParams(rawBody).get('passcode') ?? '';
    } else if (rawBody && typeof rawBody === 'object' && typeof rawBody.passcode === 'string') {
      passcode = rawBody.passcode;
    }
    if (p.sharePasscode && passcode.trim() !== p.sharePasscode) {
      return reply.code(401).send({ error: '访问口令不正确，请重试' });
    }
    const cookieKey = `pptw_s_${token.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const expected = crypto.createHash('sha256').update(`${token}:${p.sharePasscode ?? ''}`).digest('hex').slice(0, 24);
    reply.header('set-cookie', `${cookieKey}=${expected}; Path=/s/${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Max-Age=86400`);
    return { ok: true };
  });

  /** 将前端 DOM 提取出的 Deck 内联 data:image 落盘为项目资产，保持 deck_json 轻巧 */
  const persistInlineDeckImages = (projectId: string, deck: Deck): Deck => {
    const cloned = structuredClone(deck);
    cloned.id = projectId;
    const dir = path.join(ASSET_DIR, projectId);
    let dirReady = false;
    for (const s of cloned.slides) {
      for (const el of s.elements) {
        if (el.type === 'image' && el.src.startsWith('data:image/')) {
          const m = el.src.match(/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,(.+)$/);
          if (!m) continue;
          const ext = m[1] === 'jpeg' ? '.jpg' : m[1] === 'svg+xml' ? '.svg' : `.${m[1]}`;
          const buf = Buffer.from(m[2], 'base64');
          if (!dirReady) {
            fs.mkdirSync(dir, { recursive: true });
            dirReady = true;
          }
          const aid = newId('svg');
          const stored = `${aid}${ext}`;
          fs.writeFileSync(path.join(dir, stored), buf);
          el.src = `/assets/${projectId}/${stored}`;
        }
      }
    }
    return cloned;
  };

  app.post('/api/projects/:id/canvas/to-deck', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const rawDeck = (req.body as { deck?: Deck })?.deck;
    if (!rawDeck) return reply.code(400).send({ error: '缺少 deck 数据' });
    const savedDeck = persistInlineDeckImages(id, rawDeck);
    const errs = validateDeck(savedDeck, id);
    if (errs.length) return reply.code(400).send({ error: '转换后的 deck 校验失败：' + errs.slice(0, 3).join('；') });
    if (p.deck) Versions.create(id, '直出画布转入前备份', 'ai', p.deck);
    const updatedAt = Projects.update(id, { deck: savedDeck, title: savedDeck.title || p.title, status: 'generated' });
    return { ok: true, updatedAt, deck: savedDeck };
  });

  app.post('/api/projects/:id/export-deck.pptx', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p) return notFound(reply);
    const rawDeck = (req.body as { deck?: Deck })?.deck;
    if (!rawDeck) return reply.code(400).send({ error: '缺少待导出的 deck 数据' });
    const deckToExport = { ...rawDeck, id };
    const { buffer, warning } = await exportDeckPptx(deckToExport, { resolveAsset, getNativePptx });
    const name = `${(deckToExport.title || p.title || 'presentation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.pptx`;
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    reply.header('content-disposition', `attachment; filename="presentation.pptx"; filename*=UTF-8''${encodeURIComponent(name)}`);
    if (warning) reply.header('x-pptw-export-warning', encodeURIComponent(warning));
    return reply.send(buffer);
  });

  // ---------------- 版本 ----------------
  app.get('/api/projects/:id/versions', async (req) => Versions.list((req.params as { id: string }).id));
  app.post('/api/projects/:id/versions', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const p = Projects.get(id);
    if (!p?.deck) return notFound(reply);
    const { label, source } = z.object({ label: z.string().max(60).default('手动保存'), source: z.enum(['manual', 'ai']).default('manual') }).parse(req.body ?? {});
    return { id: Versions.create(id, label || '手动保存', source, p.deck) };
  });
  app.get('/api/projects/:id/versions/:vid', async (req, reply) => {
    const { id, vid } = req.params as { id: string; vid: string };
    return Versions.get(id, Number(vid)) ?? notFound(reply, '版本');
  });
  app.post('/api/projects/:id/versions/:vid/restore', async (req, reply) => {
    const { id, vid } = req.params as { id: string; vid: string };
    const p = Projects.get(id);
    const deck = Versions.get(id, Number(vid));
    if (!p || !deck) return notFound(reply, '版本');
    if (p.deck) Versions.create(id, '恢复前自动备份', 'restore', p.deck);
    const updatedAt = Projects.update(id, { deck: { ...deck, id }, title: deck.title });
    return { deck, updatedAt };
  });

  // 场景信息透出给新建向导
  app.get('/api/scenarios/:id', async (req, reply) => getScenario((req.params as { id: string }).id) ?? notFound(reply, '场景'));
  app.get('/api/pipelines/:id', async (req) => getPipeline((req.params as { id: string }).id));
}
