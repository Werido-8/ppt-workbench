import { splitEditThenAppend } from '../src/canvasIntent';
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { applyPatch, buildDeckFromOutline, checkDeck, checkScope, contentFromSlide, diffDecks, isAllowedImageSrc, layoutSlide, validateDeck, wrapLines, type Deck, type Outline, type Template } from '../src';

const TPL_DIR = path.resolve(import.meta.dirname, '../../../server/data/templates');
const FIXTURE_TEMPLATES: Template[] = [
  {
    id: 'fixture-business',
    name: '商务测试模板',
    category: '测试',
    description: '版式引擎单元测试模板',
    scenarios: ['project-report'],
    tags: ['test'],
    version: 1,
    theme: {
      name: '商务蓝',
      colors: { primary: '1F4E79', secondary: '2E75B6', accent: 'D94E1F', background: 'FFFFFF', surface: 'F5F7FA', text: '1F2937', textMuted: '6B7280', line: 'E5E7EB' },
      fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    },
    style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'split', cardStyle: 'outline', cardRadius: 6, sectionStyle: 'primary' },
    master: { elements: [] },
  },
  {
    id: 'fixture-minimal',
    name: '极简测试模板',
    category: '测试',
    description: '极简风单元测试模板',
    scenarios: ['project-report'],
    tags: ['test'],
    version: 1,
    theme: {
      name: '极简灰',
      colors: { primary: '111827', secondary: '374151', accent: 'EA580C', background: 'FFFFFF', surface: 'F9FAFB', text: '111827', textMuted: '6B7280', line: 'E5E7EB' },
      fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    },
    style: { titleAccent: 'dot', titleColor: 'text', coverStyle: 'minimal', cardStyle: 'filled', cardRadius: 10, sectionStyle: 'tint' },
    master: { elements: [] },
  },
];
const diskTemplates: Template[] = fs.existsSync(TPL_DIR)
  ? fs
      .readdirSync(TPL_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(TPL_DIR, f), 'utf8')))
  : [];
const templates: Template[] = diskTemplates.length ? diskTemplates : FIXTURE_TEMPLATES;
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
  it('页面范围：允许 AI 修改或删除模板中 locked 元素（不锁死 AI 能力）', () => {
    const d2: Deck = structuredClone(deck);
    const target = d2.slides[3].elements[0];
    target.locked = true;
    const v = checkScope(d2, { type: 'slide', slideId: d2.slides[3].id }, [
      { op: 'update_element', slideId: d2.slides[3].id, elementId: target.id, set: { w: 400 } },
      { op: 'remove_element', slideId: d2.slides[3].id, elementId: target.id },
    ]);
    expect(v).toHaveLength(0);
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

describe('原生 PPTX 模型校验与安全边界', () => {
  it('isAllowedImageSrc 允许共享模板资源 /assets/tpl-* 且拒绝跨项目或外部 URL', () => {
    expect(isAllowedImageSrc('/assets/tpl-custom1/image1.png', 'proj_abc')).toBe(true);
    expect(isAllowedImageSrc('/assets/proj_abc/photo.jpg', 'proj_abc')).toBe(true);
    expect(isAllowedImageSrc('/assets/other_proj/a.png', 'proj_abc')).toBe(false);
    expect(isAllowedImageSrc('https://evil.com/x.png', 'proj_abc')).toBe(false);
  });

  it('validateDeck 接受含渐变、阴影、虚线、连接线、圆形图片、图表与原生锚点的 Deck', () => {
    const nativeDeck = {
      id: 'proj_1',
      title: '原生模板测试',
      nativeTemplateId: 'tpl1',
      theme: templates[0].theme,
      slides: [
        {
          id: 's1',
          sourceTemplateId: 'tpl1',
          sourceSlideIndex: 0,
          archetype: 'chart',
          background: {
            color: 'FFFFFF',
            gradient: { type: 'linear', angle: 90, stops: [{ pos: 0, color: '2563EB' }, { pos: 1, color: '06B6D4' }] },
          },
          masterElements: [
            { id: 'm1', type: 'image', x: 20, y: 20, w: 80, h: 40, src: '/assets/tpl-tpl1/logo.png' },
          ],
          elements: [
            {
              id: 'e1',
              type: 'shape',
              shape: 'connector',
              ooxmlId: '10',
              x: 100,
              y: 100,
              w: 200,
              h: 2,
              fill: null,
              stroke: { color: '2563EB', width: 2, dash: 'dash' },
              shadow: { color: '000000', opacity: 0.2, blur: 8, offsetX: 0, offsetY: 4 },
            },
            {
              id: 'e2',
              type: 'image',
              ooxmlId: '11',
              x: 400,
              y: 120,
              w: 200,
              h: 200,
              src: '/assets/tpl-tpl1/cube.png',
              clipShape: 'ellipse',
            },
            {
              id: 'e3',
              type: 'chart',
              ooxmlId: '12',
              x: 100,
              y: 260,
              w: 500,
              h: 300,
              chartKind: 'column',
              title: '季度趋势',
              categories: ['Q1', 'Q2'],
              series: [{ name: '实绩', values: [68, 96], color: '2563EB' }],
            },
          ],
        },
      ],
    } as unknown as Deck;
    expect(validateDeck(nativeDeck, 'proj_1')).toEqual([]);
  });

  it('validateDeck 拒绝非法的 chart 数据结构', () => {
    const badDeck = {
      id: 'proj_1',
      title: '坏图表',
      theme: templates[0].theme,
      slides: [
        {
          id: 's1',
          elements: [
            { id: 'e1', type: 'chart', x: 10, y: 10, w: 300, h: 200, chartKind: 'column', categories: 'bad', series: [{ name: 's', values: ['NaN'] }] },
          ],
        },
      ],
    } as unknown as Deck;
    expect(validateDeck(badDeck, 'proj_1').length).toBeGreaterThan(0);
  });

  it('checkScope 禁止修改元素的 ooxmlId', () => {
    const d = buildDeckFromOutline(templates[0], outline, 'd');
    const s = d.slides[0];
    const el = s.elements[0];
    const v = checkScope(d, { type: 'deck' }, [
      { op: 'update_element', slideId: s.id, elementId: el.id, set: { ooxmlId: '999' } },
    ]);
    expect(v).toHaveLength(1);
  });

  it('applyPatch 的 update_deck 支持清除 nativeTemplateId 且 update_slide 保留纯渐变背景', () => {
    const d: Deck = {
      ...buildDeckFromOutline(templates[0], outline, 'd'),
      nativeTemplateId: 'tpl-nat',
    };
    const { deck: after } = applyPatch(d, [
      { op: 'update_deck', set: { nativeTemplateId: null, templateId: 'business' } },
      {
        op: 'update_slide',
        slideId: d.slides[0].id,
        set: { background: { gradient: { type: 'linear', angle: 90, stops: [{ pos: 0, color: '2563EB' }, { pos: 1, color: '06B6D4' }] } } },
      },
    ]);
    expect(after.nativeTemplateId).toBeUndefined();
    expect(after.slides[0].background?.gradient?.stops).toHaveLength(2);
  });

  it('reorder_element 与 update_slide.transition 正确生效并通过 validateDeck 校验', () => {
    const d = buildDeckFromOutline(templates[0], outline, 'd');
    const s = d.slides[3];
    const firstId = s.elements[0].id;
    const lastIdx = s.elements.length - 1;
    const { deck: after } = applyPatch(d, [
      { op: 'reorder_element', slideId: s.id, elementId: firstId, toIndex: lastIdx },
      { op: 'update_slide', slideId: s.id, set: { transition: { type: 'push', durationMs: 600, direction: 'l' } } },
      { op: 'update_element', slideId: s.id, elementId: firstId, set: { padding: { top: 8, right: 12, bottom: 8, left: 12 } } },
    ]);
    expect(after.slides[3].elements[lastIdx].id).toBe(firstId);
    expect(after.slides[3].transition).toEqual({ type: 'push', durationMs: 600, direction: 'l' });
    expect(validateDeck(after)).toEqual([]);

    const { deck: cleared } = applyPatch(after, [{ op: 'update_slide', slideId: s.id, set: { transition: { type: 'none' } } }]);
    expect(cleared.slides[3].transition).toBeUndefined();
  });

  it('渲染检查：去除误报重叠与页脚小字号告警，支持错别字/重复标点检查与缺失备注提示', () => {
    const d: Deck = {
      id: 'd-chk',
      title: '检查测试',
      theme: templates[0].theme,
      slides: [
        {
          id: 's1',
          layout: 'cards',
          elements: [
            { id: 't1', type: 'text', x: 80, y: 120, w: 400, h: 80, text: '按排系统帐号登录，，再接再励', style: { fontSize: 16, color: '111111' } },
            { id: 't2', type: 'text', x: 90, y: 130, w: 300, h: 60, text: '叠加标签内容', style: { fontSize: 16, color: '111111' } },
            { id: 'foot', type: 'text', role: 'footer', x: 80, y: 680, w: 300, h: 24, text: '页脚 8.5pt 不应误报', style: { fontSize: 8.5, color: '555555' } },
          ],
        },
      ],
    };
    const issues = checkDeck(d);
    expect(issues.some((i) => i.code === 'small-font' && i.elementId === 'foot')).toBe(false);
    expect(issues.some((i) => (i.code as string) === 'overlap')).toBe(false);
    const typos = issues.filter((i) => i.code === 'typo');
    expect(typos.length).toBeGreaterThanOrEqual(3);
    expect(typos[0].fix).toBeDefined();
    expect(issues.some((i) => i.code === 'missing-notes')).toBe(true);

    // 防御缺失 style 的外部新增文本元素不会导致 checkDeck / measureOverflow 崩溃
    const partialDeck = structuredClone(d);
    partialDeck.slides[0].elements.push({ id: 'no_style', type: 'text', x: 80, y: 260, w: 300, h: 40, text: '无 style 的新增元素' } as unknown as typeof d.slides[0]['elements'][number]);
    expect(() => checkDeck(partialDeck)).not.toThrow();
  });
});

describe('一句话里改旧页并追加新页', () => {
  it('只在确实有两件事时拆开', () => {
    expect(splitEditThenAppend('第一页的配图没有参考图好看，  第一页结束后需要继续生成第2页，内容你自己来，3D风格', 1)).toEqual({
      page: 1,
      edit: '第一页的配图没有参考图好看',
      append: '第一页结束后需要继续生成第2页，内容你自己来，3D风格',
    });
    expect(splitEditThenAppend('封面标题改短一点；再加一页讲实施计划', 3)).toMatchObject({ page: 1, append: '再加一页讲实施计划' });
    for (const p of ['继续生成第 2 页，内容和排版你自己来', '参考第一页的风格，继续生成第二页', '第一页不用改，继续生成第二页', '第一页的配图换一张', '保持第一页配色，新增一页，换个版式']) {
      expect(splitEditThenAppend(p, 1), p).toBeNull();
    }
  });
});
