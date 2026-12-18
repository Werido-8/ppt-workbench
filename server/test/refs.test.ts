import { describe, it, expect } from 'vitest';
import { isLibreOfficeAvailable } from '../src/render/libre.js';
import JSZip from 'jszip';
import { parseReference } from '../src/refs/parse.js';
import { makePptx } from './helpers.js';

async function makeDocx(): Promise<Buffer> {
  const z = new JSZip();
  z.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  z.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  z.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`);
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目概述</w:t></w:r></w:p><w:p><w:r><w:t>这是正文段落。</w:t></w:r></w:p></w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

describe('parseReference', () => {
  it('docx keeps headings', async () => {
    const r = await parseReference(await makeDocx(), 'a.docx');
    expect(r.kind).toBe('docx');
    expect(r.text).toContain('# 项目概述');
    expect(r.text).toContain('这是正文段落');
    expect(r.meta.chars).toBe(r.text.length);
  });

  it('pptx extracts slides, notes, entities', async () => {
    const r = await parseReference(await makePptx(2), 'a.pptx');
    expect(r.kind).toBe('pptx');
    expect(r.meta.slides).toBe(2);
    expect(r.text).toContain('## 第1页');
    expect(r.text).toContain('## 第2页');
    expect(r.text).toContain('标题 1 & Co');
    expect(r.text).toContain('这是备注');
  });

  it('pdf joins pages', async () => {
    if (!(await isLibreOfficeAvailable())) return;
    // 借 soffice 把 pptx 转成 pdf 作为夹具
    const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'refs-pdf-'));
    try {
      await writeFile(join(dir, 'd.pptx'), await makePptx(2));
      await promisify(execFile)('soffice', [`-env:UserInstallation=file://${dir}/p`, '--headless', '--convert-to', 'pdf', '--outdir', dir, join(dir, 'd.pptx')], { timeout: 90_000 });
      const r = await parseReference(await readFile(join(dir, 'd.pdf')), 'd.pdf');
      expect(r.kind).toBe('pdf');
      expect(r.meta.pages).toBe(2);
      expect(r.text).toContain('--- 第2页 ---');
      expect(r.text).toContain('正文内容 1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('text / markdown strip BOM', async () => {
    const m = await parseReference(Buffer.from('\uFEFF# Hi'), 'x.md');
    expect(m).toMatchObject({ kind: 'markdown', text: '# Hi', truncated: false });
    const t = await parseReference(Buffer.from('a,b'), 'x.csv');
    expect(t.kind).toBe('text');
  });

  it('truncates at 60000 chars', async () => {
    const r = await parseReference(Buffer.from('a'.repeat(70_000)), 'big.txt');
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(60_000);
    expect(r.meta.chars).toBe(60_000);
  });

  it('image and unsupported', async () => {
    expect((await parseReference(Buffer.from([1]), 'a.PNG')).kind).toBe('image');
    expect((await parseReference(Buffer.from([1]), 'a.xyz')).kind).toBe('unsupported');
  });

  it('throws clear error for corrupt known types', async () => {
    for (const f of ['bad.docx', 'bad.pptx', 'bad.pdf']) {
      await expect(parseReference(Buffer.from('not a file'), f)).rejects.toThrow('无法解析文件');
    }
  });
});

