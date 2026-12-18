/** 属性面板：选中元素的基础属性；未选中时显示页面与整份主题属性 */
import { useRef, useState } from 'react';
import type { Deck, PatchOp, ShapeElement, SlideElement, TableElement, Template, TextElement, TextStyle } from '@pptw/core';
import { LAYOUT_INFO, resolveColor, type LayoutId } from '@pptw/core';
import { api } from '../api';
import { toastError, useAsync } from '../ui';
import { currentSlide, useEditor } from './store';

const THEME_KEYS = ['primary', 'secondary', 'accent', 'text', 'textMuted', 'surface', 'line', 'background'] as const;
const THEME_LABEL: Record<string, string> = { primary: '主色', secondary: '辅助色', accent: '强调色', text: '正文', textMuted: '次要文字', surface: '浅底色', line: '线条', background: '背景' };

function ColorPicker({ value, deck, onChange, allowNone }: { value: string | null | undefined; deck: Deck; onChange: (v: string | null) => void; allowNone?: boolean }) {
  const hex = value ? resolveColor(value, deck.theme) : null;
  return (
    <div className="swatches">
      {THEME_KEYS.map((k) => (
        <button key={k} className={`swatch ${value === `theme:${k}` ? 'active' : ''}`} title={`主题${THEME_LABEL[k]}`} style={{ background: `#${deck.theme.colors[k]}` }} onClick={() => onChange(`theme:${k}`)} />
      ))}
      <input type="color" value={`#${hex ?? 'FFFFFF'}`} onChange={(e) => onChange(e.target.value.slice(1).toUpperCase())} title="自定义颜色" style={{ width: 26, height: 24, padding: 0, border: 'none', background: 'none' }} />
      {allowNone ? (
        <button className={`btn sm ${value ? '' : 'primary'}`} onClick={() => onChange(null)}>
          无
        </button>
      ) : null}
    </div>
  );
}

function Num({ value, onChange, step = 1, min }: { value: number; onChange: (v: number) => void; step?: number; min?: number }) {
  return <input className="input" type="number" step={step} min={min} value={Math.round(value * 10) / 10} onChange={(e) => e.target.value !== '' && onChange(Number(e.target.value))} />;
}

function TextStyleEditor({ style, onChange, deck }: { style: TextStyle; onChange: (s: Partial<TextStyle>) => void; deck: Deck }) {
  return (
    <div className="prop-group">
      <h4>文字</h4>
      <div className="prop-row">
        <label>字号</label>
        <Num value={style.fontSize} min={6} onChange={(v) => onChange({ fontSize: Math.max(6, v) })} />
        <label>行距</label>
        <Num value={style.lineHeight ?? 1.2} step={0.05} min={0.8} onChange={(v) => onChange({ lineHeight: v })} />
      </div>
      <div className="prop-row">
        <label>样式</label>
        <div className="seg">
          <button className={style.bold ? 'on' : ''} onClick={() => onChange({ bold: !style.bold })} style={{ fontWeight: 700 }}>
            B
          </button>
          <button className={style.italic ? 'on' : ''} onClick={() => onChange({ italic: !style.italic })} style={{ fontStyle: 'italic' }}>
            I
          </button>
          <button className={style.underline ? 'on' : ''} onClick={() => onChange({ underline: !style.underline })} style={{ textDecoration: 'underline' }}>
            U
          </button>
        </div>
        <div className="seg">
          {(['left', 'center', 'right'] as const).map((a) => (
            <button key={a} className={(style.align ?? 'left') === a ? 'on' : ''} onClick={() => onChange({ align: a })}>
              {{ left: '左', center: '中', right: '右' }[a]}
            </button>
          ))}
        </div>
        <div className="seg">
          {(['top', 'middle', 'bottom'] as const).map((a) => (
            <button key={a} className={(style.valign ?? 'top') === a ? 'on' : ''} onClick={() => onChange({ valign: a })}>
              {{ top: '上', middle: '中', bottom: '下' }[a]}
            </button>
          ))}
        </div>
      </div>
      <div className="prop-row">
        <label>颜色</label>
        <ColorPicker value={style.color} deck={deck} onChange={(v) => v && onChange({ color: v })} />
      </div>
    </div>
  );
}

function ElementProps({ el, slideId, deck }: { el: SlideElement; slideId: string; deck: Deck }) {
  const st = useEditor.getState;
  const projectId = useEditor((s) => s.projectId);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (s: Record<string, unknown>, label = '修改属性') => st().apply([{ op: 'update_element', slideId, elementId: el.id, set: s }], label);
  const slide = deck.slides.find((s) => s.id === slideId)!;
  const reorder = (dir: 'up' | 'down' | 'top' | 'bottom') => {
    const els = [...slide.elements];
    const i = els.findIndex((e) => e.id === el.id);
    const [x] = els.splice(i, 1);
    const to = dir === 'top' ? els.length : dir === 'bottom' ? 0 : dir === 'up' ? Math.min(els.length, i + 1) : Math.max(0, i - 1);
    els.splice(to, 0, x);
    st().apply([{ op: 'replace_slide', slideId, slide: { ...slide, elements: els } }], '调整层级');
  };
  return (
    <>
      <div className="prop-group">
        <h4>
          {el.name ?? el.type} <span className="faint">· {el.id}</span>
        </h4>
        <div className="prop-row">
          <label>X</label>
          <Num value={el.x} onChange={(v) => set({ x: v })} />
          <label>Y</label>
          <Num value={el.y} onChange={(v) => set({ y: v })} />
        </div>
        <div className="prop-row">
          <label>宽</label>
          <Num value={el.w} min={4} onChange={(v) => set({ w: v })} />
          <label>高</label>
          <Num value={el.h} min={0} onChange={(v) => set({ h: v })} />
        </div>
        <div className="prop-row">
          <label>层级</label>
          <div className="seg">
            <button onClick={() => reorder('top')}>置顶</button>
            <button onClick={() => reorder('up')}>上移</button>
            <button onClick={() => reorder('down')}>下移</button>
            <button onClick={() => reorder('bottom')}>置底</button>
          </div>
        </div>
        <div className="prop-row">
          <label>锁定</label>
          <input type="checkbox" checked={!!el.locked} onChange={(e) => set({ locked: e.target.checked }, e.target.checked ? '锁定元素' : '解锁元素')} />
        </div>
      </div>
      {el.type === 'text' ? (
        <>
          <div className="prop-group">
            <h4>内容</h4>
            <textarea className="textarea" value={(el as TextElement).text} onChange={(e) => set({ text: e.target.value }, '编辑文字')} rows={4} />
            <div className="prop-row" style={{ marginTop: 8 }}>
              <label>符号</label>
              <input type="checkbox" checked={!!(el as TextElement).bullets} onChange={(e) => set({ bullets: e.target.checked })} />
              <span className="small muted">项目符号列表</span>
            </div>
            <div className="prop-row">
              <label>底色</label>
              <ColorPicker value={(el as TextElement).fill} deck={deck} allowNone onChange={(v) => set({ fill: v ?? undefined })} />
            </div>
          </div>
          <TextStyleEditor style={(el as TextElement).style} deck={deck} onChange={(s) => set({ style: s })} />
        </>
      ) : null}
      {el.type === 'shape' ? (
        <>
          <div className="prop-group">
            <h4>形状</h4>
            {(el as ShapeElement).shape !== 'line' ? (
              <div className="prop-row">
                <label>填充</label>
                <ColorPicker value={(el as ShapeElement).fill} deck={deck} allowNone onChange={(v) => set({ fill: v })} />
              </div>
            ) : null}
            <div className="prop-row">
              <label>边框</label>
              <ColorPicker value={(el as ShapeElement).stroke?.color} deck={deck} allowNone onChange={(v) => set({ stroke: v ? { color: v, width: (el as ShapeElement).stroke?.width ?? 1 } : null })} />
            </div>
            {(el as ShapeElement).stroke ? (
              <div className="prop-row">
                <label>线宽</label>
                <Num value={(el as ShapeElement).stroke!.width} step={0.5} min={0.25} onChange={(v) => set({ stroke: { ...(el as ShapeElement).stroke!, width: v } })} />
              </div>
            ) : null}
            {(el as ShapeElement).shape === 'roundRect' ? (
              <div className="prop-row">
                <label>圆角</label>
                <Num value={(el as ShapeElement).radius ?? 12} min={0} onChange={(v) => set({ radius: v })} />
              </div>
            ) : null}
            {(el as ShapeElement).shape !== 'line' ? (
              <div className="prop-row">
                <label>透明</label>
                <input type="range" min={0} max={100} value={Math.round((1 - ((el as ShapeElement).fillOpacity ?? 1)) * 100)} onChange={(e) => set({ fillOpacity: 1 - Number(e.target.value) / 100 })} />
              </div>
            ) : null}
          </div>
          {(el as ShapeElement).shape !== 'line' ? (
            <div className="prop-group">
              <h4>形状内文字</h4>
              <textarea
                className="textarea"
                rows={2}
                value={(el as ShapeElement).text ?? ''}
                placeholder="（可选）"
                onChange={(e) => set({ text: e.target.value, style: (el as ShapeElement).style ?? { fontSize: 18, color: 'FFFFFF', align: 'center', valign: 'middle' } }, '编辑文字')}
              />
            </div>
          ) : null}
          {(el as ShapeElement).text && (el as ShapeElement).style ? <TextStyleEditor style={(el as ShapeElement).style!} deck={deck} onChange={(s) => set({ style: s })} /> : null}
        </>
      ) : null}
      {el.type === 'image' ? (
        <div className="prop-group">
          <h4>图片</h4>
          <img src={el.src} alt="" style={{ width: '100%', maxHeight: 140, objectFit: 'contain', background: '#f2f4f7', borderRadius: 6 }} />
          <div className="prop-row" style={{ marginTop: 8 }}>
            <label>填充</label>
            <div className="seg">
              {(['cover', 'contain', 'stretch'] as const).map((f) => (
                <button key={f} className={(el.fit ?? 'cover') === f ? 'on' : ''} onClick={() => set({ fit: f })}>
                  {{ cover: '裁剪填满', contain: '完整显示', stretch: '拉伸' }[f]}
                </button>
              ))}
            </div>
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const [r] = await api.uploadFiles(projectId, [f]);
              if ('error' in r) throw new Error(r.error);
              set({ src: r.url, alt: f.name }, '替换图片');
            } catch (err) {
              toastError(err);
            }
            e.target.value = '';
          }} />
          <button className="btn sm" onClick={() => fileRef.current?.click()}>
            替换图片
          </button>
        </div>
      ) : null}
      {el.type === 'shape' && el.role === 'image' ? <ReplacePlaceholder el={el} slideId={slideId} /> : null}
      {el.type === 'table' ? <TableEditor el={el as TableElement} slideId={slideId} deck={deck} /> : null}
    </>
  );
}

/** 图片占位框 → 上传图片替换为真实图片元素 */
function ReplacePlaceholder({ el, slideId }: { el: SlideElement; slideId: string }) {
  const projectId = useEditor((s) => s.projectId);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="prop-group">
      <h4>图片占位</h4>
      <input ref={ref} type="file" accept="image/*" hidden onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const [r] = await api.uploadFiles(projectId, [f]);
          if ('error' in r) throw new Error(r.error);
          const img = { id: el.id + 'i', type: 'image' as const, role: 'image' as const, name: f.name, x: el.x, y: el.y, w: el.w, h: el.h, src: r.url, fit: 'cover' as const, alt: f.name };
          const slide = useEditor.getState().deck!.slides.find((s) => s.id === slideId)!;
          const idx = slide.elements.findIndex((x) => x.id === el.id);
          useEditor.getState().apply([{ op: 'remove_element', slideId, elementId: el.id }, { op: 'add_element', slideId, element: img, index: idx }], '插入图片');
        } catch (err) {
          toastError(err);
        }
      }} />
      <button className="btn sm primary" onClick={() => ref.current?.click()}>
        上传图片替换占位框
      </button>
    </div>
  );
}

function TableEditor({ el, slideId, deck }: { el: TableElement; slideId: string; deck: Deck }) {
  const set = (s: Record<string, unknown>, label = '编辑表格') => useEditor.getState().apply([{ op: 'update_element', slideId, elementId: el.id, set: s }], label);
  const rows = el.rows;
  const update = (r: number, c: number, v: string) => set({ rows: rows.map((row, ri) => (ri === r ? row.map((x, ci) => (ci === c ? v : x)) : row)) });
  const ncol = rows[0]?.length ?? 1;
  const rowH = el.h / Math.max(rows.length, 1);
  return (
    <>
      <div className="prop-group">
        <h4>表格内容</h4>
        <div style={{ overflowX: 'auto' }}>
          {rows.map((r, ri) => (
            <div key={ri} style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
              {r.map((cell, ci) => (
                <input key={ci} className="input" style={{ height: 26, minWidth: 60, fontWeight: ri === 0 ? 700 : 400 }} value={cell} onChange={(e) => update(ri, ci, e.target.value)} />
              ))}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => set({ rows: [...rows, Array(ncol).fill('')], h: el.h + rowH }, '添加行')}>+ 行</button>
          <button className="btn sm" disabled={rows.length <= 2} onClick={() => set({ rows: rows.slice(0, -1), h: el.h - rowH }, '删除行')}>- 行</button>
          <button className="btn sm" onClick={() => set({ rows: rows.map((r) => [...r, '']) }, '添加列')}>+ 列</button>
          <button className="btn sm" disabled={ncol <= 1} onClick={() => set({ rows: rows.map((r) => r.slice(0, -1)) }, '删除列')}>- 列</button>
        </div>
      </div>
      <TextStyleEditor style={el.style} deck={deck} onChange={(s) => set({ style: s }, '修改表格样式')} />
    </>
  );
}

function SlideProps({ deck, template }: { deck: Deck; template: Template | null }) {
  const state = useEditor();
  const slide = currentSlide(state)!;
  const st = useEditor.getState;
  const tpls = useAsync(() => api.templates(), []);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="prop-group">
        <h4>当前页面</h4>
        <div className="prop-row">
          <label>版式</label>
          <span className="small">{slide.layout ? LAYOUT_INFO[slide.layout as LayoutId]?.name ?? slide.layout : '自定义'}</span>
        </div>
        <div className="prop-row">
          <label>背景</label>
          <ColorPicker value={slide.background?.color} deck={deck} allowNone onChange={(v) => st().apply([{ op: 'update_slide', slideId: slide.id, set: { background: v ? { color: v } : {} } }], '修改背景')} />
        </div>
        <div className="prop-row">
          <label>母版</label>
          <input type="checkbox" checked={slide.showMaster !== false} onChange={(e) => st().apply([{ op: 'update_slide', slideId: slide.id, set: { showMaster: e.target.checked } }], '母版显示')} />
          <span className="small muted">显示页脚、页码等母版装饰</span>
        </div>
      </div>
      <div className="prop-group">
        <h4>整份主题</h4>
        {THEME_KEYS.map((k) => (
          <div className="prop-row" key={k}>
            <label style={{ width: 64 }}>{THEME_LABEL[k]}</label>
            <input
              type="color"
              value={`#${deck.theme.colors[k]}`}
              onChange={(e) => st().apply([{ op: 'update_theme', set: { colors: { [k]: e.target.value.slice(1).toUpperCase() } } }], '修改主题色')}
              style={{ width: 40, height: 24, padding: 0, border: 'none' }}
            />
            <span className="small faint">#{deck.theme.colors[k]}</span>
          </div>
        ))}
        <div className="prop-row">
          <label style={{ width: 64 }}>字体</label>
          <input className="input" value={deck.theme.fonts.body} onChange={(e) => st().apply([{ op: 'update_theme', set: { fonts: { body: e.target.value, heading: e.target.value } } }], '修改字体')} />
        </div>
      </div>
      <div className="prop-group">
        <h4>套用模板（保留内容，重新排版）</h4>
        <div className="prop-row">
          <select className="select" disabled={busy} value="" onChange={async (e) => {
            const id = e.target.value;
            if (!id) return;
            setBusy(true);
            try {
              const { ops } = await api.applyTemplate(state.projectId, id, deck);
              const { applyPatch } = await import('@pptw/core');
              const preview = applyPatch(deck, ops);
              const name = tpls.data?.find((t) => t.id === id)?.name;
              st().setProposal({ summary: `整份套用模板「${name}」`, ops, rejected: [], mode: 'offline', touched: preview.touched, instruction: `套用模板 ${name}`, scope: { type: 'deck' }, previewDeck: preview.deck });
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}>
            <option value="">当前：{template?.name ?? deck.theme.name}，选择其他模板…</option>
            {tpls.data?.filter((t) => t.id !== deck.templateId).map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
        <div className="small faint">切换后先预览，确认"应用"后生效，可撤销。</div>
      </div>
    </>
  );
}

export function Inspector({ template }: { template: Template | null }) {
  const state = useEditor();
  const deck = state.proposal?.previewDeck ?? state.deck;
  if (!deck) return null;
  if (state.proposal) return <div className="panel-body muted small">AI 修改预览中，应用或放弃后可编辑属性。</div>;
  const slide = currentSlide(state);
  const els = slide ? slide.elements.filter((e) => state.selected.includes(e.id)) : [];
  return (
    <div className="panel-body">
      {els.length === 1 && slide ? (
        <ElementProps el={els[0]} slideId={slide.id} deck={deck} />
      ) : els.length > 1 && slide ? (
        <MultiProps count={els.length} slideId={slide.id} ids={els.map((e) => e.id)} deck={deck} />
      ) : slide ? (
        <SlideProps deck={deck} template={template} />
      ) : null}
    </div>
  );
}

function MultiProps({ count, slideId, ids, deck }: { count: number; slideId: string; ids: string[]; deck: Deck }) {
  const slide = deck.slides.find((s) => s.id === slideId)!;
  const els = slide.elements.filter((e) => ids.includes(e.id));
  const align = (k: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
    const minX = Math.min(...els.map((e) => e.x));
    const maxX = Math.max(...els.map((e) => e.x + e.w));
    const minY = Math.min(...els.map((e) => e.y));
    const maxY = Math.max(...els.map((e) => e.y + e.h));
    const ops: PatchOp[] = els.map((e) => {
      const set: Record<string, number> = {};
      if (k === 'left') set.x = minX;
      if (k === 'right') set.x = maxX - e.w;
      if (k === 'hcenter') set.x = Math.round((minX + maxX) / 2 - e.w / 2);
      if (k === 'top') set.y = minY;
      if (k === 'bottom') set.y = maxY - e.h;
      if (k === 'vcenter') set.y = Math.round((minY + maxY) / 2 - e.h / 2);
      return { op: 'update_element', slideId, elementId: e.id, set };
    });
    useEditor.getState().apply(ops, '对齐');
  };
  const texts = els.filter((e) => e.type === 'text') as TextElement[];
  return (
    <>
      <div className="prop-group">
        <h4>已选中 {count} 个元素</h4>
        <div className="prop-row">
          <label>对齐</label>
          <div className="seg">
            <button onClick={() => align('left')}>左</button>
            <button onClick={() => align('hcenter')}>水平中</button>
            <button onClick={() => align('right')}>右</button>
          </div>
        </div>
        <div className="prop-row">
          <label />
          <div className="seg">
            <button onClick={() => align('top')}>上</button>
            <button onClick={() => align('vcenter')}>垂直中</button>
            <button onClick={() => align('bottom')}>下</button>
          </div>
        </div>
      </div>
      {texts.length ? (
        <TextStyleEditor
          style={texts[0].style}
          deck={deck}
          onChange={(s) => useEditor.getState().apply(texts.map((t) => ({ op: 'update_element', slideId, elementId: t.id, set: { style: s } })), '批量修改文字')}
        />
      ) : null}
    </>
  );
}
