import { useEffect, useState } from 'react';
import type { LayoutId, Slide, Template, TextElement } from '@pptw/core';
import { LAYOUT_IDS, LAYOUT_INFO } from '@pptw/core';
import { SlideView } from '../render/SlideView';
import { Icon } from '../components/Icons';
import { toast } from '../ui';
import { useEditor } from './store';
import { cloneSlide, newNativeSlide, newSlide } from './factory';

function primaryTextElements(slide: Slide): { title?: TextElement; body?: TextElement } {
  const texts = slide.elements.filter((e): e is TextElement => e.type === 'text');
  const title =
    texts.find((t) => t.role === 'title') ??
    [...texts].sort((a, b) => b.style.fontSize - a.style.fontSize || a.y - b.y)[0];
  const body =
    texts.find((t) => t.id !== title?.id && (t.role === 'body' || t.role === 'subtitle')) ??
    texts.find((t) => t.id !== title?.id);
  return { title, body };
}

interface SlideListProps {
  template: Template | null;
  issueSlides: Set<string>;
  onPresentSlide?: (index: number) => void;
  onAiSlide?: (slideId: string) => void;
}

export function SlideList({ template, issueSlides, onPresentSlide, onAiSlide }: SlideListProps) {
  const { deck: realDeck, slideId, proposal, slideClipboard } = useEditor();
  const deck = proposal?.previewDeck ?? realDeck;
  const st = useEditor.getState;
  const [viewMode, setViewMode] = useState<'slides' | 'outline'>('slides');
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [ctx, setCtx] = useState<{ slide: Slide; index: number; x: number; y: number } | null>(null);
  const hasNative = template?.kind === 'native-pptx' && !!template.nativeSlides?.length;
  const [addTab, setAddTab] = useState<'native' | 'builtin'>(hasNative ? 'native' : 'builtin');
  useEffect(() => {
    if (hasNative) setAddTab('native');
  }, [hasNative]);
  useEffect(() => {
    const active = document.querySelector('.wb-left .thumb.active');
    if (active) active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [slideId]);
  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctx]);
  if (!deck) return null;
  const readOnly = !!proposal;

  const openCtxMenu = (e: React.MouseEvent, s: Slide, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    st().selectSlide(s.id);
    st().setFocusPane('slides');
    if (readOnly) return;
    const x = Math.min(e.clientX, window.innerWidth - 224);
    const y = Math.min(e.clientY, window.innerHeight - 310);
    setCtx({ slide: s, index, x: Math.max(8, x), y: Math.max(8, y) });
  };

  const cutSlide = (s: Slide) => {
    if (readOnly) return;
    if (deck.slides.length <= 1) return toast('至少保留一页幻灯片，无法剪切最后一页');
    st().setSlideClipboard(structuredClone(s));
    st().apply([{ op: 'remove_slide', slideId: s.id }], '剪切页面');
    toast('已剪切当前页面');
    setCtx(null);
  };

  const copySlide = (s: Slide) => {
    st().setSlideClipboard(structuredClone(s));
    toast('已复制当前页面');
    setCtx(null);
  };

  const pasteSlideAfter = (afterSlideId: string) => {
    if (readOnly || !slideClipboard) return;
    const c = cloneSlide(slideClipboard);
    st().apply([{ op: 'add_slide', slide: c, afterSlideId }], '粘贴页面');
    st().selectSlide(c.id);
    toast('已粘贴页面');
    setCtx(null);
  };

  const duplicateSlide = (s: Slide) => {
    if (readOnly) return;
    const c = cloneSlide(s);
    st().apply([{ op: 'add_slide', slide: c, afterSlideId: s.id }], '复制页面');
    st().selectSlide(c.id);
    setCtx(null);
  };

  const removeSlide = (s: Slide) => {
    if (readOnly) return;
    if (deck.slides.length <= 1) return toast('至少保留一页幻灯片');
    st().apply([{ op: 'remove_slide', slideId: s.id }], '删除页面');
    setCtx(null);
  };

  const add = (layout: LayoutId, afterId?: string | null) => {
    const s = newSlide(deck, template, layout);
    st().apply([{ op: 'add_slide', slide: s, afterSlideId: afterId ?? slideId }], '新增页面');
    st().selectSlide(s.id);
    setMenu(false);
  };

  const addNative = (idx: number, afterId?: string | null) => {
    if (!template) return;
    const s = newNativeSlide(template, idx);
    st().apply([{ op: 'add_slide', slide: s, afterSlideId: afterId ?? slideId }], `新增原模板页 ${idx + 1}`);
    st().selectSlide(s.id);
    setMenu(false);
  };

  const quickInsertAfter = (afterSlideId: string) => {
    if (readOnly) return;
    if (hasNative && template?.nativeSlides?.length) {
      const contentIdx = template.nativeSlides.findIndex((ns) => ns.archetype !== 'cover' && ns.archetype !== 'closing');
      addNative(contentIdx >= 0 ? contentIdx : 0, afterSlideId);
    } else {
      add('bullets', afterSlideId);
    }
  };

  return (
    <div className="wb-left" onMouseDown={() => st().setFocusPane('slides')}>
      <div className="wb-left-head">
        <div className="seg" style={{ width: '100%' }}>
          <button type="button" className={viewMode === 'slides' ? 'on' : ''} style={{ flex: 1.25 }} onClick={() => setViewMode('slides')}>
            <Icon name="slides" size={12} />
            <span>幻灯片</span>
            <span className="seg-cnt">{deck.slides.length}</span>
          </button>
          <button type="button" className={viewMode === 'outline' ? 'on' : ''} style={{ flex: 1 }} onClick={() => setViewMode('outline')}>
            <Icon name="outline" size={12} />
            <span>大纲</span>
          </button>
        </div>
      </div>

      {viewMode === 'slides' ? (
        <div className="list" onDragOver={(e) => e.preventDefault()}>
          {deck.slides.map((s, i) => (
            <div key={s.id} className="thumb-wrap" onContextMenu={(e) => openCtxMenu(e, s, i)}>
              <div
                className={`thumb ${s.id === slideId ? 'active' : ''} ${over === i && drag ? 'drop-before' : ''}`}
                onClick={() => {
                  st().selectSlide(s.id);
                  st().setFocusPane('slides');
                }}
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
                <div className="thumb-no-col">
                  <span className="no">{i + 1}</span>
                  {s.transition && s.transition.type !== 'none' ? (
                    <span className="tr-badge" title={`切换：${s.transition.type}`}>★</span>
                  ) : null}
                </div>
                <div className="frame">
                  <SlideView deck={deck} slide={s} index={i} width={156} />
                  {issueSlides.has(s.id) ? <span className="issue-dot" title="渲染检查发现问题" /> : null}
                </div>
              </div>
              {!readOnly ? (
                <div className="thumb-hover-bar">
                  <span className="thumb-hover-line" />
                  <button
                    type="button"
                    className="thumb-qbtn play"
                    title={`从第 ${i + 1} 页开始放映`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onPresentSlide?.(i);
                    }}
                  >
                    ▶
                  </button>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="thumb-qbtn ai"
                    title="AI 优化当前页"
                    onClick={(e) => {
                      e.stopPropagation();
                      st().selectSlide(s.id);
                      onAiSlide?.(s.id);
                    }}
                  >
                    ✦
                  </button>
                  <button
                    type="button"
                    className="thumb-qbtn add"
                    title="在此处下方插入新页"
                    onClick={(e) => {
                      e.stopPropagation();
                      quickInsertAfter(s.id);
                    }}
                  >
                    +
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="list outline-list">
          {deck.slides.map((s, i) => {
            const { title, body } = primaryTextElements(s);
            return (
              <div
                key={s.id}
                className={`outline-card ${s.id === slideId ? 'active' : ''}`}
                onClick={() => {
                  st().selectSlide(s.id);
                  st().setFocusPane('slides');
                }}
                onContextMenu={(e) => openCtxMenu(e, s, i)}
              >
                <div className="outline-card-head">
                  <span className="no">{String(i + 1).padStart(2, '0')}</span>
                  {title ? (
                    <input
                      className="outline-title-input"
                      value={title.text.replace(/\n/g, ' ')}
                      disabled={readOnly || title.locked}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        st().apply([{ op: 'update_element', slideId: s.id, elementId: title.id, set: { text: e.target.value } }], '编辑大纲标题')
                      }
                      placeholder="无标题页面"
                    />
                  ) : (
                    <span className="faint small">无文本页面</span>
                  )}
                </div>
                {body ? (
                  <textarea
                    className="outline-body-input"
                    rows={2}
                    value={body.text}
                    disabled={readOnly || body.locked}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      st().apply([{ op: 'update_element', slideId: s.id, elementId: body.id, set: { text: e.target.value } }], '编辑大纲正文')
                    }
                    placeholder="正文要点…"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ padding: 10, borderTop: '1px solid var(--line)', display: 'flex', gap: 6, position: 'relative' }}>
        <button className="btn sm primary" style={{ flex: 1 }} disabled={readOnly} onClick={() => setMenu(!menu)}>
          <Icon name="plus" size={13} />
          新增页面
        </button>
        <button
          className="btn sm icon"
          title="创建当前页副本 (Ctrl+D)"
          disabled={readOnly}
          onClick={() => {
            const s = deck.slides.find((x) => x.id === slideId);
            if (s) duplicateSlide(s);
          }}
        >
          <Icon name="copy" size={13} />
        </button>
        <button
          className="btn sm icon danger"
          title="删除当前页 (Del)"
          disabled={readOnly || deck.slides.length <= 1}
          onClick={() => {
            const s = deck.slides.find((x) => x.id === slideId);
            if (s) removeSlide(s);
          }}
        >
          <Icon name="trash" size={13} />
        </button>
        {menu ? (
          <div className="card" style={{ position: 'absolute', bottom: 46, left: 10, width: hasNative ? 300 : 260, maxHeight: 420, overflowY: 'auto', zIndex: 20, padding: 8 }}>
            {hasNative ? (
              <div className="seg" style={{ width: '100%', marginBottom: 8 }}>
                <button className={addTab === 'native' ? 'on' : ''} style={{ flex: 1 }} onClick={() => setAddTab('native')}>
                  原模板页 ({template!.nativeSlides!.length})
                </button>
                <button className={addTab === 'builtin' ? 'on' : ''} style={{ flex: 1 }} onClick={() => setAddTab('builtin')}>
                  内置版式
                </button>
              </div>
            ) : null}
            {hasNative && addTab === 'native'
              ? template!.nativeSlides!.map((ns) => (
                  <button
                    key={ns.index}
                    className="btn ghost sm"
                    style={{ width: '100%', justifyContent: 'flex-start', height: 'auto', padding: '5px 6px', gap: 8, marginBottom: 4 }}
                    onClick={() => addNative(ns.index)}
                  >
                    <div style={{ border: '1px solid var(--line)', borderRadius: 3, overflow: 'hidden', flex: 'none' }}>
                      <SlideView deck={deck} slide={ns.slide} index={ns.index} width={72} />
                    </div>
                    <div style={{ textAlign: 'left', minWidth: 0, flex: 1 }}>
                      <div className="small" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{ns.name}</div>
                      <div className="faint" style={{ fontSize: 11 }}>{ns.archetype} · {ns.slots.length} 个槽位</div>
                    </div>
                  </button>
                ))
              : LAYOUT_IDS.map((l) => (
                  <button key={l} className="btn ghost sm" style={{ width: '100%', justifyContent: 'flex-start', height: 30 }} onClick={() => add(l)}>
                    <b style={{ width: 70, textAlign: 'left' }}>{LAYOUT_INFO[l].name}</b>
                    <span className="faint small">{LAYOUT_INFO[l].use}</span>
                  </button>
                ))}
          </div>
        ) : null}
      </div>
      {ctx ? (
        <div
          className="slide-ctx-menu"
          style={{ left: ctx.x, top: ctx.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="slide-ctx-head">第 {ctx.index + 1} 页操作</div>
          <button type="button" className="slide-ctx-item" disabled={deck.slides.length <= 1} onClick={() => cutSlide(ctx.slide)}>
            <Icon name="scissors" size={14} />
            <span>剪切页面</span>
            <span className="slide-ctx-kbd">Ctrl+X</span>
          </button>
          <button type="button" className="slide-ctx-item" onClick={() => copySlide(ctx.slide)}>
            <Icon name="copy" size={14} />
            <span>复制页面</span>
            <span className="slide-ctx-kbd">Ctrl+C</span>
          </button>
          <button type="button" className="slide-ctx-item" disabled={!slideClipboard} onClick={() => pasteSlideAfter(ctx.slide.id)}>
            <Icon name="clipboard" size={14} />
            <span>在下方粘贴页面</span>
            <span className="slide-ctx-kbd">Ctrl+V</span>
          </button>
          <button type="button" className="slide-ctx-item" onClick={() => duplicateSlide(ctx.slide)}>
            <Icon name="copyAll" size={14} />
            <span>创建页面副本</span>
            <span className="slide-ctx-kbd">Ctrl+D</span>
          </button>
          <div className="slide-ctx-sep" />
          <button type="button" className="slide-ctx-item" onClick={() => { quickInsertAfter(ctx.slide.id); setCtx(null); }}>
            <Icon name="plus" size={14} />
            <span>在下方插入新页</span>
          </button>
          <button type="button" className="slide-ctx-item" onClick={() => { onPresentSlide?.(ctx.index); setCtx(null); }}>
            <Icon name="play" size={14} />
            <span>从该页开始放映</span>
          </button>
          <div className="slide-ctx-sep" />
          <button type="button" className="slide-ctx-item danger" disabled={deck.slides.length <= 1} onClick={() => removeSlide(ctx.slide)}>
            <Icon name="trash" size={14} />
            <span>删除页面</span>
            <span className="slide-ctx-kbd">Del</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
