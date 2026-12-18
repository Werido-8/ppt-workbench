import { useState } from 'react';
import type { LayoutId, Template } from '@pptw/core';
import { LAYOUT_IDS, LAYOUT_INFO } from '@pptw/core';
import { SlideView } from '../render/SlideView';
import { useEditor } from './store';
import { cloneSlide, newSlide } from './factory';

export function SlideList({ template, issueSlides }: { template: Template | null; issueSlides: Set<string> }) {
  const { deck: realDeck, slideId, proposal } = useEditor();
  const deck = proposal?.previewDeck ?? realDeck;
  const st = useEditor.getState;
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  if (!deck) return null;
  const readOnly = !!proposal;

  const add = (layout: LayoutId) => {
    const s = newSlide(deck, template, layout);
    st().apply([{ op: 'add_slide', slide: s, afterSlideId: slideId }], '新增页面');
    st().selectSlide(s.id);
    setMenu(false);
  };

  return (
    <div className="wb-left">
      <div className="list" onDragOver={(e) => e.preventDefault()}>
        {deck.slides.map((s, i) => (
          <div
            key={s.id}
            className={`thumb ${s.id === slideId ? 'active' : ''} ${over === i && drag ? 'drop-before' : ''}`}
            onClick={() => st().selectSlide(s.id)}
            draggable={!readOnly}
            onDragStart={() => setDrag(s.id)}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(i);
            }}
            onDragEnd={() => {
              setDrag(null);
              setOver(null);
            }}
            onDrop={() => {
              if (drag && drag !== s.id) {
                const from = deck.slides.findIndex((x) => x.id === drag);
                st().apply([{ op: 'move_slide', slideId: drag, toIndex: from < i ? i - 1 : i }], '调整页面顺序');
              }
              setDrag(null);
              setOver(null);
            }}
          >
            <span className="no">{i + 1}</span>
            <div className="frame">
              <SlideView deck={deck} slide={s} index={i} width={160} />
              {issueSlides.has(s.id) ? <span className="issue-dot" title="渲染检查发现问题" /> : null}
            </div>
          </div>
        ))}
      </div>
      <div style={{ padding: 10, borderTop: '1px solid var(--line)', display: 'flex', gap: 6, position: 'relative' }}>
        <button className="btn sm primary" style={{ flex: 1 }} disabled={readOnly} onClick={() => setMenu(!menu)}>
          + 新增页面
        </button>
        <button
          className="btn sm"
          title="复制当前页"
          disabled={readOnly}
          onClick={() => {
            const s = deck.slides.find((x) => x.id === slideId);
            if (!s) return;
            const c = cloneSlide(s);
            st().apply([{ op: 'add_slide', slide: c, afterSlideId: s.id }], '复制页面');
            st().selectSlide(c.id);
          }}
        >
          复制
        </button>
        <button
          className="btn sm danger"
          title="删除当前页"
          disabled={readOnly || deck.slides.length <= 1}
          onClick={() => slideId && st().apply([{ op: 'remove_slide', slideId }], '删除页面')}
        >
          删除
        </button>
        {menu ? (
          <div className="card" style={{ position: 'absolute', bottom: 46, left: 10, width: 260, zIndex: 20, padding: 6 }}>
            {LAYOUT_IDS.map((l) => (
              <button key={l} className="btn ghost sm" style={{ width: '100%', justifyContent: 'flex-start', height: 30 }} onClick={() => add(l)}>
                <b style={{ width: 70, textAlign: 'left' }}>{LAYOUT_INFO[l].name}</b>
                <span className="faint small">{LAYOUT_INFO[l].use}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
