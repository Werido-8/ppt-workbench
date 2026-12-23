import { useState } from 'react';
import { Modal, useAsync } from '../ui';
import { Icon, type IconName } from '../components/Icons';
import { api } from '../api';
import type { AppConfig, Pipeline, SkillInfo } from '../api';

type Actor = 'ai' | 'local' | 'you';
interface FlowStep {
  icon: IconName;
  name: string;
  desc: string;
  actor: Actor;
  /** 调用的模型；本地与人工步骤没有 */
  model?: string;
  skills?: SkillInfo[];
}
interface FlowPhase {
  title: string;
  result: string;
  steps: FlowStep[];
}

const ACTOR_LABEL: Record<Actor, string> = { ai: 'AI 完成，按用量计费', local: '本机完成，不收费', you: '由你决定' };
const EFFORT: Record<string, string> = { none: '关闭推理', low: '低推理', medium: '中推理', high: '高推理' };

const shortModel = (ref?: string | null) => (ref ? ref.split(':').slice(1).join(':') || ref : '');

function buildPhases(cfg: AppConfig, skills: SkillInfo[], standard: Pipeline | undefined, direct: boolean): FlowPhase[] {
  const model = (task: string) => {
    const ref = cfg.routing[task] || cfg.routing.default || cfg.activeModel;
    if (!ref) return '未配置模型';
    const own = cfg.efforts?.[task];
    const provider = cfg.providers.find((p) => p.id === ref.split(':')[0])?.reasoningEffort;
    const effort = [own, provider, cfg.reasoningEffort].find((e) => e && e !== 'auto');
    return [shortModel(ref), effort ? EFFORT[effort] : ''].filter(Boolean).join('，');
  };
  const inStage = (stage: string) => {
    const ids = standard?.steps.find((s) => s.stage === stage)?.skills ?? [];
    return skills.filter((s) => ids.includes(s.id));
  };
  const inCanvas = (phase: 'outline' | 'draw' | 'revise') => skills.filter((s) => s.canvas?.[phase]);
  const uniq = (list: SkillInfo[]) => [...new Set(list)];

  const imageOff = cfg.routing.image === 'off';
  const imageStep: FlowStep =
    imageOff || !cfg.imageModel
      ? { icon: 'image', name: '自动配图', desc: imageOff ? '已关闭，页面用图表和图形表达' : '没有可用的图片模型，本步跳过', actor: 'local' }
      : { icon: 'image', name: '自动配图', desc: '按页数安排少量主视觉图片，优先封面', actor: 'ai', model: shortModel(cfg.imageModel) };

  const plan: FlowPhase = direct
    ? {
        title: '规划内容',
        result: '跳过大纲，直接进入绘制',
        steps: [{ icon: 'target', name: '识别页数与要求', desc: '读取你的描述、参考资料和模板', actor: 'local' }],
      }
    : {
        title: '规划内容',
        result: '得到一份可修改的大纲',
        steps: [
          { icon: 'compass', name: '理解需求', desc: '梳理受众、目标和必须讲的内容', actor: 'ai', model: model('default'), skills: inStage('understand') },
          { icon: 'fileText', name: '分析参考资料', desc: '上传了资料或图片时才运行', actor: 'ai', model: model('default'), skills: inStage('analyze_refs') },
          { icon: 'outline', name: '写大纲', desc: '定好每页标题、要点和视觉', actor: 'ai', model: model('outline'), skills: uniq([...inStage('outline'), ...inCanvas('outline')]) },
          { icon: 'check', name: '确认大纲', desc: '可以先调整，确认后才开始画', actor: 'you' },
        ],
      };

  return [
    plan,
    {
      title: '画页面',
      result: '得到完整的可编辑页面',
      steps: [
        {
          icon: 'paintbrush',
          name: direct ? '一次画完所有页' : '逐页绘制',
          desc: direct ? '一次请求生成全部页面，适合一两页的短内容' : '一页一次请求，后一页沿用前面的风格',
          actor: 'ai',
          model: model('default'),
          skills: inCanvas('draw'),
        },
        imageStep,
      ],
    },
    {
      title: '检查与修改',
      result: '满意后导出或分享',
      steps: [
        { icon: 'shieldCheck', name: '页面自检', desc: '测量溢出、裁切和过小的文字', actor: 'local' },
        {
          icon: 'eye',
          name: 'AI 评审本页',
          desc: '点击后才运行：看页面画面，在画布上标出问题',
          actor: 'ai',
          model: model('review'),
          skills: uniq([...skills.filter((s) => s.id === 'slide-design-review'), ...inCanvas('revise')]),
        },
        { icon: 'wand', name: '重绘或修复本页', desc: '按你的要求或勾选的评审意见重画', actor: 'ai', model: model('default'), skills: inCanvas('revise') },
        { icon: 'sliders', name: '局部修改', desc: '只改选中的元素，费用最低', actor: 'ai', model: model('edit') },
        { icon: 'fileText', name: '写讲稿', desc: '点击后才运行：按听众写每页怎么讲', actor: 'ai', model: model('default'), skills: skills.filter((s) => s.id === 'speaker-notes') },
      ],
    },
  ];
}

export function CanvasFlow({ cfg }: { cfg: AppConfig }) {
  const skills = useAsync(() => api.skills(), []);
  const pipes = useAsync(() => api.pipelines(), []);
  const [direct, setDirect] = useState(false);
  const [view, setView] = useState<SkillInfo | null>(null);
  const doc = useAsync(() => (view ? api.skillDoc(view.id) : Promise.resolve(null)), [view?.id]);
  const err = skills.error ?? pipes.error;
  const phases = buildPhases(cfg, skills.data ?? [], pipes.data?.find((p) => p.id === 'standard'), direct);
  const used = (skills.data ?? []).filter((s) => s.mode === 'instructions' && (s.canvas || s.id === 'slide-design-review'));

  return (
    <>
      <div className="section-h">
        <Icon name="workflow" size={16} className="section-h-ico" />
        <h2>生成流程</h2>
        <div className="actions">
          <div className="seg" role="group" aria-label="生成方式">
            <button type="button" className={direct ? '' : 'on'} aria-pressed={!direct} onClick={() => setDirect(false)}>先出大纲</button>
            <button type="button" className={direct ? 'on' : ''} aria-pressed={direct} onClick={() => setDirect(true)}>直接出图</button>
          </div>
        </div>
      </div>
      {err ? <div className="err">{err.message}</div> : null}

      <div className="cflow">
        <div className="cflow-legend">
          {(Object.keys(ACTOR_LABEL) as Actor[]).map((a) => (
            <span key={a}><i className={`cflow-key ${a}`} aria-hidden="true" />{ACTOR_LABEL[a]}</span>
          ))}
        </div>
        <ol className="cflow-phases">
          {phases.map((ph, i) => (
            <li key={ph.title} className="cflow-phase">
              <div className="cflow-head">
                <span className="cflow-num" aria-hidden="true">{i + 1}</span>
                <div>
                  <h3>{ph.title}</h3>
                  <p>{ph.result}</p>
                </div>
              </div>
              <ol className="cflow-steps">
                {ph.steps.map((s) => (
                  <li key={s.name} className={`cflow-step ${s.actor}`}>
                    <span className="cflow-node" title={ACTOR_LABEL[s.actor]}><Icon name={s.icon} size={14} /></span>
                    <div className="cflow-body">
                      <b>{s.name}</b>
                      <p>{s.desc}</p>
                      {s.model ? <span className="cflow-model"><Icon name="cpu" size={11} />{s.model}</span> : null}
                      {s.skills?.length ? (
                        <div className="cflow-skills">
                          {s.skills.map((k) => (
                            <button key={k.id} type="button" title={k.description} onClick={() => setView(k)}>{k.name}</button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </div>

      <div className="section-h">
        <Icon name="bookOpen" size={16} className="section-h-ico" />
        <h2>正在使用的 Skill</h2>
      </div>
      <div className="cskill-list">
        {used.map((s) => {
          const at = phases.flatMap((p) => p.steps).filter((x) => x.skills?.includes(s)).map((x) => x.name);
          return (
            <button key={s.id} type="button" className="cskill" onClick={() => setView(s)}>
              <b>{s.name}</b>
              <span className="cskill-desc">{s.description}</span>
              <span className="cskill-at">{at.length ? `用于${at.join('、')}` : '当前方式下未使用'}</span>
              <Icon name="chevronRight" size={15} />
            </button>
          );
        })}
      </div>

      {view ? (
        <Modal title={view.name} icon="bookOpen" onClose={() => setView(null)}>
          {doc.error ? <div className="err">{doc.error.message}</div> : <pre className="code" style={{ maxHeight: '60vh' }}>{doc.loading ? '加载中…' : (doc.data?.doc ?? '')}</pre>}
        </Modal>
      ) : null}
    </>
  );
}
