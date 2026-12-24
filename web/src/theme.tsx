/** 全局主题引擎：内置三套旗舰视觉方向（瑞士画廊 / 曜石工业 / 东方纸感），支持无闪烁持久化切换 */
import { create } from 'zustand';

export type ThemeId = 'swiss' | 'obsidian' | 'atelier';

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  short: string;
  desc: string;
  swatchBg: string;
  swatchDot: string;
}

export const THEMES: readonly ThemeMeta[] = [
  {
    id: 'swiss',
    label: '瑞士画廊',
    short: '画廊',
    desc: '暖石白 · 石墨黑 · 国际朱红',
    swatchBg: '#F6F5F2',
    swatchDot: '#D94E1F',
  },
  {
    id: 'obsidian',
    label: '曜石工业',
    short: '曜石',
    desc: '纯黑曜石 · 1px高光 · 仪器蓝',
    swatchBg: '#111115',
    swatchDot: '#38BDF8',
  },
  {
    id: 'atelier',
    label: '东方纸感',
    short: '纸感',
    desc: '宣纸暖调 · 黛松深绿 · 熟铜',
    swatchBg: '#F5F1E8',
    swatchDot: '#12372A',
  },
] as const;

const STORAGE_KEY = 'pptw:theme';

function isThemeId(v: string | null): v is ThemeId {
  return v === 'swiss' || v === 'obsidian' || v === 'atelier';
}

function readStoredTheme(): ThemeId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (isThemeId(raw)) return raw;
  } catch {
    /* 隐私模式或禁用存储时回退默认主题 */
  }
  return 'swiss';
}

function applyThemeToDom(theme: ThemeId) {
  document.documentElement.dataset.theme = theme;
}

interface ThemeState {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  cycleTheme: () => void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  theme: readStoredTheme(),
  setTheme: (theme) => {
    applyThemeToDom(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }
    set({ theme });
  },
  cycleTheme: () => {
    const idx = THEMES.findIndex((t) => t.id === get().theme);
    const next = THEMES[(idx + 1) % THEMES.length].id;
    get().setTheme(next);
  },
}));

/** 在 React 挂载前调用，确保首屏零闪烁 */
export function initTheme() {
  applyThemeToDom(useTheme.getState().theme);
}

/** 顶栏的主题切换 */
export function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  return (
    <div className="theme-switcher" role="group" aria-label="切换界面主题">
      {THEMES.map((t) => {
        const active = t.id === theme;
        return (
          <button
            key={t.id}
            type="button"
            className={`theme-pill ${active ? 'active' : ''}`}
            onClick={() => setTheme(t.id)}
            title={`${t.label}：${t.desc}`}
            aria-pressed={active}
          >
            <span className="theme-swatch" style={{ background: t.swatchDot }} />
            <span>{t.short}</span>
          </button>
        );
      })}
    </div>
  );
}
