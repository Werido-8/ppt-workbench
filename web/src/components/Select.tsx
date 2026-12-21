import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons';

export interface SelectOption {
  value: string;
  label: string;
  hint?: string;
  badge?: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  variant?: 'default' | 'ribbon';
  searchable?: boolean;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
}

export function Select({
  value,
  options,
  onChange,
  placeholder = '请选择…',
  disabled,
  size = 'md',
  variant = 'default',
  searchable,
  title,
  className = '',
  style,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(-1);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; above: boolean; maxH: number }>({
    top: 0,
    left: 0,
    width: 180,
    above: false,
    maxH: 260,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(() => options.find((o) => o.value === value), [options, value]);
  const showSearch = searchable ?? options.length >= 10;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q));
  }, [options, query]);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom - 10;
    const spaceAbove = r.top - 10;
    const above = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxH = Math.max(120, Math.min(272, (above ? spaceAbove : spaceBelow) - (showSearch ? 44 : 12)));
    const width = Math.max(r.width, variant === 'ribbon' ? 120 : r.width);
    const left = Math.min(r.left, window.innerWidth - width - 10);
    setPos({
      top: above ? r.top - 6 : r.bottom + 6,
      left: Math.max(8, left),
      width,
      above,
      maxH,
    });
  }, [showSearch, variant]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const onResize = () => updatePos();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const idx = filtered.findIndex((o) => o.value === value && !o.disabled);
    setHi(idx >= 0 ? idx : filtered.findIndex((o) => !o.disabled));
    if (showSearch) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, filtered, value, showSearch]);

  const pick = (opt: SelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    setQuery('');
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setQuery('');
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      for (let step = 1; step <= filtered.length; step++) {
        const next = (hi + step) % filtered.length;
        if (!filtered[next]?.disabled) {
          setHi(next);
          break;
        }
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      for (let step = 1; step <= filtered.length; step++) {
        const next = (hi - step + filtered.length) % filtered.length;
        if (!filtered[next]?.disabled) {
          setHi(next);
          break;
        }
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (hi >= 0 && filtered[hi] && !filtered[hi].disabled) pick(filtered[hi]);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const cls = [
    'c-sel-trigger',
    variant === 'ribbon' ? 'ribbon' : '',
    size === 'sm' ? 'sm' : '',
    open ? 'open' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={cls}
        style={style}
        disabled={disabled}
        title={title ?? selected?.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setQuery('');
          setOpen((v) => !v);
        }}
        onKeyDown={handleKeyDown}
      >
        <span className={`c-sel-val ${!selected ? 'placeholder' : ''}`}>
          {selected ? selected.label : placeholder}
        </span>
        <svg className="c-sel-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open
        ? createPortal(
            <div
              ref={menuRef}
              className={`c-sel-menu ${pos.above ? 'above' : 'below'}`}
              role="listbox"
              style={{
                left: pos.left,
                top: pos.top,
                minWidth: pos.width,
                maxWidth: Math.max(pos.width, 340),
              }}
              onKeyDown={handleKeyDown}
            >
              {showSearch ? (
                <div className="c-sel-search">
                  <Icon name="search" size={12} className="c-sel-search-ico" />
                  <input
                    ref={searchRef}
                    className="c-sel-search-inp"
                    value={query}
                    placeholder="筛选选项…"
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setHi(0);
                    }}
                  />
                </div>
              ) : null}
              <div className="c-sel-list" style={{ maxHeight: pos.maxH }}>
                {filtered.length === 0 ? (
                  <div className="c-sel-empty">无匹配项</div>
                ) : (
                  filtered.map((opt, i) => {
                    const isActive = opt.value === value;
                    const isHi = i === hi;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        disabled={opt.disabled}
                        className={`c-sel-opt ${isActive ? 'active' : ''} ${isHi ? 'hi' : ''}`}
                        onMouseEnter={() => !opt.disabled && setHi(i)}
                        onClick={() => pick(opt)}
                      >
                        <div className="c-sel-opt-main">
                          <span className="c-sel-opt-label">{opt.label}</span>
                          {opt.hint ? <span className="c-sel-opt-hint">{opt.hint}</span> : null}
                        </div>
                        {opt.badge ? <span className="c-sel-opt-badge">{opt.badge}</span> : null}
                        {isActive ? <Icon name="check" size={13} className="c-sel-opt-chk" /> : null}
                      </button>
                    );
                  })
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
