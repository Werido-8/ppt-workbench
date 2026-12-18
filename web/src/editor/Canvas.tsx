/**
 * 可交互编辑画布：选中、多选（Shift）、拖拽移动（带中线/边距吸附）、8 向缩放、双击编辑文字。
 * 画布本身只负责交互，渲染完全复用 SlideView，保证"所见即导出"。
 */
import React, { useEffect, useRef, useState } from 'react';
import type { PatchOp, SlideElement, TextElement } from '@pptw/core';
import { SLIDE_H, SLIDE_W } from '@pptw/core';
import { SlideView, textCss } from '../render/SlideView';
import { currentSlide, useEditor } from './store';

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = (typeof HANDLES)[number];
const SNAP = 6;

function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [s, setS] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setS({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, s];
}

export function Canvas() {
  const { deck: realDeck, slideId, selected, proposal } = useEditor();
  const deck = proposal?.previewDeck ?? realDeck;
  const store = useEditor.getState;
  const [ref, size] = useSize<HTMLDivElement>();
  const [editing, setEditing] = useState<string | null>(null);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const slide = deck ? currentSlide({ deck, slideId }) : null;
  if (!deck || !slide) return <div className="stage" ref={ref} />;
  const index = deck.slides.indexOf(slide);
  const width = Math.max(200, Math.min(size.w - 48, ((size.h - 48) * SLIDE_W) / SLIDE_H));
  const scale = width / SLIDE_W;
  const readOnly = !!proposal;
  const highlight = proposal ? new Set(proposal.touched) : undefined;

  const startDrag = (e: React.MouseEvent, el: SlideElement) => {
    if (readOnly || e.button !== 0) return;
    e.stopPropagation();
    let ids = selected;
    if (e.shiftKey) {
      ids = selected.includes(el.id) ? selected.filter((x) => x !== el.id) : [...selected, el.id];
      store().select(ids);
      return;
    }
    if (!selected.includes(el.id)) {
      ids = [el.id];
      store().select(ids);
    }
    if (el.locked) return;
    const starts = slide.elements.filter((x) => ids.includes(x.id) && !x.locked).map((x) => ({ id: x.id, x: x.x, y: x.y, w: x.w, h: x.h }));
    const bx = Math.min(...starts.map((s) => s.x));
    const by = Math.min(...starts.map((s) => s.y));
    const bw = Math.max(...starts.map((s) => s.x + s.w)) - bx;
    const bh = Math.max(...starts.map((s) => s.y + s.h)) - by;
    const others = slide.elements.filter((x) => !ids.includes(x.id));
    const xs = [0, 64, SLIDE_W / 2, SLIDE_W - 64, SLIDE_W, ...others.flatMap((o) => [o.x, o.x + o.w / 2, o.x + o.w])];
    const ys = [0, SLIDE_H / 2, SLIDE_H, ...others.flatMap((o) => [o.y, o.y + o.h / 2, o.y + o.h])];
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    store().beginTransient();
    const move = (ev: MouseEvent) => {
      let dx = (ev.clientX - sx) / scale;
      let dy = (ev.clientY - sy) / scale;
      if (!moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      moved = true;
      const gx: number[] = [];
      const gy: number[] = [];
      if (!ev.altKey) {
        // 吸附：选中框的左/中/右边与参考线对齐
        for (const [off, arr, g, isX] of [
          [0, xs, gx, true],
          [bw / 2, xs, gx, true],
          [bw, xs, gx, true],
          [0, ys, gy, false],
          [bh / 2, ys, gy, false],
          [bh, ys, gy, false],
        ] as [number, number[], number[], boolean][]) {
          const pos = (isX ? bx + dx : by + dy) + off;
          const hit = arr.find((v) => Math.abs(v - pos) < SNAP / scale);
          if (hit !== undefined && g.length === 0) {
            if (isX) dx += hit - pos;
            else dy += hit - pos;
            g.push(hit);
          }
        }
      }
      setGuides({ x: gx, y: gy });
      store().applyTransient(starts.map((s) => ({ op: 'update_element', slideId: slide.id, elementId: s.id, set: { x: Math.round(s.x + dx), y: Math.round(s.y + dy) } }) as PatchOp));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setGuides({ x: [], y: [] });
      if (moved) store().commitTransient('移动元素');
      else store().commitTransient('');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const startResize = (e: React.MouseEvent, el: SlideElement, h: Handle) => {
    e.stopPropagation();
    e.preventDefault();
    const s0 = { x: el.x, y: el.y, w: el.w, h: el.h };
    const ratio = s0.w / Math.max(s0.h, 1);
    const keep = el.type === 'image';
    const sx = e.clientX;
    const sy = e.clientY;
    store().beginTransient();
    const move = (ev: MouseEvent) => {
      const dx = (ev.clientX - sx) / scale;
      const dy = (ev.clientY - sy) / scale;
      let { x, y, w, h: hh } = s0;
      if (h.includes('e')) w = s0.w + dx;
      if (h.includes('s')) hh = s0.h + dy;
      if (h.includes('w')) {
        w = s0.w - dx;
        x = s0.x + dx;
      }
      if (h.includes('n')) {
        hh = s0.h - dy;
        y = s0.y + dy;
      }
      if ((keep || ev.shiftKey) && h.length === 2) {
        hh = w / ratio;
        if (h.includes('n')) y = s0.y + s0.h - hh;
      }
      const minH = el.type === 'shape' && el.shape === 'line' ? 0 : 8;
      w = Math.max(8, w);
      hh = Math.max(minH, hh);
      store().applyTransient([{ op: 'update_element', slideId: slide.id, elementId: el.id, set: { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) } }]);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      store().commitTransient('调整大小');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const sel = slide.elements.filter((e) => selected.includes(e.id));
  const editEl = editing ? (slide.elements.find((e) => e.id === editing) as SlideElement | undefined) : undefined;
  const hs = 9 / scale;

  const overlay = (
    <>
      {/* 点击空白处取消选择 */}
      <div style={{ position: 'absolute', inset: 0 }} onMouseDown={() => !readOnly && store().select([])} />
      {slide.elements.map((el) => (
        <div
          key={`hit-${el.id}`}
          title={el.name}
          onMouseDown={(e) => startDrag(e, el)}
          onDoubleClick={() => {
            if (readOnly) return;
            if (el.type === 'text' || (el.type === 'shape' && el.text !== undefined && el.style)) setEditing(el.id);
          }}
          style={{ position: 'absolute', left: el.x, top: el.h < 6 ? el.y - 6 : el.y, width: el.w, height: Math.max(el.h, 12), cursor: readOnly ? 'default' : el.locked ? 'not-allowed' : 'move' }}
        />
      ))}
      {!readOnly &&
        sel.map((el) => (
          <div key={`sel-${el.id}`} className={`sel-box ${sel.length > 1 ? 'multi' : ''}`} style={{ left: el.x, top: el.y, width: el.w, height: Math.max(el.h, 1), borderWidth: 1.5 / scale }}>
            {sel.length === 1 && !el.locked
              ? HANDLES.filter((h) => !(el.type === 'shape' && el.shape === 'line' && h !== 'e' && h !== 'w')).map((h) => {
                  const pos: React.CSSProperties = {
                    width: hs,
                    height: hs,
                    borderWidth: 1.5 / scale,
                    left: h.includes('w') ? -hs / 2 : h.includes('e') ? el.w - hs / 2 : el.w / 2 - hs / 2,
                    top: h.includes('n') ? -hs / 2 : h.includes('s') ? el.h - hs / 2 : el.h / 2 - hs / 2,
                    cursor: `${h}-resize`,
                  };
                  return <div key={h} className="handle" style={pos} onMouseDown={(e) => startResize(e, el, h)} />;
                })
              : null}
          </div>
        ))}
      {guides.x.map((x) => (
        <div key={`gx${x}`} style={{ position: 'absolute', left: x, top: 0, bottom: 0, width: 1 / scale, background: '#F04438' }} />
      ))}
      {guides.y.map((y) => (
        <div key={`gy${y}`} style={{ position: 'absolute', top: y, left: 0, right: 0, height: 1 / scale, background: '#F04438' }} />
      ))}
      {editEl ? <TextEditor el={editEl} slideId={slide.id} onDone={() => setEditing(null)} /> : null}
    </>
  );

  return (
    <div className="stage" ref={ref}>
      {proposal ? (
        <div className="preview-banner">
          <span>
            <b>AI 修改预览</b> · {proposal.summary}（高亮为改动对象）
          </span>
          <button className="btn sm primary" onClick={() => window.dispatchEvent(new CustomEvent('pptw:apply-proposal'))}>
            应用
          </button>
          <button className="btn sm" onClick={() => store().setProposal(null)}>
            放弃
          </button>
        </div>
      ) : null}
      {size.w > 0 ? <SlideView deck={deck} slide={slide} index={index} width={width} overlay={overlay} highlight={highlight} hiddenIds={editing ? new Set([editing]) : undefined} /> : null}
    </div>
  );
}

function TextEditor({ el, slideId, onDone }: { el: SlideElement; slideId: string; onDone: () => void }) {
  const deck = useEditor((s) => s.deck)!;
  const initial = (el as TextElement).text ?? '';
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const style = (el as TextElement).style;
  const commit = () => {
    if (v !== initial) useEditor.getState().apply([{ op: 'update_element', slideId, elementId: el.id, set: { text: v } }], '编辑文字');
    onDone();
  };
  return (
    <textarea
      ref={ref}
      className="edit-area"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onDone();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
      }}
      style={{ left: el.x, top: el.y, width: el.w, height: Math.max(el.h, 40), ...textCss(style, deck.theme, el.role) }}
    />
  );
}
