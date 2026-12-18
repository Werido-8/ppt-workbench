import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { extractThemeFromPptx } from '../src/templates/pptxTheme.js';
import { makePptx } from './helpers.js';

/** 重写 theme1.xml 的 clrScheme/fontScheme */
async function withTheme(clr: string, major: string, minor: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await makePptx(1));
  const f = zip.file('ppt/theme/theme1.xml')!;
  let xml = await f.async('string');
  xml = xml.replace(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/, `<a:clrScheme name="Test Scheme">${clr}</a:clrScheme>`);
  xml = xml.replace(/<a:majorFont>[\s\S]*?<\/a:majorFont>/, major).replace(/<a:minorFont>[\s\S]*?<\/a:minorFont>/, minor);
  zip.file('ppt/theme/theme1.xml', xml);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const rgb = (t: string, v: string) => `<a:${t}><a:srgbClr val="${v}"/></a:${t}>`;
const sys = (t: string, n: string, v: string) => `<a:${t}><a:sysClr val="${n}" lastClr="${v}"/></a:${t}>`;
const accents = (a: string[]) => a.map((v, i) => rgb(`accent${i + 1}`, v)).join('') + rgb('hlink', '0000FF') + rgb('folHlink', '800080');

describe('extractThemeFromPptx', () => {
  it('maps colors, fonts and slide size', async () => {
    const buf = await withTheme(
      sys('dk1', 'windowText', '000000') + sys('lt1', 'window', 'ffffff') + rgb('dk2', '1f3a5f') + rgb('lt2', 'e7e6e6') +
        accents(['c00000', '00aa55', '112233', '445566', '778899', 'aabbcc']),
      '<a:majorFont><a:latin typeface="Arial"/><a:ea typeface="微软雅黑"/></a:majorFont>',
      '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/></a:minorFont>',
    );
    const t = await extractThemeFromPptx(buf);
    expect(t.name).toBe('Test Scheme');
    expect(t.colors).toMatchObject({
      primary: 'C00000', secondary: '1F3A5F', accent: '00AA55',
      background: 'FFFFFF', text: '000000',
      textMuted: '737373', line: 'D9D9D9',
    });
    // surface = E7E6E6 与白 92% 混合
    expect(t.colors.surface).toBe('FDFDFD');
    expect(t.fonts).toEqual({ heading: '微软雅黑', body: 'Calibri' });
    expect(t.slideSize).toEqual({ cx: 9144000, cy: 5143500 });
    for (const c of Object.values(t.colors)) expect(c).toMatch(/^[0-9A-F]{6}$/);
  });

  it('falls back to accent2 when dk2 is too close to dk1 / light, accent4 when accent2==primary', async () => {
    const buf = await withTheme(
      rgb('dk1', '000000') + rgb('lt1', 'FFFFFF') + rgb('dk2', '0A0A0A') + rgb('lt2', 'EEEEEE') +
        accents(['336699', '336699', '111111', '996633', '222222', '333333']),
      '<a:majorFont><a:latin typeface="+mj-lt"/></a:majorFont>',
      '<a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont>',
    );
    const t = await extractThemeFromPptx(buf);
    expect(t.colors.secondary).toBe('336699');
    expect(t.colors.accent).toBe('996633');
    expect(t.fonts).toEqual({ heading: 'Microsoft YaHei', body: 'Segoe UI' });
  });

  it('throws on a non-zip', async () => {
    await expect(extractThemeFromPptx(Buffer.from('nope'))).rejects.toThrow('无法解析模板');
  });
});
