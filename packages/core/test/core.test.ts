import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { applyPatch, buildDeckFromOutline, checkDeck, checkScope, contentFromSlide, diffDecks, layoutSlide, wrapLines, type Deck, type Outline, type Template } from '../src';

const TPL_DIR = path.resolve(import.meta.dirname, '../../../server/data/templates');
const templates: Template[] = fs.readdirSync(TPL_DIR).map((f) => JSON.parse(fs.readFileSync(path.join(TPL_DIR, f), 'utf8')));
const outline: Outline = {
  title: '测试',
  slides: [
    { layout: 'cover', title: '配电网智能运维平台建设方案', subtitle: '副标题', meta: '汇报人' },
    { layout: 'agenda', title: '目录', items: [{ title: '一' }, { title: '二' }, { title: '三' }, { title: '四' }, { title: '五' }] },
    { layout: 'section', title: '章节' },
    { layout: 'bullets', title: '要点', bullets: Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 条要点，内容长度适中，用于测试两栏排版`) },
    { layout: 'cards', title: '卡片', items: Array.from({ length: 5 }, (_, i) => ({ title: `卡片${i}`, body: '说明文字说明文字说明文字说明文字' })) },
    { layout: 'process', title: '流程', items: Array.from({ length: 6 }, (_, i) => ({ title: `步骤${i}`, body: '说明文字说明文字' })) },
    { layout: 'kpi', title: '指标', items: [{ title: '指标', value: '99%' }, { title: '指标', value: '12 个' }] },
    { layout: 'two-column', title: '对比', left: { heading: '左', bullets: ['a', 'b'] }, right: { heading: '右', bullets: ['c'] } },
    { layout: 'table', title: '表格', table: [['a', 'b', 'c'], ['1', '2', '3']] },
    { layout: 'image-text', title: '图文', bullets: ['x', 'y'] },
    { layout: 'quote', title: '结论' },
    { layout: 'closing', title: '谢谢' },
  ],
};

describe('版式引擎', () => {
  it.each(templates.map((t) => [t.id, t] as const))('模板 %s：所有版式无溢出/越界/重叠/低对比度', (_id, t) => {
    const deck = buildDeckFromOutline(t, outline, 'd');
    expect(deck.slides).toHaveLength(outline.slides.length);
    const high = checkDeck(deck).filter((i) => i.severity === 'high');
    expect(high, JSON.stringify(high, null, 1)).toEqual([]);
  });
  it('元素 id 全局唯一', () => {
    const deck = buildDeckFromOutline(templates[0], outline, 'd');
    const ids = deck.slides.flatMap((s) => [s.id, ...s.elements.map((e) => e.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('内容缺失时降级为要点版式，不出空页', () => {
    const s = layoutSlide(templates[0], { layout: 'cards', title: '无条目', bullets: ['a'] }, { deckTitle: 'x', sectionIndex: 1 });
    expect(s.layout).toBe('bullets');
  });
  it('contentFromSlide 可往返（重新排版不丢内容）', () => {
    const deck = buildDeckFromOutline(templates[0], outline, 'd');
    const c = contentFromSlide(deck.slides[4])!;
    expect(c.items?.map((i) => i.title)).toEqual(outline.slides[4].items!.map((i) => i.title));
  });
});

describe('Patch 与范围校验', () => {
  const deck: Deck = buildDeckFromOutline(templates[0], outline, 'd');
  const s = deck.slides[3];
  const [a, b] = s.elements.filter((e) => e.type === 'text');
  it('元素范围：只允许修改选中元素', () => {
    const v = checkScope(deck, { type: 'element', slideId: s.id, elementIds: [a.id] }, [
      { op: 'update_element', slideId: s.id, elementId: a.id, set: { text: 'ok' } },
      { op: 'update_element', slideId: s.id, elementId: b.id, set: { text: 'no' } },
      { op: 'remove_element', slideId: s.id, elementId: a.id },
      { op: 'update_theme', set: { colors: { primary: '000000' } } },
    ]);
    expect(v.map((x) => x.index)).toEqual([1, 2, 3]);
  });
  it('页面范围：不允许修改其他页', () => {
    const v = checkScope(deck, { type: 'slide', slideId: s.id }, [
      { op: 'update_element', slideId: deck.slides[0].id, elementId: deck.slides[0].elements[0].id, set: {} },
      { op: 'add_slide', slide: { elements: [] } },
    ]);
    expect(v).toHaveLength(2);
  });
  it('禁止修改 id/type；引用不存在的元素被拒绝', () => {
    const v = checkScope(deck, { type: 'deck' }, [
      { op: 'update_element', slideId: s.id, elementId: a.id, set: { id: 'x' } },
      { op: 'update_element', slideId: s.id, elementId: 'e_missing', set: {} },
    ]);
    expect(v).toHaveLength(2);
  });
  it('applyPatch 是纯函数，且只改动目标元素', () => {
    const before = JSON.stringify(deck);
    const { deck: after, touched } = applyPatch(deck, [{ op: 'update_element', slideId: s.id, elementId: a.id, set: { text: '新文字', style: { bold: true } } }]);
    expect(JSON.stringify(deck)).toBe(before);
    expect(touched).toEqual([a.id]);
    const d = diffDecks(deck, after);
    expect(d.changedElements).toEqual([a.id]);
    expect(d.themeChanged).toBe(false);
    const na = after.slides[3].elements.find((e) => e.id === a.id)!;
    expect(na.type === 'text' && na.style.bold && na.style.fontSize === (a as typeof na).style.fontSize).toBe(true);
  });
  it('replace_slide 保留页面 id，新增元素 id 去重', () => {
    const { deck: after } = applyPatch(deck, [{ op: 'replace_slide', slideId: s.id, slide: { elements: [{ ...a }, { ...a }] } }]);
    const ns = after.slides[3];
    expect(ns.id).toBe(s.id);
    expect(new Set(ns.elements.map((e) => e.id)).size).toBe(2);
  });
  it('坐标被钳制在合理范围', () => {
    const { deck: after } = applyPatch(deck, [{ op: 'update_element', slideId: s.id, elementId: a.id, set: { x: 99999, w: -5 } }]);
    const e = after.slides[3].elements.find((x) => x.id === a.id)!;
    expect(e.x).toBeLessThan(1280);
    expect(e.w).toBeGreaterThanOrEqual(4);
  });
});

describe('文本度量', () => {
  it('中文可任意断行，英文按词断行', () => {
    expect(wrapLines('国家电网数字化转型', 60, 16).length).toBeGreaterThan(1);
    const l = wrapLines('hello world platform', 90, 16);
    expect(l.every((x) => !/^\S+\s\S*$/.test(x) || x.split(' ').every((w) => ['hello', 'world', 'platform', ''].includes(w)))).toBe(true);
  });
});
