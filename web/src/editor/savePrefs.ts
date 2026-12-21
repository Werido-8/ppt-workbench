/**
 * 工作台保存偏好：默认不自动保存（仅手动保存），支持在配置页设置定时自动保存间隔（如每 1 分钟）。
 */
import { useSyncExternalStore } from 'react';

export type AutoSaveIntervalSec = 0 | 60 | 180 | 300;

export interface SavePrefs {
  /** 自动保存间隔（秒），0 表示关闭自动保存 */
  autoSaveSec: AutoSaveIntervalSec;
}

export const AUTO_SAVE_OPTIONS: { value: string; sec: AutoSaveIntervalSec; label: string; shortLabel: string }[] = [
  { value: '0', sec: 0, label: '关闭自动保存（仅手动保存）', shortLabel: '手动保存' },
  { value: '60', sec: 60, label: '每 1 分钟自动保存', shortLabel: '每 1 分钟自动保存' },
  { value: '180', sec: 180, label: '每 3 分钟自动保存', shortLabel: '每 3 分钟自动保存' },
  { value: '300', sec: 300, label: '每 5 分钟自动保存', shortLabel: '每 5 分钟自动保存' },
];

const KEY = 'pptw:savePrefs';
const DEFAULT_PREFS: SavePrefs = { autoSaveSec: 0 };
const listeners = new Set<() => void>();

function normalizeSec(raw: unknown): AutoSaveIntervalSec {
  const n = Number(raw);
  if (n === 60 || n === 180 || n === 300) return n;
  return 0;
}

function readFromStorage(): SavePrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as { autoSaveSec?: unknown };
    return { autoSaveSec: normalizeSec(parsed?.autoSaveSec) };
  } catch {
    return DEFAULT_PREFS;
  }
}

let cached: SavePrefs = readFromStorage();

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      cached = readFromStorage();
      listeners.forEach((fn) => fn());
    }
  });
}

export function getSavePrefs(): SavePrefs {
  return cached;
}

export function setAutoSaveSec(sec: number): SavePrefs {
  const next: SavePrefs = { autoSaveSec: normalizeSec(sec) };
  cached = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn());
  return next;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useSavePrefs(): SavePrefs {
  return useSyncExternalStore(subscribe, getSavePrefs, () => DEFAULT_PREFS);
}

export function formatAutoSaveLabel(sec: AutoSaveIntervalSec): string {
  return AUTO_SAVE_OPTIONS.find((o) => o.sec === sec)?.shortLabel ?? '手动保存';
}
