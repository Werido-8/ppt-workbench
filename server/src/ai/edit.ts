/**
 * AI 精准修改：根据用户选中的范围（整份 / 页面 / 元素）生成增量 Patch。
 * 关键保证：
 *  1. 模型只看到并只能修改范围内对象（checkScope 校验，越界操作被拒绝并告知用户）；
 *  2. 返回的是 Patch 而不是新文档，前端先预览、确认后才应用，可撤销；
 *  3. 页面重排由版式引擎计算几何，模型只给内容。
 */
import type { Deck, EditScope, PatchOp, Slide, SlideContent, SlideElement, Template, TextElement } from '@pptw/core';
import { LAYOUT_IDS, applyPatch, checkScope, contentFromSlide, fitFontSize, layoutSlide, measureOverflow, newId, userElements, validateDeck, validateElement } from '@pptw/core';
import { chatJson, getLlm, type ChatMessage, type LlmClient } from '../llm';
import { templatesForProject } from '../access';
import { getFallbackTemplate, getTemplate } from '../registry';
import { CONTENT_RULES, LAYOUT_GUIDE, SLIDE_SCHEMA, skillBlock } from '../gen/prompts';
import { fillSingleNativeSlide, formatNativeCatalog, matchTemplateSlide } from '../gen/nativeFill';
import { offlineEdit } from './offlineEdit';

export interface EditAttachment {
  filename: string;
  kind: 'image' | 'text';
  url?: string;
  excerpt?: string;
}

export interface EditRequest {
  projectId?: string;
  deck: Deck;
  scope: EditScope;
  instruction: string;
  assets?: { url: string; filename: string }[];
  attachments?: EditAttachment[];
  skills?: string[];
}

export interface EditProposal {
  summary: string;
  ops: PatchOp[];
  rejected: { op: string; reason: string }[];
  mode: 'llm' | 'offline';
  model?: string;
  touched: string[];
}

type AiOp =
  | PatchOp
  | { op: 'relayout_slide'; slideId: string; content: SlideContent }
  | { op: 'insert_slide'; afterSlideId?: string; content: SlideContent }
  | { op: 'apply_template'; templateId: string };

function capacity(e: TextElement): number {
  const fsPx = e.style.fontSize * (96 / 72);
  const perLine = Math.max(1, Math.floor(e.w / fsPx));
  const lines = Math.max(1, Math.floor(e.h / (fsPx * (e.style.lineHeight ?? 1.2))));
  return perLine * lines;
}

function describeElement(e: SlideElement, full: boolean) {
  const base: Record<string, unknown> = { id: e.id, type: e.type, role: e.role, name: e.name, x: e.x, y: e.y, w: e.w, h: e.h, ...(e.locked ? { locked: true } : {}) };
  if (e.type === 'text') {
    base.text = full ? e.text : e.text.slice(0, 80);
    if (full) {
      base.style = e.style;
      base.bullets = e.bullets;
      base.maxChars = capacity(e);
    }
  } else if (e.type === 'shape') {
    if (e.text) base.text = e.text;
    if (full) Object.assign(base, { shape: e.shape, fill: e.fill, stroke: e.stroke, radius: e.radius, style: e.style });
  } else if (e.type === 'image') {
    base.src = e.src;
    if (full) base.fit = e.fit;
  } else if (e.type === 'table') {
    base.rows = full ? e.rows : e.rows.slice(0, 2);
  } else if (e.type === 'chart') {
    base.chartKind = e.chartKind;
    base.title = e.title;
    base.categories = e.categories;
    base.series = e.series;
  }
  return base;
}

const OPS_DOC = `可用操作（ops 数组元素）：
- {"op":"update_element","slideId":"…","elementId":"…","set":{…}}   修改元素属性。set 只写需要改的字段；文本用 "text"（段落用 \\n 分隔），样式用 "style":{"fontSize":pt,"color":"RRGGBB 或 theme:primary/secondary/accent/text/textMuted","bold":true,"align":"left|center|right"}，形状填充 "fill"，图片 "src"，位置尺寸 x/y/w/h（画布 1280x720 像素）。
- {"op":"add_element","slideId":"…","element":{完整元素}}         新增元素（仅页面/整份范围）
- {"op":"remove_element","slideId":"…","elementId":"…"}           删除元素（仅页面/整份范围）
- {"op":"update_slide","slideId":"…","set":{"background":{"color":"…"},"notes":"…"}}
- {"op":"relayout_slide","slideId":"…","content":{页面内容 JSON}}   重新排版/重新设计某页：给出内容与版式，几何由系统版式引擎计算（推荐用于"重新排版""换个版式""重新设计本页"）
- {"op":"insert_slide","afterSlideId":"…","content":{页面内容 JSON}}  新增一页（仅整份范围，几何由版式引擎计算）
- {"op":"remove_slide","slideId":"…"} / {"op":"move_slide","slideId":"…","toIndex":n}（仅整份范围）
- {"op":"update_theme","set":{"colors":{"primary":"RRGGBB",…},"fonts":{"heading":"…","body":"…"}}}   整体配色/字体（仅整份范围）
- {"op":"apply_template","templateId":"…"}                       整份套用其他模板并按新模板重新排版（仅整份范围）`;

function scopeText(deck: Deck, scope: EditScope): { text: string; allowed: string } {
  if (scope.type === 'element') {
    const s = deck.slides.find((x) => x.id === scope.slideId)!;
    const sel = s.elements.filter((e) => scope.elementIds.includes(e.id));
    const others = s.elements.filter((e) => !scope.elementIds.includes(e.id) && e.role !== 'decoration');
    return {
      allowed: '只能使用 update_element，且只能修改"选中元素"列表中的元素。不要改动其他元素。',
      text: `当前页面 id：${s.id}（第 ${deck.slides.indexOf(s) + 1} 页，版式 ${s.layout ?? '自定义'}）\n选中元素（可修改）：\n${JSON.stringify(sel.map((e) => describeElement(e, true)), null, 1)}\n同页其他元素（只读，仅供理解上下文）：\n${JSON.stringify(others.map((e) => describeElement(e, false)))}`,
    };
  }
  const nativeTpl = deck.nativeTemplateId ? getTemplate(deck.nativeTemplateId) : null;
  const nativeHint = nativeTpl?.kind === 'native-pptx' ? `\n\n${formatNativeCatalog(nativeTpl)}` : '';
  if (scope.type === 'slide') {
    const s = deck.slides.find((x) => x.id === scope.slideId)!;
    return {
      allowed: `只能修改页面 ${s.id} 内的元素与页面属性（update_element / add_element / remove_element / update_slide / relayout_slide）。不要改动其他页面。`,
      text: `当前页面（第 ${deck.slides.indexOf(s) + 1} 页）：\n${JSON.stringify({ id: s.id, layout: s.layout, background: s.background, notes: s.notes, elements: s.elements.map((e) => describeElement(e, true)) }, null, 1)}\n该页的内容提取（relayout_slide 可在此基础上修改）：\n${JSON.stringify(contentFromSlide(s))}${nativeHint}`,
    };
  }
  return {
    allowed: '可以使用全部操作。尽量做最小必要修改，保留用户未要求改动的内容。',
    text: `整份 PPT 概要：\n标题：${deck.title}\n主题：${JSON.stringify(deck.theme)}\n可用模板：${templatesForProject(deck.id).filter((t) => t.kind !== 'native-pptx').map((t) => `${t.id}（${t.name}）`).join('、')}${nativeHint}\n页面：\n${deck.slides
      .map((s, i) => `${i + 1}. id=${s.id} layout=${s.layout ?? '-'} 内容=${JSON.stringify(contentFromSlide(s)).slice(0, 600)}`)
      .join('\n')}`,
  };
}

/** 把 AI 级操作展开为核心 Patch 操作 */
export function expandOps(deck: Deck, ops: AiOp[]): PatchOp[] {
  const out: PatchOp[] = [];
  const template = getTemplate(deck.templateId) ?? templatesForProject(deck.id)[0] ?? getFallbackTemplate();
  for (const o of ops) {
    if (o.op === 'relayout_slide') {
      const s = deck.slides.find((x) => x.id === o.slideId);
      if (!s || !o.content) continue;
      const content = { ...o.content, layout: (LAYOUT_IDS as readonly string[]).includes(o.content.layout) ? o.content.layout : 'bullets' } as SlideContent;
      const t: Template = { ...template, theme: deck.theme };
      const sectionIndex = deck.slides.slice(0, deck.slides.indexOf(s) + 1).filter((x) => x.layout === 'section').length || 1;
      const ns = layoutSlide(t, content, { deckTitle: deck.title, sectionIndex });
      // 用户自行添加的元素原样保留（叠加在新版式之上）
      out.push({ op: 'replace_slide', slideId: s.id, slide: { ...ns, id: s.id, elements: [...ns.elements, ...userElements(s)], notes: content.notes ?? s.notes } });
    } else if (o.op === 'insert_slide') {
      if (!o.content) continue;
      const content = { ...o.content, layout: (LAYOUT_IDS as readonly string[]).includes(o.content.layout) ? o.content.layout : 'bullets' } as SlideContent;
      const ns = layoutSlide({ ...template, theme: deck.theme }, content, { deckTitle: deck.title, sectionIndex: 1 });
      out.push({ op: 'add_slide', afterSlideId: o.afterSlideId ?? null, slide: { ...ns, notes: content.notes } });
    } else if (o.op === 'apply_template') {
      out.push(...applyTemplateOps(deck, o.templateId));
    } else out.push(o as PatchOp);
  }
  // 在展开阶段就为新对象分配确定的 id：服务端校验、前端预览、最终应用三处 id 一致
  for (const o of out) {
    if (o.op === 'add_element' && o.element) o.element = { ...o.element, id: newId('e') };
    if (o.op === 'add_slide' && o.slide) o.slide = { ...o.slide, id: newId('s'), elements: (o.slide.elements ?? []).map((e) => ({ ...e, id: newId('e') })) };
    if (o.op === 'replace_slide' && o.slide) {
      const seen = new Set<string>();
      o.slide = { ...o.slide, elements: (o.slide.elements ?? []).map((e) => (e.id && !seen.has(e.id) ? (seen.add(e.id), e) : { ...e, id: newId('e') })) };
    }
  }
  return out;
}

export async function expandOpsAsync(deck: Deck, ops: AiOp[], llm: LlmClient | null): Promise<PatchOp[]> {
  const nativeTpl = deck.nativeTemplateId ? getTemplate(deck.nativeTemplateId) : null;
  if (!nativeTpl || nativeTpl.kind !== 'native-pptx' || !nativeTpl.nativeSlides?.length) {
    return expandOps(deck, ops);
  }
  const out: PatchOp[] = [];
  const usedCounts = new Map<number, number>();
  for (const s of deck.slides) if (s.sourceSlideIndex !== undefined) usedCounts.set(s.sourceSlideIndex, (usedCounts.get(s.sourceSlideIndex) ?? 0) + 1);

  for (const o of ops) {
    if (o.op === 'relayout_slide') {
      const s = deck.slides.find((x) => x.id === o.slideId);
      if (!s || !o.content) continue;
      const content = { ...o.content, layout: (LAYOUT_IDS as readonly string[]).includes(o.content.layout) ? o.content.layout : 'bullets' } as SlideContent;
      const idx = matchTemplateSlide(nativeTpl, content, usedCounts);
      const ns = await fillSingleNativeSlide(nativeTpl, idx, content, { llm, deckTitle: deck.title });
      const freeEls = s.elements.filter((e) => !e.ooxmlId && e.source !== 'layout');
      out.push({ op: 'replace_slide', slideId: s.id, slide: { ...ns, id: s.id, elements: [...ns.elements, ...freeEls], notes: content.notes ?? s.notes } });
    } else if (o.op === 'insert_slide') {
      if (!o.content) continue;
      const content = { ...o.content, layout: (LAYOUT_IDS as readonly string[]).includes(o.content.layout) ? o.content.layout : 'bullets' } as SlideContent;
      const idx = matchTemplateSlide(nativeTpl, content, usedCounts);
      const ns = await fillSingleNativeSlide(nativeTpl, idx, content, { llm, deckTitle: deck.title });
      out.push({ op: 'add_slide', afterSlideId: o.afterSlideId ?? null, slide: { ...ns, notes: content.notes } });
    } else if (o.op === 'apply_template') {
      out.push(...applyTemplateOps(deck, o.templateId));
    } else {
      out.push(o as PatchOp);
    }
  }
  for (const o of out) {
    if (o.op === 'add_element' && o.element) o.element = { ...o.element, id: newId('e') };
    if (o.op === 'add_slide' && o.slide) o.slide = { ...o.slide, id: newId('s'), elements: (o.slide.elements ?? []).map((e) => ({ ...e, id: newId('e') })) };
    if (o.op === 'replace_slide' && o.slide) {
      const seen = new Set<string>();
      o.slide = { ...o.slide, elements: (o.slide.elements ?? []).map((e) => (e.id && !seen.has(e.id) ? (seen.add(e.id), e) : { ...e, id: newId('e') })) };
    }
  }
  return out;
}

export function applyTemplateOps(deck: Deck, templateId: string): PatchOp[] {
  // AI 可能照用户说的写出别人的模板 id，只在这份稿件能用的模板里找
  const t = templatesForProject(deck.id).find((x) => x.id === templateId) ?? (templateId === 'default-fallback' ? getFallbackTemplate() : null);
  if (!t) return [];
  if (t.kind === 'native-pptx') {
    throw new Error('原生 PPTX 模板请在新建项目向导中选用');
  }
  const ops: PatchOp[] = [
    { op: 'update_theme', set: { name: t.theme.name, colors: t.theme.colors, fonts: t.theme.fonts } },
    { op: 'update_deck', set: { templateId: t.id, nativeTemplateId: null, master: t.master } },
  ];
  let sec = 0;
  for (const s of deck.slides) {
    if (!s.layout && s.sourceSlideIndex === undefined) continue; // 用户自建页面保持不变
    const c = contentFromSlide(s);
    if (!c) continue;
    if (c.layout === 'section') sec++;
    const ns = layoutSlide(t, c, { deckTitle: deck.title, sectionIndex: sec || 1 });
    // 用户自行添加的文本框、图片等原样保留（剥离旧原生锚点）
    const kept = userElements(s).map((e) => {
      const { ooxmlId: _o, ooxmlOrigin: _orig, slotId: _sl, ...rest } = e;
      return rest as SlideElement;
    });
    ops.push({ op: 'replace_slide', slideId: s.id, slide: { ...ns, id: s.id, elements: [...ns.elements, ...kept], notes: s.notes } });
  }
  return ops;
}

/** AI 改完文本后自动适配字号，避免溢出（最小不低于原字号的 70% 且 ≥10pt） */
export function autofit(deck: Deck, ids: string[]): PatchOp[] {
  const ops: PatchOp[] = [];
  for (const s of deck.slides)
    for (const e of s.elements) {
      if (!ids.includes(e.id) || e.type !== 'text') continue;
      if (!measureOverflow(e).overflow) continue;
      const min = Math.max(10, Math.round(e.style.fontSize * 0.7));
      const { fontSize } = fitFontSize(e.text, e.w, e.h, e.style.fontSize, min, { lineHeight: e.style.lineHeight ?? 1.2, bold: e.style.bold, bullets: e.bullets, paraSpace: e.style.paraSpace });
      if (fontSize !== e.style.fontSize) ops.push({ op: 'update_element', slideId: s.id, elementId: e.id, set: { style: { fontSize } } });
    }
  return ops;
}

function validateScopeExists(deck: Deck, scope: EditScope): string | null {
  if (scope.type === 'deck') return null;
  const s = deck.slides.find((x) => x.id === scope.slideId);
  if (!s) return '选中的页面不存在';
  if (scope.type === 'element') {
    if (!scope.elementIds.length) return '没有选中元素';
    if (!scope.elementIds.every((id) => s.elements.some((e) => e.id === id))) return '选中的元素不存在';
  }
  return null;
}

export async function proposeEdit(req: EditRequest): Promise<EditProposal> {
  const { deck, scope, instruction } = req;
  const err = validateScopeExists(deck, scope);
  if (err) throw new Error(err);
  const llm = getLlm('edit');
  let summary = '';
  let aiOps: AiOp[] = [];
  let mode: EditProposal['mode'] = 'llm';
  if (!llm) {
    mode = 'offline';
    const r = offlineEdit(deck, scope, instruction);
    summary = r.summary;
    aiOps = r.ops as AiOp[];
  } else {
    const { text, allowed } = scopeText(deck, scope);
    const assets = req.assets?.length ? `\n可用图片素材（替换图片或插入图片时把 src 设为其 url）：\n${req.assets.map((a) => `- ${a.url}（${a.filename}）`).join('\n')}` : '';
    const attachedTexts = (req.attachments ?? [])
      .filter((a) => a.excerpt?.trim())
      .map((a) => `【附带参考资料：${a.filename}】\n${a.excerpt!.slice(0, 6000)}`)
      .join('\n\n');
    const attachedImgs = (req.attachments ?? []).filter((a) => a.kind === 'image' && a.url);
    const attImgBlock = attachedImgs.length
      ? `\n用户本次粘贴/上传的图片素材（可直接用 add_element 插入 image 或 update_element 替换图片 src）：\n${attachedImgs.map((a) => `- ${a.url}（${a.filename}）`).join('\n')}`
      : '';
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: `你是企业 PPT 编辑助手，负责按用户指令对选中的对象做精准、高质量的修改。\n输出严格 JSON：{"summary":"用一两句话说明改了什么","ops":[…]}，不要输出其他文字。\n${OPS_DOC}\n\n修改范围限制：${allowed}\n\n重要原则：模板元素仅作参考而非死板约束！页面范围内允许对任何模板元素（哪怕 locked=true）执行 update_element（调位置尺寸 x/y/w/h、内容、配色或 "locked":false）或 remove_element 删除。若发现多余空白胶囊/卡片/序号圈、孤立连线或元素遮挡文字，可直接删除空白容器并将保留的内容块加宽对齐。\n\n${CONTENT_RULES}\n\n改写文本时，新文本长度不要超过该元素的 maxChars，必要时精简表达。\n版式列表（relayout_slide 使用）：\n${LAYOUT_GUIDE}\n${SLIDE_SCHEMA}${skillBlock(req.skills ?? ['exec-accurate-tech-writing'])}`,
      },
      {
        role: 'user',
        content: `${text}${assets}${attImgBlock}${attachedTexts ? `\n\n${attachedTexts}` : ''}\n\n用户指令：${instruction}`,
      },
    ];
    const res = await chatJson<{ summary: string; ops: AiOp[] }>(llm, messages, (v) => (!v || !Array.isArray(v.ops) ? '缺少 ops 数组' : null), { temperature: 0.3 });
    summary = res.summary ?? '';
    aiOps = res.ops;
  }

  // 展开 → 范围校验 → 只保留合规操作
  const expanded = await expandOpsAsync(deck, aiOps.filter((o) => !(scope.type !== 'deck' && (o.op === 'apply_template' || o.op === 'insert_slide'))), llm);
  const violations = checkScope(deck, scope, expanded);
  const badIdx = new Set(violations.map((v) => v.index));
  // 结构校验：逐个试应用，产生非法元素（类型错误、外部图片地址等）的操作被拒绝
  let probe = deck;
  const baseDeckErrs = new Set(validateDeck(deck, req.projectId));
  expanded.forEach((o, i) => {
    if (badIdx.has(i)) return;
    let res;
    try {
      res = applyPatch(probe, [o]);
    } catch (e) {
      violations.push({ index: i, op: o.op, reason: `无法应用：${(e as Error).message}` });
      badIdx.add(i);
      return;
    }
    const errs = res.deck.slides.flatMap((sl) => sl.elements.filter((el) => res.touched.includes(el.id) || res.touched.includes(sl.id)).flatMap((el) => validateElement(el, req.projectId)));
    // 主题 / 母版 / 页面背景等非元素结构：只拒绝本操作新引入的错误
    if (!errs.length && ['update_theme', 'update_deck', 'update_slide', 'add_slide', 'replace_slide'].includes(o.op)) {
      errs.push(...validateDeck(res.deck, req.projectId).filter((e) => !baseDeckErrs.has(e)));
    }
    if (errs.length) {
      violations.push({ index: i, op: o.op, reason: `结构不合法：${errs.slice(0, 2).join('；')}` });
      badIdx.add(i);
    } else probe = res.deck;
  });
  let ops = expanded.filter((_, i) => !badIdx.has(i));
  // 同一操作可能有多条违规原因，合并为一条
  const byIdx = new Map<number, { op: string; reason: string }>();
  for (const v of violations) {
    const prev = byIdx.get(v.index);
    byIdx.set(v.index, prev ? { op: v.op, reason: `${prev.reason}；${v.reason}` } : { op: v.op, reason: v.reason });
  }
  const rejected = [...byIdx.values()];
  for (const o of aiOps) if (scope.type !== 'deck' && (o.op === 'apply_template' || o.op === 'insert_slide')) rejected.push({ op: o.op, reason: '套用模板/新增页面只能在整份范围使用' });

  const { deck: after, touched } = applyPatch(deck, ops);
  const fit = autofit(after, touched);
  if (fit.length) ops = [...ops, ...fit];
  // 旧项目（无版式来源标记）重排时无法区分用户元素，明确提示会重建整页
  const legacy = ops.filter((o) => o.op === 'replace_slide').map((o) => deck.slides.find((sl) => sl.id === (o as { slideId: string }).slideId)).filter((sl): sl is Slide => !!sl && sl.elements.length > 0 && !sl.elements.some((e) => e.source === 'layout'));
  let text = summary || (ops.length ? '已生成修改' : '没有可执行的修改');
  if (legacy.length) text = `${text.replace(/，?内容保持不变/, '')}\n注意：${legacy.length} 页为旧版本创建，无法区分手动添加的元素，重排会按内容重建整页（手动加的文本框/图片可能不保留，可撤销）。`;
  return { summary: text, ops, rejected, mode, model: llm?.label, touched };
}

export type { Slide };
