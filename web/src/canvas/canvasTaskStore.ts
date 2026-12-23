/**
 * 正在后台跑的画布生成。只要有任务就定时向服务端核对，不依赖画布页面是否打开；
 * 首页卡片用它显示进度，页仔用它播报完成和失败。
 */
import { create } from 'zustand';
import { api, type CanvasTask } from '../api';
import { petTaskDone, petTaskError, petTaskStart, usePet } from '../components/petStore';
import { getReviews } from './reviewStore';

export interface RunningCanvasTask {
  projectId: string;
  title: string;
  task: CanvasTask;
}

// 记在本地：关掉或刷新网页后再打开，仍能播报期间完成的任务
const STORE_KEY = 'pptw:canvas-running';
function loadRunning(): Record<string, RunningCanvasTask> {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function saveRunning(running: Record<string, RunningCanvasTask>) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(running));
  } catch {
    /* 存不下时只影响刷新后的播报 */
  }
}

export const useCanvasTasks = create<{ running: Record<string, RunningCanvasTask>; finished: number }>(() => ({ running: loadRunning(), finished: 0 }));

/** 卡片和页仔共用的进度文案 */
export function canvasTaskLabel(t: CanvasTask): string {
  if (t.toEnd && t.total && t.target.mode !== 'full') return `正在画第 ${t.target.slideIndex + 1} / ${t.total} 页`;
  if (t.target.mode === 'replace') return `正在改第 ${t.target.slideIndex + 1} 页`;
  if (t.target.mode === 'append') return '正在追加新页';
  return '正在生成';
}

const POLL_MS = 2500;
let timer: number | undefined;
let polling = false;

export async function syncCanvasTasks(): Promise<void> {
  if (polling) return;
  polling = true;
  window.clearTimeout(timer);
  const prev = useCanvasTasks.getState().running;
  let again = Object.keys(prev).length > 0;
  try {
    const next = Object.fromEntries((await api.canvasTasks()).map((t) => [t.projectId, t]));
    again = Object.keys(next).length > 0;
    for (const t of Object.values(next)) {
      const label = canvasTaskLabel(t.task);
      if (usePet.getState().tasks.some((x) => x.id === petId(t.projectId) && x.status === 'running' && x.detail === label)) continue;
      petTaskStart(petId(t.projectId), t.title.slice(0, 16), label, null, { route: routeOf(t), actionLabel: '查看进度' });
    }
    const ended = Object.values(prev).filter((t) => !next[t.projectId]);
    await Promise.all(ended.map(announceEnd));
    saveRunning(next);
    useCanvasTasks.setState((s) => ({ running: next, finished: s.finished + ended.length }));
  } catch (e) {
    // 网络波动时下一轮再核对；没有访问令牌就停下，避免反复弹出输入框
    if ((e as { status?: number }).status === 401) again = false;
  } finally {
    polling = false;
  }
  if (again) timer = window.setTimeout(() => void syncCanvasTasks(), POLL_MS);
}

const petId = (projectId: string) => `canvas-${projectId}`;
const pageOf = (t: CanvasTask) => (t.target.mode === 'full' ? null : t.target.slideIndex + 1);

function routeOf({ projectId, task }: RunningCanvasTask) {
  const page = task.toEnd ? null : pageOf(task);
  return page ? `/canvas/${projectId}/ai/${page}` : `/canvas/${projectId}`;
}

async function announceEnd(t: RunningCanvasTask) {
  const id = petId(t.projectId);
  const name = t.title.slice(0, 16);
  let res: Awaited<ReturnType<typeof api.canvasTask>> | null;
  try {
    res = await api.canvasTask(t.projectId);
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e; // 交给下一轮重试
    res = null; // 项目已删除
  }
  if (!res || res.task?.status === 'cancelled') {
    usePet.setState((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) }));
    if (!usePet.getState().tasks.some((x) => x.status === 'running')) usePet.getState().say(null, 'idle');
    return;
  }
  if (res.task?.status === 'error') {
    petTaskError(id, name, res.task.error, { route: routeOf(t), actionLabel: '去重试' });
    return;
  }
  const page = pageOf(t.task);
  if (t.task.fixPage && page) {
    const n = t.task.userMsg.content.match(/^\d+\. /gm)?.length ?? 1;
    // 修改时一直开着画布，评审面板里有结果和撤销；中途离开过就到对话里看
    const inReview = !!getReviews(t.projectId)[page - 1]?.fixed;
    petTaskDone(id, `第 ${page} 页改好了`, `处理了 ${n} 处`, { route: `/canvas/${t.projectId}/${inReview ? 'review' : 'ai'}/${page}`, actionLabel: '查看结果' });
    return;
  }
  petTaskDone(id, res.title.slice(0, 16) || name, `画好了，共 ${res.slideCount} 页`, { route: routeOf(t), actionLabel: '打开看看' });
}
