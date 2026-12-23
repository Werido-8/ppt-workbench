/**
 * 全局后台生成任务管理器（不随页面卸载而中断）：
 * - 切回首页、模板库或刷新页面后，仍可持续跟踪后端 SSE 进度；
 * - 自动联动电子宠物「页仔 · SlideBot」播报进度与完成通知，点击即可直达对应项目。
 */
import { create } from 'zustand';
import type { Deck, Outline } from '@pptw/core';
import { api, stream, type Brief, type GenLogEntry, type StreamEvent } from '../api';
import { petTaskDone, petTaskError, petTaskProgress, petTaskRemove, petTaskStart } from '../components/petStore';
import { toast } from '../ui';

export interface LiveStreamState {
  stage: string;
  label: string;
  model?: string;
  thought: string;
  text: string;
}

export interface ProjectGenJob {
  projectId: string;
  title: string;
  phase: 'outline' | 'deck';
  status: 'running' | 'done' | 'error' | 'cancelled';
  startedAt: number;
  log: GenLogEntry[];
  liveStream: LiveStreamState | null;
  error?: string | null;
  outlineResult?: { outline: Outline; brief?: Brief };
  deckResult?: { deck: Deck; issues?: unknown[] };
}

interface GenTaskStore {
  jobs: Record<string, ProjectGenJob>;
  startGeneration(opts: { projectId: string; title: string; phase: 'outline' | 'deck' }): Promise<void>;
  reconnectProject(opts: { projectId: string; title?: string }): Promise<ProjectGenJob | null>;
  syncActiveFromServer(): Promise<void>;
  /** 项目已删除：断开订阅并清掉本地记录 */
  forgetProject: (projectId: string) => void;
  abortProject(projectId: string): Promise<void>;
  clearJob(projectId: string): void;
}

const controllers = new Map<string, AbortController>();

function upsertLog(log: GenLogEntry[], e: GenLogEntry): GenLogEntry[] {
  const i = log.findIndex((x) => x.stage === e.stage && x.status === 'running');
  if (i >= 0) {
    const n = [...log];
    n[i] = e;
    return n;
  }
  return [...log, e];
}

function petTaskId(projectId: string, phase: 'outline' | 'deck') {
  return `gen-${phase}-${projectId}`;
}

/** 当流在未收到 result/error 的情况下意外结束时，向服务端核对真实任务状态，防止前端永远卡在 running */
async function reconcileEndedStream(
  projectId: string,
  title: string,
  phase: 'outline' | 'deck',
  signal: AbortSignal,
  set: (fn: (s: GenTaskStore) => Partial<GenTaskStore>) => void,
  get: () => GenTaskStore,
) {
  if (signal.aborted) return;
  const cur = get().jobs[projectId];
  if (!cur || cur.status !== 'running') return;
  const tid = petTaskId(projectId, phase);
  try {
    const st = await api.genStatus(projectId);
    if (signal.aborted) return;
    if (st.active) {
      // 后端仍在继续跑：自动续订 SSE 流
      await stream(
        `/api/projects/${projectId}/generate/stream`,
        (e) => consumeEvent(projectId, title, phase, e, set),
        signal,
        'GET',
      );
      if (get().jobs[projectId]?.status !== 'running') return;
    } else if (st.status === 'done' || (phase === 'outline' && st.status === 'outlined')) {
      const p = await api.project(projectId);
      if (phase === 'outline' && p.outline) {
        consumeEvent(projectId, p.title || title, 'outline', { type: 'result', data: { outline: p.outline, brief: p.brief ?? undefined } }, set);
        return;
      }
      if (phase === 'deck' && p.deck) {
        consumeEvent(projectId, p.title || title, 'deck', { type: 'result', data: { deck: p.deck } }, set);
        return;
      }
    }
    const errMsg = st.error || '生成连接意外中断（服务端可能刚重启或超时），请点击「重新生成」';
    set((s) => {
      const latest = s.jobs[projectId];
      if (!latest || latest.status !== 'running') return s;
      return {
        jobs: {
          ...s.jobs,
          [projectId]: { ...latest, status: st.status === 'cancelled' ? 'cancelled' : 'error', error: errMsg },
        },
      };
    });
    if (st.status !== 'cancelled') {
      petTaskError(tid, phase === 'outline' ? '大纲生成' : 'PPT 生成', errMsg, { route: `/new/${projectId}`, actionLabel: '返回重试' });
    }
  } catch (e) {
    if (signal.aborted) return;
    const errMsg = (e as Error).message || '生成状态核对失败，请重试';
    set((s) => {
      const latest = s.jobs[projectId];
      if (!latest || latest.status !== 'running') return s;
      return { jobs: { ...s.jobs, [projectId]: { ...latest, status: 'error', error: errMsg } } };
    });
    petTaskError(tid, phase === 'outline' ? '大纲生成' : 'PPT 生成', errMsg, { route: `/new/${projectId}`, actionLabel: '返回重试' });
  }
}

function consumeEvent(
  projectId: string,
  title: string,
  phase: 'outline' | 'deck',
  e: StreamEvent,
  set: (fn: (s: GenTaskStore) => Partial<GenTaskStore>) => void,
) {
  const tid = petTaskId(projectId, phase);
  const taskLabel = phase === 'outline' ? `生成大纲${title ? ` · ${title.slice(0, 12)}` : ''}` : `生成 PPT${title ? ` · ${title.slice(0, 12)}` : ''}`;
  const navRoute = `/new/${projectId}`;

  if (e.type === 'snapshot' && e.data) {
    const snap = e.data as {
      phase: 'outline' | 'deck';
      status: ProjectGenJob['status'];
      startedAt: number;
      log: GenLogEntry[];
      liveStream: LiveStreamState | null;
      result?: unknown;
      error?: string;
    };
    set((s) => ({
      jobs: {
        ...s.jobs,
        [projectId]: {
          projectId,
          title,
          phase: snap.phase ?? phase,
          status: snap.status,
          startedAt: snap.startedAt || Date.now(),
          log: snap.log ?? [],
          liveStream: snap.liveStream ?? null,
          error: snap.error ?? null,
          outlineResult: snap.phase === 'outline' && snap.result ? (snap.result as { outline: Outline; brief?: Brief }) : undefined,
          deckResult: snap.phase === 'deck' && snap.result ? (snap.result as { deck: Deck; issues?: unknown[] }) : undefined,
        },
      },
    }));
    return;
  }

  if (e.type === 'stage' && e.entry) {
    const entry = e.entry;
    let doneCount = 0;
    set((s) => {
      const cur = s.jobs[projectId];
      if (!cur) return s;
      const nextLog = upsertLog(cur.log, entry);
      doneCount = nextLog.filter((x) => x.status === 'done').length;
      const nextLive =
        entry.status === 'running'
          ? { stage: entry.stage, label: entry.label, model: entry.model, thought: '', text: '' }
          : cur.liveStream;
      return {
        jobs: {
          ...s.jobs,
          [projectId]: { ...cur, log: nextLog, liveStream: nextLive },
        },
      };
    });
    if (entry.status === 'running') {
      const pct = phase === 'outline' ? Math.min(90, 18 + doneCount * 24) : Math.min(94, 14 + doneCount * 16);
      petTaskProgress(tid, taskLabel, `正在${entry.label}…`, pct, { route: navRoute, actionLabel: '查看进度' });
    } else if (entry.status === 'done') {
      const pct = phase === 'outline' ? Math.min(94, 24 + doneCount * 24) : Math.min(96, 18 + doneCount * 16);
      petTaskProgress(tid, taskLabel, `${entry.label}完成`, pct, { route: navRoute, actionLabel: '查看进度' });
    }
    return;
  }

  if (e.type === 'chunk' && e.stage) {
    set((s) => {
      const cur = s.jobs[projectId];
      if (!cur) return s;
      const prev = cur.liveStream;
      const base: LiveStreamState =
        prev && prev.stage === e.stage
          ? prev
          : { stage: e.stage!, label: prev?.label || e.stage!, model: prev?.model, thought: '', text: '' };
      const nextLive: LiveStreamState = e.reset
        ? {
            ...base,
            thought: e.kind === 'thought' ? (e.text ?? '') : base.thought,
            text: e.kind === 'text' ? (e.text ?? '') : '',
          }
        : {
            ...base,
            thought: e.kind === 'thought' ? base.thought + (e.text ?? '') : base.thought,
            text: e.kind === 'text' ? base.text + (e.text ?? '') : base.text,
          };
      return {
        jobs: {
          ...s.jobs,
          [projectId]: { ...cur, liveStream: nextLive },
        },
      };
    });
    return;
  }

  if (e.type === 'result') {
    if (phase === 'outline') {
      const data = e.data as { outline: Outline; brief?: Brief };
      set((s) => {
        const cur = s.jobs[projectId];
        if (!cur) return s;
        return {
          jobs: {
            ...s.jobs,
            [projectId]: { ...cur, status: 'done', title: data.outline.title || cur.title, outlineResult: data, error: null },
          },
        };
      });
      petTaskDone(tid, '大纲已就绪', `共 ${data.outline.slides.length} 页结构`, { route: `/new/${projectId}`, actionLabel: '去确认大纲' });
    } else {
      const data = e.data as { deck: Deck; issues?: unknown[] };
      set((s) => {
        const cur = s.jobs[projectId];
        if (!cur) return s;
        return {
          jobs: {
            ...s.jobs,
            [projectId]: { ...cur, status: 'done', title: data.deck.title || cur.title, deckResult: data, error: null },
          },
        };
      });
      petTaskDone(tid, 'PPT 生成完成', `已生成 ${data.deck.slides.length} 页，点击打开工作台`, { route: `/p/${projectId}`, actionLabel: '打开工作台' });
    }
    return;
  }

  if (e.type === 'error') {
    const msg = e.message ?? '生成失败';
    set((s) => {
      const cur = s.jobs[projectId];
      if (!cur) return s;
      return {
        jobs: {
          ...s.jobs,
          [projectId]: { ...cur, status: 'error', error: msg },
        },
      };
    });
    petTaskError(tid, phase === 'outline' ? '大纲生成' : 'PPT 生成', msg, { route: `/new/${projectId}`, actionLabel: '查看原因' });
  }
}

export const useGenTasks = create<GenTaskStore>((set, get) => ({
  jobs: {},

  async startGeneration({ projectId, title, phase }) {
    controllers.get(projectId)?.abort();
    const ac = new AbortController();
    controllers.set(projectId, ac);

    const job: ProjectGenJob = {
      projectId,
      title,
      phase,
      status: 'running',
      startedAt: Date.now(),
      log: [],
      liveStream: null,
      error: null,
    };
    set((s) => ({ jobs: { ...s.jobs, [projectId]: job } }));

    const tid = petTaskId(projectId, phase);
    const taskLabel = phase === 'outline' ? `生成大纲${title ? ` · ${title.slice(0, 12)}` : ''}` : `生成 PPT${title ? ` · ${title.slice(0, 12)}` : ''}`;
    petTaskStart(tid, taskLabel, phase === 'outline' ? '正在启动大纲分析…' : '正在启动页面生成…', 12, {
      route: `/new/${projectId}`,
      actionLabel: '查看进度',
    });

    try {
      await stream(
        `/api/projects/${projectId}/generate/${phase}`,
        (e) => consumeEvent(projectId, title, phase, e, set),
        ac.signal,
        'POST',
      );
      await reconcileEndedStream(projectId, title, phase, ac.signal, set, get);
    } catch (e) {
      if (ac.signal.aborted || (e as Error).name === 'AbortError') return;
      const msg = (e as Error).message || '生成失败';
      set((s) => {
        const cur = s.jobs[projectId];
        if (!cur || cur.status === 'done' || cur.status === 'cancelled') return s;
        return { jobs: { ...s.jobs, [projectId]: { ...cur, status: 'error', error: msg } } };
      });
      petTaskError(tid, phase === 'outline' ? '大纲生成' : 'PPT 生成', msg, { route: `/new/${projectId}`, actionLabel: '查看原因' });
    } finally {
      if (controllers.get(projectId) === ac) controllers.delete(projectId);
    }
  },

  async reconnectProject({ projectId, title = '' }) {
    const existing = get().jobs[projectId];
    if (existing?.status === 'running' && controllers.has(projectId)) {
      return existing;
    }
    try {
      const st = await api.genStatus(projectId);
      if (!st.active && st.status !== 'running') {
        if (st.phase && st.log?.length) {
          const restored: ProjectGenJob = {
            projectId,
            title,
            phase: st.phase,
            status: st.status === 'error' ? 'error' : st.status === 'cancelled' ? 'cancelled' : 'done',
            startedAt: st.startedAt ?? Date.now(),
            log: st.log,
            liveStream: st.liveStream ?? null,
            error: st.error ?? null,
            outlineResult: st.phase === 'outline' && st.result ? (st.result as { outline: Outline; brief?: Brief }) : undefined,
            deckResult: st.phase === 'deck' && st.result ? (st.result as { deck: Deck; issues?: unknown[] }) : undefined,
          };
          set((s) => ({ jobs: { ...s.jobs, [projectId]: restored } }));
          return restored;
        }
        return existing ?? null;
      }

      const phase = st.phase ?? 'outline';
      const initialJob: ProjectGenJob = {
        projectId,
        title,
        phase,
        status: 'running',
        startedAt: st.startedAt ?? Date.now(),
        log: st.log ?? [],
        liveStream: st.liveStream ?? null,
        error: null,
      };
      set((s) => ({ jobs: { ...s.jobs, [projectId]: initialJob } }));

      controllers.get(projectId)?.abort();
      const ac = new AbortController();
      controllers.set(projectId, ac);
      const tid = petTaskId(projectId, phase);
      const taskLabel = phase === 'outline' ? `生成大纲${title ? ` · ${title.slice(0, 12)}` : ''}` : `生成 PPT${title ? ` · ${title.slice(0, 12)}` : ''}`;
      const doneCnt = (st.log ?? []).filter((x) => x.status === 'done').length;
      petTaskProgress(tid, taskLabel, '正在恢复实时进度…', Math.min(90, 20 + doneCnt * 20), {
        route: `/new/${projectId}`,
        actionLabel: '查看进度',
      });

      void stream(
        `/api/projects/${projectId}/generate/stream`,
        (e) => consumeEvent(projectId, title, phase, e, set),
        ac.signal,
        'GET',
      )
        .then(() => reconcileEndedStream(projectId, title, phase, ac.signal, set, get))
        .catch((err) => {
          if (ac.signal.aborted || (err as Error)?.name === 'AbortError') return;
          void reconcileEndedStream(projectId, title, phase, ac.signal, set, get);
        })
        .finally(() => {
          if (controllers.get(projectId) === ac) controllers.delete(projectId);
        });

      return initialJob;
    } catch {
      return existing ?? null;
    }
  },

  async syncActiveFromServer() {
    try {
      const list = await api.activeGenerations();
      for (const item of list) {
        const cur = get().jobs[item.projectId];
        if (!cur || cur.status !== 'running' || !controllers.has(item.projectId)) {
          void get().reconnectProject({ projectId: item.projectId, title: item.title });
        }
      }
    } catch {
      /* ignore when server unreachable */
    }
  },

  forgetProject(projectId) {
    controllers.get(projectId)?.abort();
    controllers.delete(projectId);
    const cur = get().jobs[projectId];
    if (!cur) return;
    set((s) => {
      const { [projectId]: _gone, ...jobs } = s.jobs;
      return { jobs };
    });
    petTaskRemove(petTaskId(projectId, cur.phase));
  },

  async abortProject(projectId) {
    controllers.get(projectId)?.abort();
    controllers.delete(projectId);
    const cur = get().jobs[projectId];
    if (cur) {
      set((s) => ({ jobs: { ...s.jobs, [projectId]: { ...cur, status: 'cancelled' } } }));
      const tid = petTaskId(projectId, cur.phase);
      petTaskError(tid, cur.phase === 'outline' ? '大纲生成' : 'PPT 生成', '已打断生成', { route: `/new/${projectId}`, actionLabel: '返回查看' });
    }
    try {
      await api.cancelGen(projectId);
      toast('已打断生成，可继续调整或重试');
    } catch {
      /* ignore */
    }
  },

  clearJob(projectId) {
    set((s) => {
      const next = { ...s.jobs };
      delete next[projectId];
      return { jobs: next };
    });
  },
}));
