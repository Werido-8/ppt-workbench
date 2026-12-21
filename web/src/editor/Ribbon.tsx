/**
 * WPS / Office 风格紧凑五标签功能区（开始 / 插入 / 设计 / 切换 / 审阅）。
 * 所有属性直接映射到统一 Deck 模型，确保所见即 1:1 导出到 WPS / PowerPoint。
 */
import { useEffect, useRef, useState } from 'react';
import type { LayoutId, PatchOp, ShapeElement, SlideElement, SlideTransition, Template, TextElement, TextStyle, TransitionType } from '@pptw/core';
import { LAYOUT_IDS, LAYOUT_INFO, applyPatch, resolveColor } from '@pptw/core';
import { api } from '../api';
import { SlideView } from '../render/SlideView';
import { Icon } from '../components/Icons';
import { ColorPicker } from '../components/ColorPicker';
import { Select } from '../components/Select';
import { toast, toastError, useAsync } from '../ui';
import { currentSlide, extractFormatBrush, selectedElements, useEditor } from './store';
import { cloneElement, newChart, newImage, newNativeSlide, newShape, newSlide, newTable, newText } from './factory';

export type RibbonTab = 'home' | 'insert' | 'design' | 'transition' | 'review';
type OpenMenu = null | 'newSlide' | 'shapes' | 'arrange' | 'textColor' | 'lineHeight' | 'tableGrid' | 'chart' | 'image' | 'aiImage' | 'bgColor';

const FONTS = [
  'Microsoft YaHei',
  'PingFang SC',
  'SimHei',
  'SimSun',
  'KaiTi',
  'Source Han Sans SC',
  'Arial',
  'Helvetica',
  'Georgia',
];
const SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 54, 64];
const LINE_HEIGHTS = [1.0, 1.15, 1.25, 1.4, 1.5, 1.75, 2.0];

const TRANSITIONS: { type: TransitionType; label: string; hasDir?: boolean }[] = [
  { type: 'none', label: '无切换' },
  { type: 'fade', label: '淡出' },
  { type: 'push', label: '推入', hasDir: true },
  { type: 'wipe', label: '擦除', hasDir: true },
  { type: 'cut', label: '切出' },
  { type: 'split', label: '分割' },
  { type: 'blinds', label: '百叶窗' },
  { type: 'dissolve', label: '溶解' },
];

const SHAPES: { kind: ShapeElement['shape']; label: string }[] = [
  { kind: 'rect', label: '矩形' },
  { kind: 'roundRect', label: '圆角矩形' },
  { kind: 'ellipse', label: '圆形 / 椭圆' },
  { kind: 'triangle', label: '三角形' },
  { kind: 'chevron', label: '箭头五边形' },
  { kind: 'parallelogram', label: '平行四边形' },
  { kind: 'line', label: '直线' },
  { kind: 'connector', label: '箭头连接线' },
];

interface RibbonProps {
  activeTab: RibbonTab;
  template: Template | null;
  onInsert: (el: SlideElement) => void;
  onPresent: (fromCurrent: boolean) => void;
  onOpenVersions: () => void;
  onSwitchRightTab: (t: 'ai' | 'props' | 'check') => void;
}

export function Ribbon({ activeTab, template, onInsert, onPresent, onOpenVersions, onSwitchRightTab }: RibbonProps) {
  const state = useEditor();
  const { deck, slideId, proposal, formatBrush, clipboard, projectId } = state;
  const st = useEditor.getState;
  const rtab = activeTab;
  const [menu, setMenu] = useState<OpenMenu>(null);
  const [gridHover, setGridHover] = useState<[number, number]>([3, 3]);
  const [applyingTpl, setApplyingTpl] = useState(false);
  const [aiImgPrompt, setAiImgPrompt] = useState('');
  const [aiImgBusy, setAiImgBusy] = useState(false);
  const ribbonRef = useRef<HTMLDivElement>(null);
  const imgFileRef = useRef<HTMLInputElement>(null);
  const tpls = useAsync(() => api.templates(), []);

  useEffect(() => {
    setMenu(null);
  }, [activeTab]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ribbonRef.current && !ribbonRef.current.contains(e.target as Node)) setMenu(null);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  if (!deck) return null;
  const slide = currentSlide(state);
  const els = selectedElements(state);
  const readOnly = !!proposal;

  const primaryEl = els[0];
  const textTargets = els.filter((e) => e.type === 'text' || (e.type === 'shape' && e.style) || e.type === 'table');
  const activeStyle: TextStyle | undefined =
    primaryEl?.type === 'text'
      ? primaryEl.style
      : primaryEl?.type === 'shape'
        ? primaryEl.style
        : primaryEl?.type === 'table'
          ? primaryEl.style
          : undefined;

  const patchTextStyle = (patch: Partial<TextStyle>, label = '修改文字样式') => {
    if (!slide || !textTargets.length) return;
    st().apply(
      textTargets.map((el) => ({ op: 'update_element', slideId: slide.id, elementId: el.id, set: { style: patch } })),
      label,
    );
  };

  const toggleBullets = () => {
    if (!slide) return;
    const txts = els.filter((e): e is TextElement => e.type === 'text');
    if (!txts.length) return;
    const next = !txts[0].bullets;
    st().apply(
      txts.map((t) => ({ op: 'update_element', slideId: slide.id, elementId: t.id, set: { bullets: next } })),
      next ? '开启项目符号' : '关闭项目符号',
    );
  };

  const handleCopy = () => {
    if (!els.length) return;
    st().setClipboard(els.map((e) => structuredClone(e)));
    toast(`已复制 ${els.length} 个元素`);
  };

  const handlePaste = () => {
    if (!slide || !clipboard.length || readOnly) return;
    const clones = clipboard.map((e) => cloneElement(e));
    st().apply(
      clones.map((c) => ({ op: 'add_element', slideId: slide.id, element: c })),
      '粘贴元素',
    );
    st().select(clones.map((c) => c.id));
  };

  const handleFormatBrush = (locked = false) => {
    if (formatBrush) {
      st().setFormatBrush(null);
      return;
    }
    if (!primaryEl) {
      toast('请先选中一个元素再使用格式刷');
      return;
    }
    st().setFormatBrush(extractFormatBrush(primaryEl, locked));
    toast(locked ? '格式刷已锁定（可连续刷多个元素，Esc 退出）' : '格式刷已就绪：点击目标元素应用样式');
  };

  const reorder = (dir: 'top' | 'bottom' | 'up' | 'down') => {
    if (!slide || !primaryEl) return;
    const idx = slide.elements.findIndex((e) => e.id === primaryEl.id);
    if (idx < 0) return;
    const to =
      dir === 'top'
        ? slide.elements.length - 1
        : dir === 'bottom'
          ? 0
          : dir === 'up'
            ? Math.min(slide.elements.length - 1, idx + 1)
            : Math.max(0, idx - 1);
    if (to !== idx) st().apply([{ op: 'reorder_element', slideId: slide.id, elementId: primaryEl.id, toIndex: to }], '调整层级');
    setMenu(null);
  };

  const alignSelected = (k: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' | 'distH' | 'distV') => {
    if (!slide || els.length < 2) return;
    const ops: PatchOp[] = [];
    if (k === 'distH' && els.length >= 3) {
      const sorted = [...els].sort((a, b) => a.x - b.x);
      const minX = sorted[0].x;
      const maxR = sorted[sorted.length - 1].x + sorted[sorted.length - 1].w;
      const totalW = sorted.reduce((acc, e) => acc + e.w, 0);
      const gap = (maxR - minX - totalW) / (sorted.length - 1);
      let cursor = minX;
      for (const e of sorted) {
        ops.push({ op: 'update_element', slideId: slide.id, elementId: e.id, set: { x: Math.round(cursor) } });
        cursor += e.w + gap;
      }
    } else if (k === 'distV' && els.length >= 3) {
      const sorted = [...els].sort((a, b) => a.y - b.y);
      const minY = sorted[0].y;
      const maxB = sorted[sorted.length - 1].y + sorted[sorted.length - 1].h;
      const totalH = sorted.reduce((acc, e) => acc + e.h, 0);
      const gap = (maxB - minY - totalH) / (sorted.length - 1);
      let cursor = minY;
      for (const e of sorted) {
        ops.push({ op: 'update_element', slideId: slide.id, elementId: e.id, set: { y: Math.round(cursor) } });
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
        ops.push({ op: 'update_element', slideId: slide.id, elementId: e.id, set });
      }
    }
    if (ops.length) st().apply(ops, '对齐与分布');
    setMenu(null);
  };

  const addSlideLayout = (layout: LayoutId) => {
    const s = newSlide(deck, template, layout);
    st().apply([{ op: 'add_slide', slide: s, afterSlideId: slideId }], '新增页面');
    st().selectSlide(s.id);
    setMenu(null);
  };

  const addSlideNative = (idx: number) => {
    if (!template) return;
    const s = newNativeSlide(template, idx);
    st().apply([{ op: 'add_slide', slide: s, afterSlideId: slideId }], `新增原模板页 ${idx + 1}`);
    st().selectSlide(s.id);
    setMenu(null);
  };

  const setTransition = (patch: Partial<SlideTransition>) => {
    if (!slide || readOnly) return;
    const cur: SlideTransition = slide.transition ?? { type: 'none', durationMs: 500, direction: 'l' };
    const next: SlideTransition = { ...cur, ...patch };
    st().apply(
      [{ op: 'update_slide', slideId: slide.id, set: { transition: next.type === 'none' ? null : next } }],
      '设置切换效果',
    );
  };

  const applyTransitionAll = () => {
    if (!slide || readOnly) return;
    const tr = slide.transition ?? null;
    st().apply(
      deck.slides.map((s) => ({ op: 'update_slide', slideId: s.id, set: { transition: tr } })),
      '切换应用到全部',
    );
    toast(`已将当前切换效果应用到全部 ${deck.slides.length} 页`);
  };

  const applyDesignTemplate = async (tplId: string) => {
    if (applyingTpl || readOnly) return;
    setApplyingTpl(true);
    try {
      const { ops } = await api.applyTemplate(projectId, tplId, deck);
      const preview = applyPatch(deck, ops);
      const name = tpls.data?.find((t) => t.id === tplId)?.name ?? tplId;
      st().setProposal({
        summary: `整份套用模板「${name}」`,
        ops,
        rejected: [],
        mode: 'offline',
        touched: preview.touched,
        instruction: `套用模板 ${name}`,
        scope: { type: 'deck' },
        previewDeck: preview.deck,
      });
    } catch (err) {
      toastError(err);
    } finally {
      setApplyingTpl(false);
    }
  };

  const hasNative = template?.kind === 'native-pptx' && !!template.nativeSlides?.length;
  const curTr: SlideTransition = slide?.transition ?? { type: 'none', durationMs: 500, direction: 'l' };
  const curTrMeta = TRANSITIONS.find((t) => t.type === curTr.type) ?? TRANSITIONS[0];

  const renderNewSlideDropdown = () => (
    <div className="rb-pop" style={{ width: hasNative ? 300 : 250, maxHeight: 380, overflowY: 'auto' }}>
      {hasNative ? (
        <>
          <div className="rb-pop-title">原 PPTX 模板页（{template!.nativeSlides!.length}）</div>
          {template!.nativeSlides!.map((ns) => (
            <button key={ns.index} type="button" className="rb-pop-row" onClick={() => addSlideNative(ns.index)}>
              <div style={{ border: '1px solid var(--line)', borderRadius: 3, overflow: 'hidden', flex: 'none' }}>
                <SlideView deck={deck} slide={ns.slide} index={ns.index} width={64} />
              </div>
              <div style={{ textAlign: 'left', minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ns.name}</div>
                <div className="faint" style={{ fontSize: 11 }}>{ns.archetype}</div>
              </div>
            </button>
          ))}
          <div className="rb-pop-sep" />
        </>
      ) : null}
      <div className="rb-pop-title">内置标准版式</div>
      {LAYOUT_IDS.map((l) => (
        <button key={l} type="button" className="rb-pop-row" onClick={() => addSlideLayout(l)}>
          <b style={{ width: 68, textAlign: 'left', fontSize: 12 }}>{LAYOUT_INFO[l].name}</b>
          <span className="faint" style={{ fontSize: 11 }}>{LAYOUT_INFO[l].use}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="ribbon" ref={ribbonRef}>
      <div className="ribbon-bar-wrap">
        <div className="ribbon-bar">
          {formatBrush ? (
            <span className="rb-status-pill brush" style={{ marginRight: 4 }}>
              <Icon name="paintbrush" size={11} />
              格式刷中
              <button type="button" onClick={() => st().setFormatBrush(null)} title="退出格式刷 (Esc)">✕</button>
            </span>
          ) : null}
        {rtab === 'home' ? (
          <>
            {/* 剪贴板 */}
            <div className="rb-group">
              <button type="button" className="rb-btn" disabled={readOnly || !els.length} onClick={handleCopy} title="复制 (Ctrl+C)">
                <Icon name="copy" size={13} />
                复制
              </button>
              <button type="button" className="rb-btn" disabled={readOnly || !clipboard.length} onClick={handlePaste} title="粘贴 (Ctrl+V)">
                <Icon name="clipboard" size={13} />
                粘贴
              </button>
              <button
                type="button"
                className={`rb-btn ${formatBrush ? 'on' : ''}`}
                disabled={readOnly || (!els.length && !formatBrush)}
                onClick={() => handleFormatBrush(false)}
                onDoubleClick={() => handleFormatBrush(true)}
                title="格式刷（单击刷一次，双击连续刷）"
              >
                <Icon name="paintbrush" size={13} />
                格式刷
              </button>
            </div>

            <span className="rb-div" />

            {/* 新建幻灯片 */}
            <div className="rb-group rb-rel">
              <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'newSlide' ? null : 'newSlide')}>
                <Icon name="filePlus" size={13} />
                新建页 ▾
              </button>
              {menu === 'newSlide' ? renderNewSlideDropdown() : null}
            </div>

            <span className="rb-div" />

            {/* 字体 */}
            <div className="rb-group">
              <Select
                variant="ribbon"
                style={{ width: 118 }}
                disabled={readOnly || !activeStyle}
                value={activeStyle?.fontFamily ?? deck.theme.fonts.body}
                onChange={(v) => patchTextStyle({ fontFamily: v }, '修改字体')}
                title="字体"
                options={[
                  ...FONTS.map((f) => ({ value: f, label: f })),
                  ...(activeStyle?.fontFamily && !FONTS.includes(activeStyle.fontFamily)
                    ? [{ value: activeStyle.fontFamily, label: activeStyle.fontFamily }]
                    : []),
                ]}
              />
              <Select
                variant="ribbon"
                style={{ width: 58 }}
                disabled={readOnly || !activeStyle}
                value={String(Math.round(activeStyle?.fontSize ?? 16))}
                onChange={(v) => patchTextStyle({ fontSize: Number(v) }, '修改字号')}
                title="字号 (pt)"
                options={[
                  ...SIZES.map((sz) => ({ value: String(sz), label: String(sz) })),
                  ...(activeStyle && !SIZES.includes(Math.round(activeStyle.fontSize))
                    ? [{ value: String(Math.round(activeStyle.fontSize)), label: String(Math.round(activeStyle.fontSize)) }]
                    : []),
                ]}
              />
              <button
                type="button"
                className="rb-btn icon"
                disabled={readOnly || !activeStyle}
                onClick={() => activeStyle && patchTextStyle({ fontSize: Math.min(180, activeStyle.fontSize + 2) }, '增大字号')}
                title="增大字号"
              >
                A+
              </button>
              <button
                type="button"
                className="rb-btn icon"
                disabled={readOnly || !activeStyle}
                onClick={() => activeStyle && patchTextStyle({ fontSize: Math.max(6, activeStyle.fontSize - 2) }, '减小字号')}
                title="减小字号"
              >
                A-
              </button>
              <button
                type="button"
                className={`rb-btn icon ${activeStyle?.bold ? 'on' : ''}`}
                disabled={readOnly || !activeStyle}
                onClick={() => activeStyle && patchTextStyle({ bold: !activeStyle.bold }, '加粗')}
                style={{ fontWeight: 700 }}
                title="加粗"
              >
                B
              </button>
              <button
                type="button"
                className={`rb-btn icon ${activeStyle?.italic ? 'on' : ''}`}
                disabled={readOnly || !activeStyle}
                onClick={() => activeStyle && patchTextStyle({ italic: !activeStyle.italic }, '斜体')}
                style={{ fontStyle: 'italic' }}
                title="斜体"
              >
                I
              </button>
              <button
                type="button"
                className={`rb-btn icon ${activeStyle?.underline ? 'on' : ''}`}
                disabled={readOnly || !activeStyle}
                onClick={() => activeStyle && patchTextStyle({ underline: !activeStyle.underline }, '下划线')}
                style={{ textDecoration: 'underline' }}
                title="下划线"
              >
                U
              </button>
              <div className="rb-rel">
                <button
                  type="button"
                  className="rb-btn icon"
                  disabled={readOnly || !activeStyle}
                  onClick={() => setMenu(menu === 'textColor' ? null : 'textColor')}
                  title="字体颜色"
                >
                  <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1 }}>
                    <span style={{ fontSize: 12, fontWeight: 700 }}>A</span>
                    <span style={{ width: 13, height: 3, borderRadius: 1, marginTop: 1, background: `#${resolveColor(activeStyle?.color, deck.theme, '111111')}` }} />
                  </span>
                </button>
                {menu === 'textColor' ? (
                  <div className="rb-pop" style={{ width: 256, padding: 10 }}>
                    <div className="rb-pop-title" style={{ marginBottom: 6 }}>字体颜色 / 取色器</div>
                    <ColorPicker
                      mode="panel"
                      value={activeStyle?.color}
                      deck={deck}
                      onChange={(v) => v && patchTextStyle({ color: v }, '修改字体色')}
                      onClose={() => setMenu(null)}
                    />
                  </div>
                ) : null}
              </div>
            </div>

            <span className="rb-div" />

            {/* 段落与对齐 */}
            <div className="rb-group">
              <button
                type="button"
                className={`rb-btn icon ${primaryEl?.type === 'text' && primaryEl.bullets ? 'on' : ''}`}
                disabled={readOnly || !els.some((e) => e.type === 'text')}
                onClick={toggleBullets}
                title="项目符号"
              >
                •≡
              </button>
              {(['left', 'center', 'right'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`rb-btn icon ${activeStyle?.align === a ? 'on' : ''}`}
                  disabled={readOnly || !activeStyle}
                  onClick={() => patchTextStyle({ align: a }, '水平对齐')}
                  title={{ left: '左对齐', center: '居中', right: '右对齐' }[a]}
                >
                  {{ left: '⫤', center: '≡', right: '⫥' }[a]}
                </button>
              ))}
              {(['top', 'middle', 'bottom'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`rb-btn icon ${(activeStyle?.valign ?? 'top') === v ? 'on' : ''}`}
                  disabled={readOnly || !activeStyle}
                  onClick={() => patchTextStyle({ valign: v }, '垂直对齐')}
                  title={{ top: '顶端对齐', middle: '垂直居中', bottom: '底端对齐' }[v]}
                >
                  {{ top: '⊤', middle: '⊟', bottom: '⊥' }[v]}
                </button>
              ))}
              <div className="rb-rel">
                <button
                  type="button"
                  className="rb-btn"
                  disabled={readOnly || !activeStyle}
                  onClick={() => setMenu(menu === 'lineHeight' ? null : 'lineHeight')}
                  title="行距"
                >
                  ↕ {activeStyle?.lineHeight ?? 1.2}
                </button>
                {menu === 'lineHeight' ? (
                  <div className="rb-pop" style={{ width: 100 }}>
                    {LINE_HEIGHTS.map((lh) => (
                      <button
                        key={lh}
                        type="button"
                        className={`rb-pop-row ${(activeStyle?.lineHeight ?? 1.2) === lh ? 'active' : ''}`}
                        onClick={() => {
                          patchTextStyle({ lineHeight: lh }, '修改行距');
                          setMenu(null);
                        }}
                      >
                        {lh} 倍
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            <span className="rb-div" />

            {/* 快捷绘图与排列 */}
            <div className="rb-group">
              <button type="button" className="rb-btn" disabled={readOnly} onClick={() => onInsert(newText())}>
                <Icon name="type" size={13} />
                文本框
              </button>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'shapes' ? null : 'shapes')}>
                  <Icon name="shapes" size={13} />
                  形状 ▾
                </button>
                {menu === 'shapes' ? (
                  <div className="rb-pop" style={{ width: 170 }}>
                    {SHAPES.map((sh) => (
                      <button
                        key={sh.kind}
                        type="button"
                        className="rb-pop-row"
                        onClick={() => {
                          onInsert(newShape(sh.kind));
                          setMenu(null);
                        }}
                      >
                        {sh.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly || !els.length} onClick={() => setMenu(menu === 'arrange' ? null : 'arrange')}>
                  <Icon name="layers" size={13} />
                  排列 ▾
                </button>
                {menu === 'arrange' ? (
                  <div className="rb-pop" style={{ width: 180, right: 0, left: 'auto' }}>
                    <div className="rb-pop-title">层级顺序（1:1 导出）</div>
                    <button type="button" className="rb-pop-row" onClick={() => reorder('top')}>置于顶层</button>
                    <button type="button" className="rb-pop-row" onClick={() => reorder('up')}>上移一层</button>
                    <button type="button" className="rb-pop-row" onClick={() => reorder('down')}>下移一层</button>
                    <button type="button" className="rb-pop-row" onClick={() => reorder('bottom')}>置于底层</button>
                    {els.length >= 2 ? (
                      <>
                        <div className="rb-pop-sep" />
                        <div className="rb-pop-title">多选对齐与分布</div>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('left')}>左对齐</button>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('hcenter')}>水平居中</button>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('right')}>右对齐</button>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('top')}>顶对齐</button>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('vcenter')}>垂直居中</button>
                        <button type="button" className="rb-pop-row" onClick={() => alignSelected('bottom')}>底对齐</button>
                        {els.length >= 3 ? (
                          <>
                            <button type="button" className="rb-pop-row" onClick={() => alignSelected('distH')}>横向等距分布</button>
                            <button type="button" className="rb-pop-row" onClick={() => alignSelected('distV')}>纵向等距分布</button>
                          </>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}

        {rtab === 'insert' ? (
          <>
            <div className="rb-group rb-rel">
              <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'newSlide' ? null : 'newSlide')}>
                <Icon name="filePlus" size={13} />
                新建幻灯片 ▾
              </button>
              {menu === 'newSlide' ? renderNewSlideDropdown() : null}
            </div>
            <span className="rb-div" />
            <div className="rb-group">
              <button type="button" className="rb-btn" disabled={readOnly} onClick={() => onInsert(newText())}>
                <Icon name="type" size={13} />
                文本框
              </button>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'shapes' ? null : 'shapes')}>
                  <Icon name="shapes" size={13} />
                  形状 ▾
                </button>
                {menu === 'shapes' ? (
                  <div className="rb-pop" style={{ width: 170 }}>
                    {SHAPES.map((sh) => (
                      <button
                        key={sh.kind}
                        type="button"
                        className="rb-pop-row"
                        onClick={() => {
                          onInsert(newShape(sh.kind));
                          setMenu(null);
                        }}
                      >
                        {sh.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'image' ? null : 'image')}>
                  <Icon name="image" size={13} />
                  图片 ▾
                </button>
                {menu === 'image' ? (
                  <div className="rb-pop" style={{ width: template?.mediaAssets?.length ? 270 : 160 }}>
                    <button
                      type="button"
                      className="rb-pop-row"
                      onClick={() => {
                        setMenu(null);
                        imgFileRef.current?.click();
                      }}
                    >
                      上传本地图片…
                    </button>
                    {template?.mediaAssets?.length ? (
                      <>
                        <div className="rb-pop-sep" />
                        <div className="rb-pop-title">模板素材库（{template.mediaAssets.length}）</div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, maxHeight: 170, overflowY: 'auto', padding: 4 }}>
                          {template.mediaAssets.map((m) => (
                            <button
                              key={m.url}
                              type="button"
                              className="btn ghost"
                              style={{ padding: 2, height: 48, border: '1px solid var(--line)' }}
                              title={m.name}
                              onClick={() => {
                                onInsert(newImage(m.url, m.width || 640, m.height || 400, m.name));
                                setMenu(null);
                              }}
                            >
                              <img src={m.url} alt={m.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                            </button>
                          ))}
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'aiImage' ? null : 'aiImage')} title="调用已配置的生图模型绘制配图素材">
                  <Icon name="sparkles" size={13} />
                  AI 生图 ▾
                </button>
                {menu === 'aiImage' ? (
                  <div className="rb-pop" style={{ width: 290, padding: 10 }}>
                    <div className="rb-pop-title" style={{ marginBottom: 6 }}>AI 生成配图素材</div>
                    <textarea
                      className="textarea"
                      rows={3}
                      placeholder="描述你想生成的插图画面，例如：现代化智能变电站数字化巡检 3D 科技插画，蓝白配色，简洁无文字"
                      value={aiImgPrompt}
                      disabled={aiImgBusy}
                      onChange={(e) => setAiImgPrompt(e.target.value)}
                      style={{ width: '100%', fontSize: 12, marginBottom: 8 }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button type="button" className="btn sm" disabled={aiImgBusy} onClick={() => setMenu(null)}>取消</button>
                      <button
                        type="button"
                        className="btn sm primary"
                        disabled={aiImgBusy || !aiImgPrompt.trim()}
                        onClick={async () => {
                          setAiImgBusy(true);
                          try {
                            const asset = await api.generateAiImage(projectId, aiImgPrompt.trim(), 640, 360);
                            onInsert(newImage(asset.url, asset.width, asset.height, asset.filename));
                            setAiImgPrompt('');
                            setMenu(null);
                            toast(`已生成并插入配图（${asset.model}）`);
                          } catch (e) {
                            toastError(e);
                          } finally {
                            setAiImgBusy(false);
                          }
                        }}
                      >
                        <Icon name="sparkles" size={12} />
                        {aiImgBusy ? '绘制中…' : '生成并插入'}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'tableGrid' ? null : 'tableGrid')}>
                  <Icon name="table" size={13} />
                  表格 ▾
                </button>
                {menu === 'tableGrid' ? (
                  <div className="rb-pop" style={{ width: 174 }}>
                    <div className="rb-pop-title">
                      插入 {gridHover[0]} × {gridHover[1]} 表格
                    </div>
                    <div className="rb-table-grid">
                      {Array.from({ length: 6 }, (_, r) =>
                        Array.from({ length: 6 }, (_, c) => {
                          const on = r < gridHover[0] && c < gridHover[1];
                          return (
                            <button
                              key={`${r}-${c}`}
                              type="button"
                              className={`rb-tcell ${on ? 'on' : ''}`}
                              onMouseEnter={() => setGridHover([r + 1, c + 1])}
                              onClick={() => {
                                onInsert(newTable(r + 1, c + 1));
                                setMenu(null);
                              }}
                            />
                          );
                        }),
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
              <div className="rb-rel">
                <button type="button" className="rb-btn" disabled={readOnly} onClick={() => setMenu(menu === 'chart' ? null : 'chart')}>
                  <Icon name="barChart" size={13} />
                  图表 ▾
                </button>
                {menu === 'chart' ? (
                  <div className="rb-pop" style={{ width: 150 }}>
                    <button type="button" className="rb-pop-row" onClick={() => { onInsert(newChart('column')); setMenu(null); }}>柱状图</button>
                    <button type="button" className="rb-pop-row" onClick={() => { onInsert(newChart('line')); setMenu(null); }}>折线图</button>
                    <button type="button" className="rb-pop-row" onClick={() => { onInsert(newChart('pie')); setMenu(null); }}>饼图</button>
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}

        {rtab === 'design' ? (
          <>
            <div className="rb-group">
              <span className="faint small" style={{ marginRight: 4 }}>主题方案：</span>
              <div className="rb-tpl-strip">
                {(tpls.data ?? [])
                  .filter((t) => t.kind !== 'native-pptx')
                  .slice(0, 6)
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      disabled={readOnly || applyingTpl || t.id === deck.templateId}
                      className={`rb-tpl-chip ${t.id === deck.templateId ? 'active' : ''}`}
                      onClick={() => void applyDesignTemplate(t.id)}
                      title={`套用模板：${t.name}`}
                    >
                      <span className="rb-tpl-dot" style={{ background: `#${t.theme.colors.primary}` }} />
                      {t.name}
                    </button>
                  ))}
              </div>
            </div>
            <span className="rb-div" />
            <div className="rb-group rb-rel">
              <button type="button" className="rb-btn" disabled={readOnly || !slide} onClick={() => setMenu(menu === 'bgColor' ? null : 'bgColor')}>
                <Icon name="palette" size={13} />
                背景色 ▾
              </button>
              {menu === 'bgColor' && slide ? (
                <div className="rb-pop" style={{ width: 256, padding: 10 }}>
                  <div className="rb-pop-title" style={{ marginBottom: 6 }}>当前页背景颜色 / 取色器</div>
                  <ColorPicker
                    mode="panel"
                    value={slide.background?.color}
                    deck={deck}
                    allowNone
                    onChange={(v) =>
                      st().apply(
                        [{ op: 'update_slide', slideId: slide.id, set: { background: v ? { color: v } : undefined } }],
                        '修改背景',
                      )
                    }
                    onClose={() => setMenu(null)}
                  />
                </div>
              ) : null}
              <button
                type="button"
                className={`rb-btn ${slide?.showMaster !== false ? 'on' : ''}`}
                disabled={readOnly || !slide}
                onClick={() => slide && st().apply([{ op: 'update_slide', slideId: slide.id, set: { showMaster: slide.showMaster === false } }], '母版显示')}
              >
                <Icon name="layout" size={13} />
                母版装饰
              </button>
              <span className="tag" style={{ height: 24, fontSize: 11 }}>宽屏 16:9</span>
            </div>
          </>
        ) : null}

        {rtab === 'transition' ? (
          <>
            <div className="rb-group rb-tr-strip">
              {TRANSITIONS.map((tr) => (
                <button
                  key={tr.type}
                  type="button"
                  disabled={readOnly || !slide}
                  className={`rb-btn ${curTr.type === tr.type ? 'on' : ''}`}
                  onClick={() => setTransition({ type: tr.type, durationMs: curTr.durationMs ?? 500, direction: curTr.direction ?? 'l' })}
                >
                  {tr.label}
                </button>
              ))}
            </div>
            <span className="rb-div" />
            <div className="rb-group">
              {curTrMeta.hasDir ? (
                <Select
                  variant="ribbon"
                  style={{ width: 84 }}
                  disabled={readOnly}
                  value={curTr.direction ?? 'l'}
                  onChange={(v) => setTransition({ direction: v as SlideTransition['direction'] })}
                  title="切换方向"
                  options={[
                    { value: 'l', label: '自右向左' },
                    { value: 'r', label: '自左向右' },
                    { value: 'u', label: '自下向上' },
                    { value: 'd', label: '自上向下' },
                  ]}
                />
              ) : null}
              <span className="small muted">时长</span>
              <input
                className="rb-select"
                style={{ width: 58 }}
                type="number"
                step={0.1}
                min={0.1}
                max={5}
                disabled={readOnly || curTr.type === 'none'}
                value={Math.round(((curTr.durationMs ?? 500) / 1000) * 10) / 10}
                onChange={(e) => setTransition({ durationMs: Math.max(100, Math.round(Number(e.target.value) * 1000)) })}
              />
              <span className="small faint">秒</span>
              <button type="button" className="rb-btn" disabled={readOnly} onClick={applyTransitionAll}>
                <Icon name="copyAll" size={13} />
                应用到全部
              </button>
              <button type="button" className="rb-btn" onClick={() => onPresent(true)}>
                <Icon name="play" size={13} />
                预览切换
              </button>
            </div>
          </>
        ) : null}

        {rtab === 'review' ? (
          <div className="rb-group">
            <button type="button" className="rb-btn" onClick={() => onSwitchRightTab('check')}>
              <Icon name="shieldCheck" size={13} />
              布局与溢出检查
            </button>
            <button type="button" className="rb-btn" onClick={() => onSwitchRightTab('ai')}>
              <Icon name="sparkles" size={13} />
              AI 作用域精改
            </button>
            <button type="button" className="rb-btn" onClick={onOpenVersions}>
              <Icon name="history" size={13} />
              版本历史与恢复
            </button>
            <button type="button" className="rb-btn" onClick={() => onPresent(true)}>
              <Icon name="play" size={13} />
              从当前页放映 (Shift+F5)
            </button>
          </div>
        ) : null}
        </div>
      </div>

      <input
        ref={imgFileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const [r] = await api.uploadFiles(projectId, [f]);
            if ('error' in r) throw new Error(r.error);
            const img = new Image();
            img.onload = () => onInsert(newImage(r.url, img.naturalWidth || 800, img.naturalHeight || 600, f.name));
            img.onerror = () => onInsert(newImage(r.url, 800, 600, f.name));
            img.src = r.url;
          } catch (err) {
            toastError(err);
          }
        }}
      />
    </div>
  );
}
