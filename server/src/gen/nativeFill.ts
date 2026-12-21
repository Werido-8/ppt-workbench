/**
 * 原生 PPTX 模板最大化复用引擎：
 *  - formatNativeCatalog：把原 PPTX 每一页的角色、适用场景与槽位容量格式化为精简目录注入 LLM；
 *  - matchTemplateSlide：按版式/角色确定性选页并尽量避免重复；
 *  - fillSingleNativeSlide / fillNativeDeck：深拷贝原模板页原型（保留全部图形、背景图与 ooxmlId），
 *    通过 LLM 并发填槽（3 路并发）或离线确定性填槽，且确保不残留原模板假占位文案。
 */
import type { ChartElement, Deck, NativeTemplateSlide, Outline, Slide, SlideContent, SlideElement, Template } from '@pptw/core';
import { newId } from '@pptw/core';
import { chatJson, type LlmClient } from '../llm';

const LAYOUT_TO_ARCHETYPES: Record<string, string[]> = {
  cover: ['cover'],
  closing: ['closing'],
  agenda: ['toc', 'cards', 'workflow'],
  section: ['section', 'cover'],
  process: ['workflow', 'architecture', 'cards'],
  'two-column': ['comparison', 'cards', 'image-text'],
  kpi: ['chart', 'kpi', 'cards'],
  table: ['table', 'comparison', 'cards'],
  'image-text': ['image-text', 'cards', 'comparison'],
  cards: ['cards', 'architecture', 'workflow', 'image-text'],
  bullets: ['cards', 'comparison', 'workflow', 'architecture'],
  quote: ['section', 'kpi', 'cards'],
};

export function formatNativeCatalog(template: Template): string {
  const slides = template.nativeSlides ?? [];
  if (!slides.length) return '';
  const lines = slides.map((s) => {
    const slotSummary = s.slots
      .filter((sl) => sl.kind === 'text')
      .slice(0, 8)
      .map((sl) => `${sl.role}(≤${sl.maxChars}字)`)
      .join('、');
    const extras = [
      s.slots.some((sl) => sl.kind === 'chart') ? '含图表' : '',
      s.slots.some((sl) => sl.kind === 'table') ? '含表格' : '',
      s.slots.some((sl) => sl.kind === 'image') ? '含配图位' : '',
    ]
      .filter(Boolean)
      .join('/');
    return `- templateSlideIndex=${s.index} [${s.archetype}] ${s.name}：${s.description}${extras ? `（${extras}）` : ''}${slotSummary ? `；主要槽位：${slotSummary}` : ''}`;
  });
  return `当前使用的是企业原生 PPTX 模板「${template.name}」（共 ${slides.length} 页真实版式）。请为每页大纲在 JSON 中指定最匹配的 "templateSlideIndex"（0-${slides.length - 1}），内容页可按需复用，尽量丰富使用不同页型：\n${lines.join('\n')}`;
}

export function matchTemplateSlide(template: Template, slide: SlideContent, usedCounts: Map<number, number>): number {
  const nativeSlides = template.nativeSlides ?? [];
  if (!nativeSlides.length) return 0;

  if (
    typeof slide.templateSlideIndex === 'number' &&
    slide.templateSlideIndex >= 0 &&
    slide.templateSlideIndex < nativeSlides.length
  ) {
    return slide.templateSlideIndex;
  }

  const preferred = LAYOUT_TO_ARCHETYPES[slide.layout] ?? ['cards', 'workflow', 'comparison'];
  const contentNeed = (slide.items?.length ?? slide.bullets?.length ?? 2) * 2 + 1;

  let bestIdx = 0;
  let bestScore = -Infinity;
  for (const ns of nativeSlides) {
    let score = 0;
    const rank = preferred.indexOf(ns.archetype);
    if (rank >= 0) score += 100 - rank * 22;
    else if (ns.archetype !== 'cover' && ns.archetype !== 'closing' && ns.archetype !== 'toc') score += 20;

    // 避免内容页误选封面/结束页
    if (slide.layout !== 'cover' && ns.archetype === 'cover') score -= 120;
    if (slide.layout !== 'closing' && ns.archetype === 'closing') score -= 120;

    // 槽位数量贴合度
    const textSlotCount = ns.slots.filter((s) => s.kind === 'text').length;
    score -= Math.abs(textSlotCount - contentNeed) * 1.5;

    // 复用惩罚：鼓励多样性
    const used = usedCounts.get(ns.index) ?? 0;
    score -= used * (ns.repeatable === false ? 80 : 18);

    if (score > bestScore) {
      bestScore = score;
      bestIdx = ns.index;
    }
  }
  return bestIdx;
}

function cloneNativeSlideProto(proto: NativeTemplateSlide): Slide {
  const s = structuredClone(proto.slide);
  s.id = newId('s');
  s.elements = s.elements.map((e) => ({ ...e, id: newId('e') }));
  return s;
}

function setElementText(el: SlideElement, txt: string): void {
  if (el.type === 'text') el.text = txt;
  else if (el.type === 'shape') el.text = txt;
}

/** 确定性离线填槽：按角色把大纲内容分发到槽位，未映射到的多余文本槽位清空，确保不留模板示例词 */
function fillOffline(slide: Slide, proto: NativeTemplateSlide, content: SlideContent, deckTitle: string, imageUrl?: string): void {
  const byOoxml = new Map<string, SlideElement>();
  for (const e of slide.elements) if (e.ooxmlId) byOoxml.set(e.ooxmlId, e);

  // 汇总大纲提供的条目流
  const itemTitles: string[] = [];
  const itemBodies: string[] = [];
  const kpiVals: string[] = [];

  if (content.items?.length) {
    for (const it of content.items) {
      if (it.value) kpiVals.push(it.value);
      if (it.title) itemTitles.push(it.title);
      if (it.body) itemBodies.push(it.body);
    }
  }
  if (content.bullets?.length) {
    for (const b of content.bullets) {
      const parts = b.split(/[：:]/);
      if (parts.length > 1) {
        itemTitles.push(parts[0].trim());
        itemBodies.push(parts.slice(1).join('：').trim());
      } else {
        itemBodies.push(b.trim());
      }
    }
  }
  if (content.left) {
    itemTitles.push(content.left.heading);
    itemBodies.push(content.left.bullets.join('\n'));
  }
  if (content.right) {
    itemTitles.push(content.right.heading);
    itemBodies.push(content.right.bullets.join('\n'));
  }

  let titleUsed = false;
  let subUsed = false;
  let ti = 0;
  let bi = 0;
  let ki = 0;
  let imgUsed = false;

  for (const sl of proto.slots) {
    const el = byOoxml.get(sl.ooxmlId);
    if (!el) continue;

    if (sl.kind === 'image') {
      const chosenImg = content.image?.src || (!imgUsed ? imageUrl : undefined);
      if (chosenImg && el.type === 'image') {
        el.src = chosenImg;
        imgUsed = true;
      }
      continue;
    }

    if (sl.kind === 'table' && el.type === 'table') {
      if (content.table?.length) {
        el.rows = content.table;
      } else if (content.items?.length) {
        el.rows = [
          ['项目', '说明'],
          ...content.items.map((it) => [it.title, it.body ?? it.value ?? '']),
        ];
      }
      continue;
    }

    if (sl.kind === 'chart' && el.type === 'chart') {
      el.title = content.title || el.title;
      if (content.items?.length) {
        const nums = content.items.map((it) => {
          const m = (it.value ?? '').match(/-?\d+(?:\.\d+)?/);
          return m ? Number(m[0]) : null;
        });
        if (nums.some((n) => n !== null)) {
          el.categories = content.items.map((it) => it.title.slice(0, 12));
          el.series = [{ name: content.title.slice(0, 10) || '指标', values: nums.map((n) => n ?? 0), color: el.series[0]?.color }];
        }
      }
      continue;
    }

    if (sl.kind !== 'text') continue;

    let value = '';
    if (sl.role === 'title' && !titleUsed) {
      value = content.title || deckTitle;
      titleUsed = true;
    } else if (sl.role === 'subtitle' && !subUsed) {
      value = content.subtitle || (content.layout === 'cover' ? content.meta || '' : itemBodies[bi++] || '');
      subUsed = true;
    } else if (sl.role === 'kpi-value') {
      value = kpiVals[ki++] ?? '';
    } else if (sl.role === 'item-title') {
      value = itemTitles[ti++] ?? itemBodies[bi++] ?? '';
    } else if (sl.role === 'caption') {
      value = content.meta || content.subtitle || '';
    } else {
      value = itemBodies[bi++] ?? itemTitles[ti++] ?? '';
    }

    // 严格按 maxChars 温和截断，绝不残留原模板示例文本
    const trimmed = value.trim();
    const finalTxt = sl.maxChars > 0 && [...trimmed].length > sl.maxChars + 6 ? [...trimmed].slice(0, sl.maxChars + 4).join('') + '…' : trimmed;
    setElementText(el, finalTxt);
  }

  if (content.notes) slide.notes = content.notes;
}

export async function fillSingleNativeSlide(
  template: Template,
  slideIndex: number,
  content: SlideContent,
  opts: { llm: LlmClient | null; refsText?: string; imageUrl?: string; deckTitle: string },
): Promise<Slide> {
  const nativeSlides = template.nativeSlides ?? [];
  const proto = nativeSlides[Math.max(0, Math.min(nativeSlides.length - 1, slideIndex))];
  const slide = cloneNativeSlideProto(proto);
  slide.layout = content.layout;

  if (!opts.llm) {
    fillOffline(slide, proto, content, opts.deckTitle, opts.imageUrl);
    return slide;
  }

  const textSlots = proto.slots.filter((s) => s.kind === 'text');
  const chartSlots = proto.slots.filter((s) => s.kind === 'chart');
  const tableSlots = proto.slots.filter((s) => s.kind === 'table');

  if (!textSlots.length && !chartSlots.length && !tableSlots.length) {
    fillOffline(slide, proto, content, opts.deckTitle, opts.imageUrl);
    return slide;
  }

  try {
    const slotSpec = textSlots.map((s) => ({
      slotId: s.slotId,
      role: s.role,
      group: s.group,
      maxChars: s.maxChars,
      sample: s.sampleText,
    }));
    const layoutElements = slide.elements
      .filter((e) => !(e.w >= 1150 && e.h >= 650 && !e.slotId))
      .map((e) => ({
        id: e.id,
        ...(e.slotId ? { slotId: e.slotId } : {}),
        type: e.type,
        role: e.role,
        name: e.name,
        x: Math.round(e.x),
        y: Math.round(e.y),
        w: Math.round(e.w),
        h: Math.round(e.h),
        ...(e.type === 'shape' ? { shape: e.shape, fill: e.fill } : {}),
        ...((e.type === 'text' || e.type === 'shape') && e.text ? { text: e.text.slice(0, 40) } : {}),
      }));
    const chartSpec = chartSlots.map((s) => ({ slotId: s.slotId, sample: s.sampleText }));
    const res = await chatJson<{
      slots?: Record<string, string>;
      removeIds?: string[];
      adjust?: { id: string; x?: number; y?: number; w?: number; h?: number; fontSize?: number; fill?: string | null }[];
      addElements?: Record<string, unknown>[];
      charts?: Record<string, { title?: string; categories: string[]; series: { name: string; values: number[] }[] }>;
      tables?: Record<string, string[][]>;
      notes?: string;
    }>(
      opts.llm,
      [
        {
          role: 'system',
          content: `你是企业级 PPT 精准排版与填槽专家。模板仅作为设计参考而非一比一死板还原，请根据本页大纲动态适配模板结构。
输出严格 JSON：{"slots":{"slotId":"新文本",...},"removeIds":["多余空白元素id",...],"adjust":[{"id":"元素id","x":0,"y":0,"w":500,"h":60}],"addElements":[...],"charts":{...},"tables":{...},"notes":"演讲者备注"}。
规则：
1. 每个文本槽位长度严格不超过其 maxChars，不得残留模板示例词（如“一句话概括…”“步骤一：智能感知”）。
2. 若大纲内容少于模板槽位数（例如模板有 4 行 L4~L1 但内容只填 3 行，每行 4 个圆角胶囊只填 2 个，或 01~06 序号圈只填 4 个），禁止留空占位块！未使用的槽位设 ""，并务必把对应的空胶囊、多余序号标签、空卡片和孤立装饰线的 id 填入 "removeIds" 删除，再用 "adjust" 适当加宽或重排保留元素填补留白（画布 1280x720）。
3. 若内容条目多于模板现有槽位，可通过 "adjust" 缩小间距并用 "addElements" 补充风格一致的文本/形状。
4. 严禁输出 Markdown 符号（如 ** 或 #）。`,
        },
        {
          role: 'user',
          content: `整份 PPT 标题：${opts.deckTitle}\n当前选用模板页：${proto.name}（${proto.description}）\n本页大纲：${JSON.stringify(content)}\n${opts.refsText ? `参考资料摘录：${opts.refsText.slice(0, 3000)}\n` : ''}\n待填文本槽位：\n${JSON.stringify(slotSpec, null, 1)}\n页面所有可精简/可调整元素（id 可用于 removeIds 与 adjust）：\n${JSON.stringify(layoutElements)}${chartSpec.length ? `\n待填图表槽位：${JSON.stringify(chartSpec)}` : ''}${tableSlots.length ? `\n待填表格槽位：${JSON.stringify(tableSlots.map((t) => ({ slotId: t.slotId, sample: t.sampleText })))}` : ''}`,
        },
      ],
      (v) => (!v || typeof v !== 'object' ? '返回必须是 JSON 对象' : null),
      { temperature: 0.35, maxTokens: 5000 },
    );

    const bySlot = new Map<string, SlideElement>();
    for (const e of slide.elements) if (e.slotId) bySlot.set(e.slotId, e);

    for (const sl of textSlots) {
      const el = bySlot.get(sl.slotId);
      if (!el) continue;
      const val = res.slots?.[sl.slotId];
      setElementText(el, typeof val === 'string' ? val.trim() : '');
    }

    // 1) 根据模型判断动态清理多余空白元素 / 孤立序号或装饰框
    if (Array.isArray(res.removeIds) && res.removeIds.length) {
      const rm = new Set(res.removeIds.map(String));
      slide.elements = slide.elements.filter((e) => !rm.has(e.id) && !(e.ooxmlId && rm.has(e.ooxmlId)));
    }

    // 2) 自动清理明确被置空且原本携带示例文字的孤立文本/胶囊槽位
    const clearedSlotIds = new Set(
      textSlots
        .filter((sl) => {
          const el = bySlot.get(sl.slotId);
          return el && (el.type === 'text' || el.type === 'shape') && !el.text?.trim() && (sl.sampleText ?? '').trim().length > 0;
        })
        .map((sl) => sl.slotId),
    );
    if (clearedSlotIds.size) {
      slide.elements = slide.elements.filter((e) => {
        if (!e.slotId || !clearedSlotIds.has(e.slotId)) return true;
        if (e.type === 'text') return false;
        // 形状如果内部没有叠放其他非空元素，也作为孤立空胶囊一并清理
        const hasChildText = slide.elements.some(
          (other) =>
            other.id !== e.id &&
            (other.type === 'text' || other.type === 'shape') &&
            Boolean(other.text?.trim()) &&
            other.x < e.x + e.w &&
            other.x + other.w > e.x &&
            other.y < e.y + e.h &&
            other.y + other.h > e.y,
        );
        return hasChildText;
      });
    }

    // 3) 动态调整保留元素位置尺寸以填补空白或匹配内容密度
    if (Array.isArray(res.adjust)) {
      for (const adj of res.adjust) {
        const el = slide.elements.find((e) => e.id === adj?.id || (e.ooxmlId && e.ooxmlId === adj?.id));
        if (!el) continue;
        if (typeof adj.x === 'number' && Number.isFinite(adj.x)) el.x = Math.max(-200, Math.min(1260, adj.x));
        if (typeof adj.y === 'number' && Number.isFinite(adj.y)) el.y = Math.max(-200, Math.min(700, adj.y));
        if (typeof adj.w === 'number' && Number.isFinite(adj.w)) el.w = Math.max(8, Math.min(1400, adj.w));
        if (typeof adj.h === 'number' && Number.isFinite(adj.h)) el.h = Math.max(4, Math.min(800, adj.h));
        if (typeof adj.fontSize === 'number' && Number.isFinite(adj.fontSize) && (el.type === 'text' || el.type === 'shape') && el.style) {
          el.style.fontSize = Math.max(9, Math.min(72, adj.fontSize));
        }
        if (adj.fill !== undefined && el.type === 'shape') {
          el.fill = adj.fill;
        }
      }
    }

    // 4) 内容超出模板容量时支持补充风格一致的元素（强制补全必填几何与字体样式，避免渲染/检查空指针）
    if (Array.isArray(res.addElements)) {
      for (const rawEl of res.addElements.slice(0, 12)) {
        if (!rawEl || typeof rawEl !== 'object' || !['text', 'shape'].includes(String(rawEl.type))) continue;
        const r = rawEl as Record<string, unknown>;
        const x = typeof r.x === 'number' && Number.isFinite(r.x) ? r.x : 80;
        const y = typeof r.y === 'number' && Number.isFinite(r.y) ? r.y : 140;
        const w = typeof r.w === 'number' && Number.isFinite(r.w) ? Math.max(20, r.w) : 320;
        const h = typeof r.h === 'number' && Number.isFinite(r.h) ? Math.max(16, r.h) : 48;
        const rawStyle = (r.style && typeof r.style === 'object' ? r.style : {}) as Record<string, unknown>;
        const fontSize =
          typeof rawStyle.fontSize === 'number' && Number.isFinite(rawStyle.fontSize)
            ? rawStyle.fontSize
            : typeof r.fontSize === 'number' && Number.isFinite(r.fontSize)
              ? (r.fontSize as number)
              : 14;
        const color =
          typeof rawStyle.color === 'string' && rawStyle.color
            ? rawStyle.color
            : typeof r.color === 'string' && r.color
              ? (r.color as string)
              : 'theme:text';
        const normStyle = { ...rawStyle, fontSize, color };
        if (r.type === 'text') {
          slide.elements.push({
            ...r,
            id: newId('e'),
            type: 'text',
            role: (typeof r.role === 'string' ? r.role : 'body') as SlideElement['role'],
            x,
            y,
            w,
            h,
            text: typeof r.text === 'string' ? r.text : String(r.text ?? ''),
            style: normStyle,
          } as SlideElement);
        } else {
          slide.elements.push({
            ...r,
            id: newId('e'),
            type: 'shape',
            shape: (typeof r.shape === 'string' ? r.shape : 'roundRect') as 'rect' | 'roundRect',
            role: (typeof r.role === 'string' ? r.role : 'other') as SlideElement['role'],
            x,
            y,
            w,
            h,
            ...(r.text !== undefined ? { text: String(r.text ?? ''), style: normStyle } : {}),
          } as SlideElement);
        }
      }
    }

    for (const sl of chartSlots) {
      const el = bySlot.get(sl.slotId) as ChartElement | undefined;
      const ch = res.charts?.[sl.slotId];
      if (el && el.type === 'chart' && ch && Array.isArray(ch.categories) && Array.isArray(ch.series) && ch.series.length) {
        if (ch.title) el.title = ch.title;
        el.categories = ch.categories.map(String);
        el.series = ch.series.map((s, idx) => ({
          name: String(s.name ?? `系列 ${idx + 1}`),
          values: (s.values ?? []).map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0)),
          color: el.series[idx]?.color,
        }));
      }
    }

    for (const sl of tableSlots) {
      const el = bySlot.get(sl.slotId);
      const tb = res.tables?.[sl.slotId];
      if (el && el.type === 'table' && Array.isArray(tb) && tb.length) {
        el.rows = tb.map((r) => (Array.isArray(r) ? r.map(String) : []));
      }
    }

    // 替换内容图片槽位
    const imgSlots = proto.slots.filter((s) => s.kind === 'image');
    const chosenImg = content.image?.src || opts.imageUrl;
    if (chosenImg && imgSlots.length) {
      const el = bySlot.get(imgSlots[0].slotId);
      if (el && el.type === 'image') el.src = chosenImg;
    }

    if (res.notes) slide.notes = res.notes;
    else if (content.notes) slide.notes = content.notes;
  } catch {
    // LLM 失败时安全回退离线确定性填槽，不阻断整份生成
    fillOffline(slide, proto, content, opts.deckTitle, opts.imageUrl);
  }

  return slide;
}

export async function fillNativeDeck(
  template: Template,
  outline: Outline,
  opts: { projectId: string; llm: LlmClient | null; refs: { name: string; text: string }[]; images: string[] },
): Promise<Deck> {
  const usedCounts = new Map<number, number>();
  const chosenIndices: number[] = outline.slides.map((s) => {
    const idx = matchTemplateSlide(template, s, usedCounts);
    usedCounts.set(idx, (usedCounts.get(idx) ?? 0) + 1);
    return idx;
  });

  const refsText = opts.refs.map((r) => `【${r.name}】${r.text.slice(0, 1200)}`).join('\n');
  const imgPool = [...opts.images];
  const slideImages = outline.slides.map((s, i) => {
    const proto = template.nativeSlides![chosenIndices[i]];
    if (s.image?.src) return s.image.src;
    if (proto?.slots.some((sl) => sl.kind === 'image') && imgPool.length) return imgPool.shift();
    return undefined;
  });

  // 最多 3 路并发填充
  const results = new Array<Slide>(outline.slides.length);
  const concurrency = opts.llm ? 3 : 1;
  let cursor = 0;

  const worker = async () => {
    while (cursor < outline.slides.length) {
      const idx = cursor++;
      results[idx] = await fillSingleNativeSlide(template, chosenIndices[idx], outline.slides[idx], {
        llm: opts.llm,
        refsText,
        imageUrl: slideImages[idx],
        deckTitle: outline.title,
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, outline.slides.length) }, () => worker()));

  return {
    id: opts.projectId,
    title: outline.title,
    theme: template.theme,
    templateId: template.id,
    nativeTemplateId: template.id,
    slides: results,
  };
}
