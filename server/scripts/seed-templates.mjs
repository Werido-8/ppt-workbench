// 生成内置模板 JSON（可重复执行；模板是可复用设计资产：主题色/字体/母版/版式风格/适用场景）
import fs from 'node:fs';
import path from 'node:path';
const dir = path.resolve(import.meta.dirname, '../data/templates');
fs.mkdirSync(dir, { recursive: true });
const YH = 'Microsoft YaHei';
const master = (footer, opts = {}) => ({
  elements: [
    { id: 'm_line', type: 'shape', shape: 'rect', role: 'decoration', name: '页脚线', x: 64, y: 676, w: 1152, h: 1, fill: 'theme:line', stroke: null },
    ...(opts.topBand ? [{ id: 'm_band', type: 'shape', shape: 'rect', role: 'decoration', name: '顶部色带', x: 0, y: 0, w: 1280, h: 8, fill: 'theme:primary', stroke: null }] : []),
    { id: 'm_footer', type: 'text', role: 'footer', name: '页脚文字', x: 64, y: 684, w: 700, h: 22, text: footer, style: { fontSize: 10, color: 'theme:textMuted', valign: 'middle' } },
  ],
  slideNumber: { x: 1116, y: 684, w: 100, h: 22, style: { fontSize: 10, color: 'theme:textMuted', align: 'right', valign: 'middle' } },
});
const T = [
  {
    id: 'power-energy', name: '电力能源 · 专业', category: '行业', description: '深青绿 + 藏青，适合电网、发电、新能源等行业的专业汇报与方案。',
    scenarios: ['project-report', 'tech-solution', 'presales'], tags: ['电力', '能源', '专业', '稳重'],
    theme: { name: '电力能源', colors: { primary: '0B6E4F', secondary: '14293C', accent: 'F2B233', background: 'FFFFFF', surface: 'EEF5F2', text: '14293C', textMuted: '5F7183', line: 'DCE5E2' }, fonts: { heading: YH, body: YH } },
    style: { titleAccent: 'bar', titleColor: 'text', coverStyle: 'split', cardStyle: 'filled', cardRadius: 6, sectionStyle: 'primary' },
    master: master('电力能源 · 专业汇报', { topBand: false }),
    coverDecorations: [
      { id: 'c1', type: 'shape', shape: 'rect', role: 'decoration', name: '装饰线1', x: 860, y: 120, w: 300, h: 2, fill: 'FFFFFF', fillOpacity: 0.35, stroke: null },
      { id: 'c2', type: 'shape', shape: 'rect', role: 'decoration', name: '装饰线2', x: 900, y: 150, w: 260, h: 2, fill: 'FFFFFF', fillOpacity: 0.25, stroke: null },
    ],
    pipelines: ['standard', 'exec-report'],
  },
  {
    id: 'business', name: '企业商务', category: '风格', description: '藏蓝主色、直角线框卡片，适合经营汇报、工作总结、客户交流。',
    scenarios: ['work-summary', 'customer-comm', 'project-report'], tags: ['商务', '正式', '经营'],
    theme: { name: '企业商务', colors: { primary: '1F3A68', secondary: '2F6FB3', accent: 'D2882C', background: 'FFFFFF', surface: 'F1F4F8', text: '1B2635', textMuted: '5E6B7A', line: 'D9DFE7' }, fonts: { heading: YH, body: YH } },
    style: { titleAccent: 'slant', titleColor: 'text', coverStyle: 'band', cardStyle: 'outline', cardRadius: 0, sectionStyle: 'tint' },
    master: master('企业商务汇报', { topBand: true }),
    pipelines: ['standard', 'fast'],
  },
  {
    id: 'tech-product', name: '科技产品', category: '风格', description: '深色封面、蓝紫渐进配色、大圆角卡片，适合产品介绍与发布。',
    scenarios: ['product-intro', 'presales'], tags: ['科技', '产品', '现代'],
    theme: { name: '科技产品', colors: { primary: '2563EB', secondary: '7C3AED', accent: '06B6D4', background: 'FFFFFF', surface: 'F1F5F9', text: '0F172A', textMuted: '64748B', line: 'E2E8F0' }, fonts: { heading: YH, body: YH } },
    style: { titleAccent: 'dot', titleColor: 'text', coverStyle: 'full', cardStyle: 'filled', cardRadius: 14, sectionStyle: 'primary' },
    master: master('产品介绍'),
    pipelines: ['standard', 'fast'],
  },
  {
    id: 'minimal', name: '简约现代', category: '风格', description: '黑白灰 + 一处橙色强调，留白充足，适合观点表达与内部分享。',
    scenarios: ['work-summary', 'customer-comm', 'product-intro'], tags: ['简约', '留白', '现代'],
    theme: { name: '简约现代', colors: { primary: '111827', secondary: '6B7280', accent: 'E4572E', background: 'FFFFFF', surface: 'F5F5F4', text: '1C1917', textMuted: '6B7280', line: 'E7E5E4' }, fonts: { heading: YH, body: YH } },
    style: { titleAccent: 'none', titleColor: 'text', coverStyle: 'minimal', cardStyle: 'outline', cardRadius: 4, sectionStyle: 'minimal' },
    master: master(''),
    pipelines: ['fast', 'standard'],
  },
  {
    id: 'tech-solution', name: '技术方案汇报', category: '场景', description: '经典蓝 + 青绿，标题用主色，适合技术方案、架构评审、项目立项。',
    scenarios: ['tech-solution', 'project-report', 'presales'], tags: ['技术', '方案', '架构'],
    theme: { name: '技术方案', colors: { primary: '0F4C81', secondary: '2E8F8A', accent: 'F59E0B', background: 'FFFFFF', surface: 'EEF3F8', text: '12263A', textMuted: '5B6B7C', line: 'D8E1EA' }, fonts: { heading: YH, body: YH } },
    style: { titleAccent: 'bar', titleColor: 'primary', coverStyle: 'split', cardStyle: 'outline', cardRadius: 8, sectionStyle: 'tint' },
    master: master('技术方案汇报'),
    pipelines: ['standard', 'exec-report'],
  },
];
for (const t of T) {
  t.version = 1; t.builtin = true; t.updatedAt = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(dir, `${t.id}.json`), JSON.stringify(t, null, 2));
}
console.log('templates:', T.map((t) => t.id).join(', '));
