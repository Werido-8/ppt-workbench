/** 讲稿的听众类型。name 与 speaker-notes Skill 里「## 听众：X」一节对应 */
export const NOTE_AUDIENCES = [
  { id: 'customer', name: '客户', hint: '从对方的业务和痛点讲起，少说技术词' },
  { id: 'leader', name: '领导', hint: '先说结论，讲清影响、进展和要定的事' },
  { id: 'expert', name: '技术专家', hint: '讲为什么这么选、边界和验证情况' },
  { id: 'team', name: '内部团队', hint: '讲现状、原因和各自接下来做什么' },
] as const;

export type NoteAudience = (typeof NOTE_AUDIENCES)[number]['id'];

const BY_SCENARIO: Record<string, NoteAudience> = {
  presales: 'customer',
  'customer-comm': 'customer',
  'product-intro': 'customer',
  'tech-solution': 'expert',
  'project-report': 'leader',
  'work-summary': 'leader',
};

/** 按需求里填写的受众、场景推断讲给谁听；都没写时按给领导汇报处理 */
export function inferNoteAudience(brief?: { audience?: string; scenario?: string; topic?: string; purpose?: string; requirements?: string } | null): NoteAudience {
  const who = brief?.audience ?? '';
  if (/技术(负责人|专家|人员|团队|评审|同事)|架构师|工程师|专家/.test(who)) return 'expert';
  if (/客户|甲方|用户单位|合作伙伴|采购/.test(who)) return 'customer';
  if (/领导|管理层|高管|老板|决策|总经理|总监|董事/.test(who)) return 'leader';
  if (/团队|同事|部门|员工|内部|新人/.test(who)) return 'team';
  const text = [brief?.topic, brief?.purpose, brief?.requirements].filter(Boolean).join('\n');
  if (/(给|向|面向|对|跟)[^，。；\n]{0,6}(客户|甲方)/.test(text)) return 'customer';
  if (/(给|向|面向|对|跟)[^，。；\n]{0,6}(领导|管理层|老板)/.test(text)) return 'leader';
  return BY_SCENARIO[brief?.scenario ?? ''] ?? 'leader';
}
