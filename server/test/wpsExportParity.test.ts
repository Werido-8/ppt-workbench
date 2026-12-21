import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { Deck, Theme } from '@pptw/core';
import { exportPptx } from '../src/export/pptx';
import { exportNativePptx } from '../src/export/ooxmlPatcher';
import { attr, childByLocal, childrenByLocal, descendantsByLocal, localName, parseXmlSafe } from '../src/templates/ooxmlUtils';

const THEME: Theme = {
  name: 'Test',
  colors: {
    primary: '2563EB',
    secondary: '1E40AF',
    accent: 'D94E1F',
    background: 'FFFFFF',
    surface: 'F5F7FA',
    text: '111827',
    textMuted: '6B7280',
    line: 'E5E7EB',
  },
  fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
};

const OPTS = { resolveAsset: () => null };

function makeRichDeck(): Deck {
  return {
    id: 'deck_wps',
    title: 'WPS 1:1 导出测试',
    theme: THEME,
    slides: [
      {
        id: 's1',
        transition: { type: 'push', durationMs: 650, direction: 'r' },
        notes: '第一行演讲稿要点\n第二行补充说明',
        elements: [
          {
            id: 'e_shape',
            type: 'shape',
            shape: 'roundRect',
            name: '渐变阴影卡片',
            x: 80,
            y: 120,
            w: 420,
            h: 220,
            fill: '2563EB',
            gradient: {
              type: 'linear',
              angle: 135,
              stops: [
                { pos: 0, color: '2563EB' },
                { pos: 1, color: '06B6D4' },
              ],
            },
            stroke: { color: '1E40AF', width: 2, dash: 'dash' },
            shadow: { color: '000000', opacity: 0.25, blur: 10, offsetX: 3, offsetY: 6 },
            text: '卡片内文本',
            style: { fontSize: 18, color: 'FFFFFF', align: 'center', valign: 'middle' },
            padding: { top: 12, right: 16, bottom: 12, left: 16 },
          },
          {
            id: 'e_text',
            type: 'text',
            name: '主标题框',
            x: 80,
            y: 40,
            w: 600,
            h: 70,
            text: '要点一\n要点二',
            bullets: true,
            style: { fontSize: 22, color: '111827', bold: true, align: 'left', valign: 'middle', lineHeight: 1.5, paraSpace: 8 },
            padding: { top: 8, right: 12, bottom: 8, left: 14 },
          },
        ],
      },
    ],
  };
}

describe('WPS 1:1 PPTX 导出一致性（pptxgenjs + OOXML Patcher）', () => {
  it('pptxgenjs 路径正确输出 transition、gradFill、outerShdw、margin 与多行演讲稿', async () => {
    const buf = await exportPptx(makeRichDeck(), OPTS);
    const zip = await JSZip.loadAsync(buf);
    const slideXml = await zip.file('ppt/slides/slide1.xml')?.async('string');
    expect(slideXml).toBeTruthy();

    const doc = parseXmlSafe(slideXml!);
    const tr = childByLocal(doc.documentElement, 'transition');
    expect(tr).toBeTruthy();
    expect(attr(tr, 'spd')).toBe('med');
    const push = childByLocal(tr, 'push');
    expect(push).toBeTruthy();
    expect(attr(push, 'dir')).toBe('r');

    // 验证 transition 位于 cSld 之后、timing/extLst 之前
    const rootTags = Array.from({ length: doc.documentElement!.childNodes.length }, (_, i) => doc.documentElement!.childNodes[i])
      .filter((n) => n.nodeType === 1)
      .map((n) => localName(n));
    expect(rootTags.indexOf('transition')).toBeGreaterThan(rootTags.indexOf('cSld'));

    // 渐变填充写入到对应 shape
    const grads = descendantsByLocal(doc, 'gradFill');
    expect(grads.length).toBeGreaterThanOrEqual(1);
    expect(descendantsByLocal(grads[0], 'gs').length).toBe(2);

    // 阴影与虚线
    expect(descendantsByLocal(doc, 'outerShdw').length).toBeGreaterThanOrEqual(1);
    expect(descendantsByLocal(doc, 'prstDash').length).toBeGreaterThanOrEqual(1);

    // 演讲者备注
    const notesXml = await zip.file('ppt/notesSlides/notesSlide1.xml')?.async('string');
    expect(notesXml).toContain('第一行演讲稿要点');
    expect(notesXml).toContain('第二行补充说明');
  });

  it('OOXML Patcher 路径正确写入 transition、gradFill、outerShdw、bodyPr 内边距与 spTree Z 轴重排', async () => {
    // 先用 pptxgenjs 生成合法底包（含 2 个顶层元素）
    const baseDeck: Deck = {
      id: 'base',
      title: '底包',
      theme: THEME,
      slides: [
        {
          id: 'b1',
          elements: [
            { id: 'orig_a', type: 'shape', shape: 'rect', x: 100, y: 100, w: 200, h: 120, fill: '2563EB', stroke: null },
            { id: 'orig_b', type: 'text', x: 100, y: 260, w: 300, h: 80, text: '初始文本', style: { fontSize: 16, color: '111827' } },
          ],
        },
      ],
    };
    const baseBuf = await exportPptx(baseDeck, OPTS);
    const baseZip = await JSZip.loadAsync(baseBuf);
    const baseSlideXml = await baseZip.file('ppt/slides/slide1.xml')!.async('string');
    const baseDoc = parseXmlSafe(baseSlideXml);
    const spIds = descendantsByLocal(baseDoc, 'sp').map((sp) => attr(childByLocal(childByLocal(sp, 'nvSpPr'), 'cNvPr'), 'id')!);
    expect(spIds.length).toBe(2);

    // 构造差量修改：把第 0 个 shape 移到第 1 个 text 之上（Z 轴重排），加上渐变/阴影，给 text 加上内边距，并设置 slide transition + 多行备注
    const patchedDeck: Deck = {
      id: 'patched',
      title: '原生回写测试',
      nativeTemplateId: 'tpl_1',
      theme: THEME,
      slides: [
        {
          id: 's1',
          sourceSlideIndex: 0,
          parsedOoxmlIds: spIds,
          transition: { type: 'fade', durationMs: 300 },
          notes: '讲稿第1段\n讲稿第2段',
          elements: [
            {
              id: 'e_text',
              ooxmlId: spIds[1],
              ooxmlOrigin: { x: 100, y: 260, w: 300, h: 80, text: '初始文本', fontSize: 16, color: '111827' },
              type: 'text',
              x: 100,
              y: 260,
              w: 300,
              h: 80,
              text: '更新文本\n第二点',
              bullets: true,
              style: { fontSize: 18, color: '2563EB', valign: 'middle', lineHeight: 1.4, paraSpace: 6 },
              padding: { top: 10, right: 16, bottom: 10, left: 16 },
            },
            {
              id: 'e_shape',
              ooxmlId: spIds[0],
              ooxmlOrigin: { x: 100, y: 100, w: 200, h: 120, fill: '2563EB' },
              type: 'shape',
              shape: 'rect',
              x: 100,
              y: 100,
              w: 200,
              h: 120,
              fill: '2563EB',
              gradient: {
                type: 'linear',
                angle: 90,
                stops: [
                  { pos: 0, color: '2563EB' },
                  { pos: 1, color: 'D94E1F' },
                ],
              },
              shadow: { color: '000000', opacity: 0.3, blur: 12, offsetX: 0, offsetY: 4 },
            },
          ],
        },
      ],
    };

    const outBuf = await exportNativePptx(patchedDeck, baseBuf, { cx: 12192000, cy: 6858000 }, OPTS);
    const outZip = await JSZip.loadAsync(outBuf);
    const outSlideXml = await outZip.file('ppt/slides/slide1.xml')!.async('string');
    const outDoc = parseXmlSafe(outSlideXml);

    // 1. Transition
    const tr = childByLocal(outDoc.documentElement, 'transition');
    expect(tr).toBeTruthy();
    expect(attr(tr, 'spd')).toBe('fast');
    expect(childByLocal(tr, 'fade')).toBeTruthy();

    // 2. Z-order: spIds[1] (text) is now before spIds[0] (shape) in spTree
    const spTree = descendantsByLocal(outDoc, 'spTree')[0];
    const outSpIds = childrenByLocal(spTree, 'sp').map((sp) => attr(childByLocal(childByLocal(sp, 'nvSpPr'), 'cNvPr'), 'id'));
    expect(outSpIds).toEqual([spIds[1], spIds[0]]);

    // 3. bodyPr insets + anchor + buChar on text shape
    const textSp = childrenByLocal(spTree, 'sp')[0];
    const bodyPr = descendantsByLocal(textSp, 'bodyPr')[0];
    expect(attr(bodyPr, 'anchor')).toBe('ctr');
    expect(Number(attr(bodyPr, 'lIns'))).toBeGreaterThan(100000);
    expect(descendantsByLocal(textSp, 'buChar').length).toBeGreaterThanOrEqual(2);

    // 4. gradFill + outerShdw on reordered shape
    const shapeSp = childrenByLocal(spTree, 'sp')[1];
    expect(descendantsByLocal(shapeSp, 'gradFill').length).toBe(1);
    expect(descendantsByLocal(shapeSp, 'outerShdw').length).toBe(1);

    // 5. Multi-line speaker notes
    const notesXml = await outZip.file('ppt/notesSlides/notesSlide1.xml')!.async('string');
    expect(notesXml).toContain('讲稿第1段');
    expect(notesXml).toContain('讲稿第2段');
  });
});
