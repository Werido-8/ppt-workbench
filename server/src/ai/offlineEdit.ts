/**
 * 离线规则模式下的修改：只支持有限的、可明确解析的指令（不冒充自然语言理解）。
 * 无法解析时返回说明，而不是假装完成。
 */
import type { Deck, EditScope, PatchOp, SlideContent, SlideElement } from '@pptw/core';
import { contentFromSlide } from '@pptw/core';
import { templatesForProject } from '../access';

const COLORS: Record<string, string> = {
  红: 'C0392B', 橙: 'E67E22', 黄: 'D4A017', 绿: '1E8449', 青: '0E7C86', 蓝: '1F5FAD', 紫: '6D28D9', 黑: '111111', 白: 'FFFFFF', 灰: '6B7280',
  主题色: 'theme:primary', 主色: 'theme:primary', 强调色: 'theme:accent', 辅助色: 'theme:secondary',
};

export const OFFLINE_HELP = '离线规则模式（未配置模型）仅支持：加粗/取消加粗、斜体、字号调大/调小/改为 N 号、改为 红/蓝/绿/主题色 等颜色、居中/左对齐/右对齐；页面：重新排版、背景改为 X 色；整份：套用「模板名」模板、主色改为 X。配置模型后可用任意自然语言修改。';

function colorOf(s: string): string | null {
  const hex = s.match(/#?([0-9a-fA-F]{6})\b/);
  if (hex) return hex[1].toUpperCase();
  for (const [k, v] of Object.entries(COLORS)) if (s.includes(k)) return v;
  return null;
}

function styleOpsFor(slideId: string, els: SlideElement[], ins: string): PatchOp[] {
  const ops: PatchOp[] = [];
  for (const e of els) {
    const style: Record<string, unknown> = {};
    const set: Record<string, unknown> = {};
    const cur = e.type === 'text' ? e.style : e.type === 'shape' ? e.style : e.type === 'table' ? e.style : undefined;
    if (/取消加粗|不加粗/.test(ins)) style.bold = false;
    else if (/加粗|粗体/.test(ins)) style.bold = true;
    if (/斜体/.test(ins)) style.italic = !/取消/.test(ins);
    const size = ins.match(/(?:字号|字体大小|字).{0,4}?(\d{1,2})\s*(?:号|pt|磅)?/);
    if (size) style.fontSize = Number(size[1]);
    else if (/(调大|放大|大一点|大一些|加大)/.test(ins) && cur) style.fontSize = cur.fontSize + 2;
    else if (/(调小|缩小|小一点|小一些|减小)/.test(ins) && cur) style.fontSize = Math.max(8, cur.fontSize - 2);
    if (/居中/.test(ins)) style.align = 'center';
    else if (/左对齐/.test(ins)) style.align = 'left';
    else if (/右对齐/.test(ins)) style.align = 'right';
    const c = colorOf(ins);
    if (c) {
      if (e.type === 'shape' && (!e.text || /填充|背景|底色/.test(ins))) set.fill = c;
      else if (e.type === 'text' && /填充|背景|底色/.test(ins)) set.fill = c;
      else style.color = c;
    }
    if (Object.keys(style).length && cur) set.style = style;
    if (Object.keys(set).length) ops.push({ op: 'update_element', slideId, elementId: e.id, set });
  }
  return ops;
}

const RELAYOUT_CYCLE: Record<string, string[]> = {
  bullets: ['cards', 'two-column', 'image-text'],
  cards: ['process', 'bullets'],
  process: ['cards', 'bullets'],
  'image-text': ['bullets', 'cards'],
  'two-column': ['bullets'],
  kpi: ['cards'],
  agenda: ['cards'],
};

function convert(c: SlideContent, to: string): SlideContent | null {
  const items = c.items?.length ? c.items : (c.bullets ?? []).map((b) => {
    const [h, ...rest] = b.split(/[：:，,]/);
    return rest.length ? { title: [...h].slice(0, 10).join(''), body: rest.join('，') } : { title: [...b].slice(0, 10).join(''), body: b };
  });
  const bullets = c.bullets?.length ? c.bullets : (c.items ?? []).map((i) => (i.body ? `${i.title}：${i.body}` : i.title));
  switch (to) {
    case 'cards':
    case 'process':
      return items.length >= 2 && items.length <= 6 ? { ...c, layout: to, items, bullets: undefined } : null;
    case 'two-column': {
      if (bullets.length < 2) return null;
      const h = Math.ceil(bullets.length / 2);
      return { ...c, layout: 'two-column', left: { heading: '要点一', bullets: bullets.slice(0, h) }, right: { heading: '要点二', bullets: bullets.slice(h) }, bullets: undefined };
    }
    case 'image-text':
    case 'bullets':
      return bullets.length ? { ...c, layout: to, bullets, items: undefined } : null;
  }
  return null;
}

export function offlineEdit(deck: Deck, scope: EditScope, ins: string): { summary: string; ops: unknown[] } {
  if (scope.type === 'element') {
    const s = deck.slides.find((x) => x.id === scope.slideId)!;
    const ops = styleOpsFor(s.id, s.elements.filter((e) => scope.elementIds.includes(e.id)), ins);
    return ops.length ? { summary: `离线规则：已按指令调整 ${ops.length} 个元素的样式`, ops } : { summary: OFFLINE_HELP, ops: [] };
  }
  if (scope.type === 'slide') {
    const s = deck.slides.find((x) => x.id === scope.slideId)!;
    if (/重新排版|换.{0,2}版式|重新设计|换个布局/.test(ins)) {
      const c = contentFromSlide(s);
      for (const to of RELAYOUT_CYCLE[s.layout ?? ''] ?? []) {
        const nc = c && convert(c, to);
        if (nc) return { summary: `离线规则：本页版式由「${s.layout}」改为「${to}」，内容保持不变`, ops: [{ op: 'relayout_slide', slideId: s.id, content: nc }] };
      }
      return { summary: '离线规则：当前页面没有可切换的版式。' + OFFLINE_HELP, ops: [] };
    }
    const c = colorOf(ins);
    if (c && /背景/.test(ins)) return { summary: `离线规则：页面背景改为 ${c}`, ops: [{ op: 'update_slide', slideId: s.id, set: { background: { color: c } } }] };
    const ops = styleOpsFor(s.id, s.elements.filter((e) => e.type === 'text' && e.role !== 'footer'), ins);
    return ops.length ? { summary: `离线规则：已调整本页 ${ops.length} 个文本元素`, ops } : { summary: OFFLINE_HELP, ops: [] };
  }
  // deck
  const t = templatesForProject(deck.id).find((x) => ins.includes(x.name) || ins.includes(x.id) || (x.name.split(' · ')[0] && ins.includes(x.name.split(' · ')[0])));
  if (t && /模板|风格|套用|换成/.test(ins)) return { summary: `离线规则：整份套用「${t.name}」模板并重新排版`, ops: [{ op: 'apply_template', templateId: t.id }] };
  const c = colorOf(ins);
  if (c && !c.startsWith('theme:') && /主色|主题色|配色|颜色/.test(ins)) return { summary: `离线规则：主色改为 #${c}`, ops: [{ op: 'update_theme', set: { colors: { primary: c } } }] };
  return { summary: OFFLINE_HELP, ops: [] };
}
