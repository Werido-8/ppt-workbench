/**
 * 幻灯片渲染器（缩略图、编辑画布、演示、模板预览共用）。
 * 与 PPTX 导出器使用同一映射规则：
 *  - 画布 1280x720 px ↔ 13.333x7.5 in；字号 pt 直接使用；文本框内边距 0；
 *  - 行高：CSS line-height = lineHeight（倍数）↔ PPTX 固定行距 fontSize*lineHeight 磅；
 *  - 项目符号缩进 1.2em ↔ PPTX bullet indent fontSize*1.2 磅；
 *  - 形状几何与 PowerPoint 预设形状默认调整值一致（平行四边形 25%、箭头 50%）。
 */
import React from 'react';
import type { Deck, ImageElement, ShapeElement, Slide, SlideElement, TableElement, TextElement, TextStyle, Theme } from '@pptw/core';
import { SLIDE_H, SLIDE_W, resolveColor, resolveFont } from '@pptw/core';

const c = (v: string | null | undefined, theme: Theme, fb = '000000') => `#${resolveColor(v, theme, fb)}`;

const FONT_FALLBACK = `, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "WenQuanYi Zen Hei", sans-serif`;

export function textCss(style: TextStyle, theme: Theme, role?: SlideElement['role']): React.CSSProperties {
  return {
    fontFamily: `"${resolveFont(style, theme, role)}"${FONT_FALLBACK}`,
    fontSize: `${style.fontSize}pt`,
    color: c(style.color, theme),
    fontWeight: style.bold ? 700 : 400,
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : 'none',
    textAlign: style.align ?? 'left',
    lineHeight: style.lineHeight ?? 1.2,
  };
}

const VALIGN = { top: 'flex-start', middle: 'center', bottom: 'flex-end' } as const;

export function Paragraphs({ text, bullets, style }: { text: string; bullets?: boolean; style: TextStyle }) {
  const paras = text.split('\n');
  return (
    <div style={{ width: '100%' }}>
      {paras.map((p, i) => (
        <div
          key={i}
          style={{
            position: 'relative',
            paddingLeft: bullets && p.trim() ? '1.2em' : 0,
            marginBottom: i < paras.length - 1 && style.paraSpace ? `${style.paraSpace}pt` : 0,
            minHeight: `${style.lineHeight ?? 1.2}em`,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'break-word',
          }}
        >
          {bullets && p.trim() ? <span style={{ position: 'absolute', left: 0 }}>•</span> : null}
          {p}
        </div>
      ))}
    </div>
  );
}

function TextView({ el, theme }: { el: TextElement; theme: Theme }) {
  return (
    <div
      style={{
        ...textCss(el.style, theme, el.role),
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: VALIGN[el.style.valign ?? 'top'],
        background: el.fill ? c(el.fill, theme) : undefined,
      }}
    >
      <Paragraphs text={el.text} bullets={el.bullets} style={el.style} />
    </div>
  );
}

function shapePath(s: ShapeElement): React.ReactNode {
  const { w, h } = s;
  const m = Math.min(w, h);
  switch (s.shape) {
    case 'ellipse':
      return <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />;
    case 'triangle':
      return <polygon points={`${w / 2},0 ${w},${h} 0,${h}`} />;
    case 'parallelogram': {
      const o = m * 0.25;
      return <polygon points={`${o},0 ${w},0 ${w - o},${h} 0,${h}`} />;
    }
    case 'chevron': {
      const o = m * 0.5;
      return <polygon points={`0,0 ${w - o},0 ${w},${h / 2} ${w - o},${h} 0,${h} ${o},${h / 2}`} />;
    }
    case 'roundRect': {
      const r = Math.min(s.radius ?? 12, m / 2);
      return <rect x={0} y={0} width={w} height={h} rx={r} ry={r} />;
    }
    default:
      return <rect x={0} y={0} width={w} height={h} />;
  }
}

function ShapeView({ el, theme }: { el: ShapeElement; theme: Theme }) {
  const strokeW = el.stroke ? (el.stroke.width * 96) / 72 : 0;
  if (el.shape === 'line') {
    const sw = ((el.stroke?.width ?? 1) * 96) / 72;
    return (
      <svg width={Math.max(el.w, 1)} height={Math.max(el.h, sw)} style={{ position: 'absolute', left: 0, top: el.h ? 0 : -sw / 2, overflow: 'visible' }}>
        <line x1={0} y1={el.h ? 0 : sw / 2} x2={el.w} y2={el.h ? el.h : sw / 2} stroke={c(el.stroke?.color ?? 'theme:line', theme)} strokeWidth={sw} />
      </svg>
    );
  }
  return (
    <>
      <svg width={el.w} height={el.h} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
        <g
          fill={el.fill ? c(el.fill, theme) : 'none'}
          fillOpacity={el.fillOpacity ?? 1}
          stroke={el.stroke ? c(el.stroke.color, theme) : 'none'}
          strokeWidth={strokeW}
        >
          {shapePath(el)}
        </g>
      </svg>
      {el.text && el.style ? (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: VALIGN[el.style.valign ?? 'middle'], ...textCss(el.style, theme) }}>
          <Paragraphs text={el.text} style={el.style} />
        </div>
      ) : null}
    </>
  );
}

function ImageView({ el }: { el: ImageElement }) {
  return <img src={el.src} alt={el.alt ?? ''} draggable={false} style={{ width: '100%', height: '100%', objectFit: el.fit === 'stretch' ? 'fill' : (el.fit ?? 'cover'), display: 'block', userSelect: 'none' }} />;
}

function TableView({ el, theme }: { el: TableElement; theme: Theme }) {
  const ncol = Math.max(...el.rows.map((r) => r.length), 1);
  const rowH = el.h / Math.max(el.rows.length, 1);
  const border = `${(0.75 * 96) / 72}px solid ${c(el.borderColor ?? 'theme:line', theme)}`;
  return (
    <table style={{ borderCollapse: 'collapse', width: el.w, tableLayout: 'fixed', ...textCss(el.style, theme) }}>
      <colgroup>
        {Array.from({ length: ncol }, (_, i) => (
          <col key={i} style={{ width: el.w / ncol }} />
        ))}
      </colgroup>
      <tbody>
        {el.rows.map((r, ri) => (
          <tr key={ri} style={{ height: rowH }}>
            {Array.from({ length: ncol }, (_, ci) => (
              <td
                key={ci}
                style={{
                  border,
                  padding: '0 10px',
                  verticalAlign: el.style.valign === 'top' ? 'top' : el.style.valign === 'bottom' ? 'bottom' : 'middle',
                  background: ri === 0 ? c(el.headerFill ?? 'theme:primary', theme) : ri % 2 === 0 ? c('theme:surface', theme) : '#FFFFFF',
                  color: ri === 0 ? c(el.headerColor ?? 'FFFFFF', theme) : undefined,
                  fontWeight: ri === 0 ? 700 : undefined,
                  overflowWrap: 'break-word',
                }}
              >
                {r[ci] ?? ''}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ElementView({ el, theme }: { el: SlideElement; theme: Theme }) {
  switch (el.type) {
    case 'text':
      return <TextView el={el} theme={theme} />;
    case 'shape':
      return <ShapeView el={el} theme={theme} />;
    case 'image':
      return <ImageView el={el} />;
    case 'table':
      return <TableView el={el} theme={theme} />;
  }
}

export function elementBoxStyle(el: SlideElement): React.CSSProperties {
  return {
    position: 'absolute',
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
  };
}

interface Props {
  deck: Deck;
  slide: Slide;
  index: number;
  /** 渲染宽度（px）；省略则按 1280 原尺寸 */
  width?: number;
  /** 覆盖层（编辑态的选框等），在 1280x720 坐标系中绘制 */
  overlay?: React.ReactNode;
  /** 元素包装（编辑态用于绑定事件） */
  wrap?: (el: SlideElement, node: React.ReactNode) => React.ReactNode;
  highlight?: Set<string>;
  hiddenIds?: Set<string>;
}

export function SlideView({ deck, slide, index, width, overlay, wrap, highlight, hiddenIds }: Props) {
  const scale = width ? width / SLIDE_W : 1;
  const theme = deck.theme;
  const bg = slide.background?.color ? c(slide.background.color, theme) : c('theme:background', theme, 'FFFFFF');
  const showMaster = slide.showMaster !== false && deck.master;
  const sn = deck.master?.slideNumber;
  return (
    <div className="slide-frame" style={{ width: SLIDE_W * scale, height: SLIDE_H * scale, overflow: 'hidden', position: 'relative', flex: 'none' }}>
      <div
        style={{
          width: SLIDE_W,
          height: SLIDE_H,
          transform: `scale(${scale})`,
          transformOrigin: '0 0',
          position: 'absolute',
          left: 0,
          top: 0,
          backgroundColor: bg,
          backgroundImage: slide.background?.image ? `url(${slide.background.image})` : undefined,
          backgroundSize: 'cover',
        }}
      >
        {showMaster &&
          deck.master!.elements.map((el) => (
            <div key={`m-${el.id}`} style={{ ...elementBoxStyle(el), pointerEvents: 'none' }}>
              <ElementView el={el} theme={theme} />
            </div>
          ))}
        {showMaster && sn ? (
          <div style={{ position: 'absolute', left: sn.x, top: sn.y, width: sn.w, height: sn.h, display: 'flex', alignItems: 'center', justifyContent: sn.style.align === 'right' ? 'flex-end' : 'flex-start', ...textCss(sn.style, theme), pointerEvents: 'none' }}>
            {index + 1}
          </div>
        ) : null}
        {slide.elements.map((el) => {
          if (hiddenIds?.has(el.id)) return null;
          const node = (
            <div key={el.id} data-eid={el.id} style={{ ...elementBoxStyle(el), outline: highlight?.has(el.id) ? '3px solid #F59E0B' : undefined, outlineOffset: 2 }}>
              <ElementView el={el} theme={theme} />
            </div>
          );
          return wrap ? <React.Fragment key={el.id}>{wrap(el, node)}</React.Fragment> : node;
        })}
        {overlay}
      </div>
    </div>
  );
}
