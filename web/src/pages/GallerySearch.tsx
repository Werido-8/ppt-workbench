/** 画廊搜索：平时只是一个图标，鼠标悬浮、点击或按 Ctrl+F 后展开输入框并聚焦（只在首页挂载，因此快捷键只在首页生效） */
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icons';

export function GallerySearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const expanded = open || !!value;

  const reveal = () => {
    setOpen(true);
    wrapRef.current?.scrollIntoView({ block: 'nearest' });
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  };
  const collapse = () => {
    onChange('');
    setOpen(false);
    inputRef.current?.blur();
  };

  // 悬浮稍停才展开，避免鼠标路过误触；移开后没输入内容就收起
  const onEnter = () => {
    window.clearTimeout(hoverTimer.current);
    if (expanded) return;
    hoverTimer.current = window.setTimeout(() => {
      // 正在别处打字时只展开，不抢焦点
      if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) setOpen(true);
      else reveal();
    }, 120);
  };
  const onLeave = () => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => !inputRef.current?.value.trim() && collapse(), 450);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
      // 弹窗打开时，以及已在搜索框内再按一次时，交还给浏览器自带的查找
      if (document.querySelector('.modal-mask') || document.activeElement === inputRef.current) return;
      e.preventDefault();
      reveal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div ref={wrapRef} className={`gsearch ${expanded ? 'open' : ''}`} role="search" onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <button
        type="button"
        className="gsearch-btn"
        aria-label="搜索项目"
        aria-expanded={expanded}
        title="搜索项目（Ctrl+F）"
        onMouseDown={(e) => e.preventDefault()}
        onClick={reveal}
      >
        <Icon name="search" size={15} />
      </button>
      <input
        ref={inputRef}
        className="gsearch-input"
        value={value}
        tabIndex={expanded ? 0 : -1}
        aria-label="搜索项目标题"
        placeholder="搜索项目标题"
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => !value.trim() && collapse()}
        onKeyDown={(e) => e.key === 'Escape' && collapse()}
      />
      <button type="button" className="gsearch-x" tabIndex={expanded ? 0 : -1} aria-label="关闭搜索" title="关闭搜索（Esc）" onMouseDown={(e) => e.preventDefault()} onClick={collapse}>
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
