/**
 * 密码输入框：每输入一位就立起一根方柱，和右侧的幻灯片是同一种东西。
 * 底下仍是真实的密码框（文字透明），所以浏览器记住密码、粘贴、全选、读屏都照常可用。
 * 传入 target 时逐位核对：对的变绿，错的变红并翘起，还没填的留着空位。
 */
import React, { useRef, useState } from 'react';

const chars = (s: string) => s.split('');

export function PinField({
  id,
  value,
  onChange,
  target,
  echo = -1,
  show,
  onToggleShow,
  onCaret,
  bad,
  autoComplete,
  describedBy,
  onFocus,
  onBlur,
  onKey,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  target?: string;
  /** 正在核对第几位，原密码上对应的方柱跟着点一下头 */
  echo?: number;
  show: boolean;
  onToggleShow?: () => void;
  onCaret?: (i: number) => void;
  bad?: boolean;
  autoComplete: string;
  describedBy: string;
  onFocus?: () => void;
  onBlur?: () => void;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<[number, number]>([0, 0]);
  const [focused, setFocused] = useState(false);

  const sync = () => {
    const el = input.current;
    if (!el) return;
    const next: [number, number] = [el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length];
    setSel((cur) => (cur[0] === next[0] && cur[1] === next[1] ? cur : next));
    onCaret?.(next[1]);
  };

  // 点哪根方柱，光标就落在哪里；点中核对出错的那位会选中它，直接输入就能改正
  const onClick = (e: React.MouseEvent) => {
    const el = input.current;
    if (!el || !row.current || el.selectionStart !== el.selectionEnd || !value) return;
    const pins = [...row.current.querySelectorAll<HTMLElement>('.pin:not(.want)')];
    let i = pins.length;
    for (let k = 0; k < pins.length; k++) {
      const r = pins[k].getBoundingClientRect();
      if (e.clientX < r.right) {
        i = e.clientX > r.left + r.width / 2 ? k + 1 : k;
        if (pins[k].classList.contains('no') && e.clientX >= r.left) {
          el.setSelectionRange(k, k + 1);
          sync();
          return;
        }
        break;
      }
    }
    el.setSelectionRange(i, i);
    sync();
  };

  const typed = chars(value);
  const goal = target === undefined ? null : chars(target);
  const total = Math.max(typed.length, goal?.length ?? 0);
  const caretAt = focused && sel[0] === sel[1] ? Math.min(sel[1], typed.length) : -1;
  const cells: React.ReactNode[] = [];
  for (let i = 0; i <= total; i++) {
    if (i === caretAt) cells.push(<i key="caret" className="pin-caret" />);
    if (i === total) break;
    const has = i < typed.length;
    const state = !has ? 'want' : !goal ? '' : typed[i] === goal[i] ? 'ok' : 'no';
    const picked = focused && has && i >= sel[0] && i < sel[1];
    cells.push(
      <span key={i} className={`pin ${state} ${picked ? 'sel' : ''} ${echo === i ? 'echo' : ''}`}>
        <b>{has ? (show ? typed[i] : state === 'no' ? '×' : '') : ''}</b>
      </span>,
    );
  }

  return (
    <div className={`box pins ${bad ? 'bad' : ''} ${total > 16 ? 'many' : ''}`}>
      <div className="pin-row" ref={row} aria-hidden="true">{cells}</div>
      <input
        ref={input}
        id={id}
        name={id}
        className="pin-input"
        type={show ? 'text' : 'password'}
        value={value}
        maxLength={64}
        autoComplete={autoComplete}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby={describedBy}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          onChange(e.target.value);
          sync();
        }}
        onSelect={sync}
        onKeyUp={sync}
        onClick={onClick}
        onKeyDown={onKey}
        onFocus={() => {
          setFocused(true);
          sync();
          onFocus?.();
        }}
        onBlur={() => {
          setFocused(false);
          onBlur?.();
        }}
      />
      {onToggleShow ? (
        <button
          type="button"
          className="eye"
          aria-label={show ? '隐藏密码' : '显示密码'}
          aria-pressed={show}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleShow}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
            <circle cx="12" cy="12" r="3" />
            {show ? null : <path d="M4 4l16 16" />}
          </svg>
        </button>
      ) : null}
    </div>
  );
}
