/**
 * 设计资产与能力注册表：模板、Skills、生成流程、场景提示词。
 * 内置资产在 server/data（随代码版本管理），用户导入/修改的资产在 storage（运行时）。
 * 同 id 时用户资产覆盖内置资产。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { LAYOUT_IDS, type Template } from '@pptw/core';
import { TemplateOwners } from './db';
import { DATA_DIR, USER_PIPELINE_DIR, USER_TEMPLATE_DIR, ASSET_DIR } from './config';

const jsonFileCache = new Map<string, { mtimeMs: number; data: unknown }>();
const readJsonDir = <T>(dir: string): T[] => {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const out: T[] = [];
  for (const f of files) {
    const full = path.join(dir, f);
    const st = fs.statSync(full);
    const hit = jsonFileCache.get(full);
    if (hit && hit.mtimeMs === st.mtimeMs) {
      out.push(hit.data as T);
    } else {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as T;
      jsonFileCache.set(full, { mtimeMs: st.mtimeMs, data: parsed });
      out.push(parsed);
    }
  }
  return out;
};

// ---------------- 模板 ----------------
const hex = z.string().regex(/^#?[0-9a-fA-F]{6}$/).transform((s) => s.replace('#', '').toUpperCase());
export const ThemeSchema = z.object({
  name: z.string().min(1),
  colors: z.object({ primary: hex, secondary: hex, accent: hex, background: hex, surface: hex, text: hex, textMuted: hex, line: hex }),
  fonts: z.object({ heading: z.string().min(1), body: z.string().min(1) }),
});
export const StyleSchema = z.object({
  titleAccent: z.enum(['bar', 'slant', 'dot', 'none']),
  titleColor: z.enum(['text', 'primary']),
  coverStyle: z.enum(['split', 'band', 'minimal', 'full']),
  cardStyle: z.enum(['filled', 'outline']),
  cardRadius: z.number().min(0).max(40),
  sectionStyle: z.enum(['primary', 'tint', 'minimal']),
});
export const TemplateSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, 'id 只能包含小写字母、数字和连字符'),
  name: z.string().min(1).max(40),
  category: z.string().default('自定义'),
  description: z.string().default(''),
  scenarios: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  theme: ThemeSchema,
  style: StyleSchema,
  master: z.object({ elements: z.array(z.any()).default([]), slideNumber: z.any().nullable().optional() }),
  coverDecorations: z.array(z.any()).optional(),
  layouts: z.array(z.enum(LAYOUT_IDS)).optional(),
  pipelines: z.array(z.string()).optional(),
  footerText: z.string().optional(),
  kind: z.enum(['procedural', 'native-pptx', 'html-canvas']).optional(),
  htmlTemplate: z
    .object({
      html: z.string().min(1),
      headCss: z.string().optional(),
      slideCount: z.number().int().min(1),
      sourceProjectId: z.string().optional(),
    })
    .optional(),
  sourcePptx: z.string().optional(),
  slideSize: z.object({ w: z.number(), h: z.number(), cx: z.number(), cy: z.number() }).optional(),
  nativeSlides: z.array(z.any()).optional(),
  mediaAssets: z.array(z.object({ name: z.string(), url: z.string(), width: z.number().optional(), height: z.number().optional() })).optional(),
  version: z.number().int().default(1),
  builtin: z.boolean().optional(),
  updatedAt: z.string().optional(),
});

/** 兜底默认规则模板（仅内部降级用，不在用户模板库列表展示） */
export function getFallbackTemplate(): Template {
  return {
    id: 'default-fallback',
    name: '默认简约',
    category: '系统兜底',
    description: '无可用模板时的内部默认版式',
    scenarios: [],
    tags: [],
    version: 1,
    theme: {
      name: '默认简约',
      colors: {
        primary: '1F4E79',
        secondary: '2E75B6',
        accent: 'D94E1F',
        background: 'FFFFFF',
        surface: 'F5F7FA',
        text: '1F2937',
        textMuted: '6B7280',
        line: 'E5E7EB',
      },
      fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    },
    style: {
      titleAccent: 'bar',
      titleColor: 'text',
      coverStyle: 'minimal',
      cardStyle: 'filled',
      cardRadius: 8,
      sectionStyle: 'tint',
    },
    master: { elements: [] },
  };
}

export function listTemplates(): Template[] {
  const map = new Map<string, Template>();
  for (const t of readJsonDir<Template>(path.join(DATA_DIR, 'templates'))) map.set(t.id, { ...t, builtin: true });
  for (const t of readJsonDir<Template>(USER_TEMPLATE_DIR)) map.set(t.id, { ...t, builtin: map.get(t.id)?.builtin ?? false });
  return [...map.values()];
}

export function getTemplate(id: string | null | undefined): Template | null {
  if (!id) return null;
  return listTemplates().find((t) => t.id === id) ?? null;
}

/** 默认版本号加一；minVersion 用于顶替另一个模板时接着它的版本号往上走 */
export function saveTemplate(input: unknown, minVersion = 0): Template {
  const t = TemplateSchema.parse(input) as Template;
  const prev = getTemplate(t.id);
  t.version = Math.max((prev?.version ?? 0) + 1, minVersion);
  t.updatedAt = new Date().toISOString();
  delete t.builtin;
  fs.writeFileSync(path.join(USER_TEMPLATE_DIR, `${t.id}.json`), JSON.stringify(t, null, 2));
  return getTemplate(t.id)!;
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

/** 将项目中的本地图片素材复制到模板独立目录 /assets/tpl-<tplId>/ 并重写 HTML/CSS 中的 URL，避免原项目删除后模板图片失效 */
export function copyProjectAssetsToTemplate(
  tplId: string,
  projectId: string,
  html: string,
  headCss = '',
): { html: string; headCss: string; mediaAssets: { name: string; url: string }[] } {
  if (!SAFE_ID.test(tplId)) throw new Error('模板 id 非法');
  const combined = `${html}\n${headCss}`;
  const escProj = projectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`/assets/${escProj}/([^"'\\s)<>]+)`, 'g');
  const files = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(combined)) !== null) {
    if (m[1]) files.add(path.basename(m[1]));
  }
  const mediaAssets: { name: string; url: string }[] = [];
  let nextHtml = html;
  let nextCss = headCss;
  if (files.size > 0) {
    const srcDir = path.join(ASSET_DIR, projectId);
    const dstDir = path.join(ASSET_DIR, `tpl-${tplId}`);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const fname of files) {
      const srcPath = path.join(srcDir, fname);
      if (!fs.existsSync(srcPath)) continue;
      const dstPath = path.join(dstDir, fname);
      fs.copyFileSync(srcPath, dstPath);
      const oldUrl = `/assets/${projectId}/${fname}`;
      const newUrl = `/assets/tpl-${tplId}/${fname}`;
      nextHtml = nextHtml.split(oldUrl).join(newUrl);
      nextCss = nextCss.split(oldUrl).join(newUrl);
      mediaAssets.push({ name: fname, url: newUrl });
    }
  }
  return { html: nextHtml, headCss: nextCss, mediaAssets };
}

/** 把画布里引用的项目图片复制到 projectId 自己的目录，并改写地址；默认模板的素材人人可看，保持不动 */
export function localizeAssets(projectId: string, deck: { html: string; headCss?: string }): { html: string; headCss?: string } {
  const done = new Map<string, string>();
  const move = (text: string) =>
    text.replace(/(?<![\w.:/-])\/assets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/g, (url, dir: string, file: string) => {
      if (dir === projectId || (dir.startsWith('tpl-') && !TemplateOwners.get(dir.slice(4)))) return url;
      const known = done.get(url);
      if (known) return known;
      const from = path.join(ASSET_DIR, dir, file);
      if (!fs.existsSync(from)) return url;
      const name = `c${crypto.randomBytes(6).toString('hex')}${path.extname(file).toLowerCase()}`;
      fs.mkdirSync(path.join(ASSET_DIR, projectId), { recursive: true });
      fs.copyFileSync(from, path.join(ASSET_DIR, projectId, name));
      const to = `/assets/${projectId}/${name}`;
      done.set(url, to);
      return to;
    });
  return { html: move(deck.html), ...(deck.headCss === undefined ? {} : { headCss: move(deck.headCss) }) };
}

export function saveNativeTemplateFiles(id: string, pptxBuf: Buffer, mediaFiles: { filename: string; data: Buffer }[]): void {
  if (!SAFE_ID.test(id)) throw new Error('模板 id 非法');
  fs.mkdirSync(USER_TEMPLATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(USER_TEMPLATE_DIR, `${id}.pptx`), pptxBuf);
  const mediaDir = path.join(ASSET_DIR, `tpl-${id}`);
  fs.rmSync(mediaDir, { recursive: true, force: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  for (const m of mediaFiles) {
    const safeName = path.basename(m.filename);
    fs.writeFileSync(path.join(mediaDir, safeName), m.data);
  }
}

export function getNativeTemplatePptxPath(id: string | null | undefined): string | null {
  if (!id || !SAFE_ID.test(id)) return null;
  const p = path.join(USER_TEMPLATE_DIR, `${id}.pptx`);
  return fs.existsSync(p) ? p : null;
}

/** 复制成一个独立的新模板：图片和 PPTX 底包都复制，原模板以后改了、删了都不影响它 */
export function copyTemplate(src: Template, id: string, name: string): Template {
  if (!SAFE_ID.test(id)) throw new Error('模板 id 非法');
  const from = path.join(ASSET_DIR, `tpl-${src.id}`);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(ASSET_DIR, `tpl-${id}`), { recursive: true });
  const pptx = getNativeTemplatePptxPath(src.id);
  if (pptx) fs.copyFileSync(pptx, path.join(USER_TEMPLATE_DIR, `${id}.pptx`));
  const body = JSON.parse(JSON.stringify(src).split(`/assets/tpl-${src.id}/`).join(`/assets/tpl-${id}/`)) as Template;
  return saveTemplate({ ...body, id, name, ...(src.sourcePptx ? { sourcePptx: `${id}.pptx` } : {}) });
}

export function deleteUserTemplate(id: string, keepAssets = false): 'deleted' | 'reverted' | 'not-found' {
  if (!SAFE_ID.test(id)) return 'not-found';
  const f = path.join(USER_TEMPLATE_DIR, `${id}.json`);
  if (!fs.existsSync(f)) return 'not-found';
  fs.unlinkSync(f);
  if (!keepAssets) {
    fs.rmSync(path.join(USER_TEMPLATE_DIR, `${id}.pptx`), { force: true });
    fs.rmSync(path.join(ASSET_DIR, `tpl-${id}`), { recursive: true, force: true });
  }
  return getTemplate(id) ? 'reverted' : 'deleted';
}

// ---------------- Skills ----------------
export interface SkillInfo {
  id: string;
  name: string;
  source: 'workspace' | 'builtin' | 'custom';
  mode: 'instructions' | 'checker';
  stages: string[];
  description: string;
  maxChars?: number;
  file?: string;
  /** AI 直出画布各环节注入的精简摘要文件（相对 Skill 目录） */
  canvas?: Partial<Record<CanvasSkillPhase, string>>;
}
/** outline：写大纲时构思画面；review：评审页面。绘制页面不带 Skill 摘要，避免限制排版 */
export type CanvasSkillPhase = 'outline' | 'review';

const SKILL_DIR = path.join(DATA_DIR, 'skills');
export function listSkills(): SkillInfo[] {
  if (!fs.existsSync(SKILL_DIR)) return [];
  return fs
    .readdirSync(SKILL_DIR)
    .filter((d) => fs.existsSync(path.join(SKILL_DIR, d, 'skill.json')))
    .map((d) => JSON.parse(fs.readFileSync(path.join(SKILL_DIR, d, 'skill.json'), 'utf8')) as SkillInfo);
}

/** 取 Skill 的指令正文（去掉 frontmatter），用于注入对应环节的提示词 */
export function skillInstructions(id: string): string {
  const info = listSkills().find((s) => s.id === id);
  if (!info || info.mode !== 'instructions') return '';
  const main = fs.readFileSync(path.join(SKILL_DIR, id, 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  let text = main;
  if (info.file) text = fs.readFileSync(path.join(SKILL_DIR, id, info.file), 'utf8');
  const max = info.maxChars ?? 3000;
  return text.length > max ? text.slice(0, max) + '\n…（已截断）' : text;
}

/** 画布专用 Skill 摘要：每次请求只带当前环节需要的几条，单个最多 700 字；改动 canvas*.md 后立即生效 */
export function canvasSkillBlock(phase: CanvasSkillPhase): string {
  return listSkills()
    .flatMap((s) => {
      const f = s.canvas?.[phase];
      const file = f ? path.join(SKILL_DIR, s.id, path.basename(f)) : '';
      if (!file || !fs.existsSync(file)) return [];
      const text = fs.readFileSync(file, 'utf8').trim().slice(0, 700);
      return text ? [`〔${s.name}〕\n${text}`] : [];
    })
    .join('\n\n');
}

export function skillDoc(id: string): string | null {
  if (!listSkills().some((s) => s.id === id)) return null;
  const f = path.join(SKILL_DIR, id, 'SKILL.md');
  if (!fs.existsSync(f)) return null;
  const extra = [...new Set(Object.values(listSkills().find((s) => s.id === id)?.canvas ?? {}))]
    .map((name) => path.join(SKILL_DIR, id, path.basename(name)))
    .filter((x) => fs.existsSync(x))
    .map((x) => `\n\n======== AI 直出画布使用的摘要（${path.basename(x)}） ========\n${fs.readFileSync(x, 'utf8').trim()}`);
  return fs.readFileSync(f, 'utf8') + extra.join('');
}

// ---------------- 生成流程 ----------------
export const STAGES = ['understand', 'analyze_refs', 'outline', 'style', 'plan', 'generate', 'render_check', 'fix', 'review'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  understand: '需求理解',
  analyze_refs: '参考资料分析',
  outline: '内容大纲',
  style: '模板/风格匹配',
  plan: '页面规划',
  generate: 'PPT 生成',
  render_check: '渲染检查',
  fix: '质量修正',
  review: '设计评审',
};
export const PHASE_A: Stage[] = ['understand', 'analyze_refs', 'outline'];

export const PipelineSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  name: z.string().min(1),
  description: z.string().default(''),
  steps: z
    .array(z.object({ stage: z.enum(STAGES), skills: z.array(z.string()).optional(), model: z.string().optional() }))
    .min(1)
    .refine((s) => s.some((x) => x.stage === 'outline') && s.some((x) => x.stage === 'generate'), '流程必须包含 outline 与 generate'),
});
export type Pipeline = z.infer<typeof PipelineSchema> & { builtin?: boolean };

export function listPipelines(): Pipeline[] {
  const map = new Map<string, Pipeline>();
  for (const p of readJsonDir<Pipeline>(path.join(DATA_DIR, 'pipelines'))) map.set(p.id, { ...p, builtin: true });
  for (const p of readJsonDir<Pipeline>(USER_PIPELINE_DIR)) map.set(p.id, { ...p, builtin: map.has(p.id) });
  return [...map.values()];
}
export function getPipeline(id?: string | null): Pipeline {
  const all = listPipelines();
  return all.find((p) => p.id === id) ?? all.find((p) => p.id === 'standard') ?? all[0];
}
export function savePipeline(input: unknown): Pipeline {
  const p = PipelineSchema.parse(input);
  const known = new Set(listSkills().map((s) => s.id));
  for (const s of p.steps) for (const k of s.skills ?? []) if (!known.has(k)) throw new Error(`未知 Skill：${k}`);
  fs.writeFileSync(path.join(USER_PIPELINE_DIR, `${p.id}.json`), JSON.stringify(p, null, 2));
  return getPipeline(p.id);
}

// ---------------- 场景 ----------------
export interface Scenario {
  id: string;
  name: string;
  description: string;
  defaultPages: number;
  recommendedTemplates: string[];
  structure: string[];
  tone: string;
  fields: { key: string; label: string; required?: boolean; placeholder?: string; multiline?: boolean }[];
}
export function listScenarios(): Scenario[] {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'scenarios.json'), 'utf8'));
}
export function getScenario(id?: string | null): Scenario | null {
  return listScenarios().find((s) => s.id === id) ?? null;
}
