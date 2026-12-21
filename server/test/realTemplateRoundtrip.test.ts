import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import JSZip from 'jszip';
import type { Outline, Template, TextElement } from '@pptw/core';
import { parseNativePptxTemplate } from '../src/templates/pptxParser';
import { fillNativeDeck } from '../src/gen/nativeFill';
import { exportNativePptx } from '../src/export/ooxmlPatcher';
import { descendantsByLocal, parseRels, parseXmlSafe, relsPathFor, resolveZipPath } from '../src/templates/ooxmlUtils';

const REAL_TEMPLATES = [
  { name: '蓝白简约科技风', path: 'd:\\Work\\SKILLS\\入选模板\\项目介绍通用模板_蓝白简约科技风.pptx', expectedSlides: 15 },
  { name: '翡翠磨砂科技风', path: 'd:\\Work\\SKILLS\\入选模板\\项目介绍通用模板_翡翠磨砂科技风.pptx', expectedSlides: 16 },
];

const SAMPLE_OUTLINE: Outline = {
  title: '智慧能源协同平台建设方案',
  subtitle: '面向集团级数据治理与智能决策',
  slides: [
    { layout: 'cover', title: '智慧能源协同平台建设方案', subtitle: '面向集团级数据治理与智能决策', meta: '数字能源研究院 · 2026' },
    { layout: 'agenda', title: '汇报目录', items: [{ title: '建设背景' }, { title: '总体架构' }, { title: '实施路径' }, { title: '核心价值' }] },
    { layout: 'section', title: '建设背景与痛点分析', subtitle: '业务协同进入深水区' },
    { layout: 'two-column', title: '现状痛点与目标对比', left: { heading: '当前瓶颈', bullets: ['多套系统孤岛严重', '经验难以沉淀复用'] }, right: { heading: '建设目标', bullets: ['统一数据语义底座', '全链路智能闭环'] } },
    { layout: 'cards', title: '总体分层架构设计', items: [{ title: '统一入口层', body: '门户与移动工作台' }, { title: '智能引擎层', body: '知识图谱与协同推理' }, { title: '数据底座层', body: '实时汇聚与治理' }, { title: '安全保障层', body: '全链路审计可控' }] },
    { layout: 'process', title: '端到端标准实施路径', items: [{ title: '需求调研', body: '梳理核心场景' }, { title: '蓝图设计', body: '定义架构与接口' }, { title: '试点验证', body: '小切口验证价值' }, { title: '规模推广', body: '全集团复制落地' }] },
    { layout: 'closing', title: '感谢聆听', subtitle: '欢迎各位领导交流指导', meta: '数字能源研究院' },
  ],
};

describe('真实企业 PPTX 模板端到端回环验证', () => {
  for (const item of REAL_TEMPLATES) {
    const exists = fs.existsSync(item.path);
    const runner = exists ? it : it.skip;

    runner(`${item.name}（${item.expectedSlides} 页）：解析 → 模板复用生成 → 自由编辑 → OOXML 导出完整性`, async () => {
      const srcBuf = fs.readFileSync(item.path);
      const parsed = await parseNativePptxTemplate(srcBuf, `real-${item.expectedSlides}`);
      expect(parsed.kind).toBe('native');
      if (parsed.kind !== 'native') return;

      expect(parsed.nativeSlides).toHaveLength(item.expectedSlides);
      expect(parsed.mediaFiles.length).toBeGreaterThan(0);
      expect(parsed.nativeSlides[0].archetype).toBe('cover');
      expect(parsed.nativeSlides[parsed.nativeSlides.length - 1].archetype).toBe('closing');

      const tpl: Template = {
        id: `real-${item.expectedSlides}`,
        name: item.name,
        category: '导入',
        description: '真实样本测试',
        scenarios: ['project-report'],
        tags: ['原生PPTX'],
        theme: parsed.theme,
        style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'full', cardStyle: 'filled', cardRadius: 8, sectionStyle: 'primary' },
        master: { elements: [] },
        kind: 'native-pptx',
        sourcePptx: `real-${item.expectedSlides}.pptx`,
        slideSize: parsed.slideSize,
        nativeSlides: parsed.nativeSlides,
        mediaAssets: parsed.mediaAssets,
        version: 1,
      };

      // 生成整份 PPT
      const deck = await fillNativeDeck(tpl, SAMPLE_OUTLINE, { projectId: 'p_real', llm: null, refs: [], images: [] });
      expect(deck.slides).toHaveLength(SAMPLE_OUTLINE.slides.length);
      expect(deck.slides.every((s) => s.sourceSlideIndex !== undefined)).toBe(true);

      // 模拟自由编辑：改文字（含 XML 特殊字符）、移动元素、删元素、自由新增文本框与形状、复制一页、调整页序
      const firstTitle = deck.slides[0].elements.find((e) => e.slotId && (e.type === 'text' || e.type === 'shape')) as TextElement | undefined;
      expect(firstTitle).toBeTruthy();
      firstTitle!.text = '智慧能源 & AI <平台> 2026';
      firstTitle!.x += 20;

      // 删除第 2 页末尾一个元素
      if (deck.slides[1].elements.length > 2) {
        deck.slides[1].elements.pop();
      }
      // 自由新增元素
      deck.slides[0].elements.push(
        { id: 'free_t1', type: 'text', x: 760, y: 600, w: 380, h: 50, text: '自由排版新增注释', style: { fontSize: 14, color: '2563EB', bold: true } },
        { id: 'free_s1', type: 'shape', shape: 'roundRect', x: 760, y: 655, w: 120, h: 32, fill: '2563EB', stroke: null, radius: 6 },
      );
      // 复制第 3 页并调整顺序
      const dup = structuredClone(deck.slides[2]);
      dup.id = 's_dup_real';
      dup.elements = dup.elements.map((e, k) => ({ ...e, id: `ed_${k}` }));
      deck.slides.splice(3, 0, dup);

      // OOXML 差量导出
      const outBuf = await exportNativePptx(deck, srcBuf, parsed.slideSize, { resolveAsset: () => null });
      const outZip = await JSZip.loadAsync(outBuf);

      const presDoc = parseXmlSafe(await outZip.file('ppt/presentation.xml')!.async('string'));
      const sldIds = descendantsByLocal(presDoc, 'sldId');
      expect(sldIds).toHaveLength(deck.slides.length);

      const presRels = parseRels(await outZip.file('ppt/_rels/presentation.xml.rels')!.async('string'));
      parseXmlSafe(await outZip.file('[Content_Types].xml')!.async('string'));

      for (const sldId of sldIds) {
        const rId = sldId.getAttribute('r:id')!;
        const target = resolveZipPath('ppt/presentation.xml', presRels.get(rId)!.target);
        expect(outZip.file(target)).toBeTruthy();
        const xml = await outZip.file(target)!.async('string');
        parseXmlSafe(xml);
        const sRels = parseRels(await outZip.file(relsPathFor(target))?.async('string'));
        for (const r of sRels.values()) {
          if (r.targetMode === 'External') continue;
          const p = resolveZipPath(target, r.target);
          expect(outZip.file(p), `Missing target ${p} from ${target}`).toBeTruthy();
        }
      }

      const outS1 = await outZip.file('ppt/slides/slide1.xml')!.async('string');
      expect(outS1).toContain('智慧能源 &amp; AI &lt;平台&gt; 2026');
      expect(outS1).toContain('自由排版新增注释');
      expect(outS1).toContain('<p:pic');
    });
  }
});
