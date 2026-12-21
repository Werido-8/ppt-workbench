/** 渲染检查：确定性规则检查 + LibreOffice 渲染对照（网页渲染 vs 导出 PPTX 渲染） */
import { useState } from 'react';
import type { Issue } from '@pptw/core';
import { checkDeck } from '@pptw/core';
import { api } from '../api';
import { SlideView } from '../render/SlideView';
import { Modal, toastError } from '../ui';
import { useEditor } from './store';

const SEV = { high: ['高', 'danger'], medium: ['中', 'warn'], low: ['低', ''] } as const;

export function CheckPanel({ libreoffice, onIssues }: { libreoffice: boolean; onIssues: (i: Issue[]) => void }) {
  const { deck, projectId } = useEditor();
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [renders, setRenders] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  if (!deck) return null;
  const run = () => {
    const r = checkDeck(deck);
    setIssues(r);
    onIssues(r);
  };
  const render = async () => {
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
  return (
    <div className="panel-body">
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <button className="btn sm primary" onClick={run}>
          运行检查
        </button>
        <button className="btn sm" disabled={!libreoffice || busy} onClick={render} title={libreoffice ? '导出 PPTX 后用 LibreOffice 渲染，与网页渲染并排对照' : '服务器未安装 LibreOffice'}>
          {busy ? '渲染中…' : '导出渲染对照'}
        </button>
      </div>
      <div className="small muted" style={{ marginBottom: 10 }}>
        检查项：文字溢出、单字换行、越界、文字重叠、字号过小、对比度过低、残留占位文字（规则来自工作区 Skill「slide-design-review」）。
      </div>
      {issues === null ? null : issues.length === 0 ? (
        <div className="notice info">未发现问题</div>
      ) : (
        issues.map((i, k) => (
          <div
            key={k}
            className="card"
            style={{ padding: '8px 10px', marginBottom: 6, cursor: 'pointer', boxShadow: 'none' }}
            onClick={() => useEditor.setState({ slideId: i.slideId, selected: i.elementId ? [i.elementId] : [] })}
          >
            <span className={`tag ${SEV[i.severity][1]}`}>{SEV[i.severity][0]}</span> <span className="small">第 {i.slideIndex + 1} 页</span>
            <div className="small" style={{ marginTop: 4 }}>
              {i.message}
            </div>
          </div>
        ))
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
