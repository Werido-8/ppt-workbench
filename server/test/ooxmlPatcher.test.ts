import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { ChartElement, Deck, ImageElement, ShapeElement, TableElement, TextElement } from '@pptw/core';
import { parseNativePptxTemplate } from '../src/templates/pptxParser';
import { exportNativePptx } from '../src/export/ooxmlPatcher';
import { exportDeckPptx } from '../src/export/pptx';
import { descendantsByLocal, parseRels, parseXmlSafe, relsPathFor, resolveZipPath } from '../src/templates/ooxmlUtils';
import { buildSampleNativePptx, PNG_1X1 } from './fixtures/samplePptx';

const RED_PNG_DATA_URI = `data:image/png;base64,${PNG_1X1.toString('base64')}`;

async function assertZipIntegrity(buf: Buffer, expectedSlideCount: number) {
  const zip = await JSZip.loadAsync(buf);
  const ctXml = await zip.file('[Content_Types].xml')?.async('string');
  expect(ctXml).toBeTruthy();
  parseXmlSafe(ctXml!);

  const presXml = await zip.file('ppt/presentation.xml')?.async('string');
  expect(presXml).toBeTruthy();
  const presDoc = parseXmlSafe(presXml!);
  const sldIds = descendantsByLocal(presDoc, 'sldId');
  expect(sldIds).toHaveLength(expectedSlideCount);

  const presRels = parseRels(await zip.file('ppt/_rels/presentation.xml.rels')?.async('string'));
  const seenSlideTargets = new Set<string>();
  for (const sldId of sldIds) {
    const rId = sldId.getAttribute('r:id');
    expect(rId).toBeTruthy();
    const rel = presRels.get(rId!);
    expect(rel).toBeTruthy();
    const targetPath = resolveZipPath('ppt/presentation.xml', rel!.target);
    expect(zip.file(targetPath)).toBeTruthy();
    seenSlideTargets.add(targetPath);

    // Check slide XML & every slide rel target exists
    const sXml = await zip.file(targetPath)!.async('string');
    parseXmlSafe(sXml);
    const sRels = parseRels(await zip.file(relsPathFor(targetPath))?.async('string'));
    for (const r of sRels.values()) {
      if (r.targetMode === 'External') continue;
      const p = resolveZipPath(targetPath, r.target);
      expect(zip.file(p), `Missing rel target ${p} from ${targetPath}`).toBeTruthy();
    }
  }
  expect(seenSlideTargets.size).toBe(expectedSlideCount);
  return zip;
}

describe('OOXML 克隆与差量回写导出引擎', () => {
  it('未改动元素保留原特效 XML，改动的文本/坐标/删除/图片/表格/图表与自由新增元素/空白页全部准确写入', async () => {
    const srcBuf = await buildSampleNativePptx();
    const parsed = await parseNativePptxTemplate(srcBuf, 'tpl-demo');
    expect(parsed.kind).toBe('native');
    if (parsed.kind !== 'native') return;

    // 构造 5 页：原页 1 + 原页 2 + 原页 3（改图表）+ 原页 3 副本（不改图表）+ 自由新增空白页
    const s1 = structuredClone(parsed.nativeSlides[0].slide);
    const s2 = structuredClone(parsed.nativeSlides[1].slide);
    const s3Edited = structuredClone(parsed.nativeSlides[2].slide);
    const s3Untouched = structuredClone(parsed.nativeSlides[2].slide);
    s3Untouched.id = 's_dup3';
    s3Untouched.elements = s3Untouched.elements.map((e, i) => ({ ...e, id: `edup_${i}` }));

    // 1) Slide 1: 修改标题（含 XML 特殊字符 + 换行），移动副标题，删除无关元素无、新增自由文本框与形状
    const titleEl = s1.elements.find((e) => e.ooxmlId === '4') as TextElement;
    titleEl.text = 'A & B <核心> "方案"\n第二行';
    const subEl = s1.elements.find((e) => e.ooxmlId === '5') as TextElement;
    subEl.x = 120;
    subEl.y = 420;
    s1.elements.push(
      {
        id: 'e_free_txt',
        type: 'text',
        name: '自由备注',
        x: 700,
        y: 500,
        w: 360,
        h: 60,
        text: '工作台自由添加的说明',
        style: { fontSize: 16, color: '2563EB', bold: true },
      },
      {
        id: 'e_free_shape',
        type: 'shape',
        shape: 'roundRect',
        name: '自由标签',
        x: 700,
        y: 580,
        w: 180,
        h: 44,
        fill: '2563EB',
        stroke: null,
        radius: 10,
      },
    );

    // 2) Slide 2: 删除连接线 (ooxmlId='12')，修改表格内容
    s2.elements = s2.elements.filter((e) => e.ooxmlId !== '12');
    const tblEl = s2.elements.find((e) => e.ooxmlId === '30') as TableElement;
    tblEl.rows = [
      ['阶段', '核心交付'],
      ['一期', '智能引擎上线'],
    ];

    // 3) Slide 3 (Edited): 替换图片 + 修改图表数值
    const imgEl = s3Edited.elements.find((e) => e.ooxmlId === '41') as ImageElement;
    imgEl.src = RED_PNG_DATA_URI;
    const chartEl = s3Edited.elements.find((e) => e.ooxmlId === '42') as ChartElement;
    chartEl.categories = ['Q1', 'Q2', 'Q3'];
    chartEl.series = [{ name: '新实绩', values: [80, 110, 145], color: '2563EB' }];

    // 4) Free blank slide (no sourceSlideIndex)
    const freeSlide = {
      id: 's_free',
      background: { color: 'FFFFFF' },
      elements: [
        {
          id: 'ef_1',
          type: 'text',
          x: 80,
          y: 80,
          w: 600,
          h: 60,
          text: '完全自由新增的页面',
          style: { fontSize: 26, color: '0F172A', bold: true },
        } as TextElement,
        {
          id: 'ef_2',
          type: 'image',
          x: 80,
          y: 180,
          w: 200,
          h: 120,
          src: RED_PNG_DATA_URI,
        } as ImageElement,
      ],
    };

    const deck: Deck = {
      id: 'proj_test',
      title: '差量导出测试',
      theme: parsed.theme,
      templateId: 'tpl-demo',
      nativeTemplateId: 'tpl-demo',
      slides: [s1, s2, s3Edited, s3Untouched, freeSlide],
    };

    const outBuf = await exportNativePptx(deck, srcBuf, parsed.slideSize, { resolveAsset: () => null });
    const outZip = await assertZipIntegrity(outBuf, 5);

    // 验证 Slide 1：未改动 GradientBar 保留 gradFill 与 outerShdw；标题文本转义正确；副标题坐标更新；新增自由文本框写入
    const outS1 = await outZip.file('ppt/slides/slide1.xml')!.async('string');
    expect(outS1).toContain('gradFill');
    expect(outS1).toContain('outerShdw');
    expect(outS1).toContain('A &amp; B &lt;核心&gt;');
    expect(outS1).toContain('第二行');
    expect(outS1).toContain(`x="${Math.round(120 * 9525)}"`);
    expect(outS1).toContain('工作台自由添加的说明');

    // 验证 Slide 2：连接线 id=12 已删除，表格新文本写入
    const outS2 = await outZip.file('ppt/slides/slide2.xml')!.async('string');
    expect(outS2).not.toContain('name="Conn1"');
    expect(outS2).toContain('智能引擎上线');

    // 验证 Slide 3 & 4：两个独立 chart XML；改过的更新了数值且移除了 externalData；未改的保留原值 68/96 与 externalData
    const s3Rels = parseRels(await outZip.file('ppt/slides/_rels/slide3.xml.rels')!.async('string'));
    const s4Rels = parseRels(await outZip.file('ppt/slides/_rels/slide4.xml.rels')!.async('string'));
    const s3ChartTarget = [...s3Rels.values()].find((r) => r.type.endsWith('/chart'))!.target;
    const s4ChartTarget = [...s4Rels.values()].find((r) => r.type.endsWith('/chart'))!.target;
    expect(s3ChartTarget).not.toBe(s4ChartTarget);

    const s3ChartXml = await outZip.file(resolveZipPath('ppt/slides/slide3.xml', s3ChartTarget))!.async('string');
    const s4ChartXml = await outZip.file(resolveZipPath('ppt/slides/slide4.xml', s4ChartTarget))!.async('string');
    expect(s3ChartXml).toContain('145');
    expect(s3ChartXml).toContain('Q3');
    expect(s3ChartXml).not.toContain('externalData');
    expect(s4ChartXml).toContain('96');
    expect(s4ChartXml).toContain('externalData');

    // 验证 Slide 5（自由空白页）包含文本与图片
    const outS5 = await outZip.file('ppt/slides/slide5.xml')!.async('string');
    expect(outS5).toContain('完全自由新增的页面');
    expect(outS5).toContain('<p:pic');
  });

  it('原底包丢失时 exportDeckPptx 自动降级为 pptxgenjs 并返回 warning', async () => {
    const srcBuf = await buildSampleNativePptx();
    const parsed = await parseNativePptxTemplate(srcBuf, 'tpl-demo');
    if (parsed.kind !== 'native') throw new Error('expected native');
    const deck: Deck = {
      id: 'proj_missing',
      title: '降级测试',
      theme: parsed.theme,
      nativeTemplateId: 'tpl-missing',
      slides: [parsed.nativeSlides[0].slide],
    };
    const r = await exportDeckPptx(deck, {
      resolveAsset: () => null,
      getNativePptx: async () => null,
    });
    expect(r.buffer.length).toBeGreaterThan(1000);
    expect(r.warning).toBeTruthy();
  });

  it('评审修复回归：OOXML schema 节点顺序、chart extLst/rels、未解析节点保留、组合子元素移动、表格加列、非标准 16:9 缩放与背景改色', async () => {
    // 构造包含 rPr(<a:ln>+<a:gradFill>+<a:cs>), 无边框含 effectLst 的形状, 无 xfrm 的未解析占位 sp, 含 extLst 和 style rel 的 chart, 且使用 10x5.625" (9144000x5143500) 画幅
    const srcBuf = await buildSampleNativePptx({ cx: 9144000, cy: 5143500 });
    const zip = await JSZip.loadAsync(srcBuf);

    // 注入 rPr 含 <a:ln> + <a:cs>、无 xfrm 占位 sp、无边框 gradFill+effectLst 形状
    let s1Xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    s1Xml = s1Xml.replace(
      '<a:rPr lang="zh-CN" sz="3600" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr>',
      '<a:rPr lang="zh-CN" sz="3600" b="1"><a:ln w="6350"/><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="000000"/></a:gs><a:gs pos="100000"><a:srgbClr val="111111"/></a:gs></a:gsLst></a:gradFill><a:cs typeface="Arial"/></a:rPr>',
    );
    s1Xml = s1Xml.replace(
      '</p:spTree>',
      '<p:sp><p:nvSpPr><p:cNvPr id="99" name="UnparsedPlaceholder"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp></p:spTree>',
    );
    zip.file('ppt/slides/slide1.xml', s1Xml);

    // 注入 chart extLst 与 chart1.xml.rels (包含 chartStyle + embeddings)
    let chXml = await zip.file('ppt/charts/chart1.xml')!.async('string');
    chXml = chXml.replace('</c:strCache>', '<c:extLst/></c:strCache>').replace('</c:numCache>', '<c:extLst/></c:numCache>');
    zip.file('ppt/charts/chart1.xml', chXml);
    zip.file('ppt/charts/style1.xml', '<?xml version="1.0" encoding="UTF-8"?><cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>');
    zip.file(
      'ppt/charts/_rels/chart1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/package" Target="../embeddings/sheet1.xlsx"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/chartStyle" Target="style1.xml"/></Relationships>`,
    );

    const enhancedBuf = await zip.generateAsync({ type: 'nodebuffer' });
    const parsed = await parseNativePptxTemplate(enhancedBuf, 'tpl-reg');
    if (parsed.kind !== 'native') throw new Error('expected native');

    const s1 = structuredClone(parsed.nativeSlides[0].slide);
    const s2 = structuredClone(parsed.nativeSlides[1].slide);
    const s3 = structuredClone(parsed.nativeSlides[2].slide);

    // 1) 修改标题字号/颜色/下划线 + 修改无边框 gradFill+effectLst 形状填充 + 修改背景色
    const tEl = s1.elements.find((e) => e.ooxmlId === '4') as TextElement;
    tEl.style.color = 'FF0000';
    tEl.style.underline = true;
    const barEl = s1.elements.find((e) => e.ooxmlId === '3') as ShapeElement;
    barEl.fill = '10B981';
    s1.background = { color: 'EFF6FF' };

    // 2) 移动组合子元素 20/21 + 表格新增第 3 列
    const grpChild = s2.elements.find((e) => e.ooxmlId === '20/21') as TextElement;
    grpChild.x += 50;
    const tblEl = s2.elements.find((e) => e.ooxmlId === '30') as TableElement;
    tblEl.rows = [
      ['阶段', '目标', '负责人'],
      ['一期', '底座上线', '研发部'],
    ];

    // 3) 修改图表数据
    const chEl = s3.elements.find((e) => e.ooxmlId === '42') as ChartElement;
    chEl.categories = ['H1', 'H2'];
    chEl.series = [{ name: '达成', values: [88, 99] }];

    const deck: Deck = {
      id: 'proj_reg',
      title: '回归校验',
      theme: parsed.theme,
      nativeTemplateId: 'tpl-reg',
      slides: [s1, s2, s3],
    };

    // 故意传入错误默认 slideSize，验证 exportNativePptx 从底包读取真实 sldSz (9144000x5143500)
    const outBuf = await exportNativePptx(deck, enhancedBuf, { cx: 12192000, cy: 6858000 }, { resolveAsset: () => null });
    const outZip = await assertZipIntegrity(outBuf, 3);

    // 验证 Slide 1：rPr 中 ln -> solidFill -> latin -> ea -> cs 顺序正确且无残留 gradFill；bar 中 solidFill 在 effectLst 前；UnparsedPlaceholder 保留；背景色已更新
    const outS1Xml = await outZip.file('ppt/slides/slide1.xml')!.async('string');
    expect(outS1Xml).toContain('UnparsedPlaceholder');
    expect(outS1Xml).toContain('EFF6FF');
    const s1Doc = parseXmlSafe(outS1Xml);
    const sps = descendantsByLocal(s1Doc, 'sp');
    const titleSp = sps.find((sp) => descendantsByLocal(sp, 'cNvPr')[0]?.getAttribute('id') === '4')!;
    const rPr = descendantsByLocal(titleSp, 'rPr')[0]!;
    const rPrTags = Array.from({ length: rPr.childNodes.length }, (_, i) => rPr.childNodes[i])
      .filter((n) => n.nodeType === 1)
      .map((n) => (n as { localName?: string; nodeName: string }).localName || n.nodeName.split(':').pop());
    expect(rPrTags).not.toContain('gradFill');
    expect(rPrTags.indexOf('ln')).toBeLessThan(rPrTags.indexOf('solidFill'));
    expect(rPrTags.indexOf('latin')).toBeLessThan(rPrTags.indexOf('cs'));
    expect(rPrTags.indexOf('ea')).toBeLessThan(rPrTags.indexOf('cs'));
    expect(rPr.getAttribute('u')).toBe('sng');

    const barSp = sps.find((sp) => descendantsByLocal(sp, 'cNvPr')[0]?.getAttribute('id') === '3')!;
    const barSpPr = descendantsByLocal(barSp, 'spPr')[0]!;
    const barTags = Array.from({ length: barSpPr.childNodes.length }, (_, i) => barSpPr.childNodes[i])
      .filter((n) => n.nodeType === 1)
      .map((n) => (n as { localName?: string; nodeName: string }).localName || n.nodeName.split(':').pop());
    expect(barTags.indexOf('solidFill')).toBeLessThan(barTags.indexOf('effectLst'));

    // 验证 Slide 2：组合子元素 20/21 的 x 已更新，且使用 9144000/1280 = 7143.75 EMU/px；表格有 3 列且包含“研发部”
    const outS2Xml = await outZip.file('ppt/slides/slide2.xml')!.async('string');
    expect(outS2Xml).toContain('研发部');
    const s2Doc = parseXmlSafe(outS2Xml);
    const gridCols = descendantsByLocal(s2Doc, 'gridCol');
    expect(gridCols).toHaveLength(3);
    const grpSp21 = descendantsByLocal(s2Doc, 'sp').find((sp) => descendantsByLocal(sp, 'cNvPr')[0]?.getAttribute('id') === '21')!;
    const off21 = descendantsByLocal(grpSp21, 'off')[0]!;
    // 原 x=95250，移动 +50px * (9144000/1280) = +357188 -> 约 452438
    expect(Number(off21.getAttribute('x'))).toBeGreaterThan(400000);

    // 验证 Slide 3：chart XML 中 pt 位于 extLst 之前；chart rels 保留了 chartStyle 且剔除了 embeddings
    const s3Rels = parseRels(await outZip.file('ppt/slides/_rels/slide3.xml.rels')!.async('string'));
    const chTarget = [...s3Rels.values()].find((r) => r.type.endsWith('/chart'))!.target;
    const chPath = resolveZipPath('ppt/slides/slide3.xml', chTarget);
    const outChXml = await outZip.file(chPath)!.async('string');
    const outChDoc = parseXmlSafe(outChXml);
    for (const cache of [...descendantsByLocal(outChDoc, 'strCache'), ...descendantsByLocal(outChDoc, 'numCache')]) {
      const tags = Array.from({ length: cache.childNodes.length }, (_, i) => cache.childNodes[i])
        .filter((n) => n.nodeType === 1)
        .map((n) => (n as { localName?: string; nodeName: string }).localName || n.nodeName.split(':').pop());
      const extIdx = tags.indexOf('extLst');
      if (extIdx >= 0) {
        expect(tags.lastIndexOf('pt')).toBeLessThan(extIdx);
      }
    }
    const outChRels = parseRels(await outZip.file(relsPathFor(chPath))?.async('string'));
    expect([...outChRels.values()].some((r) => r.type.endsWith('/chartStyle'))).toBe(true);
    expect([...outChRels.values()].some((r) => r.target.includes('embeddings'))).toBe(false);
  });
});
