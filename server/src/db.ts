/** 存储：Node 内置 SQLite（无原生依赖），单文件便于备份 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { Deck, Outline } from '@pptw/core';
import { STORAGE_DIR } from './config';
import type { LlmUsage } from './llmPricing';

const db = new DatabaseSync(path.join(STORAGE_DIR, 'pptw.sqlite'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',        -- draft | outlined | generated
  brief_json TEXT,
  outline_json TEXT,
  deck_json TEXT,
  gen_log_json TEXT,
  template_id TEXT,
  pipeline_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',       -- manual | generate | ai | restore
  deck_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  stored TEXT NOT NULL,
  mime TEXT,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  text TEXT,
  is_reference INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL DEFAULT 'ref',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);
`);
try {
  db.exec(`ALTER TABLE assets ADD COLUMN role TEXT NOT NULL DEFAULT 'ref'`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN html_deck_json TEXT`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN share_token TEXT`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN share_enabled INTEGER NOT NULL DEFAULT 0`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN share_passcode TEXT`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN shared_at TEXT`);
} catch {
  /* column already exists */
}
try {
  db.exec(`ALTER TABLE projects ADD COLUMN slide_count INTEGER`);
} catch {
  /* column already exists */
}
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC)`);
  db.exec(`
    UPDATE projects
    SET slide_count = COALESCE(
      json_array_length(json_extract(deck_json,'$.slides')),
      json_extract(html_deck_json,'$.slideCount'),
      0
    )
    WHERE slide_count IS NULL
  `);
} catch {
  /* ignore backfill error */
}

try {
  db.exec(`ALTER TABLE projects ADD COLUMN canvas_task_json TEXT`);
} catch {
  /* column already exists */
}

const now = () => new Date().toISOString();
const j = <T>(s: unknown): T | null => (typeof s === 'string' && s ? (JSON.parse(s) as T) : null);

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

export interface HtmlDeckState {
  title: string;
  html: string;
  headCss?: string;
  slideCount: number;
  notes?: string[];
  messages: HtmlCanvasMessage[];
  versions?: HtmlCanvasVersion[];
  activeVersionId?: string;
  presentMotion?: PresentMotion;
  /** 分享页是否带上讲稿，默认不带 */
  shareNotes?: boolean;
  model?: string;
  updatedAt: string;
}

/** 画布生成任务。成功后清空；失败或停止时保留，用于展示原因和重试 */
export interface CanvasTask {
  kind: 'prompt' | 'outline';
  status: 'running' | 'error' | 'cancelled';
  userMsg: HtmlCanvasMessage;
  target: { mode: 'full' } | { mode: 'append' | 'replace'; slideIndex: number };
  /** 按评审意见只重绘这一页（页码从 1 开始） */
  fixPage?: number;
  /** 按大纲一直画到最后一页，共 total 页 */
  toEnd?: boolean;
  total?: number;
  error?: string;
  startedAt: string;
}

export interface ProjectRow {
  id: string;
  title: string;
  status: string;
  brief: Brief | null;
  outline: Outline | null;
  deck: Deck | null;
  htmlDeck: HtmlDeckState | null;
  canvasTask: CanvasTask | null;
  genLog: GenLogEntry[];
  templateId: string | null;
  pipelineId: string | null;
  shareToken: string | null;
  shareEnabled: boolean;
  sharePasscode: string | null;
  createdAt: string;
  updatedAt: string;
}

function rowToProject(r: Record<string, unknown>): ProjectRow {
  return {
    id: r.id as string,
    title: r.title as string,
    status: r.status as string,
    brief: j<Brief>(r.brief_json),
    outline: j<Outline>(r.outline_json),
    deck: j<Deck>(r.deck_json),
    htmlDeck: j<HtmlDeckState>(r.html_deck_json),
    canvasTask: j<CanvasTask>(r.canvas_task_json),
    genLog: j<GenLogEntry[]>(r.gen_log_json) ?? [],
    templateId: (r.template_id as string) ?? null,
    pipelineId: (r.pipeline_id as string) ?? null,
    shareToken: (r.share_token as string) ?? null,
    shareEnabled: Boolean(r.share_enabled),
    sharePasscode: (r.share_passcode as string) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

export const Projects = {
  list() {
    return db
      .prepare(
        `SELECT id, title, status, template_id, created_at, updated_at,
         COALESCE(slide_count, 0) AS slides,
         CASE WHEN html_deck_json IS NOT NULL AND length(html_deck_json) > 2 THEN 1 ELSE 0 END AS is_html_canvas,
         deck_json IS NOT NULL AS has_deck, canvas_task_json
         FROM projects ORDER BY updated_at DESC`,
      )
      .all()
      .map((r) => {
        const task = j<CanvasTask>(r.canvas_task_json);
        return {
          id: r.id,
          title: r.title,
          status: r.status,
          templateId: r.template_id,
          slides: (r.slides as number) ?? 0,
          // 首次生成还没出结果时靠任务记录识别；已有模板稿的项目，画布没生成成功就仍按模板稿打开
          isHtmlCanvas: Boolean(r.is_html_canvas) || (!!task && (task.status === 'running' || !r.has_deck)),
          canvasStatus: task?.status ?? null,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      });
  },
  title(id: string): string | null {
    return (db.prepare('SELECT title FROM projects WHERE id = ?').get(id)?.title as string) ?? null;
  },
  /** 不改 updated_at：任务状态变化不算编辑，避免打乱列表排序和保存冲突检查 */
  setCanvasTask(id: string, task: CanvasTask | null) {
    db.prepare('UPDATE projects SET canvas_task_json = ? WHERE id = ?').run(task ? JSON.stringify(task) : null, id);
  },
  /** 服务启动时调用：上次没跑完的任务已随进程结束，标记为可重试 */
  interruptCanvasTasks() {
    for (const r of db.prepare('SELECT id, canvas_task_json FROM projects WHERE canvas_task_json IS NOT NULL').all()) {
      const task = j<CanvasTask>(r.canvas_task_json);
      if (task?.status === 'running') this.setCanvasTask(r.id as string, { ...task, status: 'error', error: '服务重启，生成中断了，可以重试' });
    }
  },
  get(id: string): ProjectRow | null {
    const r = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    return r ? rowToProject(r as Record<string, unknown>) : null;
  },
  getByShareToken(token: string): ProjectRow | null {
    const r = db.prepare('SELECT * FROM projects WHERE share_token = ? AND share_enabled = 1').get(token);
    return r ? rowToProject(r as Record<string, unknown>) : null;
  },
  /** 所有生成过分享链接的项目，开启中的在前；不读整份画布，避免列表变慢 */
  listShares() {
    return db
      .prepare(
        `SELECT id, title, share_token, share_enabled, shared_at, COALESCE(slide_count, 0) AS slides,
         COALESCE(share_passcode, '') <> '' AS has_passcode,
         COALESCE(json_extract(html_deck_json, '$.shareNotes'), 0) AS notes
         FROM projects WHERE share_token IS NOT NULL
         ORDER BY share_enabled DESC, COALESCE(shared_at, updated_at) DESC`,
      )
      .all()
      .map((r) => ({
        projectId: r.id as string,
        title: r.title as string,
        url: `/s/${r.share_token as string}`,
        enabled: Boolean(r.share_enabled),
        hasPasscode: Boolean(r.has_passcode),
        notes: Boolean(r.notes),
        slides: r.slides as number,
        /** 旧数据没有记录开启时间 */
        sharedAt: (r.shared_at as string) ?? null,
      }));
  },
  /** 不改 updated_at：开关分享不算编辑稿件，避免打乱项目排序或误报“已在其他窗口被修改” */
  setShare(id: string, opts: { enabled?: boolean; token?: string | null; passcode?: string | null }) {
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (opts.enabled !== undefined) {
      sets.push('share_enabled = ?');
      vals.push(opts.enabled ? 1 : 0);
      if (opts.enabled) {
        sets.push('shared_at = CASE WHEN share_enabled = 1 AND shared_at IS NOT NULL THEN shared_at ELSE ? END');
        vals.push(now());
      }
    }
    if (opts.token !== undefined) {
      sets.push('share_token = ?');
      vals.push(opts.token);
    }
    if (opts.passcode !== undefined) {
      sets.push('share_passcode = ?');
      vals.push(opts.passcode ? opts.passcode : null);
    }
    if (!sets.length) return this.get(id);
    db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.get(id);
  },
  create(id: string, title: string, brief: Brief | null) {
    const t = now();
    db.prepare('INSERT INTO projects (id, title, status, brief_json, created_at, updated_at, template_id, pipeline_id, slide_count) VALUES (?,?,?,?,?,?,?,?,0)').run(
      id, title, 'draft', brief ? JSON.stringify(brief) : null, t, t, brief?.templateId ?? null, brief?.pipelineId ?? null,
    );
    return this.get(id)!;
  },
  update(id: string, patch: Partial<{ title: string; status: string; brief: Brief; outline: Outline | null; deck: Deck; htmlDeck: HtmlDeckState | null; genLog: GenLogEntry[]; templateId: string | null; pipelineId: string | null }>) {
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    const map: Record<string, [string, (v: unknown) => string | null]> = {
      title: ['title', (v) => v as string],
      status: ['status', (v) => v as string],
      brief: ['brief_json', (v) => JSON.stringify(v)],
      outline: ['outline_json', (v) => (v ? JSON.stringify(v) : null)],
      deck: ['deck_json', (v) => JSON.stringify(v)],
      htmlDeck: ['html_deck_json', (v) => (v ? JSON.stringify(v) : null)],
      genLog: ['gen_log_json', (v) => JSON.stringify(v)],
      templateId: ['template_id', (v) => (v as string) ?? null],
      pipelineId: ['pipeline_id', (v) => (v as string) ?? null],
    };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || !map[k]) continue;
      sets.push(`${map[k][0]} = ?`);
      vals.push(map[k][1](v));
    }
    if (patch.deck !== undefined) {
      sets.push('slide_count = ?');
      vals.push(patch.deck?.slides?.length ?? 0);
    } else if (patch.htmlDeck !== undefined) {
      sets.push('slide_count = ?');
      vals.push(patch.htmlDeck?.slideCount ?? 0);
    }
    const t = now();
    sets.push('updated_at = ?');
    vals.push(t);
    db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return t;
  },
  delete(id: string) {
    db.prepare('DELETE FROM versions WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM assets WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  },
  isTemplateReferenced(templateId: string): boolean {
    const p = db
      .prepare(`SELECT 1 FROM projects WHERE template_id = ? OR json_extract(deck_json, '$.nativeTemplateId') = ? LIMIT 1`)
      .get(templateId, templateId);
    if (p) return true;
    const v = db
      .prepare(`SELECT 1 FROM versions WHERE json_extract(deck_json, '$.nativeTemplateId') = ? LIMIT 1`)
      .get(templateId);
    return !!v;
  },
};

export const Versions = {
  list(projectId: string) {
    return db
      .prepare(`SELECT id, label, source, created_at, json_array_length(json_extract(deck_json,'$.slides')) AS slides FROM versions WHERE project_id = ? ORDER BY id DESC`)
      .all(projectId)
      .map((r) => ({ id: r.id as number, label: r.label as string, source: r.source as string, slides: r.slides as number, createdAt: r.created_at as string }));
  },
  create(projectId: string, label: string, source: string, deck: Deck) {
    const r = db.prepare('INSERT INTO versions (project_id, label, source, deck_json, created_at) VALUES (?,?,?,?,?)').run(projectId, label, source, JSON.stringify(deck), now());
    // 每个项目最多保留 50 个版本
    db.prepare('DELETE FROM versions WHERE project_id = ? AND id NOT IN (SELECT id FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT 50)').run(projectId, projectId);
    return Number(r.lastInsertRowid);
  },
  get(projectId: string, id: number): Deck | null {
    const r = db.prepare('SELECT deck_json FROM versions WHERE project_id = ? AND id = ?').get(projectId, id);
    return r ? j<Deck>(r.deck_json) : null;
  },
};

export interface AssetRow {
  id: string;
  projectId: string;
  filename: string;
  stored: string;
  mime: string | null;
  kind: string;
  size: number;
  text: string | null;
  isReference: boolean;
  role?: 'ref' | 'style';
  createdAt: string;
}

export const Assets = {
  list(projectId: string): AssetRow[] {
    return db
      .prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY created_at')
      .all(projectId)
      .map((r) => ({
        id: r.id as string,
        projectId: r.project_id as string,
        filename: r.filename as string,
        stored: r.stored as string,
        mime: r.mime as string,
        kind: r.kind as string,
        size: r.size as number,
        text: r.text as string,
        isReference: !!r.is_reference,
        role: r.role === 'style' ? 'style' : 'ref',
        createdAt: r.created_at as string,
      }));
  },
  create(a: Omit<AssetRow, 'createdAt'>) {
    db.prepare('INSERT INTO assets (id, project_id, filename, stored, mime, kind, size, text, is_reference, role, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      a.id,
      a.projectId,
      a.filename,
      a.stored,
      a.mime,
      a.kind,
      a.size,
      a.text,
      a.isReference ? 1 : 0,
      a.role === 'style' ? 'style' : 'ref',
      now(),
    );
  },
  setRole(projectId: string, id: string, role: 'ref' | 'style'): boolean {
    const r = db.prepare('UPDATE assets SET role = ? WHERE project_id = ? AND id = ?').run(role, projectId, id);
    return Number(r.changes ?? 0) > 0;
  },
  delete(projectId: string, id: string) {
    const r = db.prepare('SELECT stored FROM assets WHERE project_id = ? AND id = ?').get(projectId, id);
    db.prepare('DELETE FROM assets WHERE project_id = ? AND id = ?').run(projectId, id);
    return (r?.stored as string) ?? null;
  },
};
