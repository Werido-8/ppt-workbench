/** 后端 API 封装 */
import type { Deck, EditScope, Issue, NoteAudience, Outline, PatchOp, Template } from '@pptw/core';

export interface Brief {
  topic: string;
  scenario?: string;
  purpose?: string;
  audience?: string;
  requirements?: string;
  pageCount?: number;
  templateId?: string | null;
  designMode?: 'ai-freeform' | 'template-fill';
  styleDescription?: string;
  pipelineId?: string;
  presenter?: string;
}

export interface GenLogEntry {
  stage: string;
  label: string;
  status: 'running' | 'done' | 'skipped' | 'error';
  summary?: string;
  detail?: string;
  model?: string;
  skills?: string[];
  ms?: number;
  at: string;
}

export interface AssetInfo {
  id: string;
  filename: string;
  kind: string;
  role?: 'ref' | 'style';
  size: number;
  url: string;
  chars: number;
}

export interface LlmUsage {
  model: string;
  promptTokens: number;
  cachedTokens: number;
  textOutputTokens: number;
  imageOutputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
  pricingMatched: boolean;
}

export interface HtmlCanvasMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
  files?: string[];
  status?: 'pending' | 'done' | 'error' | 'cancelled';
  errorMsg?: string;
  usage?: LlmUsage;
  at: string;
}

export interface HtmlCanvasVersion {
  id: string;
  version: number;
  action: 'generate' | 'append' | 'patch' | 'restore';
  prompt: string;
  summary: string;
  images?: string[];
  html: string;
  headCss?: string;
  slideCount: number;
  model?: string;
  usage?: LlmUsage;
  at: string;
}

export type PresentMotion = 'none' | 'fade' | 'stagger' | 'slide' | 'zoom';

export interface ShareConfig {
  enabled: boolean;
  token: string | null;
  url: string | null;
  hasPasscode: boolean;
  motion: PresentMotion;
  /** 分享页是否带上讲稿 */
  notes: boolean;
}

/** 分享管理列表的一项 */
/** shared：所有人可见的默认模板；canEdit：当前账号能不能改和删 */
/** shared：所有人可用的默认模板；retired：下架的旧默认模板 */
export type LibraryTemplate = Template & { shared?: boolean; retired?: boolean; canEdit?: boolean };

export interface Member {
  id: string;
  name: string;
  role: 'user' | 'admin';
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  projects: number;
  avatar: string;
  /** 累计消费，按官方公开单价估算 */
  spentUsd: number;
}
/** 个人信息页 */
export interface MyInfo {
  createdAt: string;
  projects: number;
  hasRecovery: boolean;
  devices: number;
  usage: {
    totalUsd: number;
    monthUsd: number;
    calls: number;
    images: number;
    /** 没有公开单价、没计入金额的调用次数 */
    unpriced: number;
    since: string | null;
    days: { day: string; usd: number }[];
    projects: { id: string | null; title: string | null; usd: number; images: number; at: string }[];
  };
}
export interface Registration {
  mode: 'invite' | 'closed';
  code: string;
}

export interface ShareItem {
  projectId: string;
  title: string;
  ownerName: string | null;
  url: string;
  hasPasscode: boolean;
  notes: boolean;
  slides: number;
  sharedAt: string | null;
  updatedAt: string;
}

export interface HtmlDeckState {
  title: string;
  html: string;
  headCss?: string;
  slideCount: number;
  notes?: string[];
  messages: HtmlCanvasMessage[];
  versions?: HtmlCanvasVersion[];
  activeVersionId?: string;
  focusSlideIndex?: number;
  presentMotion?: PresentMotion;
  model?: string;
  updatedAt: string;
}

/** 画布生成任务：成功后清空，失败或停止时保留，用于展示原因和重试 */
export interface CanvasTask {
  kind: 'prompt' | 'outline';
  status: 'running' | 'error' | 'cancelled';
  userMsg: HtmlCanvasMessage;
  target: { mode: 'full' } | { mode: 'append' | 'replace'; slideIndex: number };
  fixPage?: number;
  toEnd?: boolean;
  total?: number;
  error?: string;
  startedAt: string;
}

export interface Project {
  id: string;
  title: string;
  status: string;
  brief: Brief | null;
  outline: Outline | null;
  deck: Deck | null;
  htmlDeck?: HtmlDeckState | null;
  canvasTask?: CanvasTask | null;
  genLog: GenLogEntry[];
  templateId: string | null;
  pipelineId: string | null;
  createdAt: string;
  updatedAt: string;
  assets: AssetInfo[];
}

export interface HtmlCoverData {
  kind: 'html';
  html: string;
  headCss?: string;
  slideCount: number;
}

export type ProjectCoverData = Deck | HtmlCoverData | null;

export interface ProjectSummary {
  id: string;
  title: string;
  status: string;
  templateId: string | null;
  slides: number;
  isHtmlCanvas?: boolean;
  canvasStatus?: CanvasTask['status'] | null;
  ownerId?: string | null;
  ownerName?: string | null;
  /** 内置案例：所有人能看、能复制 */
  isCase?: boolean;
  createdAt: string;
  updatedAt: string;
}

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

export interface Pipeline {
  id: string;
  name: string;
  description: string;
  steps: { stage: string; skills?: string[]; model?: string }[];
  builtin?: boolean;
}

export interface SlideReview {
  summary: string;
  /** 美化建议在前：redesign 换构图、restyle 保留版式整体调整、polish 局部提升；其余是问题 */
  issues: { severity: 'high' | 'medium' | 'low' | 'redesign' | 'restyle' | 'polish' | 'image'; title: string; detail: string; fix: string; targets?: string[]; box?: [number, number, number, number] }[];
  /** 有一部分没生成成功 */
  missing?: 'design' | 'check';
}

export interface SkillInfo {
  id: string;
  name: string;
  source: 'workspace' | 'builtin' | 'custom';
  mode: 'instructions' | 'checker';
  stages: string[];
  description: string;
  canvas?: Partial<Record<'outline' | 'review', string>>;
}

export type ReasoningEffort = 'auto' | 'none' | 'low' | 'medium' | 'high';

export interface EditAttachment {
  id?: string;
  filename: string;
  kind: 'image' | 'text';
  url?: string;
  excerpt?: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  type: 'openai' | 'anthropic' | 'gemini';
  /** 含访问密钥的地址只返回打码后的样子，此时 baseUrlMasked 为 true */
  baseUrl: string;
  baseUrlMasked?: boolean;
  models: string[];
  apiKeyEnv: string | null;
  noAuth: boolean;
  jsonMode: boolean;
  reasoningEffort: ReasoningEffort;
  hasKey: boolean;
  keyPreview: string | null;
  configured: boolean;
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
  setAsDefault?: boolean;
}

export interface AppConfig {
  providers: ProviderInfo[];
  routing: Record<string, string>;
  reasoningEffort: ReasoningEffort;
  efforts?: Record<string, ReasoningEffort>;
  activeModel: string | null;
  imageModel?: string | null;
  imageModels?: { ref: string; label: string }[];
  libreoffice: boolean;
  maxUploadMb: number;
  stages: Record<string, string>;
}

export interface EditProposal {
  summary: string;
  ops: PatchOp[];
  rejected: { op: string; reason: string }[];
  mode: 'llm' | 'offline';
  model?: string;
  touched: string[];
}

/** 登录过期时通知页面弹出密码框（见 Root.tsx） */
function checkLogin(status: number) {
  if (status === 401) window.dispatchEvent(new Event('pptw:unauthorized'));
}

const headers = (json = true): HeadersInit => (json ? { 'content-type': 'application/json' } : {});

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: headers(body !== undefined), body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  checkLogin(res.status);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `请求失败（${res.status}）`), { status: res.status, data });
  return data as T;
}

async function upload<T>(url: string, files: File[], fields: Record<string, string> = {}): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append('file', f, f.name);
  const res = await fetch(url, { method: 'POST', headers: headers(false), body: fd });
  const data = await res.json();
  checkLogin(res.status);
  if (!res.ok) throw new Error(data?.error ?? '上传失败');
  return data as T;
}

/** POST + SSE 流式读取生成进度（支持 AbortSignal 中断） */
export interface StreamEvent {
  type: string;
  stage?: string;
  kind?: 'thought' | 'text' | 'status';
  text?: string;
  reset?: boolean;
  entry?: GenLogEntry;
  data?: unknown;
  message?: string;
  /** 画布任务：start / snapshot 带任务信息，end 带最终状态 */
  task?: CanvasTask;
  status?: 'done' | 'error' | 'cancelled';
  thought?: string;
  chars?: number;
}

export async function stream(
  url: string,
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
  method: 'GET' | 'POST' = 'POST',
  body?: unknown,
): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: headers(body !== undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  checkLogin(res.status);
  if (!res.ok || !res.body) {
    const t = await res.text();
    throw new Error((t && JSON.parse(t).error) || `请求失败（${res.status}）`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (line) onEvent(JSON.parse(line.slice(6)));
    }
  }
}

export const api = {
  config: () => req<AppConfig>('GET', '/api/config'),
  saveProvider: (p: SaveProviderInput) => req<{ ok: boolean; provider: ProviderInfo; activeModel: string | null; routing: Record<string, string> }>('POST', '/api/models/providers', p),
  deleteProvider: (id: string) => req<{ ok: boolean; activeModel: string | null; routing: Record<string, string> }>('DELETE', `/api/models/providers/${encodeURIComponent(id)}`),
  saveRouting: (routing: Record<string, string | null>, reasoningEffort?: ReasoningEffort, efforts?: Record<string, ReasoningEffort>) =>
    req<{ ok: boolean; routing: Record<string, string>; reasoningEffort: ReasoningEffort; activeModel: string | null }>('PUT', '/api/models/routing', { routing, reasoningEffort, efforts }),
  testModel: (ref: string) => req<{ ok: boolean; reply: string; ms: number }>('POST', '/api/models/test', { ref }),
  testModelDraft: (draft: { id?: string; type: 'openai' | 'anthropic' | 'gemini'; baseUrl: string; apiKey?: string | null; apiKeyEnv?: string | null; noAuth?: boolean; model: string; jsonMode?: boolean; reasoningEffort?: ReasoningEffort }) =>
    req<{ ok: boolean; reply: string; ms: number }>('POST', '/api/models/test', { draft }),
  discoverModels: (draft: { id?: string; type: 'openai' | 'anthropic' | 'gemini'; baseUrl: string; apiKey?: string | null; apiKeyEnv?: string | null; noAuth?: boolean }) =>
    req<{ ok: boolean; models: { id: string; label?: string }[] }>('POST', '/api/models/discover', draft),
  templates: () => req<LibraryTemplate[]>('GET', '/api/templates'),
  template: (id: string) => req<Template>('GET', `/api/templates/${id}`),
  templatePreview: (id: string) => req<Deck>('GET', `/api/templates/${id}/preview`),
  saveTemplate: (t: Template) => req<Template>('PUT', `/api/templates/${t.id}`, t),
  saveProjectAsTemplate: (
    projectId: string,
    body: { name?: string; category?: string; description?: string; tags?: string[] },
  ) => req<Template>('POST', `/api/projects/${projectId}/save-as-template`, body),
  deleteTemplate: (id: string) => req<{ result: string; preservedAssets?: boolean }>('DELETE', `/api/templates/${id}`),
  importTemplate: (file: File, fields: Record<string, string>) => upload<Template & { importMode?: string; notice?: string }>('/api/templates/import', [file], fields),
  templateSourceUrl: (id: string) => `/api/templates/${id}/source.pptx`,
  skills: () => req<SkillInfo[]>('GET', '/api/skills'),
  skillDoc: (id: string) => req<{ doc: string }>('GET', `/api/skills/${id}/doc`),
  pipelines: () => req<Pipeline[]>('GET', '/api/pipelines'),
  scenarios: () => req<Scenario[]>('GET', '/api/scenarios'),
  renderPrompt: (scenarioId: string, values: Record<string, string>, target: 'platform' | 'generic') => req<{ prompt: string }>('POST', '/api/prompts/render', { scenarioId, values, target }),
  projects: (all = false) => req<ProjectSummary[]>('GET', `/api/projects${all ? '?scope=all' : ''}`),
  cases: () => req<ProjectSummary[]>('GET', '/api/cases'),
  setCase: (id: string, on: boolean) => req<{ ok: boolean }>('PUT', `/api/projects/${id}/case`, { on }),
  copyProject: (id: string) => req<{ id: string }>('POST', `/api/projects/${id}/copy`),
  showUrl: (id: string) => `/api/projects/${id}/show`,
  shareTemplate: (id: string, shared: boolean) => req<{ ok: boolean }>('PUT', `/api/templates/${id}/shared`, { shared }),
  /** 用自己的模板 id 更新默认模板 targetId */
  replaceTemplate: (id: string, targetId: string) => req<LibraryTemplate>('PUT', `/api/templates/${id}/replace`, { targetId }),
  copyTemplate: (id: string, name: string) => req<LibraryTemplate>('POST', `/api/templates/${id}/copy`, { name }),
  members: () => req<{ users: Member[]; registration: Registration }>('GET', '/api/admin/users'),
  updateMember: (id: string, patch: { disabled?: boolean; role?: Member['role'] }) => req<{ ok: boolean }>('PATCH', `/api/admin/users/${id}`, patch),
  resetPassword: (id: string) => req<{ password: string }>('POST', `/api/admin/users/${id}/password`),
  setRegistration: (mode: Registration['mode']) => req<Registration>('PUT', '/api/admin/registration', { mode }),
  newInvite: () => req<Registration>('POST', '/api/admin/registration/code'),
  me: () => req<MyInfo>('GET', `/api/auth/me?tz=${-new Date().getTimezoneOffset()}`),
  setAvatar: (seed: string) => req<{ ok: boolean }>('POST', '/api/auth/avatar', { seed }),
  newRecovery: (password: string) => req<{ recovery: string }>('POST', '/api/auth/recovery', { password }),
  logoutOthers: () => req<{ ok: boolean }>('POST', '/api/auth/logout-others', {}),
  changePassword: (current: string, next: string) => req<{ ok: boolean }>('POST', '/api/auth/password', { current, next }),
  project: (id: string) => req<Project>('GET', `/api/projects/${id}`),
  projectCover: (id: string) => req<ProjectCoverData>('GET', `/api/projects/${id}/cover`),
  createProject: (brief: Brief) => req<Project>('POST', '/api/projects', { brief }),
  createBlank: (title: string, templateId: string) => req<Project>('POST', '/api/projects', { blank: true, title, templateId }),
  updateProject: (id: string, body: { brief?: Brief; outline?: Outline; deck?: Deck; title?: string; baseUpdatedAt?: string }) => req<{ ok: boolean; updatedAt: string }>('PATCH', `/api/projects/${id}`, body),
  genStatus: (id: string) =>
    req<{
      active: boolean;
      phase?: 'outline' | 'deck';
      status?: string;
      startedAt?: number;
      log: GenLogEntry[];
      liveStream?: { stage: string; label: string; model?: string; thought: string; text: string } | null;
      result?: unknown;
      error?: string;
    }>('GET', `/api/projects/${id}/generate/status`),
  activeGenerations: () =>
    req<{ projectId: string; title: string; phase: 'outline' | 'deck'; startedAt: number; log: GenLogEntry[] }[]>('GET', '/api/generate/active'),
  cancelGen: (id: string) => req<{ ok: boolean; cancelled: boolean }>('POST', `/api/projects/${id}/generate/cancel`),
  outlineChat: (id: string, body: { message: string; outline?: Outline | null; history?: { role: 'user' | 'assistant'; content: string }[] }) =>
    req<{ ok: boolean; refused: boolean; reply: string; outline?: Outline; updatedPages: number[] }>('POST', `/api/projects/${id}/outline/chat`, body),
  deleteProject: (id: string) => req('DELETE', `/api/projects/${id}`),
  uploadFiles: (id: string, files: File[], role: 'ref' | 'style' = 'ref') =>
    upload<({ id: string; filename: string; kind: string; role?: 'ref' | 'style'; chars: number; url: string } | { filename: string; error: string })[]>(
      `/api/projects/${id}/uploads?role=${role}`,
      files,
    ),
  setAssetRole: (id: string, aid: string, role: 'ref' | 'style') =>
    req<{ ok: boolean }>('PATCH', `/api/projects/${id}/assets/${aid}`, { role }),
  deleteAsset: (id: string, aid: string) => req('DELETE', `/api/projects/${id}/assets/${aid}`),
  aiEdit: (id: string, scope: EditScope, instruction: string, deck: Deck, attachments?: EditAttachment[]) =>
    req<EditProposal>('POST', `/api/projects/${id}/ai/edit`, { scope, instruction, deck, attachments }),
  generateAiImage: (id: string, prompt: string, width = 640, height = 360, kind?: 'illustration' | 'icon') =>
    req<{ ok: boolean; id: string; url: string; filename: string; width: number; height: number; model: string }>('POST', `/api/projects/${id}/ai/image`, { prompt, width, height, kind }),
  generateAiImageVariants: (
    id: string,
    body: { prompt: string; count?: number; width?: number; height?: number; kind?: 'illustration' | 'icon'; templateId?: string },
  ) =>
    req<{
      ok: boolean;
      variants: { id: string; url: string; filename: string; width: number; height: number; model: string }[];
      errors: string[];
      model: string | null;
      templateName?: string | null;
    }>('POST', `/api/projects/${id}/ai/image-variants`, body),
  applyTemplate: (id: string, templateId: string, deck: Deck) => req<{ ops: PatchOp[] }>('POST', `/api/projects/${id}/apply-template`, { templateId, deck }),
  check: (id: string, deck: Deck, render = false, ai = false) => {
    const qs = new URLSearchParams();
    if (render) qs.set('render', '1');
    if (ai) qs.set('ai', '1');
    const s = qs.toString();
    return req<{ issues: Issue[]; renders?: string[]; renderError?: string; aiIssues?: Issue[]; aiError?: string }>('POST', `/api/projects/${id}/check${s ? `?${s}` : ''}`, { deck });
  },
  versions: (id: string) => req<{ id: number; label: string; source: string; slides: number; createdAt: string }[]>('GET', `/api/projects/${id}/versions`),
  saveVersion: (id: string, label: string, source: 'manual' | 'ai' = 'manual') => req<{ id: number }>('POST', `/api/projects/${id}/versions`, { label, source }),
  version: (id: string, vid: number) => req<Deck>('GET', `/api/projects/${id}/versions/${vid}`),
  restoreVersion: (id: string, vid: number) => req<{ deck: Deck; updatedAt: string }>('POST', `/api/projects/${id}/versions/${vid}/restore`),
  exportUrl: (id: string) => `/api/projects/${id}/export.pptx`,
  exportProjectPptx: async (id: string, fallbackName: string): Promise<{ blob: Blob; filename: string; warning?: string }> => {
    const res = await fetch(`/api/projects/${id}/export.pptx`, { method: 'GET', headers: headers(false) });
    checkLogin(res.status);
    if (!res.ok) {
      let msg = `导出失败（${res.status}）`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const rawWarn = res.headers.get('x-pptw-export-warning');
    const warning = rawWarn ? decodeURIComponent(rawWarn) : undefined;
    return { blob, filename: `${fallbackName || 'presentation'}.pptx`, warning };
  },
  // ---------------- AI 直出 HTML 幻灯片画布 ----------------
  canvasGenerateStream: (
    id: string,
    body: { prompt: string; currentHtml?: string; currentHeadCss?: string; currentSlide?: number; fixPage?: number; fixImage?: string; target?: CanvasTask['target']; extraImageUrls?: string[]; extraFileNames?: string[] },
    onEvent: (e: StreamEvent) => void,
    signal?: AbortSignal,
  ) => stream(`/api/projects/${id}/canvas/generate`, onEvent, signal, 'POST', body),
  canvasGenerateSlideStream: (
    id: string,
    body: { slideIndex: number; toEnd?: boolean; outline?: Outline; currentHtml?: string; currentHeadCss?: string },
    onEvent: (e: StreamEvent) => void,
    signal?: AbortSignal,
  ) => stream(`/api/projects/${id}/canvas/generate-slide`, onEvent, signal, 'POST', body),
  canvasFollow: (id: string, onEvent: (e: StreamEvent) => void, signal?: AbortSignal) => stream(`/api/projects/${id}/canvas/follow`, onEvent, signal, 'GET'),
  canvasTask: (id: string) => req<{ task: CanvasTask | null; title: string; slideCount: number }>('GET', `/api/projects/${id}/canvas/task`),
  canvasCancel: (id: string) => req<{ ok: boolean; cancelled: boolean }>('POST', `/api/projects/${id}/canvas/cancel`, {}),
  canvasTasks: () => req<{ projectId: string; title: string; task: CanvasTask }[]>('GET', '/api/canvas/tasks'),
  canvasReview: (id: string, body: { image: string; pageNumber: number; total: number; knownIssues?: string[]; elements?: { id: string; kind: string; text: string; box: number[]; style?: string }[] }) =>
    req<{ review: SlideReview; model: string; usage?: LlmUsage }>('POST', `/api/projects/${id}/canvas/review`, body),
  canvasPatchElement: (
    id: string,
    body: { slideHtml: string; elementHtml: string; elementLabel?: string; instruction: string; extraImageUrls?: string[] },
  ) => req<{ ok: boolean; mode: 'element' | 'slide'; html: string; model: string; usage?: LlmUsage }>('POST', `/api/projects/${id}/canvas/patch`, body),
  canvasSave: (
    id: string,
    body: {
      title?: string;
      html: string;
      headCss?: string;
      slideCount?: number;
      notes?: string[];
      messages?: HtmlCanvasMessage[];
      recordVersion?: { action: 'patch' | 'restore' | 'generate' | 'append'; prompt: string; summary: string; images?: string[] };
    },
  ) => req<{ ok: boolean; updatedAt: string; htmlDeck: HtmlDeckState }>('PATCH', `/api/projects/${id}/canvas`, body),
  canvasRestoreVersion: (id: string, vid: string) =>
    req<{ ok: boolean; updatedAt: string; htmlDeck: HtmlDeckState }>('POST', `/api/projects/${id}/canvas/versions/${encodeURIComponent(vid)}/restore`),
  canvasGenerateNotes: (
    id: string,
    body: { mode: 'single' | 'all'; slideIndex?: number; slidesHtml?: string; existingNotes?: string[]; instruction?: string; audience?: NoteAudience },
  ) => req<{ ok: boolean; notes: string[]; changedPage?: number; model: string; usage?: LlmUsage }>('POST', `/api/projects/${id}/canvas/notes`, body),
  shares: () => req<ShareItem[]>('GET', '/api/shares'),
  deleteShare: (id: string) => req<{ ok: boolean }>('DELETE', `/api/projects/${id}/canvas/share`),
  canvasGetShare: (id: string) => req<ShareConfig>('GET', `/api/projects/${id}/canvas/share`),
  canvasUpdateShare: (
    id: string,
    body: { enabled?: boolean; regenerate?: boolean; passcode?: string | null; motion?: PresentMotion; notes?: boolean },
  ) => req<ShareConfig>('POST', `/api/projects/${id}/canvas/share`, body),
  canvasToDeck: (id: string, deck: Deck) =>
    req<{ ok: boolean; updatedAt: string; deck: Deck }>('POST', `/api/projects/${id}/canvas/to-deck`, { deck }),
  exportCustomDeckPptx: async (id: string, deck: Deck, fallbackName: string): Promise<{ blob: Blob; filename: string; warning?: string }> => {
    const res = await fetch(`/api/projects/${id}/export-deck.pptx`, {
      method: 'POST',
      headers: headers(true),
      body: JSON.stringify({ deck }),
    });
    checkLogin(res.status);
    if (!res.ok) {
      let msg = `导出失败（${res.status}）`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const rawWarn = res.headers.get('x-pptw-export-warning');
    const warning = rawWarn ? decodeURIComponent(rawWarn) : undefined;
    return { blob, filename: `${fallbackName || deck.title || 'presentation'}.pptx`, warning };
  },
};
