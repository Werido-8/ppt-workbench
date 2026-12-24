/**
 * 离线规则模式：未配置任何模型时使用。
 * 这是"规则 + 抽取"的确定性实现，不是 AI。界面与日志都会标注"离线规则模式"。
 * 价值：没有密钥也能跑通 生成→编辑→导出 闭环；参考资料中的真实内容会被抽取成页面。
 */
import type { Outline, SlideContent, Template, Theme } from '@pptw/core';
import type { Brief } from '../db';
import { templatesForProject } from '../access';
import { getFallbackTemplate, getScenario } from '../registry';

export function offlineBrief(b: Brief): string {
  const sc = getScenario(b.scenario);
  return `# 汇报需求说明：${b.topic?.trim() || b.requirements?.trim().slice(0, 30) || '项目汇报演示' }

## 一、背景与场景
- 场景：${sc?.name ?? '未指定'}
- 受众：${b.audience || '未指定（建议补充）'}
- 用途：${b.purpose || '未指定'}

## 二、内容要求
${b.requirements || '（未填写）'}

## 三、形式要求
- 约 ${b.pageCount ?? sc?.defaultPages ?? 10} 页

> 离线规则模式：本说明由表单字段直接整理，未经模型分析。`;
}

interface Section {
  heading: string;
  lines: string[];
}

/** 按 Markdown 标题 / "第 N 页" 分块 */
export function splitSections(text: string): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const h = line.match(/^#{1,3}\s+(.*)$/) || line.match(/^([一二三四五六七八九十]+、.{2,30})$/) || line.match(/^(\d+(?:\.\d+)?[、.\s].{2,30})$/);
    if (h) {
      cur = { heading: h[1].replace(/^#+\s*/, '').trim(), lines: [] };
      out.push(cur);
    } else {
      if (!cur) {
        cur = { heading: '', lines: [] };
        out.push(cur);
      }
      cur.lines.push(line.replace(/^[-*•·]\s*/, ''));
    }
  }
  return out.filter((s) => s.lines.length > 0);
}

/** 把长句切成不超过 n 字的要点（按句号/分号切分，再截断） */
export function toBullets(lines: string[], max = 5, n = 34): string[] {
  const sents = lines.flatMap((l) => l.split(/(?<=[。；;！!？?])/)).map((s) => s.trim().replace(/[。；;]$/, '')).filter((s) => s.length >= 4);
  return sents.slice(0, max).map((s) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s));
}

export function offlineRefSummary(refs: { name: string; text: string }[]): string {
  return refs
    .map((r) => {
      const secs = splitSections(r.text).slice(0, 12);
      const body = secs.map((s) => `- ${s.heading || '（无标题段落）'}：${toBullets(s.lines, 2, 40).join('；')}`).join('\n');
      return `### ${r.name}\n${body || '（未抽取到文字）'}`;
    })
    .join('\n\n');
}

export function offlineOutline(b: Brief, refs: { name: string; text: string }[]): Outline {
  const sc = getScenario(b.scenario);
  const pages = Math.max(4, Math.min(30, b.pageCount ?? sc?.defaultPages ?? 8));
  const slides: SlideContent[] = [];
  const date = new Date();
  slides.push({ layout: 'cover', title: b.topic, subtitle: b.purpose || sc?.name, meta: `${b.presenter ? b.presenter + ' ｜ ' : ''}${date.getFullYear()} 年 ${date.getMonth() + 1} 月` });

  const sections = refs.flatMap((r) => splitSections(r.text)).filter((s) => s.heading && s.lines.length);
  const bodyPages = pages - 2 - (pages >= 8 ? 1 : 0);
  const body: SlideContent[] = [];
  if (sections.length) {
    // 资料驱动：每个章节一页，版式按内容形态选择
    for (const s of sections.slice(0, bodyPages)) {
      const bl = toBullets(s.lines, 6);
      const short = bl.every((x) => [...x].length <= 50) && bl.length >= 2 && bl.length <= 4;
      const title = [...s.heading].slice(0, 18).join('');
      if (short && body.length % 3 === 1) {
        body.push({ layout: 'cards', title, items: bl.map((x) => { const [h, ...rest] = x.split(/[：:，,]/); return rest.length ? { title: [...h].slice(0, 10).join(''), body: rest.join('，') } : { title: [...x].slice(0, 10).join(''), body: x }; }) });
      } else body.push({ layout: 'bullets', title, bullets: bl });
    }
  } else {
    // 无资料：按场景推荐结构生成骨架，正文来自表单"内容要求"，其余标注待补充
    const req = (b.requirements ?? '').split(/\n|。|；/).map((x) => x.trim()).filter(Boolean);
    const struct = (sc?.structure ?? ['背景', '现状与问题', '方案', '计划', '总结']).filter((x) => !/封面|目录|结束/.test(x));
    struct.slice(0, bodyPages).forEach((name, i) => {
      const chunk = req.slice(i * 3, i * 3 + 3);
      body.push({ layout: 'bullets', title: name, bullets: chunk.length ? chunk : ['（待补充：请在此填写本页要点）'], notes: '离线规则模式生成的骨架页，请补充内容或配置模型后用 AI 完善。' });
    });
  }
  if (pages >= 8 && body.length >= 3) slides.push({ layout: 'agenda', title: '目录', items: body.slice(0, 6).map((x) => ({ title: x.title })) });
  slides.push(...body);
  slides.push({ layout: 'closing', title: '谢谢', subtitle: '欢迎交流指正' });
  return { title: b.topic, slides };
}

const COLOR_WORDS: [RegExp, string][] = [
  [/红|中国红|喜庆/, 'C0392B'],
  [/橙/, 'E67E22'],
  [/金|黄/, 'C99A2E'],
  [/绿|环保|能源|电力/, '0B6E4F'],
  [/青|蓝绿/, '0E7C86'],
  [/深蓝|藏蓝|海军蓝/, '1F3A68'],
  [/蓝|科技/, '2563EB'],
  [/紫/, '6D28D9'],
  [/黑|灰|极简/, '1F2937'],
];

/** 离线风格匹配：关键词选基础模板 + 主色 */
export function offlineStyle(desc: string, projectId: string): { base: Template; theme: Theme; reason: string } {
  const all = templatesForProject(projectId);
  const fallback = getFallbackTemplate();
  const pick = (id: string) => all.find((t) => t.id === id) ?? all[0] ?? fallback;
  let base = pick('business');
  if (/电力|能源|电网|新能源/.test(desc)) base = pick('power-energy');
  else if (/科技|产品|发布|互联网|深色|暗色/.test(desc)) base = pick('tech-product');
  else if (/简约|极简|留白|苹果|干净/.test(desc)) base = pick('minimal');
  else if (/技术|架构|方案|评审/.test(desc)) base = pick('tech-solution');
  const theme = structuredClone(base.theme);
  const hit = COLOR_WORDS.find(([re]) => re.test(desc));
  if (hit) theme.colors.primary = hit[1];
  const hexHit = desc.match(/#?([0-9a-fA-F]{6})\b/);
  if (hexHit) theme.colors.primary = hexHit[1].toUpperCase();
  theme.name = `自定义（基于${base.name}）`;
  return { base, theme, reason: `离线规则：按关键词选择基础模板「${base.name}」${hit || hexHit ? `，主色调整为 #${theme.colors.primary}` : ''}` };
}
