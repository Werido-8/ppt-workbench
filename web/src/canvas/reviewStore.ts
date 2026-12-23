/**
 * 逐页评审结果（按项目保存在内存中，刷新页面后清空）。
 * 评审在后台跑，期间用户可以翻页甚至离开画布；结果放在组件外，回来仍能看到。
 */
import { create } from 'zustand';
import type { PageReview } from './ReviewPanel';

export type PageReviews = Record<number, PageReview>;

const EMPTY: PageReviews = {};
const useStore = create<{ byProject: Record<string, PageReviews> }>(() => ({ byProject: {} }));

export const useReviews = (projectId: string): PageReviews => useStore((s) => s.byProject[projectId] ?? EMPTY);

export const getReviews = (projectId: string): PageReviews => useStore.getState().byProject[projectId] ?? EMPTY;

export function updateReviews(projectId: string, next: PageReviews | ((cur: PageReviews) => PageReviews)) {
  useStore.setState((s) => {
    const cur = s.byProject[projectId] ?? EMPTY;
    const value = typeof next === 'function' ? next(cur) : next;
    return value === cur ? s : { byProject: { ...s.byProject, [projectId]: value } };
  });
}
