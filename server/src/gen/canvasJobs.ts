/**
 * 画布生成的后台任务：生成跑在服务端，页面只订阅进度。
 * 离开、刷新或断网不会中断；任务记录存库，因此失败和服务重启后仍能看到原因并重试。
 */
import { Projects, type CanvasTask, type HtmlCanvasMessage, type HtmlDeckState, type ProjectRow } from '../db';
import type { LlmUsage } from '../llmPricing';
import { buildHtmlDeckState, splitBalancedSlides, type CanvasChunk, type ParsedHtmlSlides } from './htmlSlideCanvas';

export type CanvasEvent = { type: string } & Record<string, unknown>;

export interface CanvasStepResult {
  parsed: ParsedHtmlSlides;
  model: string;
  action: 'generate' | 'append';
  /** 只改动了这一页（下标）；整套重绘时为空 */
  changedPage?: number;
  reply: string;
  usage?: LlmUsage;
  focusSlideIndex?: number;
  /** 本页大纲自带的备注，用户没写时填入 */
  outlineNote?: string;
}

interface CanvasJob {
  task: CanvasTask;
  ac: AbortController;
  thought: string;
  chars: number;
  statusText: string;
  listeners: Set<(ev: CanvasEvent) => void>;
  finished: Promise<void>;
}

const jobs = new Map<string, CanvasJob>();

export const isCanvasRunning = (projectId: string) => jobs.has(projectId);

export function newCanvasUserMsg(content: string, images?: string[], files?: string[]): HtmlCanvasMessage {
  return {
    id: `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-u`,
    role: 'user',
    content,
    ...(images?.length ? { images } : {}),
    ...(files?.length ? { files } : {}),
    at: new Date().toISOString(),
  };
}

function emit(job: CanvasJob, ev: CanvasEvent) {
  for (const fn of [...job.listeners]) {
    try {
      fn(ev);
    } catch {
      job.listeners.delete(fn);
    }
  }
}

/** 生成期间用户又改了别的页：以最新稿为底，只换上这次生成的那一页 */
function mergeIntoLatest(parsed: ParsedHtmlSlides, page: number | undefined, startHtml: string | undefined, latestHtml: string | undefined): ParsedHtmlSlides {
  if (page === undefined || !latestHtml || latestHtml === startHtml) return parsed;
  const latest = splitBalancedSlides(latestHtml);
  const made = splitBalancedSlides(parsed.slidesHtml);
  // 期间增删过页，页码已对不上，保持原结果
  if (!made[page] || latest.length !== splitBalancedSlides(startHtml ?? '').length || page > latest.length) return parsed;
  latest[page] = made[page];
  return { ...parsed, slidesHtml: latest.join('\n\n'), slideCount: latest.length };
}

function saveStep(projectId: string, start: ProjectRow, userMsg: HtmlCanvasMessage, r: CanvasStepResult): HtmlDeckState | null {
  const latest = Projects.get(projectId);
  if (!latest) return null;
  const prev = latest.htmlDeck;
  const parsed = mergeIntoLatest(r.parsed, r.changedPage, start.htmlDeck?.html, prev?.html);
  // 页面自动保存时可能带上了还在等待的消息，去掉以免重复
  const base = prev ? { ...prev, messages: prev.messages.filter((m) => m.id !== userMsg.id && m.status !== 'pending') } : null;
  const next = buildHtmlDeckState(base, parsed, r.model, userMsg, r.reply, r.action, r.usage);
  next.notes = prev?.notes;
  if (prev?.presentMotion) next.presentMotion = prev.presentMotion;
  if (r.outlineNote && r.changedPage !== undefined) {
    const notes = Array.from({ length: Math.max(parsed.slideCount, prev?.notes?.length ?? 0) }, (_, i) => prev?.notes?.[i] ?? '');
    if (!notes[r.changedPage]?.trim()) notes[r.changedPage] = r.outlineNote;
    next.notes = notes;
  }
  Projects.update(projectId, { htmlDeck: next, title: parsed.title || latest.title, status: 'generated' });
  return next;
}

/**
 * 启动任务并立即返回。steps 逐个产出要做的步骤：直出只有一步，按大纲逐页时每页一步。
 * 每步开始前重新读取项目，因此后面的页总是基于最新稿。
 */
export function startCanvasJob(
  projectId: string,
  steps: { task: Omit<CanvasTask, 'status' | 'startedAt'>; run: (p: ProjectRow, signal: AbortSignal, onChunk: (c: CanvasChunk) => void) => Promise<CanvasStepResult> }[],
  onEvent: (ev: CanvasEvent) => void,
) {
  const startedAt = new Date().toISOString();
  const job: CanvasJob = {
    task: { ...steps[0].task, status: 'running', startedAt },
    ac: new AbortController(),
    thought: '',
    chars: 0,
    statusText: '',
    listeners: new Set([onEvent]),
    finished: Promise.resolve(),
  };
  jobs.set(projectId, job);

  job.finished = (async () => {
    let failure: { status: 'error' | 'cancelled'; error?: string } | null = null;
    try {
      for (const step of steps) {
        job.ac.signal.throwIfAborted();
        const project = Projects.get(projectId);
        if (!project) throw new Error('项目不存在');
        Object.assign(job, { task: { ...step.task, status: 'running', startedAt }, thought: '', chars: 0, statusText: '' });
        Projects.setCanvasTask(projectId, job.task);
        emit(job, { type: 'start', task: job.task });
        const result = await step.run(project, job.ac.signal, (c) => {
          if (job.ac.signal.aborted) return;
          if (c.kind === 'thought') job.thought = (job.thought + c.text).slice(-8000);
          else if (c.kind === 'text') job.chars += c.text.length;
          else job.statusText = c.text;
          emit(job, { type: 'chunk', kind: c.kind, text: c.text });
        });
        job.ac.signal.throwIfAborted();
        const deck = saveStep(projectId, project, job.task.userMsg, result);
        if (deck) emit(job, { type: 'result', data: { ...deck, focusSlideIndex: result.focusSlideIndex } });
      }
    } catch (e) {
      failure = job.ac.signal.aborted ? { status: 'cancelled' } : { status: 'error', error: (e as Error).message || '生成失败' };
    }
    try {
      Projects.setCanvasTask(projectId, failure ? { ...job.task, ...failure } : null);
    } catch {
      /* 写库失败不影响通知页面 */
    }
    // 先移除再通知，页面收到结束后可以立刻重试
    jobs.delete(projectId);
    if (failure?.status === 'error') emit(job, { type: 'error', message: failure.error });
    emit(job, { type: 'end', status: failure?.status ?? 'done', message: failure?.error });
    job.listeners.clear();
  })();
}

/** 重新接上正在跑的任务：先补发当前进度，再持续推送；没有任务时返回 null */
export function followCanvasJob(projectId: string, onEvent: (ev: CanvasEvent) => void): (() => void) | null {
  const job = jobs.get(projectId);
  if (!job) return null;
  onEvent({ type: 'snapshot', task: job.task, thought: job.thought, chars: job.chars, text: job.statusText });
  job.listeners.add(onEvent);
  return () => job.listeners.delete(onEvent);
}

export function unfollowCanvasJob(projectId: string, onEvent: (ev: CanvasEvent) => void) {
  jobs.get(projectId)?.listeners.delete(onEvent);
}

export async function cancelCanvasJob(projectId: string): Promise<boolean> {
  const job = jobs.get(projectId);
  if (!job) return false;
  job.ac.abort();
  await Promise.race([job.finished, new Promise((r) => setTimeout(r, 3000).unref())]);
  return true;
}

export function listCanvasTasks() {
  return [...jobs].map(([projectId, j]) => ({ projectId, title: Projects.title(projectId) ?? '未命名演示', task: j.task }));
}
