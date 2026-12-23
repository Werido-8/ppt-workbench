import type { IconName } from '../components/Icons';

/** 首页内置场景提示词：【】内是需要用户补充的内容，点选后会自动选中第一处 */
export interface PromptPreset {
  id: string;
  label: string;
  icon: IconName;
  hint: string;
  scenarioId: string;
  pages: number;
  content: string;
}

export const PROMPT_PRESETS: PromptPreset[] = [
  {
    id: 'progress',
    label: '项目汇报',
    icon: 'barChart',
    hint: '进展、成果、风险和需要领导协调的事',
    scenarioId: 'project-report',
    pages: 8,
    content: `为【项目名称】做一份 8 页的阶段汇报，讲给【汇报对象，如生产管理层】听。

已完成：【主要成果，有数据就写上】
遇到的问题：【风险或卡点】
希望对方：【需要批准或协调的事】

先说结论和整体进度，再讲成果、问题和下一步计划，最后单独一页列出需要协调的事项。`,
  },
  {
    id: 'solution',
    label: '方案介绍',
    icon: 'layers',
    hint: '说清问题、方案架构、实施步骤和价值',
    scenarioId: 'presales',
    pages: 10,
    content: `做一份 10 页的方案介绍：【方案名称】，讲给【客户或决策人】听。

对方现在的问题：【最头疼的两三件事】
我们的做法：【方案要点】

从对方的问题讲起，用一张总体架构图说清方案，再讲核心能力、实施步骤和能带来的变化。技术内容用业务语言解释。`,
  },
  {
    id: 'summary',
    label: '工作总结',
    icon: 'clipboard',
    hint: '季度、年度总结和下阶段计划',
    scenarioId: 'work-summary',
    pages: 8,
    content: `做一份 8 页的【时间范围，如 2026 年第四季度】工作总结，部门或岗位是【部门或岗位】。

重点工作：【三到五件事和结果】
不足：【没做好的地方】
下阶段计划：【目标和重点】

突出最重要的三项成果，每项讲清做了什么、带来什么变化，不足和计划要对应起来。`,
  },
  {
    id: 'product',
    label: '产品介绍',
    icon: 'sparkles',
    hint: '定位、核心功能、使用场景和优势',
    scenarioId: 'product-intro',
    pages: 8,
    content: `做一份 8 页的产品介绍：【产品名称】，面向【目标用户】。

它解决的问题：【用户痛点】
核心功能：【三到五个功能】

用一句话说清产品定位，每个功能都落到用户能得到什么，再配一两个真实的使用场景。画面以产品和场景为主，文字尽量少。`,
  },
  {
    id: 'client',
    label: '客户交流',
    icon: 'users',
    hint: '初次拜访：介绍自己、说到对方关心处',
    scenarioId: 'customer-comm',
    pages: 6,
    content: `做一份 6 页的客户交流材料，拜访【客户名称或行业】，对方参会的是【参会人，如信息部门负责人】。

我们是谁：【一句话介绍】
对方可能关心：【两三个关注点】
想谈成的事：【这次交流的目标】

少讲自己，多讲对方关心的问题和可以一起做的事，最后一页给出明确的下一步建议。`,
  },
  {
    id: 'diagram',
    label: '一页架构图',
    icon: 'workflow',
    hint: '用一页把系统或业务关系讲明白',
    scenarioId: 'tech-solution',
    pages: 1,
    content: `用一页讲清【系统或业务名称】的整体架构。

从下到上分为：【各层名称，如 数据层、平台层、应用层】
每层包含：【主要模块】
要突出的重点：【最核心的一层或一条数据流】

架构图是画面主角，层级和流向一眼能看懂，标题直接写出结论。`,
  },
];

const SLOT_RE = /【[^】]+】/g;
const PRESET_SLOTS = new Set(PROMPT_PRESETS.flatMap((p) => p.content.match(SLOT_RE) ?? []));

/** 只认内置提示词里的占位，用户自己写的【】不受影响 */
export function findSlots(text: string): { start: number; end: number }[] {
  return [...text.matchAll(SLOT_RE)].filter((m) => PRESET_SLOTS.has(m[0])).map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** 用户选择不填时，明确告诉模型缺少这部分信息 */
export function markEmptySlots(text: string): string {
  return text.replace(SLOT_RE, (m) => (PRESET_SLOTS.has(m) ? `（未提供${m.slice(1, -1).split('，')[0]}，不要编造具体数据）` : m));
}

/** 用作项目标题时，去掉没填的占位和只剩空占位的句子 */
export function stripEmptySlots(text: string): string {
  if (!findSlots(text).length) return text;
  const first = text.split('\n')[0];
  const EMPTY = '\u0000';
  return first
    .replace(SLOT_RE, (m) => (PRESET_SLOTS.has(m) ? EMPTY : m))
    .split(/[，。：]/)
    .filter((part) => !part.includes(EMPTY) && part.trim())
    .join('，');
}
