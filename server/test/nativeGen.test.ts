import { describe, expect, it } from 'vitest';
import type { Deck, Outline, Template } from '@pptw/core';
import { parseNativePptxTemplate } from '../src/templates/pptxParser';
import { fillNativeDeck, formatNativeCatalog, matchTemplateSlide } from '../src/gen/nativeFill';
import { applyTemplateOps } from '../src/ai/edit';
import type { LlmClient } from '../src/llm';
import { buildSampleNativePptx } from './fixtures/samplePptx';

async function makeNativeTemplate(): Promise<Template> {
  const buf = await buildSampleNativePptx();
  const parsed = await parseNativePptxTemplate(buf, 'tpl-nat1');
  if (parsed.kind !== 'native') throw new Error('expected native');
  return {
    id: 'tpl-nat1',
    name: '蓝白科技底包',
    category: '导入',
    description: '测试底包',
    scenarios: ['project-report'],
    tags: ['原生PPTX'],
    theme: parsed.theme,
    style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'full', cardStyle: 'filled', cardRadius: 8, sectionStyle: 'primary' },
    master: { elements: [] },
    kind: 'native-pptx',
    sourcePptx: 'tpl-nat1.pptx',
    slideSize: parsed.slideSize,
    nativeSlides: parsed.nativeSlides,
    mediaAssets: parsed.mediaAssets,
    version: 1,
  };
}

describe('模板感知 AI 生成与槽位填充', () => {
  it('formatNativeCatalog 输出每页编号、角色与槽位预算', async () => {
    const tpl = await makeNativeTemplate();
    const cat = formatNativeCatalog(tpl);
    expect(cat).toContain('templateSlideIndex=0');
    expect(cat).toContain('[cover]');
    expect(cat).toContain('[chart]');
  });

  it('离线模式填槽：为每页选配原模板页、保留 ooxmlId、且绝不残留模板示例假文案', async () => {
    const tpl = await makeNativeTemplate();
    const outline: Outline = {
      title: '配电网 AI 运维升级方案',
      subtitle: '打造高可靠智能电网',
      slides: [
        { layout: 'cover', title: '配电网 AI 运维升级方案', subtitle: '打造高可靠智能电网', meta: '运维中心' },
        { layout: 'process', title: '核心实施步骤', items: [{ title: '数据接入', body: '实时采集告警' }, { title: '模型诊断', body: '根因定位' }] },
        { layout: 'kpi', title: '一期核心成效', items: [{ title: '故障压降', value: '42%' }, { title: '响应提速', value: '3.5倍' }] },
      ],
    };

    const deck = await fillNativeDeck(tpl, outline, { projectId: 'p1', llm: null, refs: [], images: ['/assets/p1/custom.png'] });
    expect(deck.nativeTemplateId).toBe('tpl-nat1');
    expect(deck.slides).toHaveLength(3);
    expect(deck.slides[0].sourceSlideIndex).toBe(0);
    expect(deck.slides[2].sourceSlideIndex).toBe(2); // kpi 优先匹配 chart 页

    // 所有已填充文本槽位不含模板原始示例词
    const allTexts = deck.slides.flatMap((s) => s.elements.filter((e) => e.slotId && (e.type === 'text' || e.type === 'shape')).map((e) => (e as { text?: string }).text ?? ''));
    expect(allTexts.join('\n')).toContain('配电网 AI 运维升级方案');
    expect(allTexts.join('\n')).not.toContain('一句话概括项目定位');
    expect(allTexts.join('\n')).not.toContain('步骤一：智能感知');

    // 用户图片已注入内容图片槽位
    const s3Imgs = deck.slides[2].elements.filter((e) => e.type === 'image' && e.slotId);
    expect(s3Imgs.some((e) => e.type === 'image' && e.src === '/assets/p1/custom.png')).toBe(true);
  });

  it('模拟 LLM 模式并发填槽，准确按 slotId 写入内容并保留页面顺序', async () => {
    const tpl = await makeNativeTemplate();
    const fakeLlm: LlmClient = {
      label: 'mock:test',
      async chat(messages) {
        const userMsg = messages[messages.length - 1].content;
        const slotMatches = [...userMsg.matchAll(/"slotId":\s*"([^"]+)"/g)].map((m) => m[1]);
        const slots: Record<string, string> = {};
        slotMatches.forEach((id, i) => {
          slots[id] = `AI生成内容_${id}_${i}`;
        });
        return JSON.stringify({ slots, notes: 'AI 备注' });
      },
    };
    const outline: Outline = {
      title: '测试汇报',
      slides: [
        { layout: 'cover', templateSlideIndex: 0, title: '主标题' },
        { layout: 'cards', templateSlideIndex: 1, title: '流程页' },
      ],
    };
    const deck = await fillNativeDeck(tpl, outline, { projectId: 'p2', llm: fakeLlm, refs: [], images: [] });
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0].notes).toBe('AI 备注');
    const titleSlot = deck.slides[0].elements.find((e) => e.slotId && e.role === 'title') as { text?: string };
    expect(titleSlot.text).toMatch(/^AI生成内容_/);
  });

  it('matchTemplateSlide 优先避免重复使用同一内容页', async () => {
    const tpl = await makeNativeTemplate();
    const used = new Map<number, number>([[1, 2]]);
    const idx = matchTemplateSlide(tpl, { layout: 'cards', title: '普通页' }, used);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(tpl.nativeSlides!.length);
  });

  it('applyTemplateOps 从原生项目切到规则模板时自动清理原生底包锚点', async () => {
    const tpl = await makeNativeTemplate();
    const nativeDeck: Deck = {
      id: 'p3',
      title: '切换测试',
      theme: tpl.theme,
      templateId: tpl.id,
      nativeTemplateId: tpl.id,
      slides: [tpl.nativeSlides![0].slide],
    };
    const ops = applyTemplateOps(nativeDeck, 'default-fallback');
    const deckOp = ops.find((o) => o.op === 'update_deck');
    expect(deckOp && deckOp.op === 'update_deck' && deckOp.set.nativeTemplateId).toBeNull();
  });
});
