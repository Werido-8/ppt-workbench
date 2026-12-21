/** WPS / Office 风格对象格式属性面板（形状选项 | 文本选项 × 填充与线条 / 效果 / 大小与属性 / 文本框），100% 映射 1:1 PPTX 导出 */
import React, { useRef, useState } from 'react';
import type {
  ChartElement,
  Deck,
  GradientFill,
  PatchOp,
  ShadowSpec,
  ShapeElement,
  SlideElement,
  TableElement,
  Template,
  TextElement,
  TextPadding,
  TextStyle,
} from '@pptw/core';
import { LAYOUT_INFO, resolveColor, type LayoutId } from '@pptw/core';
import { api } from '../api';
import { toastError, useAsync } from '../ui';
import { Select } from '../components/Select';
import { currentSlide, useEditor } from './store';

const PX_PER_CM = 96 / 2.54; // 37.7952756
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

const FONTS = ['Microsoft YaHei', 'PingFang SC', 'SimHei', 'SimSun', 'KaiTi', 'Source Han Sans SC', 'Arial', 'Helvetica', 'Georgia'];

const SHADOW_PRESETS: { id: string; label: string; spec: ShadowSpec | null }[] = [
  { id: 'none', label: '无阴影', spec: null },
  { id: 'soft', label: '柔和卡片', spec: { color: '000000', opacity: 0.14, blur: 12, offsetX: 0, offsetY: 4 } },
  { id: 'offset', label: '右下偏移', spec: { color: '000000', opacity: 0.22, blur: 8, offsetX: 4, offsetY: 6 } },
  { id: 'float', label: '悬浮深影', spec: { color: '000000', opacity: 0.28, blur: 20, offsetX: 0, offsetY: 10 } },
];

function Accordion({ title, defaultOpen = true, children }: { title: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`acc ${open ? 'open' : ''}`}>
      <button type="button" className="acc-head" onClick={() => setOpen((o) => !o)}>
        <span className="acc-chev">{open ? '▾' : '▸'}</span>
        <span>{title}</span>
      </button>
      {open ? <div className="acc-body">{children}</div> : null}
    </div>
  );
}

function ColorPicker({ value, deck, onChange, allowNone }: { value: string | null | undefined; deck: Deck; onChange: (v: string | null) => void; allowNone?: boolean }) {
  const hex = value ? resolveColor(value, deck.theme) : null;
  return (
    <div className="swatches">
      {THEME_KEYS.map((k) => (
        <button
          key={k}
          type="button"
          className={`swatch ${value === `theme:${k}` ? 'active' : ''}`}
          title={`主题${THEME_LABEL[k]}`}
          style={{ background: `#${deck.theme.colors[k]}` }}
          onClick={() => onChange(`theme:${k}`)}
        />
      ))}
      <input
        type="color"
        value={`#${hex ?? 'FFFFFF'}`}
        onChange={(e) => onChange(e.target.value.slice(1).toUpperCase())}
        title="自定义颜色"
        style={{ width: 24, height: 22, padding: 0, border: 'none', background: 'none' }}
      />
      {allowNone ? (
        <button type="button" className={`btn sm ${value ? '' : 'primary'}`} style={{ height: 22, padding: '0 7px' }} onClick={() => onChange(null)}>
          无
        </button>
      ) : null}
    </div>
  );
}

function Num({ value, onChange, step = 1, min, max }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return (
    <input
      className="input"
      type="number"
      step={step}
      min={min}
      max={max}
      value={Math.round(value * 100) / 100}
      onChange={(e) => e.target.value !== '' && onChange(Number(e.target.value))}
    />
  );
}

function TextStyleEditor({
  style,
  onChange,
  deck,
  padding,
  onPaddingChange,
  bullets,
  onBulletsChange,
}: {
  style: TextStyle;
  onChange: (s: Partial<TextStyle>) => void;
  deck: Deck;
  padding?: TextPadding;
  onPaddingChange?: (p: TextPadding) => void;
  bullets?: boolean;
  onBulletsChange?: (b: boolean) => void;
}) {
  const pad: TextPadding = padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const setPad = (k: keyof TextPadding, v: number) => onPaddingChange?.({ ...pad, [k]: Math.max(0, Math.min(200, v)) });

  return (
    <>
      <Accordion title="字体与段落" defaultOpen>
        <div className="prop-row">
          <label>字体</label>
          <Select
            size="sm"
            style={{ flex: 1 }}
            value={style.fontFamily ?? deck.theme.fonts.body}
            onChange={(v) => onChange({ fontFamily: v })}
            options={[
              ...FONTS.map((f) => ({ value: f, label: f })),
              ...(style.fontFamily && !FONTS.includes(style.fontFamily) ? [{ value: style.fontFamily, label: style.fontFamily }] : []),
            ]}
          />
        </div>
        <div className="prop-row">
          <label>字号</label>
          <Num value={style.fontSize} min={6} max={200} onChange={(v) => onChange({ fontSize: Math.max(6, v) })} />
          <label>行距</label>
          <Num value={style.lineHeight ?? 1.2} step={0.05} min={0.8} max={3.5} onChange={(v) => onChange({ lineHeight: v })} />
        </div>
        <div className="prop-row">
          <label>段距</label>
          <Num value={style.paraSpace ?? 0} step={1} min={0} max={80} onChange={(v) => onChange({ paraSpace: Math.max(0, v) })} />
          <span className="small faint">pt</span>
        </div>
        <div className="prop-row">
          <label>样式</label>
          <div className="seg">
            <button type="button" className={style.bold ? 'on' : ''} onClick={() => onChange({ bold: !style.bold })} style={{ fontWeight: 700 }}>B</button>
            <button type="button" className={style.italic ? 'on' : ''} onClick={() => onChange({ italic: !style.italic })} style={{ fontStyle: 'italic' }}>I</button>
            <button type="button" className={style.underline ? 'on' : ''} onClick={() => onChange({ underline: !style.underline })} style={{ textDecoration: 'underline' }}>U</button>
          </div>
          <div className="seg">
            {(['left', 'center', 'right'] as const).map((a) => (
              <button type="button" key={a} className={(style.align ?? 'left') === a ? 'on' : ''} onClick={() => onChange({ align: a })}>
                {{ left: '左', center: '中', right: '右' }[a]}
              </button>
            ))}
          </div>
        </div>
        <div className="prop-row">
          <label>垂直</label>
          <div className="seg">
            {(['top', 'middle', 'bottom'] as const).map((a) => (
              <button type="button" key={a} className={(style.valign ?? 'top') === a ? 'on' : ''} onClick={() => onChange({ valign: a })}>
                {{ top: '顶端', middle: '居中', bottom: '底端' }[a]}
              </button>
            ))}
          </div>
          {onBulletsChange ? (
            <label style={{ width: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input type="checkbox" checked={!!bullets} onChange={(e) => onBulletsChange(e.target.checked)} />
              <span>符号</span>
            </label>
          ) : null}
        </div>
        <div className="prop-row">
          <label>颜色</label>
          <ColorPicker value={style.color} deck={deck} onChange={(v) => v && onChange({ color: v })} />
        </div>
      </Accordion>

      {onPaddingChange ? (
        <Accordion title="文本框内边距（1:1 导出）" defaultOpen={false}>
          <div className="prop-row">
            <label>左</label>
            <Num value={pad.left} min={0} max={200} onChange={(v) => setPad('left', v)} />
            <label>右</label>
            <Num value={pad.right} min={0} max={200} onChange={(v) => setPad('right', v)} />
          </div>
          <div className="prop-row">
            <label>上</label>
            <Num value={pad.top} min={0} max={200} onChange={(v) => setPad('top', v)} />
            <label>下</label>
            <Num value={pad.bottom} min={0} max={200} onChange={(v) => setPad('bottom', v)} />
          </div>
          <div className="small faint">
            单位 px（≈ {(pad.left / PX_PER_CM).toFixed(2)} / {(pad.top / PX_PER_CM).toFixed(2)} cm），导出同步写入 OOXML bodyPr。
          </div>
        </Accordion>
      ) : null}
    </>
  );
}

function ShadowEditor({ shadow, deck, onChange }: { shadow: ShadowSpec | null | undefined; deck: Deck; onChange: (s: ShadowSpec | null) => void }) {
  return (
    <Accordion title="效果 · 外部阴影（1:1 导出）" defaultOpen={!!shadow}>
      <div className="chips" style={{ marginBottom: 10 }}>
        {SHADOW_PRESETS.map((p) => {
          const active = (!shadow && !p.spec) || (shadow && p.spec && shadow.blur === p.spec.blur && shadow.offsetY === p.spec.offsetY);
          return (
            <button key={p.id} type="button" className={`chip ${active ? 'active' : ''}`} style={{ padding: '3px 9px' }} onClick={() => onChange(p.spec ? { ...p.spec } : null)}>
              {p.label}
            </button>
          );
        })}
      </div>
      {shadow ? (
        <>
          <div className="prop-row">
            <label>颜色</label>
            <ColorPicker value={shadow.color} deck={deck} onChange={(v) => v && onChange({ ...shadow, color: v })} />
          </div>
          <div className="prop-row">
            <label>透明</label>
            <input
              type="range"
              min={5}
              max={95}
              value={Math.round(shadow.opacity * 100)}
              onChange={(e) => onChange({ ...shadow, opacity: Number(e.target.value) / 100 })}
              style={{ flex: 1 }}
            />
            <span className="small faint" style={{ width: 34, textAlign: 'right' }}>{Math.round(shadow.opacity * 100)}%</span>
          </div>
          <div className="prop-row">
            <label>模糊</label>
            <Num value={shadow.blur} min={0} max={60} onChange={(v) => onChange({ ...shadow, blur: Math.max(0, v) })} />
            <label>X 偏</label>
            <Num value={shadow.offsetX} min={-50} max={50} onChange={(v) => onChange({ ...shadow, offsetX: v })} />
          </div>
          <div className="prop-row">
            <label>Y 偏</label>
            <Num value={shadow.offsetY} min={-50} max={50} onChange={(v) => onChange({ ...shadow, offsetY: v })} />
          </div>
        </>
      ) : null}
    </Accordion>
  );
}

function SizeAndPropsAccordion({
  el,
  slideId,
  deck,
  onSet,
}: {
  el: SlideElement;
  slideId: string;
  deck: Deck;
  onSet: (s: Record<string, unknown>, label?: string) => void;
}) {
  const [unit, setUnit] = useState<'cm' | 'px'>('cm');
  const [lockRatio, setLockRatio] = useState(el.type === 'image');
  const slide = deck.slides.find((s) => s.id === slideId)!;
  const st = useEditor.getState;

  const toDisp = (px: number) => (unit === 'cm' ? Math.round((px / PX_PER_CM) * 100) / 100 : Math.round(px * 10) / 10);
  const fromDisp = (v: number) => (unit === 'cm' ? Math.round(v * PX_PER_CM * 10) / 10 : v);
  const step = unit === 'cm' ? 0.1 : 1;

  const updateW = (dispVal: number) => {
    const w = Math.max(4, fromDisp(dispVal));
    if (lockRatio && el.w > 0 && el.h > 0) {
      const h = Math.max(2, Math.round((w * el.h) / el.w));
      onSet({ w, h }, '等比调整大小');
    } else {
      onSet({ w }, '调整宽度');
    }
  };

  const updateH = (dispVal: number) => {
    const h = Math.max(0, fromDisp(dispVal));
    if (lockRatio && el.w > 0 && el.h > 0) {
      const w = Math.max(4, Math.round((h * el.w) / el.h));
      onSet({ w, h }, '等比调整大小');
    } else {
      onSet({ h }, '调整高度');
    }
  };

  const reorder = (dir: 'up' | 'down' | 'top' | 'bottom') => {
    const idx = slide.elements.findIndex((e) => e.id === el.id);
    if (idx < 0) return;
    const to =
      dir === 'top'
        ? slide.elements.length - 1
        : dir === 'bottom'
          ? 0
          : dir === 'up'
            ? Math.min(slide.elements.length - 1, idx + 1)
            : Math.max(0, idx - 1);
    if (to !== idx) st().apply([{ op: 'reorder_element', slideId, elementId: el.id, toIndex: to }], '调整层级');
  };

  return (
    <Accordion title="大小与属性" defaultOpen>
      <div className="prop-row">
        <label>单位</label>
        <div className="seg">
          <button type="button" className={unit === 'cm' ? 'on' : ''} onClick={() => setUnit('cm')}>厘米 (cm)</button>
          <button type="button" className={unit === 'px' ? 'on' : ''} onClick={() => setUnit('px')}>像素 (px)</button>
        </div>
      </div>
      <div className="prop-row">
        <label>宽</label>
        <Num value={toDisp(el.w)} step={step} min={0.1} onChange={updateW} />
        <label>高</label>
        <Num value={toDisp(el.h)} step={step} min={0} onChange={updateH} />
      </div>
      <div className="prop-row">
        <label>X</label>
        <Num value={toDisp(el.x)} step={step} onChange={(v) => onSet({ x: fromDisp(v) }, '调整位置')} />
        <label>Y</label>
        <Num value={toDisp(el.y)} step={step} onChange={(v) => onSet({ y: fromDisp(v) }, '调整位置')} />
      </div>
      <div className="prop-row">
        <label>旋转</label>
        <Num value={el.rotation ?? 0} step={1} min={0} max={360} onChange={(v) => onSet({ rotation: ((v % 360) + 360) % 360 }, '旋转元素')} />
        <span className="small faint">°</span>
        <label style={{ width: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', marginLeft: 'auto' }}>
          <input type="checkbox" checked={lockRatio} onChange={(e) => setLockRatio(e.target.checked)} />
          <span>锁定纵横比</span>
        </label>
      </div>
      <div className="prop-row">
        <label>层级</label>
        <div className="seg">
          <button type="button" onClick={() => reorder('top')}>置顶</button>
          <button type="button" onClick={() => reorder('up')}>上移</button>
          <button type="button" onClick={() => reorder('down')}>下移</button>
          <button type="button" onClick={() => reorder('bottom')}>置底</button>
        </div>
      </div>
      <div className="prop-row" style={{ marginBottom: 0 }}>
        <label>保护</label>
        <label style={{ width: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
          <input type="checkbox" checked={!!el.locked} onChange={(e) => onSet({ locked: e.target.checked }, e.target.checked ? '锁定元素' : '解锁元素')} />
          <span className="small">锁定元素（防止误拖或被 AI 改动）</span>
        </label>
      </div>
    </Accordion>
  );
}

function ElementProps({ el, slideId, deck, template }: { el: SlideElement; slideId: string; deck: Deck; template: Template | null }) {
  const st = useEditor.getState;
  const projectId = useEditor((s) => s.projectId);
  const fileRef = useRef<HTMLInputElement>(null);
  const [objTab, setObjTab] = useState<'shape' | 'text'>(el.type === 'text' ? 'text' : 'shape');
  const set = (s: Record<string, unknown>, label = '修改属性') => st().apply([{ op: 'update_element', slideId, elementId: el.id, set: s }], label);

  const supportsDualTab = el.type === 'text' || el.type === 'shape';

  const renderShapeFillAndLine = (sh: ShapeElement) => {
    const fillMode: 'none' | 'solid' | 'gradient' = sh.gradient ? 'gradient' : sh.fill ? 'solid' : 'none';
    const setFillMode = (m: 'none' | 'solid' | 'gradient') => {
      if (m === 'none') set({ fill: null, gradient: null }, '无填充');
      else if (m === 'solid') set({ fill: sh.fill ?? 'theme:primary', gradient: null }, '纯色填充');
      else {
        const g: GradientFill = sh.gradient ?? {
          type: 'linear',
          angle: 135,
          stops: [
            { pos: 0, color: sh.fill ?? 'theme:primary' },
            { pos: 1, color: 'theme:accent' },
          ],
        };
        set({ gradient: g, fill: sh.fill ?? 'theme:primary' }, '渐变填充');
      }
    };

    const g0 = sh.gradient?.stops[0]?.color ?? 'theme:primary';
    const g1 = sh.gradient?.stops[sh.gradient.stops.length - 1]?.color ?? 'theme:accent';

    return (
      <Accordion title="填充与线条" defaultOpen>
        {sh.shape !== 'line' && sh.shape !== 'connector' ? (
          <>
            <div className="prop-row">
              <label>填充</label>
              <div className="seg" style={{ flex: 1 }}>
                <button type="button" style={{ flex: 1 }} className={fillMode === 'none' ? 'on' : ''} onClick={() => setFillMode('none')}>无填充</button>
                <button type="button" style={{ flex: 1 }} className={fillMode === 'solid' ? 'on' : ''} onClick={() => setFillMode('solid')}>纯色</button>
                <button type="button" style={{ flex: 1 }} className={fillMode === 'gradient' ? 'on' : ''} onClick={() => setFillMode('gradient')}>渐变</button>
              </div>
            </div>
            {fillMode === 'solid' ? (
              <>
                <div className="prop-row">
                  <label>颜色</label>
                  <ColorPicker value={sh.fill} deck={deck} onChange={(v) => set({ fill: v, gradient: null }, '修改填充色')} />
                </div>
                <div className="prop-row">
                  <label>透明</label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    style={{ flex: 1 }}
                    value={Math.round((1 - (sh.fillOpacity ?? 1)) * 100)}
                    onChange={(e) => set({ fillOpacity: 1 - Number(e.target.value) / 100 }, '修改透明度')}
                  />
                  <span className="small faint" style={{ width: 34, textAlign: 'right' }}>{Math.round((1 - (sh.fillOpacity ?? 1)) * 100)}%</span>
                </div>
              </>
            ) : null}
            {fillMode === 'gradient' && sh.gradient ? (
              <>
                <div className="prop-row">
                  <label>起色</label>
                  <ColorPicker
                    value={g0}
                    deck={deck}
                    onChange={(v) =>
                      v &&
                      set(
                        {
                          gradient: {
                            ...sh.gradient!,
                            stops: [
                              { pos: 0, color: v },
                              { pos: 1, color: g1 },
                            ],
                          },
                        },
                        '修改渐变起色',
                      )
                    }
                  />
                </div>
                <div className="prop-row">
                  <label>止色</label>
                  <ColorPicker
                    value={g1}
                    deck={deck}
                    onChange={(v) =>
                      v &&
                      set(
                        {
                          gradient: {
                            ...sh.gradient!,
                            stops: [
                              { pos: 0, color: g0 },
                              { pos: 1, color: v },
                            ],
                          },
                        },
                        '修改渐变止色',
                      )
                    }
                  />
                </div>
                <div className="prop-row">
                  <label>角度</label>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    style={{ flex: 1 }}
                    value={sh.gradient.angle}
                    onChange={(e) => set({ gradient: { ...sh.gradient!, angle: Number(e.target.value) } }, '修改渐变角度')}
                  />
                  <span className="small faint" style={{ width: 34, textAlign: 'right' }}>{sh.gradient.angle}°</span>
                </div>
              </>
            ) : null}
          </>
        ) : null}

        <div className="prop-row">
          <label>线条</label>
          <ColorPicker
            value={sh.stroke?.color}
            deck={deck}
            allowNone
            onChange={(v) => set({ stroke: v ? { color: v, width: sh.stroke?.width ?? 1.5, dash: sh.stroke?.dash } : null }, '修改边框')}
          />
        </div>
        {sh.stroke ? (
          <>
            <div className="prop-row">
              <label>线宽</label>
              <Num value={sh.stroke.width} step={0.5} min={0.25} max={20} onChange={(v) => set({ stroke: { ...sh.stroke!, width: v } }, '修改线宽')} />
              <label>线型</label>
              <Select
                size="sm"
                style={{ flex: 1 }}
                value={sh.stroke.dash ?? 'solid'}
                onChange={(v) => set({ stroke: { ...sh.stroke!, dash: v as NonNullable<ShapeElement['stroke']>['dash'] } }, '修改线型')}
                options={[
                  { value: 'solid', label: '实线' },
                  { value: 'dash', label: '虚线' },
                  { value: 'dot', label: '点线' },
                  { value: 'dashDot', label: '点划线' },
                ]}
              />
            </div>
          </>
        ) : null}
        {sh.shape === 'roundRect' ? (
          <div className="prop-row" style={{ marginBottom: 0 }}>
            <label>圆角</label>
            <Num value={sh.radius ?? 12} min={0} max={120} onChange={(v) => set({ radius: v }, '修改圆角')} />
            <span className="small faint">px</span>
          </div>
        ) : null}
      </Accordion>
    );
  };

  return (
    <>
      <div className="obj-head">
        <span className="obj-title">{el.name ?? el.type}</span>
        <span className="faint small" style={{ fontFamily: 'var(--font-mono)' }}>{el.id}</span>
      </div>

      {supportsDualTab ? (
        <div className="seg" style={{ width: '100%', marginBottom: 12 }}>
          <button type="button" style={{ flex: 1 }} className={objTab === 'shape' ? 'on' : ''} onClick={() => setObjTab('shape')}>
            形状选项
          </button>
          <button type="button" style={{ flex: 1 }} className={objTab === 'text' ? 'on' : ''} onClick={() => setObjTab('text')}>
            文本选项
          </button>
        </div>
      ) : null}

      {el.type === 'text' ? (
        objTab === 'shape' ? (
          <>
            <Accordion title="文本框底色" defaultOpen>
              <div className="prop-row" style={{ marginBottom: 0 }}>
                <label>底色</label>
                <ColorPicker value={el.fill} deck={deck} allowNone onChange={(v) => set({ fill: v ?? null }, '修改底色')} />
              </div>
            </Accordion>
            <SizeAndPropsAccordion el={el} slideId={slideId} deck={deck} onSet={set} />
          </>
        ) : (
          <>
            <Accordion title="文本内容" defaultOpen>
              <textarea className="textarea" value={el.text} onChange={(e) => set({ text: e.target.value }, '编辑文字')} rows={4} />
            </Accordion>
            <TextStyleEditor
              style={el.style}
              deck={deck}
              onChange={(s) => set({ style: s })}
              padding={el.padding}
              onPaddingChange={(p) => set({ padding: p }, '修改内边距')}
              bullets={el.bullets}
              onBulletsChange={(b) => set({ bullets: b }, b ? '开启项目符号' : '关闭项目符号')}
            />
          </>
        )
      ) : null}

      {el.type === 'shape' ? (
        objTab === 'shape' ? (
          <>
            {renderShapeFillAndLine(el)}
            <ShadowEditor shadow={el.shadow} deck={deck} onChange={(sh) => set({ shadow: sh }, '修改阴影')} />
            <SizeAndPropsAccordion el={el} slideId={slideId} deck={deck} onSet={set} />
            {el.role === 'image' ? <ReplacePlaceholder el={el} slideId={slideId} /> : null}
          </>
        ) : (
          <>
            {el.shape !== 'line' && el.shape !== 'connector' ? (
              <>
                <Accordion title="形状内文字" defaultOpen>
                  <textarea
                    className="textarea"
                    rows={3}
                    value={el.text ?? ''}
                    placeholder="输入形状内文字（可选）"
                    onChange={(e) =>
                      set(
                        {
                          text: e.target.value,
                          style: el.style ?? { fontSize: 18, color: 'FFFFFF', align: 'center', valign: 'middle' },
                        },
                        '编辑文字',
                      )
                    }
                  />
                </Accordion>
                {el.text && el.style ? (
                  <TextStyleEditor
                    style={el.style}
                    deck={deck}
                    onChange={(s) => set({ style: s })}
                    padding={el.padding}
                    onPaddingChange={(p) => set({ padding: p }, '修改内边距')}
                  />
                ) : null}
              </>
            ) : (
              <div className="small muted" style={{ padding: 8 }}>线条/连接线不支持内部文字，请切回「形状选项」调整线宽与虚线。</div>
            )}
          </>
        )
      ) : null}

      {el.type === 'image' ? (
        <>
          <Accordion title="图片与裁剪" defaultOpen>
            <img src={el.src} alt="" style={{ width: '100%', maxHeight: 140, objectFit: 'contain', background: 'var(--panel-muted)', borderRadius: 6 }} />
            <div className="prop-row" style={{ marginTop: 8 }}>
              <label>填充</label>
              <div className="seg">
                {(['cover', 'contain', 'stretch'] as const).map((f) => (
                  <button type="button" key={f} className={(el.fit ?? 'cover') === f ? 'on' : ''} onClick={() => set({ fit: f })}>
                    {{ cover: '裁剪填满', contain: '完整显示', stretch: '拉伸' }[f]}
                  </button>
                ))}
              </div>
            </div>
            <div className="prop-row">
              <label>裁切</label>
              <div className="seg">
                {(['rect', 'roundRect', 'ellipse'] as const).map((cs) => (
                  <button type="button" key={cs} className={(el.clipShape ?? 'rect') === cs ? 'on' : ''} onClick={() => set({ clipShape: cs }, '图片裁切')}>
                    {{ rect: '直角', roundRect: '圆角', ellipse: '圆形' }[cs]}
                  </button>
                ))}
              </div>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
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
              }}
            />
            <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>
              上传替换图片
            </button>
            {template?.mediaAssets?.length ? (
              <div style={{ marginTop: 10 }}>
                <div className="small muted" style={{ marginBottom: 6 }}>或从模板素材库选用（{template.mediaAssets.length}）</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
                  {template.mediaAssets.map((m) => (
                    <button
                      key={m.url}
                      type="button"
                      className="btn ghost"
                      style={{ padding: 2, height: 48, border: el.src === m.url ? '2px solid var(--accent)' : '1px solid var(--line)' }}
                      title={m.name}
                      onClick={() => set({ src: m.url, alt: m.name }, '选用模板素材')}
                    >
                      <img src={m.url} alt={m.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </Accordion>
          <ShadowEditor shadow={el.shadow} deck={deck} onChange={(sh) => set({ shadow: sh }, '修改阴影')} />
          <SizeAndPropsAccordion el={el} slideId={slideId} deck={deck} onSet={set} />
        </>
      ) : null}

      {el.type === 'table' ? (
        <>
          <TableEditor el={el as TableElement} slideId={slideId} deck={deck} />
          <SizeAndPropsAccordion el={el} slideId={slideId} deck={deck} onSet={set} />
        </>
      ) : null}

      {el.type === 'chart' ? (
        <>
          <ChartEditor el={el as ChartElement} slideId={slideId} />
          <SizeAndPropsAccordion el={el} slideId={slideId} deck={deck} onSet={set} />
        </>
      ) : null}
    </>
  );
}

function ChartEditor({ el, slideId }: { el: ChartElement; slideId: string }) {
  const set = (s: Record<string, unknown>, label = '编辑图表数据') => useEditor.getState().apply([{ op: 'update_element', slideId, elementId: el.id, set: s }], label);
  return (
    <Accordion title="原生图表数据" defaultOpen>
      <div className="prop-row">
        <label>类型</label>
        <div className="seg">
          {(['column', 'line', 'pie'] as const).map((k) => (
            <button type="button" key={k} className={el.chartKind === k ? 'on' : ''} onClick={() => set({ chartKind: k }, '切换图表类型')}>
              {{ column: '柱状图', line: '折线图', pie: '饼图' }[k]}
            </button>
          ))}
        </div>
      </div>
      <div className="prop-row">
        <label>标题</label>
        <input className="input" value={el.title ?? ''} onChange={(e) => set({ title: e.target.value })} placeholder="图表标题" />
      </div>
      <div className="field" style={{ marginTop: 8 }}>
        <label>分类标签（逗号分隔）</label>
        <input
          className="input"
          value={el.categories.join(', ')}
          onChange={(e) => {
            const cats = e.target.value.split(/[,，]/).map((x) => x.trim());
            set({
              categories: cats,
              series: el.series.map((s) => ({ ...s, values: cats.map((_, idx) => s.values[idx] ?? 0) })),
            });
          }}
        />
      </div>
      {el.series.map((s, si) => (
        <div key={si} className="card" style={{ padding: 8, marginBottom: 6, boxShadow: 'none' }}>
          <div className="prop-row">
            <label>系列{si + 1}</label>
            <input
              className="input"
              value={s.name}
              onChange={(e) => set({ series: el.series.map((x, idx) => (idx === si ? { ...x, name: e.target.value } : x)) })}
            />
          </div>
          <div className="prop-row" style={{ marginBottom: 0 }}>
            <label>数值</label>
            <input
              className="input"
              value={s.values.join(', ')}
              onChange={(e) => {
                const vals = e.target.value.split(/[,，]/).map((x) => {
                  const n = Number(x.trim());
                  return Number.isFinite(n) ? n : 0;
                });
                set({ series: el.series.map((x, idx) => (idx === si ? { ...x, values: vals } : x)) });
              }}
            />
          </div>
        </div>
      ))}
      <div className="small faint">导出时将同步写回原 PPTX 图表数据缓存并保留图表样式。</div>
    </Accordion>
  );
}

function ReplacePlaceholder({ el, slideId }: { el: SlideElement; slideId: string }) {
  const projectId = useEditor((s) => s.projectId);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <Accordion title="图片占位" defaultOpen>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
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
        }}
      />
      <button type="button" className="btn sm primary" onClick={() => ref.current?.click()}>
        上传图片替换占位框
      </button>
    </Accordion>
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
      <Accordion title="表格内容" defaultOpen>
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
          <button type="button" className="btn sm" onClick={() => set({ rows: [...rows, Array(ncol).fill('')], h: el.h + rowH }, '添加行')}>+ 行</button>
          <button type="button" className="btn sm" disabled={rows.length <= 2} onClick={() => set({ rows: rows.slice(0, -1), h: el.h - rowH }, '删除行')}>- 行</button>
          <button type="button" className="btn sm" onClick={() => set({ rows: rows.map((r) => [...r, '']) }, '添加列')}>+ 列</button>
          <button type="button" className="btn sm" disabled={ncol <= 1} onClick={() => set({ rows: rows.map((r) => r.slice(0, -1)) }, '删除列')}>- 列</button>
        </div>
      </Accordion>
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
      <Accordion title="当前页面" defaultOpen>
        <div className="prop-row">
          <label>版式</label>
          <span className="small">{slide.layout ? LAYOUT_INFO[slide.layout as LayoutId]?.name ?? slide.layout : '自定义'}</span>
        </div>
        <div className="prop-row">
          <label>背景</label>
          <ColorPicker
            value={slide.background?.color}
            deck={deck}
            allowNone
            onChange={(v) => {
              const nextBg = { ...(slide.background ?? {}) };
              if (v) {
                nextBg.color = v;
                delete nextBg.image;
                delete nextBg.gradient;
              } else {
                delete nextBg.color;
              }
              st().apply([{ op: 'update_slide', slideId: slide.id, set: { background: nextBg } }], '修改背景');
            }}
          />
        </div>
        <div className="prop-row" style={{ marginBottom: 0 }}>
          <label>母版</label>
          <label style={{ width: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={slide.showMaster !== false} onChange={(e) => st().apply([{ op: 'update_slide', slideId: slide.id, set: { showMaster: e.target.checked } }], '母版显示')} />
            <span className="small muted">显示页脚、页码等母版装饰</span>
          </label>
        </div>
      </Accordion>

      {!deck.nativeTemplateId ? (
        <Accordion title="整份主题色与字体" defaultOpen={false}>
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
          <div className="prop-row" style={{ marginBottom: 0 }}>
            <label style={{ width: 64 }}>字体</label>
            <input className="input" value={deck.theme.fonts.body} onChange={(e) => st().apply([{ op: 'update_theme', set: { fonts: { body: e.target.value, heading: e.target.value } } }], '修改字体')} />
          </div>
        </Accordion>
      ) : (
        <Accordion title="原生 PPTX 底包" defaultOpen>
          <div className="small muted">当前项目基于原生 PPTX 底包（全局主题由原底包保留，选中任意元素可自由改色、渐变、阴影、内边距、改字或解锁移动）。</div>
        </Accordion>
      )}

      <Accordion title="套用模板（保留内容重排）" defaultOpen={false}>
        <div className="prop-row">
          <Select
            size="sm"
            style={{ flex: 1 }}
            disabled={busy}
            value=""
            placeholder={`当前：${template?.name ?? deck.theme.name}，选择其他模板…`}
            onChange={async (id) => {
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
            }}
            options={[
              { value: '', label: `当前：${template?.name ?? deck.theme.name}，选择其他模板…` },
              ...(tpls.data ?? [])
                .filter((t) => t.id !== deck.templateId)
                .map((t) => ({
                  value: t.id,
                  label: t.name,
                  badge: t.kind === 'native-pptx' ? '原生底包' : undefined,
                  disabled: t.kind === 'native-pptx',
                })),
            ]}
          />
        </div>
        <div className="small faint">切换后先预览，确认"应用"后生效，可撤销。</div>
      </Accordion>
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
        <ElementProps key={els[0].id} el={els[0]} slideId={slide.id} deck={deck} template={template} />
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
  const align = (k: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' | 'distH' | 'distV') => {
    const ops: PatchOp[] = [];
    if (k === 'distH' && els.length >= 3) {
      const sorted = [...els].sort((a, b) => a.x - b.x);
      const minX = sorted[0].x;
      const maxR = sorted[sorted.length - 1].x + sorted[sorted.length - 1].w;
      const gap = (maxR - minX - sorted.reduce((a, e) => a + e.w, 0)) / (sorted.length - 1);
      let cursor = minX;
      for (const e of sorted) {
        ops.push({ op: 'update_element', slideId, elementId: e.id, set: { x: Math.round(cursor) } });
        cursor += e.w + gap;
      }
    } else if (k === 'distV' && els.length >= 3) {
      const sorted = [...els].sort((a, b) => a.y - b.y);
      const minY = sorted[0].y;
      const maxB = sorted[sorted.length - 1].y + sorted[sorted.length - 1].h;
      const gap = (maxB - minY - sorted.reduce((a, e) => a + e.h, 0)) / (sorted.length - 1);
      let cursor = minY;
      for (const e of sorted) {
        ops.push({ op: 'update_element', slideId, elementId: e.id, set: { y: Math.round(cursor) } });
        cursor += e.h + gap;
      }
    } else {
      const minX = Math.min(...els.map((e) => e.x));
      const maxX = Math.max(...els.map((e) => e.x + e.w));
      const minY = Math.min(...els.map((e) => e.y));
      const maxY = Math.max(...els.map((e) => e.y + e.h));
      for (const e of els) {
        const set: Record<string, number> = {};
        if (k === 'left') set.x = minX;
        if (k === 'right') set.x = maxX - e.w;
        if (k === 'hcenter') set.x = Math.round((minX + maxX) / 2 - e.w / 2);
        if (k === 'top') set.y = minY;
        if (k === 'bottom') set.y = maxY - e.h;
        if (k === 'vcenter') set.y = Math.round((minY + maxY) / 2 - e.h / 2);
        ops.push({ op: 'update_element', slideId, elementId: e.id, set });
      }
    }
    if (ops.length) useEditor.getState().apply(ops, '对齐与分布');
  };
  const texts = els.filter((e) => e.type === 'text') as TextElement[];
  return (
    <>
      <Accordion title={`已选中 ${count} 个元素 · 对齐与分布`} defaultOpen>
        <div className="prop-row">
          <label>水平</label>
          <div className="seg">
            <button type="button" onClick={() => align('left')}>左</button>
            <button type="button" onClick={() => align('hcenter')}>居中</button>
            <button type="button" onClick={() => align('right')}>右</button>
            {count >= 3 ? <button type="button" onClick={() => align('distH')}>等距</button> : null}
          </div>
        </div>
        <div className="prop-row" style={{ marginBottom: 0 }}>
          <label>垂直</label>
          <div className="seg">
            <button type="button" onClick={() => align('top')}>顶</button>
            <button type="button" onClick={() => align('vcenter')}>居中</button>
            <button type="button" onClick={() => align('bottom')}>底</button>
            {count >= 3 ? <button type="button" onClick={() => align('distV')}>等距</button> : null}
          </div>
        </div>
      </Accordion>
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
