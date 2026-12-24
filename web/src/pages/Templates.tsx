import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useIsAdmin } from '../session';
import type { Deck, Template } from '@pptw/core';
import { SlideView } from '../render/SlideView';
import { buildSlideThumbDoc, splitClientSlides } from '../canvas/iframeShell';
import { Icon } from '../components/Icons';
import { Select } from '../components/Select';
import { Modal, confirmDialog, navigate, toast, toastError, useAsync, useWidth } from '../ui';
import { api, type LibraryTemplate } from '../api';
import type { Pipeline, Scenario } from '../api';
import './pages.css';

const COLOR_KEYS: [keyof Template['theme']['colors'], string][] = [
  ['primary', '主色'],
  ['secondary', '辅色'],
  ['accent', '强调色'],
  ['background', '背景'],
  ['surface', '卡片底'],
  ['text', '正文'],
  ['textMuted', '次要文字'],
  ['line', '线条'],
];

const normHex = (v: string) => v.replace('#', '').toUpperCase();
const isHex = (v: string) => /^[0-9A-Fa-f]{6}$/.test(v);

const PAGE_SIZE = 9;

type Scope = 'all' | 'shared' | 'mine';
const inScope = (t: LibraryTemplate, s: Scope) => s === 'all' || (s === 'shared') === (t.shared !== false);

const tplCardPreviewCache = new Map<string, Deck>();

const Cover = React.memo(function Cover({ tpl }: { tpl: Template }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const cacheKey = `${tpl.id}:${tpl.version}`;
  const [visible, setVisible] = useState(() => tplCardPreviewCache.has(cacheKey));
  const [deck, setDeck] = useState<Deck | null>(() => tplCardPreviewCache.get(cacheKey) ?? null);
  const isHtmlTpl = tpl.kind === 'html-canvas' && !!tpl.htmlTemplate?.html;

  const firstHtmlSlideDoc = useMemo(() => {
    if (!isHtmlTpl || !tpl.htmlTemplate?.html) return null;
    const first = splitClientSlides(tpl.htmlTemplate.html)[0] ?? tpl.htmlTemplate.html;
    return buildSlideThumbDoc(first, tpl.htmlTemplate.headCss || '');
  }, [isHtmlTpl, tpl.htmlTemplate?.html, tpl.htmlTemplate?.headCss]);

  // 视口附近才无感触发封面预览拉取，大模板库滑动零卡顿
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '220px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);

  useEffect(() => {
    if (!visible || isHtmlTpl) return;
    if (tplCardPreviewCache.has(cacheKey)) {
      setDeck(tplCardPreviewCache.get(cacheKey)!);
      return;
    }
    let alive = true;
    api.templatePreview(tpl.id).then(
      (d) => {
        tplCardPreviewCache.set(cacheKey, d);
        if (alive) setDeck(d);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [visible, isHtmlTpl, cacheKey, tpl.id]);

  if (isHtmlTpl && firstHtmlSlideDoc && w > 0) {
    const scale = w / 1280;
    return (
      <div className="cover" ref={ref} style={{ position: 'relative', overflow: 'hidden', background: '#fff' }}>
        <iframe
          title={tpl.name}
          sandbox="allow-same-origin"
          srcDoc={firstHtmlSlideDoc}
          style={{
            width: 1280,
            height: 720,
            border: 'none',
            position: 'absolute',
            top: 0,
            left: 0,
            transformOrigin: 'top left',
            transform: `scale(${scale})`,
            pointerEvents: 'none',
          }}
        />
      </div>
    );
  }

  return (
    <div className="cover" ref={ref}>
      {deck && deck.slides[0] && w > 0 ? (
        <SlideView deck={deck} slide={deck.slides[0]} index={0} width={w} />
      ) : (
        <div className="tpl-cover-skel" />
      )}
    </div>
  );
});

export function Templates() {
  const tpls = useAsync(() => api.templates(), []);
  const scen = useAsync(() => api.scenarios(), []);
  const pipes = useAsync(() => api.pipelines(), []);
  const [scope, setScope] = useState<Scope>('all');
  const [cat, setCat] = useState('全部');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [blankTpl, setBlankTpl] = useState<Template | null>(null);
  const [blankTitle, setBlankTitle] = useState('');
  const [blankBusy, setBlankBusy] = useState(false);
  const [ctx, setCtx] = useState<{ tpl: LibraryTemplate; x: number; y: number } | null>(null);
  const [copying, setCopying] = useState<LibraryTemplate | null>(null);
  const [pushing, setPushing] = useState<LibraryTemplate | null>(null);
  const isAdmin = useIsAdmin();
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtx(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctx]);

  const setShared = async (tpl: LibraryTemplate, shared: boolean) => {
    setCtx(null);
    if (!shared && !(await confirmDialog({ title: '下架这个默认模板？', message: `其他人不能再选「${tpl.name}」，已经用它做的演示不受影响。它会放进你的模板，随时可以重新设为默认。`, confirmText: '下架' }))) return;
    try {
      await api.shareTemplate(tpl.id, shared);
      toast(shared ? '已设为默认模板，所有人都能用' : '已下架，现在只有你自己可见');
      tpls.reload();
    } catch (e) {
      toastError(e);
    }
  };

  const startAiWithTemplate = (tpl: Template) => {
    setCtx(null);
    setOpenId(null);
    navigate(`/new?template=${encodeURIComponent(tpl.id)}`);
  };

  const openBlankModal = (tpl: Template) => {
    setCtx(null);
    setOpenId(null);
    setBlankTitle('');
    setBlankTpl(tpl);
  };

  const createBlankWithTemplate = async () => {
    if (!blankTpl || blankBusy) return;
    setBlankBusy(true);
    try {
      const p = await api.createBlank(blankTitle.trim() || `${blankTpl.name}`, blankTpl.id);
      setBlankTpl(null);
      navigate(`/p/${p.id}`);
    } catch (e) {
      toastError(e);
    } finally {
      setBlankBusy(false);
    }
  };

  const removeFromList = async (tpl: Template) => {
    setCtx(null);
    const ok = await confirmDialog({
      title: tpl.builtin ? '恢复内置默认模板' : '删除模板',
      message: tpl.builtin ? `确定将「${tpl.name}」恢复为内置默认版本？` : `确定删除自定义模板「${tpl.name}」？此操作不可恢复。`,
      confirmText: tpl.builtin ? '确认恢复' : '确认删除',
    });
    if (!ok) return;
    try {
      const r = await api.deleteTemplate(tpl.id);
      if (r.result === 'not-found') {
        toast('该内置模板已是默认版本');
        return;
      }
      toast(r.result === 'reverted' ? '已恢复默认' : '已删除');
      tpls.reload();
    } catch (e) {
      toastError(e);
    }
  };

  const deferredQ = useDeferredValue(q);
  const every = tpls.data ?? [];
  const list = useMemo(() => every.filter((t) => inScope(t, scope)), [every, scope]);
  const defaults = useMemo(() => every.filter((t) => t.shared), [every]);
  const cats = useMemo(() => ['全部', ...Array.from(new Set(list.map((t) => t.category)))], [list]);
  const shown = useMemo(() => {
    const kw = deferredQ.trim().toLowerCase();
    return list.filter((t) => {
      if (cat !== '全部' && t.category !== cat) return false;
      if (kw && !t.name.toLowerCase().includes(kw) && !t.description.toLowerCase().includes(kw) && !t.tags.some((g) => g.toLowerCase().includes(kw))) return false;
      return true;
    });
  }, [list, cat, deferredQ]);

  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [scope, cat, q]);

  const hasMore = limit < shown.length;
  // 底部哨兵：向下滚动靠近底部时自动无感加载下一批模板
  useEffect(() => {
    if (!hasMore || !sentinelRef.current) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setLimit((n) => n + PAGE_SIZE);
      },
      { rootMargin: '260px 0px' },
    );
    io.observe(sentinelRef.current);
    return () => io.disconnect();
  }, [hasMore, shown.length]);

  const visibleItems = shown.slice(0, limit);
  const opened = every.find((t) => t.id === openId);

  return (
    <div className="container">
      <div className="page-title">
        <span className="page-title-ico">
          <Icon name="navTemplates" size={18} />
        </span>
        <div className="page-title-group">
          <h1>企业模板中心</h1>
          <span className="desc">默认模板所有人可用，由管理员维护；自己导入、复制或从画布保存的，只有自己可见</span>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={() => setImporting(true)}>
            <Icon name="upload" size={14} />
            导入模板
          </button>
        </div>
      </div>

      <div className="tpl-toolbar">
        <div className="seg tpl-scope">
          {([['all', '全部'], ['shared', '默认模板'], ['mine', '我的模板']] as const).map(([k, label]) => (
            <button key={k} type="button" className={scope === k ? 'on' : ''} aria-pressed={scope === k} onClick={() => { setScope(k); setCat('全部'); }}>
              {label} {every.filter((t) => inScope(t, k)).length}
            </button>
          ))}
        </div>
        <div className="chips">
          {cats.map((c) => (
            <button key={c} className={`chip ${cat === c ? 'active' : ''}`} onClick={() => setCat(c)}>
              {c === '全部' ? '全部分类' : c}
              {c === '全部' ? '' : ` ${list.filter((t) => t.category === c).length}`}
            </button>
          ))}
        </div>
        <div style={{ width: 220 }}>
          <div className="input-icon-wrap">
            <Icon name="search" size={13} className="input-lead-ico" />
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索模板名称或标签…" style={{ height: 30, fontSize: 12 }} />
            {q ? (
              <button type="button" className="input-clear-btn" onClick={() => setQ('')} title="清空搜索">
                <Icon name="x" size={12} />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {tpls.error ? <div className="err">{tpls.error.message}</div> : null}
      {tpls.loading && !tpls.data ? <div className="empty">加载中…</div> : null}
      <div className="grid tpl-grid">
        {visibleItems.map((t) => (
          <div
            key={t.id}
            className={`tpl-item ${ctx?.tpl.id === t.id ? 'ctx-open' : ''}`}
            onClick={() => setOpenId(t.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const x = Math.min(e.clientX, window.innerWidth - 230);
              const y = Math.min(e.clientY, window.innerHeight - 330);
              setCtx({ tpl: t, x: Math.max(8, x), y: Math.max(8, y) });
            }}
            data-id={t.id}
          >
            <Cover tpl={t} />
            <div className="info">
              <h3>
                {t.name}
                <span className={`tag ${t.builtin ? '' : 'brand'}`}>
                  {t.kind === 'html-canvas'
                    ? `直出母版 · ${t.htmlTemplate?.slideCount ?? 1} 页`
                    : t.kind === 'native-pptx'
                      ? `原生 PPTX · ${t.nativeSlides?.length ?? 0} 页`
                      : t.builtin
                        ? '内置'
                        : '自定义'}
                </span>
                <span className={`tag ${t.shared ? 'ok' : ''}`}>{t.shared ? '默认' : t.retired ? '已下架' : '我的'}</span>
                {t.builtin && t.version > 1 ? <span className="tag warn">已修改</span> : null}
                <span className="faint small" style={{ marginLeft: 'auto', fontWeight: 400 }}>v{t.version}</span>
              </h3>
              <p>{t.description}</p>
              <div className="tags">
                <span className="tag ok">{t.category}</span>
                {t.tags.map((g) => (
                  <span key={g} className="tag">{g}</span>
                ))}
              </div>
            </div>
          </div>
        ))}

        {/* 虚线占位新增模板卡片 */}
        {!tpls.loading ? (
          <div
            role="button"
            tabIndex={0}
            className="ghost-add-card"
            onClick={() => setImporting(true)}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setImporting(true)}
          >
            <span className="ghost-add-circle">
              <Icon name="plus" size={20} />
            </span>
            <div className="ghost-add-title">导入新 PPTX 模板</div>
            <div className="ghost-add-sub">上传 16:9 .pptx / .potx 原生底包，完整保留版式与素材</div>
          </div>
        ) : null}
      </div>

      {hasMore ? (
        <div ref={sentinelRef} className="tpl-load-sentinel">
          正在无感加载更多模板（已加载 {visibleItems.length} / {shown.length}）…
        </div>
      ) : null}
      {!tpls.loading && shown.length === 0 && list.length > 0 ? <div className="empty">没有匹配的模板</div> : null}
      {scope === 'mine' && tpls.data && list.length === 0 ? <div className="empty">还没有自己的模板。可以导入 PPTX，在默认模板上点右键复制一份，或在画布顶部点“存为模板”。</div> : null}
      {opened ? (
        <TemplateDetail
          key={opened.id}
          tpl={opened}
          scenarios={scen.data ?? []}
          pipelines={pipes.data ?? []}
          onClose={() => setOpenId(null)}
          onUseAi={() => startAiWithTemplate(opened)}
          onUseBlank={() => openBlankModal(opened)}
          onChanged={(id) => {
            tpls.reload();
            if (id === null) setOpenId(null);
            else setOpenId(id);
          }}
        />
      ) : null}
      {ctx ? (
        <div
          className="tpl-ctx-menu"
          style={{ left: ctx.x, top: ctx.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="tpl-ctx-head">{ctx.tpl.name}</div>
          <button type="button" className="tpl-ctx-item primary" onClick={() => startAiWithTemplate(ctx.tpl)}>
            <Icon name="sparkles" size={14} />
            用此模板 AI 生成 PPT
          </button>
          <button type="button" className="tpl-ctx-item" onClick={() => openBlankModal(ctx.tpl)}>
            <Icon name="slides" size={14} />
            用此模板新建空白 PPT
          </button>
          <button type="button" className="tpl-ctx-item" onClick={() => { setOpenId(ctx.tpl.id); setCtx(null); }}>
            <Icon name="layout" size={14} />
            查看模板详情与素材
          </button>
          {ctx.tpl.kind === 'native-pptx' ? (
            <a className="tpl-ctx-item" href={api.templateSourceUrl(ctx.tpl.id)} download onClick={() => setCtx(null)}>
              <Icon name="download" size={14} />
              下载原 PPTX 底包
            </a>
          ) : null}
          <button type="button" className="tpl-ctx-item" onClick={() => { setCopying(ctx.tpl); setCtx(null); }}>
            <Icon name="copy" size={14} />
            复制到我的模板
          </button>
          {isAdmin ? (
            <>
              <div className="tpl-ctx-sep" />
              {!ctx.tpl.shared && defaults.length ? (
                <button type="button" className="tpl-ctx-item" onClick={() => { setPushing(ctx.tpl); setCtx(null); }}>
                  <Icon name="arrowUp" size={14} />
                  用它更新默认模板
                </button>
              ) : null}
              <button type="button" className="tpl-ctx-item" onClick={() => void setShared(ctx.tpl, !ctx.tpl.shared)}>
                <Icon name={ctx.tpl.shared ? 'eyeOff' : 'users'} size={14} />
                {ctx.tpl.shared ? '下架这个默认模板' : '设为默认模板，所有人可用'}
              </button>
            </>
          ) : null}
          {!ctx.tpl.builtin && ctx.tpl.canEdit ? (
            <>
              <div className="tpl-ctx-sep" />
              <button type="button" className="tpl-ctx-item danger" onClick={() => removeFromList(ctx.tpl)}>
                <Icon name="trash" size={14} />
                删除模板
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {blankTpl ? (
        <Modal
          title="基于模板新建空白演示"
          icon="slides"
          onClose={() => setBlankTpl(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setBlankTpl(null)}><Icon name="x" size={13} />取消</button>
              <button type="button" className="btn primary" disabled={blankBusy} onClick={createBlankWithTemplate}><Icon name="check" size={13} />{blankBusy ? '创建中…' : '创建并进入工作台'}</button>
            </>
          }
        >
          <div className="field">
            <label><Icon name="layout" size={13} />使用模板</label>
            <div className="input" style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--panel-muted)' }}>
              <span className="tag brand">{blankTpl.kind === 'native-pptx' ? '原生 PPTX' : '模板'}</span>
              <span>{blankTpl.name}</span>
            </div>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label><Icon name="type" size={13} />演示标题</label>
            <input
              className="input"
              autoFocus
              placeholder={`未命名（默认：${blankTpl.name}）`}
              value={blankTitle}
              onChange={(e) => setBlankTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && createBlankWithTemplate()}
            />
          </div>
        </Modal>
      ) : null}
      {importing ? (
        <ImportModal
          templates={every}
          onClose={() => setImporting(false)}
          onDone={(t) => {
            setImporting(false);
            tpls.reload();
            setScope('all');
            setCat('全部');
            setOpenId(t.id);
          }}
        />
      ) : null}
      {copying ? (
        <CopyModal
          base={copying}
          onClose={() => setCopying(null)}
          onDone={() => {
            setCopying(null);
            setScope('mine');
            setCat('全部');
            tpls.reload();
          }}
        />
      ) : null}
      {pushing ? (
        <PushModal
          tpl={pushing}
          defaults={defaults}
          onClose={() => setPushing(null)}
          onDone={() => {
            setPushing(null);
            setScope('shared');
            setCat('全部');
            tpls.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function Multi({ options, value, onChange }: { options: { id: string; name: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  const known = new Set(options.map((o) => o.id));
  const all = [...options, ...value.filter((v) => !known.has(v)).map((v) => ({ id: v, name: v }))];
  return (
    <div className="multi">
      {all.map((o) => (
        <button key={o.id} type="button" className={`chip ${value.includes(o.id) ? 'active' : ''}`} onClick={() => onChange(value.includes(o.id) ? value.filter((x) => x !== o.id) : [...value, o.id])}>
          {o.name}
        </button>
      ))}
    </div>
  );
}

function TemplateDetail({
  tpl,
  scenarios,
  pipelines,
  onClose,
  onUseAi,
  onUseBlank,
  onChanged,
}: {
  tpl: LibraryTemplate;
  scenarios: Scenario[];
  pipelines: Pipeline[];
  onClose: () => void;
  onUseAi: () => void;
  onUseBlank: () => void;
  onChanged: (id: string | null) => void;
}) {
  const [t, setT] = useState<Template>(() => JSON.parse(JSON.stringify(tpl)));
  const [deck, setDeck] = useState<Deck | null>(null);
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saveAs, setSaveAs] = useState(false);
  const [previewTab, setPreviewTab] = useState<'slides' | 'media'>('slides');
  const isNative = t.kind === 'native-pptx';
  const isHtmlTpl = t.kind === 'html-canvas' && !!t.htmlTemplate?.html;
  const htmlTplSlides = useMemo(
    () => (isHtmlTpl && t.htmlTemplate?.html ? splitClientSlides(t.htmlTemplate.html) : []),
    [isHtmlTpl, t.htmlTemplate?.html],
  );
  const dirty = JSON.stringify(t) !== JSON.stringify(tpl);
  const styleChanged = JSON.stringify(t.style) !== JSON.stringify(tpl.style);
  const canDelete = !!tpl.canEdit; // 默认模板只有管理员能改和删。内置模板：删除用户覆盖版本即恢复默认；无覆盖时服务端返回 not-found

  useEffect(() => {
    if (isHtmlTpl) return;
    let alive = true;
    api.templatePreview(tpl.id).then((d) => alive && setDeck(d), toastError);
    return () => {
      alive = false;
    };
  }, [isHtmlTpl, tpl.id, tpl.version, rev]);

  const footerIdx = t.master.elements.findIndex((e) => e.role === 'footer');
  const footerText = footerIdx >= 0 ? ((t.master.elements[footerIdx] as { text?: string }).text ?? '') : '';
  const set = (p: Partial<Template>) => setT((x) => ({ ...x, ...p }));
  const setColor = (k: keyof Template['theme']['colors'], v: string) => setT((x) => ({ ...x, theme: { ...x.theme, colors: { ...x.theme.colors, [k]: normHex(v) } } }));
  const setStyle = (p: Partial<Template['style']>) => setT((x) => ({ ...x, style: { ...x.style, ...p } }));
  const setFooter = (text: string) =>
    setT((x) => ({ ...x, master: { ...x.master, elements: x.master.elements.map((e, i) => (i === footerIdx ? ({ ...e, text } as typeof e) : e)) } }));

  // 实时预览：主题 + 页脚即时生效；版式风格需保存后重新生成
  const liveDeck = useMemo<Deck | null>(() => {
    if (!deck) return null;
    const master = deck.master ? { ...deck.master, elements: deck.master.elements.map((e) => (e.role === 'footer' ? ({ ...e, text: footerText } as typeof e) : e)) } : deck.master;
    return { ...deck, theme: t.theme, master };
  }, [deck, t.theme, footerText]);

  const validate = (): boolean => {
    if (!t.name.trim()) return toastError(new Error('请填写模板名称')), false;
    for (const [k, label] of COLOR_KEYS) if (!isHex(t.theme.colors[k])) return toastError(new Error(`「${label}」不是有效的 6 位十六进制颜色`)), false;
    return true;
  };
  const save = async () => {
    if (!validate()) return;
    setBusy(true);
    try {
      const saved = await api.saveTemplate(t);
      toast(`已保存为 v${saved.version}`);
      onChanged(saved.id);
      setT(JSON.parse(JSON.stringify(saved)));
      setRev((r) => r + 1);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: tpl.builtin ? '恢复内置默认模板' : '删除模板',
      message: tpl.builtin ? `确定将「${tpl.name}」恢复为内置默认版本？当前自定义修改将丢失。` : `确定删除自定义模板「${tpl.name}」？此操作不可恢复。`,
      confirmText: tpl.builtin ? '确认恢复' : '确认删除',
    });
    if (!ok) return;
    try {
      const r = await api.deleteTemplate(tpl.id);
      if (r.result === 'not-found') {
        toast('该内置模板没有被修改过，已是默认版本');
        return;
      }
      toast(r.result === 'reverted' ? '已恢复默认' : '已删除');
      onChanged(r.result === 'deleted' ? null : tpl.id);
      if (r.result === 'reverted') onClose();
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <>
      <Modal
        wide
        icon="layout"
        onClose={onClose}
        title={
          <span>
            {tpl.name} <span className="faint small" style={{ fontWeight: 400 }}>v{tpl.version} · {tpl.shared ? '默认模板，所有人可用' : tpl.retired ? '已下架' : '我的模板，只有自己可见'}{tpl.updatedAt ? ` · 更新于 ${tpl.updatedAt.slice(0, 16).replace('T', ' ')}` : ''}</span>
          </span>
        }
        footer={
          <>
            {canDelete ? (
              <button className="btn danger" style={{ marginRight: 'auto' }} onClick={remove}>
                <Icon name="trash" size={13} />
                {tpl.builtin ? '恢复默认' : '删除'}
              </button>
            ) : null}
            {isNative ? (
              <a className="btn" href={api.templateSourceUrl(tpl.id)} download><Icon name="download" size={13} />下载原 PPTX 底包</a>
            ) : (
              <a className="btn" href={`/api/templates/${tpl.id}/export`} download><Icon name="download" size={13} />导出 JSON</a>
            )}
            <button className="btn" onClick={() => setSaveAs(true)}><Icon name="copy" size={13} />复制到我的模板</button>
            <button type="button" className="btn" onClick={onUseBlank}><Icon name="slides" size={13} />新建空白</button>
            <button type="button" className="btn primary" onClick={onUseAi}><Icon name="sparkles" size={13} />用此模板 AI 生成</button>
            {tpl.canEdit ? <button className="btn" disabled={!dirty || busy} onClick={save}><Icon name="save" size={13} />{isNative ? '保存基本信息' : '保存为新版本'}</button> : null}
          </>
        }
      >
        <div className="tpl-detail">
          <div className="form">
            <h4>基本信息</h4>
            <div className="field"><label><Icon name="type" size={13} />名称</label><input className="input" value={t.name} onChange={(e) => set({ name: e.target.value })} /></div>
            <div className="row">
              <div className="field"><label><Icon name="folder" size={13} />分类</label><input className="input" value={t.category} list="tpl-cats" onChange={(e) => set({ category: e.target.value })} />
                <datalist id="tpl-cats">{['行业', '风格', '场景', '导入', '自定义'].map((c) => <option key={c} value={c} />)}</datalist></div>
              <div className="field"><label><Icon name="tag" size={13} />标签（逗号分隔）</label><input className="input" value={t.tags.join(',')} onChange={(e) => set({ tags: e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean) })} /></div>
            </div>
            <div className="field"><label><Icon name="fileText" size={13} />描述</label><textarea className="textarea" style={{ minHeight: 54 }} value={t.description} onChange={(e) => set({ description: e.target.value })} /></div>
            <div className="field"><label><Icon name="compass" size={13} />适用场景</label><Multi options={scenarios.map((s) => ({ id: s.id, name: s.name }))} value={t.scenarios} onChange={(v) => set({ scenarios: v })} /></div>
            <div className="field"><label><Icon name="workflow" size={13} />推荐生成流程</label><Multi options={pipelines.map((p) => ({ id: p.id, name: p.name }))} value={t.pipelines ?? []} onChange={(v) => set({ pipelines: v })} /></div>

            <h4>{isNative ? '主题色参考（底包配色由原 PPTX 定义）' : '主题色'}</h4>
            <div className="color-grid">
              {COLOR_KEYS.map(([k, label]) => (
                <div key={k} className="color-item">
                  <span>{label}</span>
                  <input type="color" disabled={isNative} value={`#${isHex(t.theme.colors[k]) ? t.theme.colors[k] : '000000'}`} onChange={(e) => setColor(k, e.target.value)} aria-label={label} />
                  <input className="input" disabled={isNative} value={t.theme.colors[k]} maxLength={7} onChange={(e) => setColor(k, e.target.value)} style={isHex(t.theme.colors[k]) ? undefined : { borderColor: 'var(--danger)' }} />
                </div>
              ))}
            </div>

            <h4>{isNative ? '字体参考' : '字体'}</h4>
            <div className="row">
              <div className="field"><label><Icon name="type" size={13} />标题字体</label><input className="input" disabled={isNative} value={t.theme.fonts.heading} onChange={(e) => set({ theme: { ...t.theme, fonts: { ...t.theme.fonts, heading: e.target.value } } })} /></div>
              <div className="field"><label><Icon name="type" size={13} />正文字体</label><input className="input" disabled={isNative} value={t.theme.fonts.body} onChange={(e) => set({ theme: { ...t.theme, fonts: { ...t.theme.fonts, body: e.target.value } } })} /></div>
            </div>

            {isNative ? (
              <div className="notice info" style={{ marginTop: 10, lineHeight: 1.6 }}>
                该模板为<b>原生 PPTX 底包</b>（共 {t.nativeSlides?.length ?? 0} 页真实版式、{t.mediaAssets?.length ?? 0} 项媒体素材）。生成与导出时直接克隆原 PPTX 页面并差量回写，原模板 3D 背景、渐变、投影、Logo 与原生图表将完整保留。
              </div>
            ) : (
              <>
                <h4>版式风格</h4>
                <div className="row">
                  <div className="field"><label><Icon name="sparkles" size={13} />标题强调</label>
                    <Select
                      value={t.style.titleAccent}
                      onChange={(v) => setStyle({ titleAccent: v as Template['style']['titleAccent'] })}
                      options={[
                        { value: 'bar', label: '竖条' },
                        { value: 'slant', label: '斜切块' },
                        { value: 'dot', label: '圆点' },
                        { value: 'none', label: '无' },
                      ]}
                    /></div>
                  <div className="field"><label><Icon name="palette" size={13} />标题颜色</label>
                    <Select
                      value={t.style.titleColor}
                      onChange={(v) => setStyle({ titleColor: v as Template['style']['titleColor'] })}
                      options={[
                        { value: 'text', label: '正文色' },
                        { value: 'primary', label: '主色' },
                      ]}
                    /></div>
                </div>
                <div className="row">
                  <div className="field"><label><Icon name="slides" size={13} />封面样式</label>
                    <Select
                      value={t.style.coverStyle}
                      onChange={(v) => setStyle({ coverStyle: v as Template['style']['coverStyle'] })}
                      options={[
                        { value: 'split', label: '左右分栏' },
                        { value: 'band', label: '横幅' },
                        { value: 'minimal', label: '极简' },
                        { value: 'full', label: '整页铺色' },
                      ]}
                    /></div>
                  <div className="field"><label><Icon name="layers" size={13} />章节页样式</label>
                    <Select
                      value={t.style.sectionStyle}
                      onChange={(v) => setStyle({ sectionStyle: v as Template['style']['sectionStyle'] })}
                      options={[
                        { value: 'primary', label: '主色底' },
                        { value: 'tint', label: '浅色底' },
                        { value: 'minimal', label: '极简' },
                      ]}
                    /></div>
                </div>
                <div className="row">
                  <div className="field"><label><Icon name="layout" size={13} />卡片样式</label>
                    <Select
                      value={t.style.cardStyle}
                      onChange={(v) => setStyle({ cardStyle: v as Template['style']['cardStyle'] })}
                      options={[
                        { value: 'filled', label: '填充' },
                        { value: 'outline', label: '描边' },
                      ]}
                    /></div>
                  <div className="field"><label><Icon name="sliders" size={13} />卡片圆角（0–40px）</label>
                    <input className="input" type="number" min={0} max={40} value={t.style.cardRadius} onChange={(e) => setStyle({ cardRadius: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} /></div>
                </div>

                <h4>母版页脚</h4>
                {footerIdx >= 0 ? (
                  <div className="field"><label><Icon name="fileText" size={13} />页脚文字（母版 footer 元素）</label><input className="input" value={footerText} onChange={(e) => setFooter(e.target.value)} /></div>
                ) : (
                  <div className="muted small">该模板母版中没有页脚元素。</div>
                )}
              </>
            )}
          </div>

          <div className="previews">
            {isHtmlTpl ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <div className="seg">
                    <button className={previewTab === 'slides' ? 'on' : ''} onClick={() => setPreviewTab('slides')}>
                      直出母版页面 ({htmlTplSlides.length})
                    </button>
                    <button className={previewTab === 'media' ? 'on' : ''} onClick={() => setPreviewTab('media')}>
                      母版素材 ({t.mediaAssets?.length ?? 0})
                    </button>
                  </div>
                  <span className="small muted">在首页输入 @ 选用此模板，AI 将继承封面与内页视觉规范</span>
                </div>
                {previewTab === 'media' ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 10 }}>
                    {(t.mediaAssets ?? []).map((m) => (
                      <div key={m.url} className="card" style={{ padding: 6, boxShadow: 'none' }}>
                        <img src={m.url} alt={m.name} style={{ width: '100%', height: 76, objectFit: 'contain', background: 'var(--panel-muted)', borderRadius: 4, display: 'block' }} />
                        <div className="small faint" style={{ marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={m.name}>{m.name}</div>
                      </div>
                    ))}
                    {!t.mediaAssets?.length ? <div className="muted small">该模板无独立图片素材</div> : null}
                  </div>
                ) : (
                  <div className="thumb-grid">
                    {htmlTplSlides.map((sHtml, i) => (
                      <div key={i} className="th" style={{ overflow: 'hidden' }}>
                        <div style={{ position: 'relative', width: 240, height: 135, overflow: 'hidden', background: '#fff' }}>
                          <iframe
                            title={`模板第 ${i + 1} 页`}
                            sandbox="allow-same-origin"
                            srcDoc={buildSlideThumbDoc(sHtml, t.htmlTemplate?.headCss || '')}
                            style={{
                              width: 1280,
                              height: 720,
                              border: 'none',
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              transformOrigin: 'top left',
                              transform: `scale(${240 / 1280})`,
                              pointerEvents: 'none',
                            }}
                          />
                        </div>
                        <div style={{ padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 6, borderTop: '1px solid var(--line)', lineHeight: 1.3 }}>
                          <span className="small">第 {i + 1} 页</span>
                          <span className="tag brand" style={{ height: 18, fontSize: 10 }}>{i === 0 ? '封面' : '内页'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : isNative ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div className="seg">
                  <button className={previewTab === 'slides' ? 'on' : ''} onClick={() => setPreviewTab('slides')}>
                    原模板页面 ({t.nativeSlides?.length ?? 0})
                  </button>
                  <button className={previewTab === 'media' ? 'on' : ''} onClick={() => setPreviewTab('media')}>
                    提取素材库 ({t.mediaAssets?.length ?? 0})
                  </button>
                </div>
                <span className="small muted">AI 生成时按页型自动挑选并填槽</span>
              </div>
            ) : (
              <div className="small muted" style={{ marginBottom: 8 }}>
                预览（{liveDeck?.slides.length ?? 0} 页示例内容）：主题色、字体、页脚修改会即时反映；
                {styleChanged ? <b style={{ color: 'var(--warn)' }}> 版式风格已修改，保存后才会重新生成预览。</b> : '版式风格（封面/卡片/标题样式）保存后重新生成预览。'}
              </div>
            )}
            {isHtmlTpl ? null : isNative && previewTab === 'media' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 10 }}>
                {(t.mediaAssets ?? []).map((m) => (
                  <div key={m.url} className="card" style={{ padding: 6, boxShadow: 'none' }}>
                    <img src={m.url} alt={m.name} style={{ width: '100%', height: 76, objectFit: 'contain', background: 'var(--panel-muted)', borderRadius: 4, display: 'block' }} />
                    <div className="small faint" style={{ marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={m.name}>{m.name}</div>
                  </div>
                ))}
                {!t.mediaAssets?.length ? <div className="muted small">该模板无提取图片素材</div> : null}
              </div>
            ) : (
              <div className="thumb-grid">
                {liveDeck ? liveDeck.slides.map((s, i) => {
                  const ns = t.nativeSlides?.[i];
                  return (
                    <div key={s.id} className="th">
                      <SlideView deck={liveDeck} slide={s} index={i} width={240} />
                      {ns ? (
                        <div style={{ padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 6, borderTop: '1px solid var(--line)', lineHeight: 1.3 }}>
                          <span className="small" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={ns.name}>{ns.name}</span>
                          <span className="tag brand" style={{ height: 18, fontSize: 10 }}>{ns.archetype}</span>
                          <span className="faint" style={{ fontSize: 10 }}>{ns.slots.length}槽</span>
                        </div>
                      ) : null}
                    </div>
                  );
                }) : (
                  [0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="th thumb-skel-card" style={{ animationDelay: `${idx * 0.1}s` }}>
                      <div className="thumb-skel-stage" />
                      <div className="thumb-skel-meta"><span /></div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </Modal>
      {saveAs ? (
        <CopyModal
          base={tpl}
          edited={dirty ? t : undefined}
          onClose={() => setSaveAs(false)}
          onDone={(n) => {
            setSaveAs(false);
            onChanged(n.id);
          }}
        />
      ) : null}
    </>
  );
}

/** 复制成自己的模板；详情里改到一半的内容一起带过去 */
function CopyModal({ base, edited, onClose, onDone }: { base: LibraryTemplate; edited?: Template; onClose: () => void; onDone: (t: Template) => void }) {
  const [name, setName] = useState(`${(edited ?? base).name.slice(0, 36)}（副本）`);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      let n: Template = await api.copyTemplate(base.id, name.trim());
      if (edited) {
        const mine = JSON.parse(JSON.stringify(edited).split(`/assets/tpl-${base.id}/`).join(`/assets/tpl-${n.id}/`)) as Template;
        n = await api.saveTemplate({ ...mine, id: n.id, name: n.name, sourcePptx: n.sourcePptx });
      }
      toast(`已放进我的模板：「${n.name}」`);
      onDone(n);
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal title="复制到我的模板" icon="copy" onClose={onClose} footer={<><button className="btn" onClick={onClose}><Icon name="x" size={13} />取消</button><button className="btn primary" disabled={!name.trim() || busy} onClick={go}><Icon name="copy" size={13} />{busy ? '复制中…' : '复制'}</button></>}>
      <div className="field"><label><Icon name="type" size={13} />模板名称</label><input className="input" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void go()} /></div>
      <div className="muted small">只有你自己能看到和修改，原模板不受影响。</div>
    </Modal>
  );
}

/** 管理员：用自己的模板更新一个默认模板 */
function PushModal({ tpl, defaults, onClose, onDone }: { tpl: LibraryTemplate; defaults: LibraryTemplate[]; onClose: () => void; onDone: () => void }) {
  // 副本通常是从同名的默认模板改出来的，先替用户选好
  const [target, setTarget] = useState(() => (defaults.find((d) => tpl.name.startsWith(d.name)) ?? defaults[0]).id);
  const [busy, setBusy] = useState(false);
  const old = defaults.find((d) => d.id === target);
  const go = async () => {
    setBusy(true);
    try {
      const n = await api.replaceTemplate(tpl.id, target);
      toast(`已更新「${n.name}」，所有人现在用的都是新版`);
      onDone();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal title="更新默认模板" icon="arrowUp" onClose={onClose} footer={<><button className="btn" onClick={onClose}><Icon name="x" size={13} />取消</button><button className="btn primary" disabled={busy} onClick={go}><Icon name="arrowUp" size={13} />{busy ? '更新中…' : '更新给所有人'}</button></>}>
      <div className="field"><label><Icon name="layout" size={13} />要更新哪个默认模板</label><Select value={target} onChange={setTarget} searchable={defaults.length > 8} options={defaults.map((d) => ({ value: d.id, label: d.name }))} /></div>
      <div className="tpl-push">
        <figure>{old ? <Cover key={old.id} tpl={old} /> : null}<figcaption>现在的</figcaption></figure>
        <Icon name="chevronRight" size={18} />
        <figure><Cover tpl={tpl} /><figcaption>更新后</figcaption></figure>
      </div>
      <div className="muted small">沿用「{old?.name}」的名称和分类，所有人马上用到新版。旧版会下架放进你的模板，已经用它做的演示不受影响。</div>
    </Modal>
  );
}

function ImportModal({ templates, onClose, onDone }: { templates: Template[]; onClose: () => void; onDone: (t: Template) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'native' | 'theme-only'>('native');
  const [base, setBase] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const isPptx = !!file && /\.(pptx|potx)$/i.test(file.name);
  const go = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const t = await api.importTemplate(file, isPptx ? { name, mode, baseTemplateId: base } : {});
      toast(t.notice ? `已导入「${t.name}」：${t.notice}` : `已导入模板「${t.name}」`);
      onDone(t);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="导入模板" icon="upload" onClose={onClose} footer={<><button className="btn" onClick={onClose}><Icon name="x" size={13} />取消</button><button className="btn primary" disabled={!file || busy} onClick={go}><Icon name="upload" size={13} />{busy ? '解析导入中…' : '导入'}</button></>}>
      <div className="notice info" style={{ marginBottom: 14, lineHeight: 1.7 }}>
        <b>.pptx / .potx（推荐 · 原生底包模式）</b>：完整保留原 PPTX 文件，自动提取全部 16:9 页面版式、背景图、Logo、渐变/阴影、配图素材与内容槽位，供 AI 直接选页填槽并无损导出。<br />
        <b>.json 模板包</b>：由「导出 JSON」得到，还原规则模板（同 ID 升版本覆盖）。
      </div>
      <div className="field">
        <label><Icon name="paperclip" size={13} />选择文件</label>
        <input ref={input} type="file" accept=".json,.pptx,.potx" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !name) setName(f.name.replace(/\.[^.]+$/, '')); }} />
      </div>
      {isPptx ? (
        <>
          <div className="field"><label><Icon name="type" size={13} />新模板名称</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field">
            <label><Icon name="sliders" size={13} />导入模式</label>
            <div className="seg">
              <button type="button" className={mode === 'native' ? 'on' : ''} onClick={() => setMode('native')}>原生 PPTX 底包（完整保留版式与素材）</button>
              <button type="button" className={mode === 'theme-only' ? 'on' : ''} onClick={() => setMode('theme-only')}>仅提取配色与字体</button>
            </div>
          </div>
          {mode === 'theme-only' ? (
            <div className="field"><label><Icon name="layout" size={13} />基础模板（决定版式风格）</label>
              <Select
                value={base}
                onChange={(v) => setBase(v)}
                options={templates.filter((t) => t.kind !== 'native-pptx').map((t) => ({ value: t.id, label: t.name }))}
              /></div>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
