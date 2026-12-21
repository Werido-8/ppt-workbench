/**
 * 统一颜色选择器：主题色 + 标准商务色盘 + 最近使用 + 自定义色盘 (<input type="color">) + HEX 输入 + 浏览器屏幕吸管 (EyeDropper)。
 * 支持 inline 模式（右侧属性栏内嵌，点击色盘按钮弹出 Portal 浮层）和 panel 模式（Ribbon 下拉直接内嵌色盘）。
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Deck } from '@pptw/core';
import { resolveColor } from '@pptw/core';
import { Icon } from './Icons';

const THEME_KEYS = ['primary', 'secondary', 'accent', 'text', 'textMuted', 'surface', 'line', 'background'] as const;
const THEME_LABEL: Record<string, string> = {
  primary: '主色',
  secondary: '辅助色',
  accent: '强调色',
  text: '正文',
  textMuted: '次要文字',
  surface: '浅底色',
  line: '线条',
  background: '背景',
};

const PALETTE_ROWS: string[][] = [
  ['FFFFFF', 'F3F4F6', 'E5E7EB', 'D1D5DB', '9CA3AF', '6B7280', '4B5563', '374151', '1F2937', '111827'],
  ['EFF6FF', 'DBEAFE', '93C5FD', '3B82F6', '1D4ED8', 'ECFEFF', 'A5F3FC', '06B6D4', '0E7490', '0F172A'],
  ['ECFDF5', 'A7F3D0', '34D399', '10B981', '047857', 'FEF3C7', 'FCD34D', 'F59E0B', 'D97706', '92400E'],
  ['FEF2F2', 'FCA5A5', 'F87171', 'EF4444', 'B91C1C', 'F5F3FF', 'C4B5FD', '8B5CF6', '6D28D9', 'BE185D'],
];

const RECENT_KEY = 'pptw:recentColors';

function loadRecent(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && /^[0-9A-F]{6}$/i.test(x)).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function pushRecent(hex: string): string[] {
  const clean = hex.replace('#', '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(clean)) return loadRecent();
  const next = [clean, ...loadRecent().filter((x) => x !== clean)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

const isHex6 = (s: string) => /^[0-9A-Fa-f]{6}$/.test(s);

interface EyeDropperCtor {
  new (): { open(): Promise<{ sRGBHex: string }> };
}

function getEyeDropper(): EyeDropperCtor | null {
  if (typeof window === 'undefined') return null;
  const ed = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
  return typeof ed === 'function' ? ed : null;
}

function PaletteBody({
  value,
  deck,
  onChange,
  allowNone,
  onClose,
}: {
  value: string | null | undefined;
  deck: Deck;
  onChange: (v: string | null) => void;
  allowNone?: boolean;
  onClose?: () => void;
}) {
  const resolved = value ? resolveColor(value, deck.theme, '111111') : 'FFFFFF';
  const [hexDraft, setHexDraft] = useState(resolved.toUpperCase());
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    setHexDraft((value ? resolveColor(value, deck.theme, '111111') : 'FFFFFF').toUpperCase());
  }, [value, deck.theme]);

  const selectCustomHex = (raw: string, closeAfter = false) => {
    const clean = raw.replace('#', '').toUpperCase();
    if (!isHex6(clean)) return;
    setHexDraft(clean);
    setRecent(pushRecent(clean));
    onChange(clean);
    if (closeAfter) onClose?.();
  };

  const handleEyeDropper = async () => {
    const Ctor = getEyeDropper();
    if (!Ctor) return;
    setPicking(true);
    try {
      const res = await new Ctor().open();
      if (res?.sRGBHex) selectCustomHex(res.sRGBHex, true);
    } catch {
      /* 用户按 Esc 取消吸管 */
    } finally {
      setPicking(false);
    }
  };

  const hasEyeDropper = !!getEyeDropper();

  return (
    <div className="cp-body" onMouseDown={(e) => e.stopPropagation()}>
      <div className="cp-sec-head">
        <span>主题色</span>
        {allowNone ? (
          <button
            type="button"
            className={`cp-none-btn ${!value ? 'active' : ''}`}
            onClick={() => {
              onChange(null);
              onClose?.();
            }}
          >
            无填充
          </button>
        ) : null}
      </div>
      <div className="cp-theme-row">
        {THEME_KEYS.map((k) => {
          const ref = `theme:${k}`;
          return (
            <button
              key={k}
              type="button"
              className={`swatch ${value === ref ? 'active' : ''}`}
              title={`主题 · ${THEME_LABEL[k]} (#${deck.theme.colors[k]})`}
              style={{ background: `#${deck.theme.colors[k]}` }}
              onClick={() => {
                onChange(ref);
                onClose?.();
              }}
            />
          );
        })}
      </div>

      <div className="cp-sec-head" style={{ marginTop: 8 }}>
        <span>标准色盘</span>
      </div>
      <div className="cp-grid">
        {PALETTE_ROWS.flat().map((hex) => (
          <button
            key={hex}
            type="button"
            className={`cp-cell ${value?.toUpperCase() === hex ? 'active' : ''}`}
            title={`#${hex}`}
            style={{ background: `#${hex}` }}
            onClick={() => selectCustomHex(hex, true)}
          />
        ))}
      </div>

      {recent.length > 0 ? (
        <>
          <div className="cp-sec-head" style={{ marginTop: 8 }}>
            <span>最近自定义</span>
          </div>
          <div className="cp-theme-row">
            {recent.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch ${value?.toUpperCase() === hex ? 'active' : ''}`}
                title={`#${hex}`}
                style={{ background: `#${hex}` }}
                onClick={() => selectCustomHex(hex, true)}
              />
            ))}
          </div>
        </>
      ) : null}

      <div className="cp-custom-bar">
        <label className="cp-wheel-btn" title="打开系统取色盘自定义颜色">
          <span className="cp-wheel-ring">
            <span className="cp-wheel-dot" style={{ background: `#${resolved}` }} />
          </span>
          <input
            type="color"
            value={`#${isHex6(resolved) ? resolved : '111111'}`}
            onChange={(e) => selectCustomHex(e.target.value, false)}
          />
        </label>
        <div className="cp-hex-box">
          <span>#</span>
          <input
            type="text"
            maxLength={6}
            value={hexDraft}
            aria-label="HEX 颜色值"
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
              setHexDraft(v);
              if (v.length === 6) selectCustomHex(v, false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isHex6(hexDraft)) selectCustomHex(hexDraft, true);
            }}
          />
        </div>
        {hasEyeDropper ? (
          <button
            type="button"
            className="btn sm cp-eyedropper"
            disabled={picking}
            onClick={() => void handleEyeDropper()}
            title="从屏幕或画布取色"
          >
            <Icon name="pipette" size={13} />
            <span>取色</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function ColorPicker({
  value,
  deck,
  onChange,
  allowNone,
  mode = 'inline',
  onClose,
}: {
  value: string | null | undefined;
  deck: Deck;
  onChange: (v: string | null) => void;
  allowNone?: boolean;
  mode?: 'inline' | 'panel';
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const hex = value ? resolveColor(value, deck.theme) : null;
  const isCustomHex = !!value && !value.startsWith('theme:');

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const popW = 246;
    const popH = 290;
    const left = Math.max(8, Math.min(r.right - popW, window.innerWidth - popW - 8));
    const above = r.bottom + popH > window.innerHeight - 8 && r.top - popH > 8;
    const top = above ? Math.max(8, r.top - popH - 6) : Math.min(r.bottom + 6, window.innerHeight - popH - 8);
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updatePos);
    };
  }, [open, updatePos]);

  if (mode === 'panel') {
    return <PaletteBody value={value} deck={deck} onChange={onChange} allowNone={allowNone} onClose={onClose} />;
  }

  return (
    <div className="swatches">
      {THEME_KEYS.map((k) => (
        <button
          key={k}
          type="button"
          className={`swatch ${value === `theme:${k}` ? 'active' : ''}`}
          title={`主题 · ${THEME_LABEL[k]}`}
          style={{ background: `#${deck.theme.colors[k]}` }}
          onClick={() => onChange(`theme:${k}`)}
        />
      ))}
      <button
        ref={triggerRef}
        type="button"
        className={`cp-trigger ${open || isCustomHex ? 'active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="打开取色盘 / 自定义 HEX / 屏幕取色器"
      >
        <span className="cp-wheel-mini" style={hex ? { '--cp-cur': `#${hex}` } as React.CSSProperties : undefined} />
        <span>取色盘</span>
      </button>
      {allowNone ? (
        <button type="button" className={`btn sm ${value ? '' : 'primary'}`} style={{ height: 22, padding: '0 7px' }} onClick={() => onChange(null)}>
          无
        </button>
      ) : null}
      {open
        ? createPortal(
            <div ref={popRef} className="cp-popover" style={{ top: pos.top, left: pos.left }}>
              <PaletteBody value={value} deck={deck} onChange={onChange} allowNone={allowNone} onClose={() => setOpen(false)} />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
