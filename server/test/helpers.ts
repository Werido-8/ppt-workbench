import PptxGenJS from 'pptxgenjs';

/** 用 pptxgenjs 生成 n 页测试 pptx */
export async function makePptx(n = 2): Promise<Buffer> {
  const p = new PptxGenJS();
  p.layout = 'LAYOUT_16x9';
  for (let i = 1; i <= n; i++) {
    const s = p.addSlide();
    s.addText(`标题 ${i} & Co`, { x: 0.5, y: 0.5, w: 8, h: 1, fontSize: 32 });
    s.addText(`正文内容 ${i}`, { x: 0.5, y: 2, w: 8, h: 1, fontSize: 18 });
    if (i === 1) s.addNotes('这是备注');
  }
  return (await p.write({ outputType: 'nodebuffer' })) as Buffer;
}
