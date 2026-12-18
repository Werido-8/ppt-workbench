/** AI 助手：自动识别当前操作对象（元素 / 页面 / 整份），生成可预览的增量修改 */
import { useEffect, useRef, useState } from 'react';
import type { EditScope } from '@pptw/core';
import { applyPatch, checkScope } from '@pptw/core';
import { api } from '../api';
import { toast, toastError } from '../ui';
import { currentSlide, useEditor } from './store';

interface Msg {
  role: 'user' | 'ai' | 'sys';
  text: string;
  meta?: string;
}

const QUICK: Record<EditScope['type'], string[]> = {
  element: ['润色这段文字', '精简到原来一半', '改成更正式的表达', '加粗并改为主题色'],
  slide: ['重新排版', '精简本页文字', '改为卡片式布局', '补充讲稿备注'],
  deck: ['统一各页标题风格，结论先行', '检查是否有夸大或无依据的表述', '整体配色改为深蓝商务风', '套用科技产品模板'],
};

export function AiPanel({ offline }: { offline: boolean }) {
  const state = useEditor();
  const { deck, selected, slideId, proposal, projectId } = state;
  const [mode, setMode] = useState<'auto' | EditScope['type']>('auto');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`pptw-chat-${projectId}`) ?? '[]');
    } catch {
      return [];
    }
  });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    localStorage.setItem(`pptw-chat-${projectId}`, JSON.stringify(msgs.slice(-60)));
    end.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgs, projectId]);

  const slide = deck ? currentSlide(state) : null;
  const autoType: EditScope['type'] = selected.length ? 'element' : 'slide';
  const type = mode === 'auto' ? autoType : mode === 'element' && !selected.length ? 'slide' : mode;
  const scope: EditScope | null = !slide ? null : type === 'element' ? { type: 'element', slideId: slide.id, elementIds: selected } : type === 'slide' ? { type: 'slide', slideId: slide.id } : { type: 'deck' };
  const scopeLabel =
    type === 'element'
      ? `第 ${deck!.slides.indexOf(slide!) + 1} 页 · ${selected.length} 个元素（${slide!.elements.filter((e) => selected.includes(e.id)).map((e) => e.name ?? e.type).slice(0, 3).join('、')}）`
      : type === 'slide'
        ? `第 ${deck ? deck.slides.findIndex((s) => s.id === slideId) + 1 : 0} 页（整页）`
        : `整份 PPT（${deck?.slides.length ?? 0} 页）`;

  const send = async (text: string) => {
    if (!deck || !scope || !text.trim() || busy) return;
    if (proposal) {
      toast('请先应用或放弃当前的修改预览');
      return;
    }
    setBusy(true);
    setMsgs((m) => [...m, { role: 'user', text, meta: scopeLabel }]);
    setInput('');
    try {
      const r = await api.aiEdit(projectId, scope, text, deck);
      const meta = `${r.mode === 'offline' ? '离线规则模式（非 AI）' : `模型 ${r.model}`} · ${r.ops.length} 项修改${r.rejected.length ? ` · 拒绝 ${r.rejected.length} 项越界操作` : ''}`;
      const rej = r.rejected.length ? `\n已拒绝：${r.rejected.map((x) => x.reason).join('；')}` : '';
      setMsgs((m) => [...m, { role: 'ai', text: r.summary + rej, meta }]);
      // 前端二次校验：越界操作不进入预览（服务端已校验，这里防御被篡改或版本不一致的响应）
      const bad = new Set(checkScope(deck, scope, r.ops).map((v) => v.index));
      if (bad.size) r.ops = r.ops.filter((_, i) => !bad.has(i));
      if (r.ops.length) {
        const pv = applyPatch(deck, r.ops);
        useEditor.getState().setProposal({ ...r, instruction: text, scope, previewDeck: pv.deck, touched: [...new Set([...r.touched, ...pv.touched])] });
        // 预览定位到第一个受影响的页面
        const first = pv.deck.slides.find((s) => pv.touched.includes(s.id) || s.elements.some((e) => pv.touched.includes(e.id)));
        if (first && scope.type === 'deck') useEditor.setState({ slideId: first.id });
      }
    } catch (e) {
      setMsgs((m) => [...m, { role: 'sys', text: `失败：${(e as Error).message}` }]);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ai-scope">
        <div className="small muted" style={{ marginBottom: 6 }}>
          修改范围：<b style={{ color: 'var(--text)' }}>{scopeLabel}</b>
        </div>
        <div className="seg">
          {(['auto', 'element', 'slide', 'deck'] as const).map((m) => (
            <button key={m} className={mode === m ? 'on' : ''} disabled={m === 'element' && !selected.length} onClick={() => setMode(m)}>
              {{ auto: '自动', element: '选中元素', slide: '当前页', deck: '整份' }[m]}
            </button>
          ))}
        </div>
      </div>
      <div className="chat">
        {offline ? (
          <div className="notice">当前未配置模型，处于离线规则模式：只能识别字号、颜色、加粗、对齐、重新排版、套用模板等固定指令，不是 AI 理解。到“模型与流程”页查看配置方法。</div>
        ) : null}
        {msgs.length === 0 ? <div className="msg sys">选中页面或元素后，用自然语言描述要怎么改。修改会先预览，确认后才应用，可随时撤销。</div> : null}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
            {m.meta ? <div className="meta">{m.meta}</div> : null}
          </div>
        ))}
        {busy ? <div className="msg sys">正在生成修改…</div> : null}
        <div ref={end} />
      </div>
      <div className="ai-input">
        <div className="quick">
          {QUICK[type].map((q) => (
            <button key={q} onClick={() => send(q)} disabled={busy}>
              {q}
            </button>
          ))}
        </div>
        <textarea
          className="textarea"
          placeholder={`描述对「${scopeLabel}」的修改…（Enter 发送，Shift+Enter 换行）`}
          value={input}
          disabled={busy}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(input);
            }
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, alignItems: 'center' }}>
          <button className="btn sm ghost" onClick={() => setMsgs([])}>
            清空对话
          </button>
          <button className="btn sm primary" disabled={busy || !input.trim()} onClick={() => send(input)}>
            发送
          </button>
        </div>
      </div>
    </>
  );
}
