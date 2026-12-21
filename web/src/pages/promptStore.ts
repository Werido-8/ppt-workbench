export interface SavedPrompt {
  id: string;
  name: string;
  scenarioId?: string;
  pages?: number;
  content: string;
  updatedAt: string;
}

const KEY = 'pptw:savedPrompts';
const FILL_KEY = 'pptw:composerFill';

export function loadSavedPrompts(): SavedPrompt[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveCustomPrompt(item: Omit<SavedPrompt, 'id' | 'updatedAt'> & { id?: string }): SavedPrompt[] {
  const list = loadSavedPrompts();
  const now = new Date().toISOString();
  const id = item.id || `pr-${Date.now().toString(36)}`;
  const nextItem: SavedPrompt = {
    id,
    name: item.name.trim() || '自定义提示词',
    scenarioId: item.scenarioId,
    pages: item.pages,
    content: item.content,
    updatedAt: now,
  };
  const idx = list.findIndex((x) => x.id === id);
  const next = idx >= 0 ? list.map((x, i) => (i === idx ? nextItem : x)) : [nextItem, ...list];
  try {
    localStorage.setItem(KEY, JSON.stringify(next.slice(0, 40)));
  } catch {
    /* ignore */
  }
  return next;
}

export function deleteCustomPrompt(id: string): SavedPrompt[] {
  const next = loadSavedPrompts().filter((x) => x.id !== id);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function stageComposerFill(data: { content: string; scenarioId?: string; pages?: number }) {
  try {
    sessionStorage.setItem(FILL_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

export function consumeComposerFill(): { content: string; scenarioId?: string; pages?: number } | null {
  try {
    const raw = sessionStorage.getItem(FILL_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(FILL_KEY);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
