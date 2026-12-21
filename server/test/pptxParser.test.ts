import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseNativePptxTemplate } from '../src/templates/pptxParser';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="TechBlue">
  <a:themeElements>
    <a:clrScheme name="TechBlue">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E3A8A"/></a:dk2>
      <a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="06B6D4"/></a:accent2>
      <a:accent3><a:srgbClr val="10B981"/></a:accent3>
      <a:accent4><a:srgbClr val="F59E0B"/></a:accent4>
      <a:accent5><a:srgbClr val="8B5CF6"/></a:accent5>
      <a:accent6><a:srgbClr val="EF4444"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="TechBlue">
      <a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:majorFont>
      <a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`;

export async function buildSampleNativePptx(opts: { cx?: number; cy?: number; zeroSlides?: boolean; injectXxe?: boolean } = {}): Promise<Buffer> {
  const zip = new JSZip();
  const cx = opts.cx ?? 12192000;
  const cy = opts.cy ?? 6858000;

  zip.file('ppt/theme/theme1.xml', opts.injectXxe ? `<!DOCTYPE foo [<!ENTITY xxe "bad">]>${THEME_XML}` : THEME_XML);
  zip.file('ppt/media/logo.png', PNG_1X1);
  zip.file('ppt/media/cube.png', PNG_1X1);

  if (opts.zeroSlides) {
    zip.file(
      'ppt/presentation.xml',
      `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="${cx}" cy="${cy}"/></p:presentation>`,
    );
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
</Types>`,
  );

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
    <p:sldId id="258" r:id="rId3"/>
  </p:sldIdLst>
  <p:sldSz cx="${cx}" cy="${cy}"/>
</p:presentation>`,
  );

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`,
  );

  const logoPic = `<p:pic>
    <p:nvPicPr><p:cNvPr id="2" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr><a:xfrm><a:off x="381000" y="285750"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
  </p:pic>`;

  // Slide 1: Cover with gradient bar, shadow, logo, title, subtitle
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      ${logoPic}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="GradientBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="571500" y="1905000"/><a:ext cx="2857500" cy="114300"/></a:xfrm>
          <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
          <a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="2563EB"/></a:gs><a:gs pos="100000"><a:srgbClr val="06B6D4"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill>
          <a:effectLst><a:outerShdw blurRad="101600" dist="38100" dir="5400000"><a:srgbClr val="000000"><a:alpha val="25000"/></a:srgbClr></a:outerShdw></a:effectLst>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="2286000"/><a:ext cx="6667500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3600" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>企业级数字化平台建设方案</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="5" name="Subtitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="3429000"/><a:ext cx="5715000" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1600"><a:solidFill><a:srgbClr val="64748B"/></a:solidFill></a:rPr><a:t>一句话概括项目定位与核心业务价值</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/></Relationships>`,
  );

  // Slide 2: Cards + dashed stroke + connector + grouped shape + table
  zip.file(
    'ppt/slides/slide2.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      ${logoPic}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="10" name="SlideTitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="476250"/><a:ext cx="9525000" cy="571500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>核心流程与对比矩阵</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="11" name="DashedCard"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="571500" y="1428750"/><a:ext cx="2857500" cy="1905000"/></a:xfrm>
          <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
          <a:ln w="19050"><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill><a:prstDash val="dash"/></a:ln>
        </p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600" b="1"/><a:t>步骤一：智能感知</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:cxnSp>
        <p:nvCxnSpPr><p:cNvPr id="12" name="Conn1"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
        <p:spPr>
          <a:xfrm><a:off x="3524250" y="2381250"/><a:ext cx="952500" cy="0"/></a:xfrm>
          <a:prstGeom prst="line"><a:avLst/></a:prstGeom>
          <a:ln w="19050"><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>
        </p:spPr>
      </p:cxnSp>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="20" name="CardGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="4762500" y="1428750"/><a:ext cx="2857500" cy="1905000"/><a:chOff x="0" y="0"/><a:chExt cx="2857500" cy="1905000"/></a:xfrm></p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="21" name="GroupedText"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="2667000" cy="571500"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600" b="1"/><a:t>步骤二：知识治理</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="30" name="Table1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="571500" y="3810000"/><a:ext cx="7620000" cy="1905000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tr h="476250"><a:tc><a:txBody><a:p><a:r><a:t>阶段</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>目标</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
            <a:tr h="476250"><a:tc><a:txBody><a:p><a:r><a:t>一期</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>底座上线</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide2.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/></Relationships>`,
  );

  // Slide 3: Native chart + circular clipped image + logo
  zip.file(
    'ppt/slides/slide3.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      ${logoPic}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="40" name="ChartTitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="571500" y="476250"/><a:ext cx="9525000" cy="571500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>量化成效趋势</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="41" name="CircleCube"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdCube"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="8572500" y="1428750"/><a:ext cx="2857500" cy="2857500"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="42" name="BarChart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="571500" y="1428750"/><a:ext cx="7620000" cy="4286250"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );
  zip.file(
    'ppt/slides/_rels/slide3.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/>
  <Relationship Id="rIdCube" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/cube.png"/>
  <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`,
  );
  zip.file(
    'ppt/charts/chart1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>季度提升</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:barDir val="col"/>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>实绩</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:spPr><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill></c:spPr>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>68</c:v></c:pt><c:pt idx="1"><c:v>96</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
  <c:externalData r:id="rId1"/>
</c:chartSpace>`,
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('parseNativePptxTemplate', () => {
  it('解析 16:9 模板的形状、渐变、阴影、虚线、连接线、组合、表格、图表与圆形图片，并识别重复 Logo 为锁定装饰', async () => {
    const buf = await buildSampleNativePptx();
    const res = await parseNativePptxTemplate(buf, 'tpl-demo');
    expect(res.kind).toBe('native');
    if (res.kind !== 'native') return;

    expect(res.nativeSlides).toHaveLength(3);
    expect(res.mediaFiles.length).toBeGreaterThanOrEqual(2);

    // Slide 1: cover
    const s1 = res.nativeSlides[0];
    expect(s1.archetype).toBe('cover');
    const bar = s1.slide.elements.find((e) => e.ooxmlId === '3');
    expect(bar?.type).toBe('shape');
    if (bar?.type === 'shape') {
      expect(bar.gradient?.stops.map((st) => st.color)).toEqual(['2563EB', '06B6D4']);
      expect(bar.shadow).toBeTruthy();
    }
    const logo = s1.slide.elements.find((e) => e.ooxmlId === '2');
    expect(logo?.locked).toBe(true);
    expect(s1.slots.some((sl) => sl.ooxmlId === '2')).toBe(false);
    expect(s1.slots.some((sl) => sl.ooxmlId === '4' && sl.role === 'title')).toBe(true);

    // Slide 2: dashed card, connector, grouped shape, table
    const s2 = res.nativeSlides[1];
    const dashed = s2.slide.elements.find((e) => e.ooxmlId === '11');
    expect(dashed?.type === 'shape' && dashed.stroke?.dash).toBe('dash');
    const conn = s2.slide.elements.find((e) => e.ooxmlId === '12');
    expect(conn?.type === 'shape' && conn.shape).toBe('connector');
    const grpChild = s2.slide.elements.find((e) => e.ooxmlId === '20/21');
    expect(grpChild).toBeTruthy();
    expect(grpChild!.x).toBe(510); // (4762500 + 95250) / 9525 = 510
    const tbl = s2.slide.elements.find((e) => e.ooxmlId === '30');
    expect(tbl?.type === 'table' && tbl.rows).toEqual([
      ['阶段', '目标'],
      ['一期', '底座上线'],
    ]);

    // Slide 3: chart + ellipse clipped image
    const s3 = res.nativeSlides[2];
    expect(s3.archetype).toBe('chart');
    const cube = s3.slide.elements.find((e) => e.ooxmlId === '41');
    expect(cube?.type === 'image' && cube.clipShape).toBe('ellipse');
    const chart = s3.slide.elements.find((e) => e.ooxmlId === '42');
    expect(chart?.type).toBe('chart');
    if (chart?.type === 'chart') {
      expect(chart.chartKind).toBe('column');
      expect(chart.categories).toEqual(['Q1', 'Q2']);
      expect(chart.series[0]).toMatchObject({ name: '实绩', values: [68, 96] });
    }
  });

  it('0 页 .potx 返回 theme-only-fallback', async () => {
    const buf = await buildSampleNativePptx({ zeroSlides: true });
    const res = await parseNativePptxTemplate(buf, 'tpl-empty');
    expect(res.kind).toBe('theme-only-fallback');
  });

  it('4:3 非 16:9 模板抛出包含 16:9 提示的错误', async () => {
    const buf = await buildSampleNativePptx({ cx: 9144000, cy: 6858000 });
    await expect(parseNativePptxTemplate(buf, 'tpl-43')).rejects.toThrow(/16:9/);
  });

  it('包含 DOCTYPE/ENTITY 的 XML 被拦截', async () => {
    const buf = await buildSampleNativePptx({ injectXxe: true });
    await expect(parseNativePptxTemplate(buf, 'tpl-xxe')).rejects.toThrow(/DOCTYPE|ENTITY|安全/i);
  });
});
