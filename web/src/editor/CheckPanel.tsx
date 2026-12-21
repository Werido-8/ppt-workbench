/**
 * 质量检查面板：
 *  - 确定性规则检查：错别字与重复标点、残留占位符、文字溢出/越界/对比度、缺失备注（不误报合理图文叠放与页脚小字号）；
 *  - AI 深度检查：上下文错别字、跨页数据/年份口径一致性、语病冗长，支持「一键修正」直接替换回画布（可撤销）；
 *  - LibreOffice 渲染对照（可用时）。
 */
import { useMemo, useState } from 'react';
import type { Issue } from '@pptw/core';
import { checkDeck } from '@pptw/core';
import { api } from '../api';
import { Icon } from '../components/Icons';
import { SlideView } from '../render/SlideView';
import { Modal, toast, toastError } from '../ui';
import { useEditor } from './store';

const SEV = { high: ['高', 'danger'], medium: ['中', 'warn'], low: ['低', ''] } as const;
const CODE_LABEL: Record<Issue['code'], string> = {
  typo: '错别字/标点',
  consistency: '口径一致',
  readability: '表达优化',
  placeholder: '残留占位',
  overflow: '文字溢出',
  'low-contrast': '对比度',
  'out-of-bounds': '页面越界',
  orphan: '单字换行',
  'small-font': '字号过小',
  empty: '空白元素',
  'missing-notes': '缺少备注',
};

type FilterCat = 'all' | 'text' | 'layout' | 'content';

export function CheckPanel({ libreoffice, onIssues }: { libreoffice: boolean; onIssues: (i: Issue[]) => void }) {
  const { deck, projectId } = useEditor();
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [cat, setCat] = useState<FilterCat>('all');
  const [renders, setRenders] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [compare, setCompare] = useState(false);

  const visibleIssues = useMemo(() => {
    if (!issues) return null;
    if (cat === 'all') return issues;
    if (cat === 'text') return issues.filter((i) => ['typo', 'readability', 'consistency'].includes(i.code));
    if (cat === 'layout') return issues.filter((i) => ['overflow', 'out-of-bounds', 'low-contrast', 'orphan', 'small-font'].includes(i.code));
    return issues.filter((i) => ['placeholder', 'empty', 'missing-notes'].includes(i.code));
  }, [issues, cat]);

  if (!deck) return null;

  const runRule = () => {
    const r = checkDeck(deck);
    setIssues(r);
    onIssues(r);
  };

  const runAiCheck = async () => {
    setAiBusy(true);
    try {
      const r = await api.check(projectId, deck, false, true);
      if (r.aiError) toastError(new Error(r.aiError));
      const merged = [...r.issues, ...(r.aiIssues ?? [])];
      setIssues(merged);
      onIssues(merged);
      if (!r.aiError) toast(`检查完成，共发现 ${merged.length} 项提示`);
    } catch (e) {
      toastError(e);
    } finally {
      setAiBusy(false);
    }
  };

  const renderCompare = async () => {
    setBusy(true);
    try {
      const r = await api.check(projectId, deck, true);
      setIssues(r.issues);
      onIssues(r.issues);
      if (r.renderError) throw new Error(r.renderError);
      setRenders(r.renders ?? null);
      setCompare(true);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const applyOneClickFix = (issue: Issue, idxInAll: number) => {
    if (!issue.elementId || !issue.fix) return;
    const s = deck.slides.find((x) => x.id === issue.slideId);
    const el = s?.elements.find((x) => x.id === issue.elementId);
    if (!el || (el.type !== 'text' && el.type !== 'shape')) return;
    const curText = el.text ?? '';
    if (!curText.includes(issue.fix.before)) {
      toast('原文字已变更，请点击定位后手动调整');
      return;
    }
    const nextText = curText.replace(issue.fix.before, issue.fix.after);
    useEditor.getState().apply([{ op: 'update_element', slideId: issue.slideId, elementId: issue.elementId, set: { text: nextText } }], `修正「${issue.fix.before}」`);
    useEditor.setState({ slideId: issue.slideId, selected: [issue.elementId] });
    setIssues((prev) => {
      if (!prev) return prev;
      const next = prev.filter((_, i) => i !== idxInAll);
      onIssues(next);
      return next;
    });
    toast(`已修正为「${issue.fix.after}」（可 Ctrl+Z 撤销）`);
  };

  const removeEmptyEl = (issue: Issue, idxInAll: number) => {
    if (!issue.elementId) return;
    useEditor.getState().apply([{ op: 'remove_element', slideId: issue.slideId, elementId: issue.elementId }], '移除空白元素');
    setIssues((prev) => {
      if (!prev) return prev;
      const next = prev.filter((_, i) => i !== idxInAll);
      onIssues(next);
      return next;
    });
    toast('已移除空白元素');
  };

  return (
    <div className="panel-body">
      <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn sm primary" onClick={runRule}>
          <Icon name="shieldCheck" size={13} />
          基础检查
        </button>
        <button type="button" className="btn sm" disabled={aiBusy} onClick={() => void runAiCheck()} title="结合 AI 检查上下文错别字、语病与前后页数据口径矛盾">
          <Icon name="sparkles" size={13} />
          {aiBusy ? 'AI 查错中…' : 'AI 错别字检查'}
        </button>
        {libreoffice ? (
          <button type="button" className="btn sm" disabled={busy} onClick={() => void renderCompare()}>
            {busy ? '渲染中…' : '渲染对照'}
          </button>
        ) : null}
      </div>

      <div className="small muted" style={{ marginBottom: 10, lineHeight: 1.55 }}>
        检查项：错别字与标点、跨页口径一致、文字溢出/越界/低对比度、残留占位与缺失备注（已屏蔽叠放误报）。
      </div>

      {issues && issues.length > 0 ? (
        <div className="chips" style={{ gap: 5, marginBottom: 10 }}>
          {(
            [
              ['all', `全部 ${issues.length}`],
              ['text', '错别字/口径'],
              ['layout', '排版/溢出'],
              ['content', '占位/备注'],
            ] as [FilterCat, string][]
          ).map(([k, label]) => (
            <button key={k} type="button" className={`chip ${cat === k ? 'active' : ''}`} style={{ padding: '2px 9px', fontSize: 11.5 }} onClick={() => setCat(k)}>
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {visibleIssues === null ? null : visibleIssues.length === 0 ? (
        <div className="notice info">当前分类下未发现问题</div>
      ) : (
        visibleIssues.map((i, k) => {
          const rawIdx = issues?.indexOf(i) ?? k;
          return (
            <div
              key={`${i.slideId}-${i.code}-${k}`}
              className="card chk-issue-card"
              onClick={() => useEditor.setState({ slideId: i.slideId, selected: i.elementId ? [i.elementId] : [] })}
            >
              <div className="chk-issue-head">
                <span className={`tag ${SEV[i.severity][1]}`}>{SEV[i.severity][0]}</span>
                <span className="tag brand">{CODE_LABEL[i.code] ?? i.code}</span>
                <span className="small faint">第 {i.slideIndex + 1} 页</span>
              </div>
              <div className="small" style={{ marginTop: 5, lineHeight: 1.5 }}>
                {i.message}
              </div>
              {i.fix && i.elementId ? (
                <div className="chk-fix-row" onClick={(e) => e.stopPropagation()}>
                  <span className="chk-fix-diff">
                    <s>{i.fix.before}</s> → <b>{i.fix.after}</b>
                  </span>
                  <button type="button" className="btn sm primary" style={{ height: 24, fontSize: 11.5, padding: '0 8px' }} onClick={() => applyOneClickFix(i, rawIdx)}>
                    一键修正
                  </button>
                </div>
              ) : (i.code === 'empty' || i.code === 'placeholder') && i.elementId ? (
                <div className="chk-fix-row" onClick={(e) => e.stopPropagation()}>
                  <span className="faint" style={{ fontSize: 11 }}>可点击移除此空白框</span>
                  <button type="button" className="btn sm danger" style={{ height: 24, fontSize: 11.5, padding: '0 8px' }} onClick={() => removeEmptyEl(i, rawIdx)}>
                    删除
                  </button>
                </div>
              ) : null}
            </div>
          );
        })
      )}

      {compare && renders ? (
        <Modal title="网页渲染 vs 导出 PPTX（LibreOffice 渲染）对照" icon="columns" wide onClose={() => setCompare(false)}>
          <div className="small muted" style={{ marginBottom: 10 }}>
            左：浏览器实时渲染；右：导出的 PPTX 经 LibreOffice 渲染。LibreOffice 会替换服务器上没有的字体，字形差异属正常，重点核对位置、换行与溢出。
          </div>
          {deck.slides.map((s, i) => (
            <div key={s.id} style={{ display: 'flex', gap: 12, marginBottom: 12, alignItems: 'flex-start' }}>
              <span className="faint" style={{ width: 20 }}>
                {i + 1}
              </span>
              <div style={{ boxShadow: '0 0 0 1px var(--line)' }}>
                <SlideView deck={deck} slide={s} index={i} width={480} />
              </div>
              {renders[i] ? <img src={renders[i]} alt="" style={{ width: 480, boxShadow: '0 0 0 1px var(--line)' }} /> : <span className="err">无渲染图</span>}
            </div>
          ))}
        </Modal>
      ) : null}
    </div>
  );
}
