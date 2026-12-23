/** 项目卡片的快捷操作：悬浮时封面底部柔和化开的磨砂与一排操作，以及右键菜单 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../components/Icons';
import { sampleCoverTint, type CoverTint } from './coverTint';

export interface DeckAction {
  key: string;
  label: string;
  icon: IconName;
  run: () => void;
  danger?: boolean;
  busy?: boolean;
  /** 只出现在右键菜单里 */
  menuOnly?: boolean;
}

export function DeckActionTray({ actions }: { actions: DeckAction[] }) {
  const items = actions.filter((a) => !a.menuOnly);
  // 高亮圆点停在最近指向的按钮上，在按钮之间滑动
  const [at, setAt] = useState(0);
  const [on, setOn] = useState(false);
  const point = (i: number) => {
    setAt(i);
    setOn(true);
  };

  // 磨砂底色取自封面；每次移入时重新取，封面更新后颜色也跟着变
  const ref = useRef<HTMLDivElement>(null);
  const [tint, setTint] = useState<CoverTint | null>(null);
  useEffect(() => {
    const card = ref.current?.closest<HTMLElement>('.deck-card');
    const wrap = ref.current?.parentElement;
    if (!card || !wrap) return;
    let retry: number | undefined;
    let alive = true;
    const sample = async (again: boolean) => {
      const cover = wrap.firstElementChild as HTMLElement | null;
      const next = cover && (await sampleCoverTint(cover).catch(() => null));
      if (!alive) return;
      if (next) setTint((cur) => (cur?.frost === next.frost ? cur : next));
      else if (again) retry = window.setTimeout(() => void sample(false), 900); // 封面还在加载
    };
    const onEnter = () => void sample(true);
    card.addEventListener('mouseenter', onEnter);
    return () => {
      alive = false;
      window.clearTimeout(retry);
      card.removeEventListener('mouseenter', onEnter);
    };
  }, []);

  return (
    <div ref={ref} className={`deck-tray ${tint?.dark ? 'on-dark' : ''}`} style={tint ? ({ '--frost': tint.frost } as React.CSSProperties) : undefined}>
      <div className="deck-tray-frost" />
      <div className="deck-tray-row" onClick={(e) => e.stopPropagation()} onMouseLeave={() => setOn(false)}>
        <i className={`deck-tray-dot ${on ? 'on' : ''} ${items[at]?.danger ? 'danger' : ''}`} style={{ '--at': at } as React.CSSProperties} />
        {items.map((a, i) => (
          <button
            key={a.key}
            type="button"
            className={`deck-tray-btn ${on && at === i ? 'on' : ''} ${a.busy ? 'busy' : ''}`}
            style={{ '--i': i } as React.CSSProperties}
            aria-label={a.label}
            aria-disabled={a.busy}
            onMouseEnter={() => point(i)}
            onFocus={() => point(i)}
            onBlur={() => setOn(false)}
            onClick={() => !a.busy && a.run()}
          >
            <Icon name={a.busy ? 'loader' : a.icon} size={16} />
            <span aria-hidden="true">{a.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function DeckContextMenu({ x, y, title, actions, onClose }: { x: number; y: number; title: string; actions: DeckAction[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)),
    });
    el.focus({ preventScroll: true });
  }, [x, y]);

  useEffect(() => {
    window.addEventListener('resize', onClose);
    window.addEventListener('hashchange', onClose);
    return () => {
      window.removeEventListener('resize', onClose);
      window.removeEventListener('hashchange', onClose);
    };
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const cur = all.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? cur + 1 : cur < 0 ? all.length - 1 : cur - 1;
      all[(next + all.length) % all.length]?.focus();
    }
  };

  return createPortal(
    <div
      className="deck-menu-mask"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onWheel={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="deck-menu" role="menu" aria-label={`「${title}」的操作`} tabIndex={-1} style={pos} onKeyDown={onKeyDown}>
        <div className="deck-menu-title">{title}</div>
        {actions.map((a) => (
          <button
            key={a.key}
            type="button"
            role="menuitem"
            className={a.danger ? 'danger' : ''}
            disabled={a.busy}
            onClick={() => {
              onClose();
              a.run();
            }}
          >
            <Icon name={a.busy ? 'loader' : a.icon} size={14} />
            {a.label}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
