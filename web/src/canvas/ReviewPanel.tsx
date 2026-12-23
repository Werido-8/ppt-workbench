import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { briefModelError } from '@pptw/core';
import type { LlmUsage, SlideReview } from '../api';
import { Icon, type IconName } from '../components/Icons';
import { useWidth } from '../ui';
import { buildSlideThumbDoc } from './iframeShell';
import type { ReviewBox } from './reviewTargets';
import type { SlideIssue } from './slideAudit';

/** 单页评审记录：每页各存一份，页序变化或整页重绘后作废 */
export interface PageReview {
  id: number;
  loading?: boolean;
  error?: string;
  data?: SlideReview;
  /** 每条意见在页面上的真实位置，与 data.issues 一一对应 */
  boxes?: ReviewBox[][];
  usage?: LlmUsage;
  picked: number[];
  /** 已按意见修改；html 用于判断之后是否又有改动，决定能否一键撤销 */
  fixed?: { count: number; html: string };
  /** 评审（或修改）时的页面内容，用来判断结果是否还对得上 */
  pageHtml?: string;
}

type Issue = SlideReview['issues'][number];

/** 美化建议：页面没有错，但可以更好看 */
export const isUpgrade = (x: { severity: string }) => x.severity === 'redesign' || x.severity === 'restyle' || x.severity === 'polish' || x.severity === 'image';

/** 默认勾选明显的问题，加上一项不改变版式的美化；换构图改动大、换图要另外花钱，留给用户决定 */
export function defaultPicks(issues: Issue[]): number[] {
  const look = issues.findIndex((x) => x.severity === 'restyle');
  const pick = look >= 0 ? look : issues.findIndex((x) => x.severity === 'polish');
  return issues.flatMap((x, i) => (x.severity === 'high' || x.severity === 'medium' || i === pick ? [i] : []));
}

/** 换构图后旧版式不复存在，和针对旧版式的局部提升只能二选一 */
export function togglePick(issues: Issue[], picked: number[], i: number, on: boolean): number[] {
  if (!on) return picked.filter((n) => n !== i);
  const rival = issues[i].severity === 'redesign' ? 'polish' : issues[i].severity === 'polish' ? 'redesign' : '';
  return [...picked.filter((n) => n !== i && issues[n].severity !== rival), i];
}

/** 把勾选的意见拼成修改要求；开头一句用于识别和重试，【美化方案】【重新配图】标记后端会用到 */
export function buildFixPrompt(page: number, list: Issue[]): string {
  const line = (x: Issue, i: number) => `${i + 1}. ${x.title}：${x.fix}`;
  const plan = list.find((x) => x.severity === 'redesign' || x.severity === 'restyle');
  const polish = list.filter((x) => x.severity === 'polish');
  const image = list.find((x) => x.severity === 'image');
  const kept = image ? '其余图片' : '已有图片';
  const problems = list.filter((x) => !isUpgrade(x));
  const redesign = plan?.severity === 'redesign';
  return [
    `第 ${page} 页按评审意见修改：`,
    plan ? `【美化方案】${plan.title}\n${plan.fix}${plan.detail ? `\n改完要达到的效果：${plan.detail}` : ''}` : '',
    polish.length ? `【局部提升】\n${polish.map(line).join('\n')}` : '',
    image ? `【重新配图】${image.title}\n${image.fix}` : '',
    problems.length
      ? `${redesign ? '【新版里要避免的问题】' : '【需要修正】'}\n${problems.map((x, i) => (redesign ? `${i + 1}. ${x.title}${x.detail ? `：${x.detail}` : ''}` : line(x, i))).join('\n')}`
      : '',
    redesign
      ? `按上面的方案整页重新构图，不沿用原来的排列；文字、数据、页眉页脚、主色和${kept}保留。`
      : plan
        ? `版式骨架保留，大小、留白、底色和层次按方案调整到位；文字、数据、页眉页脚和${kept}保留。`
        : polish.length || image
          ? '以上每条都要改到位；没提到的文字、数据和图片保持不变。'
          : '只做以上修改，其余内容、图片和整体风格保持不变。',
  ]
    .filter(Boolean)
    .join('\n');
}

const SEVERITY_LABEL = { high: '重要', medium: '建议', low: '细节', redesign: '重新构图', restyle: '整体美化', polish: '局部提升', image: '重新配图' } as const;

const CHECKS: [IconName, string][] = [
  ['layers', '重点与层级'],
  ['layout', '排版与对齐'],
  ['type', '文字与断行'],
  ['image', '图片与配色'],
  ['wand', '构图与美感'],
];

/** 取景框里的本页缩略图；scanning 时叠加与画布一致的扫描光 */
const PageLens = memo(function PageLens({ html, css, scanning }: { html: string; css: string; scanning?: boolean }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const doc = useMemo(() => buildSlideThumbDoc(html, css), [html, css]);
  return (
    <div className={`hc-lens ${scanning ? 'scan' : ''}`} aria-hidden="true">
      <div className="hc-lens-view" ref={ref}>
        {w > 0 ? <iframe title="" tabIndex={-1} sandbox="allow-same-origin" srcDoc={doc} style={{ transform: `scale(${w / 1280})` }} /> : null}
      </div>
      <i /><i /><i /><i />
    </div>
  );
});

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return <span className="hc-rv-time" aria-hidden="true">{Math.max(0, Math.round((now - since) / 1000))} 秒</span>;
}

export function ReviewPanel(p: {
  page: number;
  slideHtml: string;
  headCss: string;
  review?: PageReview;
  localIssues: SlideIssue[];
  busy: boolean;
  fixing: boolean;
  canUndoFix: boolean;
  activeIdx: number | null;
  costText?: ReactNode;
  onReview: () => void;
  onFix: () => void;
  onFixLocal: () => void;
  onUndoFix: () => void;
  onPick: (idx: number, on: boolean) => void;
  onHover: (idx: number | null) => void;
  onActive: (idx: number | null) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (p.activeIdx !== null) listRef.current?.querySelector(`[data-i="${p.activeIdx}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [p.activeIdx]);

  const r = p.review;
  const issues = r?.data?.issues ?? [];
  const problems = issues.filter((x) => !isUpgrade(x)).length;
  const upgrades = issues.length - problems;
  const page = p.page + 1;

  if (r?.loading) {
    return (
      <div className="hc-rv hc-rv-start">
        <PageLens html={p.slideHtml} css={p.headCss} scanning />
        <div className="hc-rv-wait" role="status">
          <h3>正在看第 {page} 页</h3>
          <Elapsed since={r.id} />
        </div>
        <p>一般十几秒就好，你可以先去看别的页。</p>
        <div className="hc-rv-skel" aria-hidden="true">
          {[0, 1, 2].map((n) => <div key={n}><i /><span><b /><b /></span></div>)}
        </div>
      </div>
    );
  }

  if (r?.fixed) {
    return (
      <div className="hc-rv hc-rv-center" aria-live="polite">
        <span className="hc-rv-done"><Icon name="check" size={20} /></span>
        <b>已改好 {r.fixed.count} 处</b>
        <p>看看画布上的新版本。不满意可以撤销，回到修改前。</p>
        <div className="hc-rv-acts">
          {p.canUndoFix ? <button type="button" className="btn" disabled={p.busy} onClick={p.onUndoFix}><Icon name="undo" size={13} />撤销修改</button> : null}
          <button type="button" className="btn" disabled={p.busy} onClick={p.onReview}><Icon name="eye" size={13} />重新评审</button>
        </div>
      </div>
    );
  }

  if (!r?.data) {
    return (
      <div className="hc-rv hc-rv-start">
        <PageLens html={p.slideHtml} css={p.headCss} />
        <h3>{r?.error ? '这次评审没有完成' : `请 AI 看看第 ${page} 页`}</h3>
        <p className={r?.error ? 'err-text' : ''}>{r?.error ? briefModelError(r.error) : '它会在画布上标出问题并给出改法，改不改由你决定。'}</p>
        {r?.error ? null : (
          <ul className="hc-rv-checks">
            {CHECKS.map(([icon, label]) => <li key={label}><Icon name={icon} size={14} />{label}</li>)}
          </ul>
        )}
        <button type="button" className="btn primary hc-rv-go" disabled={p.busy} onClick={p.onReview}>
          <Icon name="eye" size={15} />
          {r?.error ? '重新评审' : '开始评审'}
        </button>
        {p.localIssues.length ? (
          <div className="hc-rv-local">
            <h4>自动检查已发现</h4>
            <ul>{p.localIssues.map((x) => <li key={x.kind}>{x.label}</li>)}</ul>
            <button type="button" className="btn sm" disabled={p.busy} onClick={p.onFixLocal}>直接修改这 {p.localIssues.length} 处</button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="hc-rv">
      <div className="hc-rv-head">
        <h3>{upgrades ? `第 ${page} 页有 ${upgrades} 条美化建议` : `第 ${page} 页`}{problems ? `${upgrades ? '，' : '有 '}${problems} 处问题` : upgrades ? '' : '没有明显问题'}</h3>
        <p>{r.data.summary}</p>
        <div className="hc-rv-meta">
          {p.costText}
          <button type="button" disabled={p.busy} onClick={p.onReview}>重新评审</button>
        </div>
      </div>
      {r.data.missing ? <p className="hc-rv-missing">{r.data.missing === 'design' ? '美化方案这次没有生成，可以重新评审。' : '查错这次没有完成，下面只有美化建议。'}</p> : null}
      <ol className="hc-rv-list" ref={listRef}>
        {issues.map((x, i) => {
          const on = r.picked.includes(i);
          const open = p.activeIdx === i;
          const plan = x.severity === 'redesign' || x.severity === 'restyle';
          const heading = i === 0 && upgrades ? '怎样更好看' : i === upgrades ? '需要修正' : '';
          return (
            <Fragment key={i}>
            {heading ? <li className="hc-rv-group" aria-hidden="true">{heading}</li> : null}
            <li data-i={i} className={`${x.severity} ${on ? '' : 'off'} ${open ? 'open' : ''}`} onMouseEnter={() => p.onHover(i)} onMouseLeave={() => p.onHover(null)}>
              <button type="button" className="hc-rv-item" aria-expanded={open} onClick={() => p.onActive(open ? null : i)}>
                <span className="hc-rv-num">{i + 1}</span>
                <span className="hc-rv-text">
                  <span className="hc-rv-title"><b>{x.title}</b><em>{SEVERITY_LABEL[x.severity]}</em></span>
                  {(open || plan) && x.detail ? <span className="hc-rv-detail">{x.detail}</span> : null}
                  <span className="hc-rv-fix">{x.fix}</span>
                </span>
              </button>
              <input type="checkbox" checked={on} disabled={p.busy} aria-label={`修改：${x.title}`} onChange={(e) => p.onPick(i, e.target.checked)} />
            </li>
            </Fragment>
          );
        })}
      </ol>
      {issues.length ? (
        <div className="hc-rv-foot">
          <button type="button" className="btn primary" disabled={p.busy || !r.picked.length} onClick={p.onFix}>
            {p.fixing ? <Icon name="loader" size={14} /> : null}
            {p.fixing ? '正在修改…' : r.picked.length ? `修改所选 ${r.picked.length} 处` : '请先勾选要改的内容'}
          </button>
          <p>{r.picked.some((i) => issues[i]?.severity === 'image') ? '会重画这一页并生成 1 张新图，生图另计费用，改后可以撤销。' : '只重画这一页，不新增配图，改后可以撤销。'}</p>
        </div>
      ) : null}
    </div>
  );
}
