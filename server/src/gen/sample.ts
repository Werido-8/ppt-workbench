import type { Outline } from '@pptw/core';

/** 模板预览用的示例内容（明确标注为示例，非真实数据） */
export const SAMPLE_OUTLINE: Outline = {
  title: '示例：数字化运维平台建设方案',
  slides: [
    { layout: 'cover', title: '数字化运维平台建设方案', subtitle: '模板预览 · 示例内容', meta: '汇报人：示例部门 ｜ 2026 年 12 月' },
    { layout: 'agenda', title: '目录', items: [{ title: '建设背景与问题' }, { title: '总体方案' }, { title: '实施路径' }, { title: '预期价值与下一步' }] },
    { layout: 'section', title: '建设背景与问题', subtitle: '现有运维方式难以支撑业务规模增长' },
    { layout: 'cards', title: '当前面临的三类问题', subtitle: '示例文字，用于展示卡片版式', items: [
      { title: '信息分散', body: '设备台账、工单、监测数据分布在多个系统，查询需要人工汇总。' },
      { title: '响应滞后', body: '故障发现依赖巡检和电话上报，定位过程缺少数据支撑。' },
      { title: '经验难沉淀', body: '处置经验停留在个人，新人上手周期长，复盘材料不统一。' },
    ] },
    { layout: 'process', title: '分三个阶段推进', items: [
      { title: '数据汇聚', body: '统一台账与监测数据接入，建立设备主数据。' },
      { title: '智能分析', body: '建立告警关联与故障定位模型，辅助研判。' },
      { title: '闭环管理', body: '工单、处置、复盘全流程线上闭环。' },
      { title: '持续优化', body: '按季度评估效果，迭代模型与流程。' },
    ] },
    { layout: 'two-column', title: '建设前后对比', left: { heading: '现状', bullets: ['多系统分别登录查询', '人工汇总日报周报', '处置经验靠口口相传'] }, right: { heading: '目标', bullets: ['一个入口查看全量信息', '报表自动生成、按需订阅', '处置过程沉淀为知识库'] } },
    { layout: 'kpi', title: '阶段目标（示例数字，非实测）', items: [
      { value: '1 个', title: '统一入口', body: '整合现有运维相关系统' },
      { value: '3 类', title: '核心场景', body: '监测、工单、知识' },
      { value: '4 个', title: '实施阶段', body: '按季度滚动推进' },
    ] },
    { layout: 'table', title: '实施计划', table: [['阶段', '主要工作', '时间'], ['一期', '数据汇聚与主数据', '第 1 季度'], ['二期', '分析模型与告警关联', '第 2 季度'], ['三期', '闭环管理与知识库', '第 3 季度']] },
    { layout: 'quote', title: '先打通数据，再谈智能：以闭环管理为抓手，分阶段落地', subtitle: '示例结论页' },
    { layout: 'closing', title: '谢谢', subtitle: '欢迎交流指正' },
  ],
};
