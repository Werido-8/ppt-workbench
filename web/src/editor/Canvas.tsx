/**
 * 可交互编辑画布：选中、多选（Shift）、拖拽移动（带中线/边距吸附）、8 向缩放、旋转手柄、
 * 格式刷应用、选中悬浮快捷工具条、双击编辑文字、自定义缩放。
 * 渲染完全复用 SlideView，保证"所见即导出"。
 */
import React, { useEffect, useRef, useState } from 'react';
import type { PatchOp, SlideElement, TextElement } from '@pptw/core';
import { SLIDE_H, SLIDE_W } from '@pptw/core';
import { SlideView, textCss } from '../render/SlideView';
import { toast } from '../ui';
import { cloneElement } from './factory';
import { buildFormatBrushSet, currentSlide, useEditor } from './store';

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

export function Canvas({ onAiElement }: { onAiElement?: () => void }) {
  const { deck: realDeck, slideId, selected, proposal, zoom, formatBrush } = useEditor();
  const deck = proposal?.previewDeck ?? realDeck;
  const store = useEditor.getState;
  const [ref, size] = useSize<HTMLDivElement>();
  const [editing, setEditing] = useState<string | null>(null);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const editingRef = useRef<string | null>(null);
  editingRef.current = editing;
  const slide = deck ? currentSlide({ deck, slideId }) : null;

  // 画布鼠标滚轮上下翻页（类似 WPS / PowerPoint：缩放溢出时先滚到底/顶再翻页，带防抖避免触控板连跳）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let lastFlip = 0;
    let accum = 0;
    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    const onWheel = (e: WheelEvent) => {
      if (editingRef.current || e.ctrlKey || e.metaKey) return;
      if (Math.abs(e.deltaY) < 4 || Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.4) return;

      const canScrollDown = e.deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 3;
      const canScrollUp = e.deltaY < 0 && el.scrollTop > 3;
      if (el.scrollHeight > el.clientHeight + 4 && (canScrollDown || canScrollUp)) return;

      e.preventDefault();
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        accum = 0;
      }, 180);

      accum += e.deltaY;
      if (Math.abs(accum) < 28) return;
      const now = Date.now();
      if (now - lastFlip < 220) {
        accum = 0;
        return;
      }

      const st = useEditor.getState();
      const d = st.proposal?.previewDeck ?? st.deck;
      if (!d || d.slides.length <= 1) return;
      const curIdx = Math.max(0, d.slides.findIndex((s) => s.id === st.slideId));
      const dir = accum > 0 ? 1 : -1;
      const nextIdx = Math.max(0, Math.min(d.slides.length - 1, curIdx + dir));
      accum = 0;
      lastFlip = now;
      if (nextIdx !== curIdx) {
        st.selectSlide(d.slides[nextIdx].id);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (resetTimer) clearTimeout(resetTimer);
    };
  }, [ref]);

  if (!deck || !slide) return <div className="stage" ref={ref} />;
  const index = deck.slides.indexOf(slide);
  const fitWidth = Math.max(200, Math.min(size.w - 64, ((size.h - 48) * SLIDE_W) / SLIDE_H));
  const width = zoom === 'fit' ? fitWidth : Math.max(200, Math.round(SLIDE_W * zoom));
  const scale = width / SLIDE_W;
  const readOnly = !!proposal;
  const highlight = proposal ? new Set(proposal.touched) : undefined;

  const startDrag = (e: React.MouseEvent, el: SlideElement) => {
    if (readOnly || e.button !== 0) return;
    e.stopPropagation();

    // 格式刷模式：点击即应用样式
    if (formatBrush) {
      if (!el.locked) {
        const set = buildFormatBrushSet(el, formatBrush);
        if (set) {
          store().apply([{ op: 'update_element', slideId: slide.id, elementId: el.id, set }], '格式刷应用样式');
          toast('已应用格式刷样式');
        }
      } else {
        toast('该元素已锁定，无法应用格式刷');
      }
      store().select([el.id]);
      if (!formatBrush.locked) store().setFormatBrush(null);
      return;
    }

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

  const startRotate = (e: React.MouseEvent, el: SlideElement) => {
    e.stopPropagation();
    e.preventDefault();
    const frame = (e.currentTarget as HTMLElement).closest('.slide-frame')?.getBoundingClientRect();
    if (!frame) return;
    const cx = frame.left + (el.x + el.w / 2) * scale;
    const cy = frame.top + (el.y + el.h / 2) * scale;
    store().beginTransient();
    const move = (ev: MouseEvent) => {
      let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      deg = ((deg % 360) + 360) % 360;
      if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
      else deg = Math.round(deg);
      store().applyTransient([{ op: 'update_element', slideId: slide.id, elementId: el.id, set: { rotation: deg === 360 ? 0 : deg } }]);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      store().commitTransient('旋转元素');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const sel = slide.elements.filter((e) => selected.includes(e.id));
  const singleSel = sel.length === 1 && !editing ? sel[0] : null;
  const editEl = editing ? (slide.elements.find((e) => e.id === editing) as SlideElement | undefined) : undefined;
  const hs = 9 / scale;

  const reorderSingle = (delta: 1 | -1) => {
    if (!singleSel) return;
    const idx = slide.elements.findIndex((e) => e.id === singleSel.id);
    const to = Math.max(0, Math.min(slide.elements.length - 1, idx + delta));
    if (to !== idx) store().apply([{ op: 'reorder_element', slideId: slide.id, elementId: singleSel.id, toIndex: to }], '调整层级');
  };

  const overlay = (
    <>
      <div style={{ position: 'absolute', inset: 0 }} onMouseDown={() => !readOnly && store().select([])} />
      {slide.elements.map((el) => (
        <div
          key={`hit-${el.id}`}
          title={el.name}
          onMouseDown={(e) => startDrag(e, el)}
          onDoubleClick={() => {
            if (readOnly || formatBrush) return;
            if (el.type === 'text' || (el.type === 'shape' && el.text !== undefined && el.style)) setEditing(el.id);
          }}
          style={{
            position: 'absolute',
            left: el.x,
            top: el.h < 6 ? el.y - 6 : el.y,
            width: el.w,
            height: Math.max(el.h, 12),
            cursor: readOnly ? 'default' : formatBrush ? 'crosshair' : el.locked ? 'default' : 'move',
          }}
        />
      ))}
      {!readOnly &&
        sel.map((el) => (
          <div
            key={`sel-${el.id}`}
            className={`sel-box ${sel.length > 1 ? 'multi' : ''}`}
            style={{
              left: el.x,
              top: el.y,
              width: el.w,
              height: Math.max(el.h, 1),
              borderWidth: 1.5 / scale,
              transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
            }}
          >
            {sel.length === 1 && !el.locked ? (
              <>
                {HANDLES.filter((h) => !(el.type === 'shape' && el.shape === 'line' && h !== 'e' && h !== 'w')).map((h) => {
                  const pos: React.CSSProperties = {
                    width: hs,
                    height: hs,
                    borderWidth: 1.5 / scale,
                    left: h.includes('w') ? -hs / 2 : h.includes('e') ? el.w - hs / 2 : el.w / 2 - hs / 2,
                    top: h.includes('n') ? -hs / 2 : h.includes('s') ? el.h - hs / 2 : el.h / 2 - hs / 2,
                    cursor: `${h}-resize`,
                  };
                  return <div key={h} className="handle" style={pos} onMouseDown={(e) => startResize(e, el, h)} />;
                })}
                {/* 顶部旋转手柄 */}
                <div
                  className="rot-stem"
                  style={{ left: el.w / 2 - 0.75 / scale, top: -22 / scale, width: 1.5 / scale, height: 22 / scale }}
                />
                <div
                  className="rot-handle"
                  title="拖拽旋转（按住 Shift 以 15° 吸附）"
                  style={{
                    width: 14 / scale,
                    height: 14 / scale,
                    borderWidth: 1.5 / scale,
                    left: el.w / 2 - 7 / scale,
                    top: -29 / scale,
                  }}
                  onMouseDown={(e) => startRotate(e, el)}
                />
              </>
            ) : null}
          </div>
        ))}

      {/* WPS 风格选中元素侧边悬浮快捷操作栏 */}
      {!readOnly && singleSel ? (
        <div
          className="el-float-rail"
          style={{
            left: singleSel.x + singleSel.w + 14 / scale < SLIDE_W - 40 / scale ? singleSel.x + singleSel.w + 10 / scale : Math.max(8, singleSel.x - 38 / scale),
            top: Math.max(8, Math.min(SLIDE_H - 180 / scale, singleSel.y)),
            transform: `scale(${1 / scale})`,
            transformOrigin: 'top left',
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button type="button" title="上移一层" onClick={() => reorderSingle(1)}>↑</button>
          <button type="button" title="下移一层" onClick={() => reorderSingle(-1)}>↓</button>
          <button
            type="button"
            title="复制元素 (Ctrl+D)"
            onClick={() => {
              const c = cloneElement(singleSel);
              store().apply([{ op: 'add_element', slideId: slide.id, element: c }], '复制元素');
              store().select([c.id]);
            }}
          >
            ⧉
          </button>
          <button
            type="button"
            className={singleSel.locked ? 'on' : ''}
            title={singleSel.locked ? '解锁元素' : '锁定元素'}
            onClick={() =>
              store().apply(
                [{ op: 'update_element', slideId: slide.id, elementId: singleSel.id, set: { locked: !singleSel.locked } }],
                singleSel.locked ? '解锁元素' : '锁定元素',
              )
            }
          >
            {singleSel.locked ? '🔒' : '🔓'}
          </button>
          <button type="button" className="ai" title="AI 精改此元素" onClick={() => onAiElement?.()}>✦</button>
          <button
            type="button"
            className="danger"
            disabled={!!singleSel.locked}
            title={singleSel.locked ? '请先解锁再删除' : '删除元素 (Del)'}
            onClick={() => store().apply([{ op: 'remove_element', slideId: slide.id, elementId: singleSel.id }], '删除元素')}
          >
            ✕
          </button>
        </div>
      ) : null}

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
    <div
      className={`stage ${zoom !== 'fit' ? 'zoomed' : ''} ${formatBrush ? 'brush-mode' : ''}`}
      ref={ref}
      onMouseDown={() => store().setFocusPane('canvas')}
    >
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
  const pad = (el as TextElement).padding;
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
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
          const k = e.key.toLowerCase();
          if (k === 'b' || k === 'i' || k === 'u') {
            e.preventDefault();
            const patch: Partial<TextElement['style']> =
              k === 'b' ? { bold: !style?.bold } : k === 'i' ? { italic: !style?.italic } : { underline: !style?.underline };
            useEditor.getState().apply([{ op: 'update_element', slideId, elementId: el.id, set: { style: patch } }], '修改文字样式');
            return;
          }
        }
        if (e.key === 'Escape') onDone();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
      }}
      style={{
        left: el.x,
        top: el.y,
        width: el.w,
        height: Math.max(el.h, 40),
        padding: pad ? `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px` : undefined,
        ...textCss(style, deck.theme, el.role),
      }}
    />
  );
}
