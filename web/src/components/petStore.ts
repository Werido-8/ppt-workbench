/**
 * 桌面电子宠物（SlideBuddy）全局状态与任务/灵感总线：
 *  - 接管大纲生成、PPT 生成、AI 精改、PPTX 导出等异步任务的进度与完成提示；
 *  - 持久化随手灵感便签（localStorage），支持一键转为新 PPT、写入当前页备注或发送给 AI；
 *  - 管理宠物情绪、气泡台词、拖拽偏移与休眠收起状态。
 */
import { explainModelError } from '@pptw/core';
import { create } from 'zustand';

export type PetMood = 'idle' | 'happy' | 'working' | 'success' | 'error' | 'sleepy';

export interface PetTask {
  id: string;
  title: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
  progress?: number | null; // 0..100；没有真实进度的任务为 null，显示「进行中」
  route?: string;
  actionLabel?: string;
  updatedAt: number;
}

export interface PetIdea {
  id: string;
  text: string;
  createdAt: number;
}

interface PetPrefs {
  minimized: boolean;
  dx: number;
  dy: number;
}

const IDEAS_KEY = 'pptw:pet-ideas';
const PREFS_KEY = 'pptw:pet-prefs';

function loadIdeas(): PetIdea[] {
  try {
    const raw = localStorage.getItem(IDEAS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveIdeas(ideas: PetIdea[]) {
  try {
    localStorage.setItem(IDEAS_KEY, JSON.stringify(ideas.slice(0, 40)));
  } catch {
    /* ignore */
  }
}

function loadPrefs(): PetPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<PetPrefs>;
      return {
        minimized: !!p.minimized,
        dx: typeof p.dx === 'number' && Number.isFinite(p.dx) ? p.dx : 0,
        dy: typeof p.dy === 'number' && Number.isFinite(p.dy) ? p.dy : 0,
      };
    }
  } catch {
    /* ignore */
  }
  return { minimized: false, dx: 0, dy: 0 };
}

function savePrefs(p: PetPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

interface PetState {
  mood: PetMood;
  bubble: string | null;
  bubbleRoute: string | null;
  unreadDone: number;
  tasks: PetTask[];
  ideas: PetIdea[];
  minimized: boolean;
  dx: number;
  dy: number;
  setMood(mood: PetMood): void;
  say(text: string | null, mood?: PetMood, durationMs?: number, route?: string | null): void;
  clearUnread(): void;
  upsertTask(task: PetTask): void;
  clearFinishedTasks(): void;
  addIdea(text: string): void;
  removeIdea(id: string): void;
  setMinimized(v: boolean): void;
  setOffset(dx: number, dy: number): void;
  resetPosition(): void;
}

let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
let moodTimer: ReturnType<typeof setTimeout> | null = null;

const initPrefs = typeof window !== 'undefined' ? loadPrefs() : { minimized: false, dx: 0, dy: 0 };

export const usePet = create<PetState>((set, get) => ({
  mood: 'idle',
  bubble: null,
  bubbleRoute: null,
  unreadDone: 0,
  tasks: [],
  ideas: typeof window !== 'undefined' ? loadIdeas() : [],
  minimized: initPrefs.minimized,
  dx: initPrefs.dx,
  dy: initPrefs.dy,
  setMood(mood) {
    set({ mood });
  },
  say(text, mood, durationMs = 3600, route = null) {
    if (bubbleTimer) clearTimeout(bubbleTimer);
    if (moodTimer) clearTimeout(moodTimer);
    set((s) => ({ bubble: text, bubbleRoute: route ?? null, mood: mood ?? s.mood }));
    if (text && durationMs > 0) {
      bubbleTimer = setTimeout(() => {
        set({ bubble: null, bubbleRoute: null });
      }, durationMs);
    }
    if (mood && mood !== 'idle' && mood !== 'working' && mood !== 'sleepy' && durationMs > 0) {
      moodTimer = setTimeout(() => {
        const hasRunning = get().tasks.some((t) => t.status === 'running');
        set({ mood: hasRunning ? 'working' : 'idle' });
      }, durationMs);
    }
  },
  clearUnread() {
    set({ unreadDone: 0 });
  },
  upsertTask(task) {
    set((s) => {
      const idx = s.tasks.findIndex((t) => t.id === task.id);
      const next = idx >= 0 ? s.tasks.map((t, i) => (i === idx ? task : t)) : [task, ...s.tasks].slice(0, 12);
      const prev = idx >= 0 ? s.tasks[idx] : null;
      const becameDone = task.status === 'done' && prev?.status === 'running' && !!task.route;
      return { tasks: next, unreadDone: becameDone ? s.unreadDone + 1 : s.unreadDone };
    });
  },
  clearFinishedTasks() {
    set((s) => ({ tasks: s.tasks.filter((t) => t.status === 'running'), unreadDone: 0 }));
  },
  addIdea(text) {
    const clean = text.trim();
    if (!clean) return;
    const item: PetIdea = { id: `idea_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, text: clean, createdAt: Date.now() };
    set((s) => {
      const next = [item, ...s.ideas].slice(0, 40);
      saveIdeas(next);
      return { ideas: next };
    });
  },
  removeIdea(id) {
    set((s) => {
      const next = s.ideas.filter((x) => x.id !== id);
      saveIdeas(next);
      return { ideas: next };
    });
  },
  setMinimized(minimized) {
    set((s) => {
      savePrefs({ minimized, dx: s.dx, dy: s.dy });
      return { minimized };
    });
  },
  setOffset(dx, dy) {
    set((s) => {
      savePrefs({ minimized: s.minimized, dx, dy });
      return { dx, dy };
    });
  },
  resetPosition() {
    set((s) => {
      savePrefs({ minimized: s.minimized, dx: 0, dy: 0 });
      return { dx: 0, dy: 0 };
    });
  },
}));

/** 全局便捷触发器：在任何页面/API 调用中汇报进度给电子宠物（支持附带可点击直达路由） */
export function petTaskStart(
  id: string,
  title: string,
  detail?: string,
  progress: number | null = 15,
  nav?: { route?: string; actionLabel?: string },
) {
  const st = usePet.getState();
  st.upsertTask({
    id,
    title,
    detail,
    status: 'running',
    progress,
    route: nav?.route,
    actionLabel: nav?.actionLabel ?? (nav?.route ? '查看进度' : undefined),
    updatedAt: Date.now(),
  });
  st.say(detail ? `${title} · ${detail}` : `${title}…`, 'working', 0, nav?.route ?? null);
}

export function petTaskProgress(
  id: string,
  title: string,
  detail: string,
  progress: number,
  nav?: { route?: string; actionLabel?: string },
) {
  const st = usePet.getState();
  const prev = st.tasks.find((t) => t.id === id);
  const route = nav?.route ?? prev?.route;
  const actionLabel = nav?.actionLabel ?? prev?.actionLabel ?? (route ? '查看进度' : undefined);
  st.upsertTask({
    id,
    title,
    detail,
    status: 'running',
    progress: Math.max(5, Math.min(98, Math.round(progress))),
    route,
    actionLabel,
    updatedAt: Date.now(),
  });
  st.say(`${title} · ${detail}`, 'working', 0, route ?? null);
}

export function petTaskDone(
  id: string,
  title: string,
  detail?: string,
  nav?: { route?: string; actionLabel?: string },
) {
  const st = usePet.getState();
  const prev = st.tasks.find((t) => t.id === id);
  const route = nav?.route ?? prev?.route;
  const actionLabel = nav?.actionLabel ?? (route ? '点击进入' : undefined);
  st.upsertTask({
    id,
    title,
    detail,
    status: 'done',
    progress: 100,
    route,
    actionLabel,
    updatedAt: Date.now(),
  });
  st.say(
    detail ? `${title}：${detail}` : `${title}完成！`,
    'success',
    route ? 12000 : 4200,
    route ?? null,
  );
}

/** 任务对应的项目已删除或已取消：直接移除，不播报 */
export function petTaskRemove(id: string) {
  usePet.setState((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) }));
  if (!usePet.getState().tasks.some((x) => x.status === 'running')) usePet.getState().say(null, 'idle');
}

export function petTaskError(
  id: string,
  title: string,
  detail?: string,
  nav?: { route?: string; actionLabel?: string },
) {
  const st = usePet.getState();
  if (detail) detail = explainModelError(detail)?.title ?? detail;
  const prev = st.tasks.find((t) => t.id === id);
  const route = nav?.route ?? prev?.route;
  st.upsertTask({
    id,
    title,
    detail,
    status: 'error',
    route,
    actionLabel: nav?.actionLabel ?? (route ? '查看详情' : undefined),
    updatedAt: Date.now(),
  });
  st.say(detail ? `${title}失败：${detail}` : `${title}遇到了一点问题`, 'error', 7000, route ?? null);
}
