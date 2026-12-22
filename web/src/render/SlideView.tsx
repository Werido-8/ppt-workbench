/**
 * 幻灯片渲染器（缩略图、编辑画布、演示、模板预览共用）。
 * 与 PPTX 导出器使用同一映射规则：
 *  - 画布 1280x720 px ↔ 13.333x7.5 in；字号 pt 直接使用；文本框内边距 0；
 *  - 行高：CSS line-height = lineHeight（倍数）↔ PPTX 固定行距 fontSize*lineHeight 磅；
 *  - 项目符号缩进 1.2em ↔ PPTX bullet indent fontSize*1.2 磅；
 *  - 形状几何与 PowerPoint 预设形状默认调整值一致（平行四边形 25%、箭头 50%）。
 */
import React from 'react';
import type { ChartElement, Deck, GradientFill, ImageElement, ShadowSpec, ShapeElement, Slide, SlideElement, TableElement, TextElement, TextStyle, Theme } from '@pptw/core';
import { SLIDE_H, SLIDE_W, resolveColor, resolveFont } from '@pptw/core';

const c = (v: string | null | undefined, theme: Theme, fb = '000000') => `#${resolveColor(v, theme, fb)}`;

function hexToRgba(hex: string, opacity: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 0;
  const b = parseInt(h.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function shadowFilter(sh: ShadowSpec | null | undefined, theme: Theme): string | undefined {
  if (!sh) return undefined;
  const col = hexToRgba(resolveColor(sh.color, theme, '000000'), sh.opacity);
  return `drop-shadow(${sh.offsetX}px ${sh.offsetY}px ${sh.blur}px ${col})`;
}

function cssLinearGradient(g: GradientFill, theme: Theme): string {
  const stops = g.stops
    .map((s) => {
      const hex = resolveColor(s.color, theme);
      const col = s.opacity !== undefined && s.opacity < 1 ? hexToRgba(hex, s.opacity) : `#${hex}`;
      return `${col} ${Math.round(s.pos * 100)}%`;
    })
    .join(', ');
  return `linear-gradient(${g.angle}deg, ${stops})`;
}

function svgGradCoords(angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;
  return { x1: `${(0.5 - dx) * 100}%`, y1: `${(0.5 - dy) * 100}%`, x2: `${(0.5 + dx) * 100}%`, y2: `${(0.5 + dy) * 100}%` };
}

const DASH_ARRAY: Record<string, string | undefined> = {
  solid: undefined,
  dash: '6 4',
  dot: '2 3',
  dashDot: '6 3 2 3',
};

const FONT_FALLBACK = `, "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "WenQuanYi Zen Hei", sans-serif`;

export function textCss(style: TextStyle | undefined, theme: Theme, role?: SlideElement['role']): React.CSSProperties {
  const st = style ?? { fontSize: 14, color: 'theme:text' };
  return {
    fontFamily: `"${resolveFont(st, theme, role)}"${FONT_FALLBACK}`,
    fontSize: `${st.fontSize ?? 14}pt`,
    color: c(st.color ?? 'theme:text', theme),
    fontWeight: st.bold ? 700 : 400,
    fontStyle: st.italic ? 'italic' : 'normal',
    textDecoration: st.underline ? 'underline' : 'none',
    textAlign: st.align ?? 'left',
    lineHeight: st.lineHeight ?? 1.2,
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
  const pad = el.padding
    ? `${el.padding.top}px ${el.padding.right}px ${el.padding.bottom}px ${el.padding.left}px`
    : undefined;
  return (
    <div
      style={{
        ...textCss(el.style, theme, el.role),
        width: '100%',
        height: '100%',
        padding: pad,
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
  const dash = el.stroke?.dash ? DASH_ARRAY[el.stroke.dash] : undefined;
  const filt = shadowFilter(el.shadow, theme);

  if (el.shape === 'line' || el.shape === 'connector') {
    const sw = ((el.stroke?.width ?? 1) * 96) / 72;
    const strokeCol = c(el.stroke?.color ?? 'theme:line', theme);
    const markerId = `arr-${el.id}`;
    const x1 = el.connector?.flipH ? el.w : 0;
    const y1 = el.h ? (el.connector?.flipV ? el.h : 0) : sw / 2;
    const x2 = el.connector?.flipH ? 0 : el.w;
    const y2 = el.h ? (el.connector?.flipV ? 0 : el.h) : sw / 2;
    return (
      <svg width={Math.max(el.w, 1)} height={Math.max(el.h, sw)} style={{ position: 'absolute', left: 0, top: el.h ? 0 : -sw / 2, overflow: 'visible', filter: filt }}>
        {(el.connector?.headEnd === 'arrow' || el.connector?.tailEnd === 'arrow') && (
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={strokeCol} />
            </marker>
          </defs>
        )}
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={strokeCol}
          strokeWidth={sw}
          strokeDasharray={dash}
          markerStart={el.connector?.headEnd === 'arrow' ? `url(#${markerId})` : undefined}
          markerEnd={el.connector?.tailEnd === 'arrow' ? `url(#${markerId})` : undefined}
        />
      </svg>
    );
  }

  const gradId = el.gradient ? `grad-${el.id}` : undefined;
  const fillVal = gradId ? `url(#${gradId})` : el.fill ? c(el.fill, theme) : 'none';
  return (
    <>
      <svg width={el.w} height={el.h} style={{ position: 'absolute', inset: 0, overflow: 'visible', filter: filt }}>
        {el.gradient && gradId ? (
          <defs>
            <linearGradient id={gradId} {...svgGradCoords(el.gradient.angle)}>
              {el.gradient.stops.map((st, idx) => (
                <stop key={idx} offset={`${Math.round(st.pos * 100)}%`} stopColor={c(st.color, theme)} stopOpacity={st.opacity ?? 1} />
              ))}
            </linearGradient>
          </defs>
        ) : null}
        <g
          fill={fillVal}
          fillOpacity={el.gradient ? 1 : (el.fillOpacity ?? 1)}
          stroke={el.stroke ? c(el.stroke.color, theme) : 'none'}
          strokeWidth={strokeW}
          strokeDasharray={dash}
        >
          {shapePath(el)}
        </g>
      </svg>
      {el.text && el.style ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            padding: el.padding
              ? `${el.padding.top}px ${el.padding.right}px ${el.padding.bottom}px ${el.padding.left}px`
              : el.w <= 64 && el.text.trim().length <= 4
                ? '0px'
                : '2px 8px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: VALIGN[el.style.valign ?? 'middle'],
            whiteSpace: el.w <= 64 && el.text.trim().length <= 4 ? 'nowrap' : undefined,
            ...textCss(el.style, theme, el.role),
          }}
        >
          <Paragraphs text={el.text} style={el.style} />
        </div>
      ) : null}
    </>
  );
}

function ImageView({ el, theme }: { el: ImageElement; theme: Theme }) {
  const radius = el.clipShape === 'ellipse' ? '50%' : el.clipShape === 'roundRect' ? 12 : undefined;
  return (
    <img
      src={el.src}
      alt={el.alt ?? ''}
      draggable={false}
      style={{
        width: '100%',
        height: '100%',
        objectFit: el.fit === 'stretch' ? 'fill' : (el.fit ?? 'cover'),
        borderRadius: radius,
        filter: shadowFilter(el.shadow, theme),
        display: 'block',
        userSelect: 'none',
      }}
    />
  );
}

const CHART_PALETTE = ['2563EB', '06B6D4', '10B981', 'F59E0B', '8B5CF6', 'EF4444'];

function ChartView({ el, theme }: { el: ChartElement; theme: Theme }) {
  const { w, h, categories, series, title, chartKind } = el;
  const padL = 44;
  const padR = 16;
  const padT = title ? 40 : 24;
  const padB = 34;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(40, h - padT - padB);
  const allVals = series.flatMap((s) => s.values);
  const maxVal = Math.max(...allVals, 1) * 1.15;
  const textCol = c('theme:text', theme);
  const mutedCol = c('theme:textMuted', theme);
  const lineCol = c('theme:line', theme);
  const serColor = (i: number) => c(series[i]?.color ?? CHART_PALETTE[i % CHART_PALETTE.length], theme);

  if (chartKind === 'pie' && series[0]) {
    const vals = series[0].values;
    const sum = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = w * 0.42;
    const cy = padT + ph / 2;
    const r = Math.min(pw * 0.35, ph * 0.44);
    let acc = -Math.PI / 2;
    return (
      <svg width={w} height={h} style={{ display: 'block' }}>
        {title ? <text x={w / 2} y={20} textAnchor="middle" fontSize={13} fontWeight={700} fill={textCol}>{title}</text> : null}
        {vals.map((v, i) => {
          const frac = Math.max(0, v) / sum;
          const a0 = acc;
          const a1 = acc + frac * Math.PI * 2;
          acc = a1;
          const x0 = cx + r * Math.cos(a0);
          const y0 = cy + r * Math.sin(a0);
          const x1 = cx + r * Math.cos(a1);
          const y1 = cy + r * Math.sin(a1);
          const large = frac > 0.5 ? 1 : 0;
          const fill = c(CHART_PALETTE[i % CHART_PALETTE.length], theme);
          return <path key={i} d={`M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`} fill={fill} stroke="#FFFFFF" strokeWidth={1.5} />;
        })}
        {categories.map((cat, i) => (
          <g key={i} transform={`translate(${w * 0.72}, ${padT + 12 + i * 20})`}>
            <rect width={10} height={10} rx={2} fill={c(CHART_PALETTE[i % CHART_PALETTE.length], theme)} />
            <text x={14} y={9} fontSize={11} fill={mutedCol}>{cat} ({vals[i] ?? 0})</text>
          </g>
        ))}
      </svg>
    );
  }

  const nCat = Math.max(categories.length, 1);
  const nSer = Math.max(series.length, 1);

  return (
    <svg width={w} height={h} style={{ display: 'block' }}>
      {title ? <text x={padL} y={18} fontSize={13} fontWeight={700} fill={textCol}>{title}</text> : null}
      {/* Legend */}
      <g transform={`translate(${w - padR - nSer * 78}, 8)`}>
        {series.map((s, si) => (
          <g key={si} transform={`translate(${si * 78}, 0)`}>
            <rect width={9} height={9} rx={2} fill={serColor(si)} />
            <text x={13} y={8} fontSize={10} fill={mutedCol}>{s.name.slice(0, 6)}</text>
          </g>
        ))}
      </g>
      {/* Gridlines */}
      {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
        const y = padT + ph * (1 - t);
        return (
          <g key={i}>
            <line x1={padL} y1={y} x2={padL + pw} y2={y} stroke={lineCol} strokeWidth={1} />
            <text x={padL - 6} y={y + 4} textAnchor="end" fontSize={10} fill={mutedCol}>{Math.round(maxVal * t)}</text>
          </g>
        );
      })}
      {chartKind === 'line'
        ? series.map((s, si) => {
            const pts = categories
              .map((_, ci) => {
                const x = padL + ((ci + 0.5) / nCat) * pw;
                const y = padT + ph * (1 - Math.max(0, s.values[ci] ?? 0) / maxVal);
                return `${x},${y}`;
              })
              .join(' ');
            return (
              <g key={si}>
                <polyline points={pts} fill="none" stroke={serColor(si)} strokeWidth={2.5} />
                {categories.map((_, ci) => {
                  const x = padL + ((ci + 0.5) / nCat) * pw;
                  const y = padT + ph * (1 - Math.max(0, s.values[ci] ?? 0) / maxVal);
                  return <circle key={ci} cx={x} cy={y} r={3.5} fill={serColor(si)} />;
                })}
              </g>
            );
          })
        : categories.map((_, ci) => {
            const slotW = pw / nCat;
            const grpW = slotW * 0.68;
            const barW = Math.max(6, grpW / nSer - 3);
            const startX = padL + ci * slotW + (slotW - grpW) / 2;
            return series.map((s, si) => {
              const v = Math.max(0, s.values[ci] ?? 0);
              const bh = (v / maxVal) * ph;
              const bx = startX + si * (grpW / nSer);
              const by = padT + ph - bh;
              return (
                <g key={`${ci}-${si}`}>
                  <rect x={bx} y={by} width={barW} height={Math.max(1, bh)} rx={2} fill={serColor(si)} />
                  <text x={bx + barW / 2} y={Math.max(padT + 10, by - 4)} textAnchor="middle" fontSize={10} fill={textCol}>{v}</text>
                </g>
              );
            });
          })}
      {categories.map((cat, ci) => (
        <text key={ci} x={padL + ((ci + 0.5) / nCat) * pw} y={padT + ph + 18} textAnchor="middle" fontSize={11} fill={mutedCol}>
          {cat.slice(0, 8)}
        </text>
      ))}
    </svg>
  );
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
      return <ImageView el={el} theme={theme} />;
    case 'table':
      return <TableView el={el} theme={theme} />;
    case 'chart':
      return <ChartView el={el} theme={theme} />;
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
  const bgImg = slide.background?.image
    ? `url(${slide.background.image})`
    : slide.background?.gradient
    ? cssLinearGradient(slide.background.gradient, theme)
    : undefined;
  const showMaster = slide.showMaster !== false && deck.master;
  const showNativeMaster = slide.showMaster !== false && !!slide.masterElements?.length;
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
          backgroundImage: bgImg,
          backgroundSize: 'cover',
        }}
      >
        {showNativeMaster &&
          slide.masterElements!.map((el) => (
            <div key={`nm-${el.id}`} style={{ ...elementBoxStyle(el), pointerEvents: 'none' }}>
              <ElementView el={el} theme={theme} />
            </div>
          ))}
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
