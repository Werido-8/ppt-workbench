/**
 * 右下角极简桌面电子宠物「页仔 · SlideBot」：
 *  - Braun / Teenage Engineering 风格圆角桌面小机器人（纯 SVG，随三套主题自动换装）；
 *  - 双瞳平滑跟随鼠标、自然随机眨眼、靠近微歪头、闲置打瞌睡（Zzz）；
 *  - 实时联动全局任务进度环与状态气泡；
 *  - 支持拖拽摆放、点击展开「灵感便签 & 任务进度」交互面板、一键休眠收起。
 */
import React, { useEffect, useRef, useState } from 'react';
import { currentSlide, useEditor } from '../editor/store';
import { useTheme, type ThemeId } from '../theme';
import { navigate, toast } from '../ui';
import { Icon } from './Icons';
import { usePet, type PetMood } from './petStore';

const PPT_TIPS = [
  '每页 PPT 尽量只传达 1 个核心结论，标题就是结论！',
  '留白不是浪费，至少保留 25% 空白，高级感立现。',
  '选中元素后按住 Shift 拖拽四角，可以等比缩放哦。',
  '在顶部功能区点两下「格式刷」，可以连续刷多个元素！',
  '首页输入框里打 @ 可以直接选用你导入的原 PPTX 底包。',
  '底部演讲者备注支持上下拖拽拉高，导出 1:1 进 WPS 备注页。',
  '按 Shift+F5 可以直接从当前页全屏放映，预览切换动效！',
  '一页文字超过 6 行时，试试让 AI 助手一键「改为卡片式布局」。',
];

const POKE_LINES = [
  '收到！随时准备帮你雕琢下一份演示 ✨',
  '眼睛一直跟着你呢，有什么好点子点我记下来！',
  '切换一下主题试试，我也会跟着换新衣服哦～',
  '需要灵感？点击我打开便签，随时记下汇报金句。',
];

const SKIN: Record<
  ThemeId,
  {
    bodyFill: string;
    bodyShade: string;
    bodyStroke: string;
    visorFill: string;
    visorStroke: string;
    eyeColor: string;
    accent: string;
    blush: string;
    cheekText: string;
  }
> = {
  swiss: {
    bodyFill: '#faf9f6',
    bodyShade: '#ebe8e1',
    bodyStroke: '#cbc7bd',
    visorFill: '#161619',
    visorStroke: '#2b2b30',
    eyeColor: '#ffffff',
    accent: '#d94e1f',
    blush: 'rgba(217, 78, 31, 0.35)',
    cheekText: '#d94e1f',
  },
  obsidian: {
    bodyFill: '#1b1d24',
    bodyShade: '#111217',
    bodyStroke: 'rgba(255, 255, 255, 0.22)',
    visorFill: '#070a10',
    visorStroke: 'rgba(56, 189, 248, 0.35)',
    eyeColor: '#7dd3fc',
    accent: '#38bdf8',
    blush: 'rgba(56, 189, 248, 0.32)',
    cheekText: '#38bdf8',
  },
  atelier: {
    bodyFill: '#faf6ee',
    bodyShade: '#ece4d4',
    bodyStroke: '#cfc4ad',
    visorFill: '#12372a',
    visorStroke: '#1f5441',
    eyeColor: '#faf7f0',
    accent: '#b45309',
    blush: 'rgba(180, 83, 9, 0.34)',
    cheekText: '#b45309',
  },
};

function RobotSvg({
  theme,
  mood,
  look,
  blink,
  progress,
}: {
  theme: ThemeId;
  mood: PetMood;
  look: { x: number; y: number; tilt: number };
  blink: boolean;
  progress: number | null;
}) {
  const sk = SKIN[theme];
  const r = 27;
  const circ = 2 * Math.PI * r;
  const dashOffset = progress !== null ? circ * (1 - Math.max(0.06, Math.min(1, progress / 100))) : circ;

  return (
    <svg width="62" height="62" viewBox="0 0 64 64" className="pet-svg" aria-hidden="true">
      {/* 任务进行中进度光环 */}
      {progress !== null ? (
        <g transform="rotate(-90 32 34)">
          <circle cx="32" cy="34" r={r} fill="none" stroke={sk.bodyStroke} strokeOpacity="0.35" strokeWidth="2.4" />
          <circle
            cx="32"
            cy="34"
            r={r}
            fill="none"
            stroke={sk.accent}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ transition: 'stroke-dashoffset 0.35s ease' }}
          />
        </g>
      ) : null}

      <g transform={`rotate(${look.tilt} 32 36)`} style={{ transition: 'transform 0.16s ease-out' }}>
        {/* 顶部天线与发光感应球 */}
        <line x1="32" y1="15" x2="32" y2="8.5" stroke={sk.bodyStroke} strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="32" cy="7" r="3.4" fill={sk.accent} className={mood === 'working' ? 'pet-orb-pulse' : undefined} />
        <circle cx="31" cy="6" r="1" fill="#ffffff" fillOpacity="0.7" />

        {/* 左右极简侧耳模块 */}
        <rect x="7" y="29" width="4.5" height="12" rx="2.2" fill={sk.bodyShade} stroke={sk.bodyStroke} strokeWidth="1.2" />
        <rect x="52.5" y="29" width="4.5" height="12" rx="2.2" fill={sk.bodyShade} stroke={sk.bodyStroke} strokeWidth="1.2" />

        {/* 圆润桌面机身 */}
        <rect x="11" y="15" width="42" height="38" rx="13" fill={sk.bodyFill} stroke={sk.bodyStroke} strokeWidth="1.5" />
        {/* 底部柔和阴影弧 */}
        <path d="M 15 47 Q 32 52 49 47" fill="none" stroke={sk.bodyShade} strokeWidth="3" strokeLinecap="round" opacity="0.85" />

        {/* OLED 表情面屏 */}
        <rect x="16" y="21" width="32" height="24" rx="8.5" fill={sk.visorFill} stroke={sk.visorStroke} strokeWidth="1.2" />
        {/* 面屏微弱反光 */}
        <path d="M 20 24.5 Q 26 22.8 33 23.5" fill="none" stroke="#ffffff" strokeOpacity="0.14" strokeWidth="1.2" strokeLinecap="round" />

        {/* 双眼区域（随情绪与光标追踪变换） */}
        <g transform={`translate(${look.x}, ${look.y})`}>
          {mood === 'happy' ? (
            <>
              <path d="M 21 34 Q 25 28.5 29 34" fill="none" stroke={sk.eyeColor} strokeWidth="2.4" strokeLinecap="round" />
              <path d="M 35 34 Q 39 28.5 43 34" fill="none" stroke={sk.eyeColor} strokeWidth="2.4" strokeLinecap="round" />
              <circle cx="20.5" cy="38" r="2" fill={sk.blush} />
              <circle cx="43.5" cy="38" r="2" fill={sk.blush} />
            </>
          ) : mood === 'success' ? (
            <>
              <path d="M25 28.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.2z" fill={sk.accent} />
              <path d="M39 28.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.2z" fill={sk.accent} />
            </>
          ) : mood === 'error' ? (
            <>
              <path d="M22 30l6 6M28 30l-6 6" stroke="#f87171" strokeWidth="2.2" strokeLinecap="round" />
              <path d="M36 30l6 6M42 30l-6 6" stroke="#f87171" strokeWidth="2.2" strokeLinecap="round" />
            </>
          ) : mood === 'sleepy' || blink ? (
            <>
              <path d="M 21.5 33.5 Q 25 35.5 28.5 33.5" fill="none" stroke={sk.eyeColor} strokeWidth="2.1" strokeLinecap="round" opacity="0.85" />
              <path d="M 35.5 33.5 Q 39 35.5 42.5 33.5" fill="none" stroke={sk.eyeColor} strokeWidth="2.1" strokeLinecap="round" opacity="0.85" />
            </>
          ) : (
            <>
              {/* 灵动双瞳 */}
              <rect x="21.5" y="28.5" width="7" height="9.5" rx="3.5" fill={sk.eyeColor} />
              <rect x="35.5" y="28.5" width="7" height="9.5" rx="3.5" fill={sk.eyeColor} />
              {/* 瞳孔高光点 */}
              <circle cx={24 + look.x * 0.25} cy={31.2 + look.y * 0.25} r="1.4" fill={mood === 'working' ? sk.accent : sk.visorFill} opacity={mood === 'working' ? 0.95 : 0.35} />
              <circle cx={38 + look.x * 0.25} cy={31.2 + look.y * 0.25} r="1.4" fill={mood === 'working' ? sk.accent : sk.visorFill} opacity={mood === 'working' ? 0.95 : 0.35} />
              {mood === 'working' ? (
                <rect x="20" y="40.5" width="24" height="1.8" rx="0.9" fill={sk.accent} opacity="0.75" className="pet-scan-bar" />
              ) : null}
            </>
          )}
        </g>

        {/* 底部胸口状态微灯 */}
        <circle cx="32" cy="49" r="1.6" fill={mood === 'error' ? '#f87171' : mood === 'working' ? sk.accent : sk.bodyStroke} />
      </g>

      {/* 打瞌睡飘动 Zzz */}
      {mood === 'sleepy' ? (
        <g className="pet-zzz" fill={sk.cheekText} fontFamily="var(--font-mono)" fontWeight="700">
          <text x="48" y="16" fontSize="8">z</text>
          <text x="53" y="10" fontSize="10">Z</text>
        </g>
      ) : null}
    </svg>
  );
}

export function DeskPet({ compact }: { compact: boolean }) {
  const { theme, cycleTheme } = useTheme();
  const { mood, bubble, bubbleRoute, unreadDone, tasks, ideas, minimized, dx, dy, setMood, say, clearUnread, clearFinishedTasks, addIdea, removeIdea, setMinimized, setOffset, resetPosition } = usePet();

  const [open, setOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<'ideas' | 'tasks'>('ideas');
  const [ideaInput, setIdeaInput] = useState('');
  const [look, setLook] = useState({ x: 0, y: 0, tilt: 0 });
  const [blink, setBlink] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const draggingRef = useRef(false);

  const runningTask = tasks.find((t) => t.status === 'running') ?? null;

  // 鼠标追踪（双瞳平滑跟随 + 靠近微歪头）与闲置打瞌睡
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const onMove = (e: MouseEvent) => {
      lastActivityRef.current = Date.now();
      if (usePet.getState().mood === 'sleepy') {
        setMood(usePet.getState().tasks.some((t) => t.status === 'running') ? 'working' : 'idle');
      }
      if (reduced || minimized || !avatarRef.current) return;
      const rect = avatarRef.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const vx = e.clientX - cx;
      const vy = e.clientY - cy;
      const dist = Math.hypot(vx, vy);
      const ang = Math.atan2(vy, vx);
      const mag = Math.min(1, dist / 260);
      const lx = Math.cos(ang) * 3.4 * mag;
      const ly = Math.sin(ang) * 2.4 * mag;
      const tilt = dist < 150 ? Math.max(-7, Math.min(7, (vx / 150) * 7)) : 0;
      setLook({ x: Math.round(lx * 10) / 10, y: Math.round(ly * 10) / 10, tilt: Math.round(tilt * 10) / 10 });
    };
    const onKey = () => {
      lastActivityRef.current = Date.now();
      if (usePet.getState().mood === 'sleepy') setMood('idle');
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('keydown', onKey, { passive: true });

    const sleepTimer = setInterval(() => {
      const st = usePet.getState();
      if (!st.minimized && st.mood === 'idle' && !st.tasks.some((t) => t.status === 'running') && Date.now() - lastActivityRef.current > 65000) {
        setMood('sleepy');
      }
    }, 5000);

    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', onKey);
      clearInterval(sleepTimer);
    };
  }, [minimized, setMood]);

  // 自然随机眨眼
  useEffect(() => {
    if (minimized) return;
    let t1: ReturnType<typeof setTimeout>;
    let t2: ReturnType<typeof setTimeout>;
    const schedule = () => {
      t1 = setTimeout(() => {
        setBlink(true);
        t2 = setTimeout(() => {
          setBlink(false);
          schedule();
        }, 140);
      }, 3000 + Math.random() * 3200);
    };
    schedule();
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [minimized]);

  // 点击外部关闭弹出面板
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // 拖拽移动宠物位置（短按视为点击展开面板）
  const onAvatarMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const startDx = dx;
    const startDy = dy;
    let moved = false;
    draggingRef.current = false;

    const move = (ev: MouseEvent) => {
      const ddx = ev.clientX - sx;
      const ddy = ev.clientY - sy;
      if (!moved && Math.hypot(ddx, ddy) < 5) return;
      moved = true;
      draggingRef.current = true;
      const minDx = -(window.innerWidth - 120);
      const maxDx = 12;
      const minDy = -(window.innerHeight - 120);
      const maxDy = 12;
      setOffset(
        Math.max(minDx, Math.min(maxDx, startDx + ddx)),
        Math.max(minDy, Math.min(maxDy, startDy + ddy)),
      );
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setTimeout(() => {
        draggingRef.current = false;
      }, 40);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const handleAvatarClick = () => {
    if (draggingRef.current) return;
    if (!open && (unreadDone > 0 || runningTask)) {
      setPanelTab('tasks');
      clearUnread();
    }
    setOpen((v) => !v);
    if (!runningTask && unreadDone === 0) {
      say(POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)], 'happy', 2600);
    }
  };

  const jumpToTaskRoute = (route?: string) => {
    if (!route) return;
    clearUnread();
    setOpen(false);
    say(null);
    navigate(route);
  };

  const handleIdeaSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ideaInput.trim()) return;
    addIdea(ideaInput);
    setIdeaInput('');
    say('好点子已记下！随时可一键应用 💡', 'happy', 2400);
  };

  const sendIdeaToNewPpt = (text: string) => {
    try {
      window.sessionStorage.setItem('pptw:draftBrief', JSON.stringify({ topic: text }));
      window.sessionStorage.setItem('pptw:draftTopic', text);
    } catch {
      /* ignore */
    }
    setOpen(false);
    navigate('/new');
    say('已帮你带入新建向导，准备生成大纲！', 'happy', 2600);
  };

  const sendIdeaToNotes = (text: string) => {
    const st = useEditor.getState();
    const slide = currentSlide(st);
    if (!slide) return;
    const merged = slide.notes?.trim() ? `${slide.notes.trim()}\n${text}` : text;
    st.apply([{ op: 'update_slide', slideId: slide.id, set: { notes: merged } }], '写入灵感备注');
    toast('已将灵感写入当前页演讲者备注');
    say('已写入本页演讲稿，导出会 1:1 保留哦！', 'success', 2600);
  };

  const sendIdeaToAi = (text: string) => {
    window.dispatchEvent(new CustomEvent('pptw:ai-send', { detail: { text } }));
    setOpen(false);
    say('已把这条想法转交给 AI 助手处理～', 'working', 2400);
  };

  const tellTip = () => {
    const tip = PPT_TIPS[Math.floor(Math.random() * PPT_TIPS.length)];
    say(tip, 'happy', 5200);
  };

  // 工作台模式下自动左移避开右侧 344px AI 面板和底部状态栏
  const baseRight = compact ? 360 : 22;
  const baseBottom = compact ? 38 : 22;

  if (minimized) {
    return (
      <div className="pet-dock-min" style={{ right: compact ? 356 : 16, bottom: compact ? 36 : 16 }}>
        <button
          type="button"
          className={`pet-min-pill ${runningTask ? 'working' : ''}`}
          onClick={() => {
            setMinimized(false);
            say('我回来啦！有什么需要帮忙的？', 'happy', 2400);
          }}
          title="唤醒桌面小机器人 页仔 · SlideBot"
        >
          <span className="pet-min-eye" />
          <span className="pet-min-eye" />
          <span>{runningTask ? `${runningTask.title}…` : unreadDone > 0 ? `${unreadDone} 项已完成` : '页仔'}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={`pet-root ${compact ? 'compact' : ''}`}
      style={{
        right: baseRight,
        bottom: baseBottom,
        transform: `translate3d(${dx}px, ${dy}px, 0)`,
      }}
    >
      {/* 互动气泡（任务进度 / 完成可直达跳转 / 贴士） */}
      {bubble && !open ? (
        <div
          className={`pet-bubble mood-${mood} ${bubbleRoute ? 'clickable' : ''}`}
          onClick={() => {
            if (bubbleRoute) {
              jumpToTaskRoute(bubbleRoute);
            } else {
              if (runningTask || unreadDone > 0) {
                setPanelTab('tasks');
                clearUnread();
              }
              setOpen(true);
            }
          }}
          title={bubbleRoute ? '点击直达查看最新进度或结果' : '点击打开灵感与任务面板'}
        >
          <span className="pet-bubble-dot" />
          <span className="pet-bubble-txt">
            {bubble}
            {bubbleRoute ? <span className="pet-bubble-go">直达 →</span> : null}
          </span>
        </div>
      ) : null}

      {/* 点击宠物展开的「灵感 & 任务」悬浮面板 */}
      {open ? (
        <div className="pet-panel">
          <div className="pet-panel-head">
            <div className="pet-panel-brand">
              <span className={`pet-head-dot mood-${mood}`} />
              <b>页仔 · SlideBot</b>
              <span className="faint" style={{ fontSize: 11 }}>
                {runningTask ? '执行中' : mood === 'sleepy' ? '打盹中' : '在线陪伴'}
              </span>
            </div>
            <div className="pet-panel-actions">
              {(dx !== 0 || dy !== 0) ? (
                <button type="button" className="pet-ico-btn" onClick={resetPosition} title="复位到右下角">
                  ↺
                </button>
              ) : null}
              <button
                type="button"
                className="pet-ico-btn"
                onClick={() => {
                  setOpen(false);
                  setMinimized(true);
                }}
                title="收起为休眠胶囊"
              >
                —
              </button>
              <button type="button" className="pet-ico-btn" onClick={() => setOpen(false)} title="关闭面板">
                <Icon name="x" size={12} />
              </button>
            </div>
          </div>

          <div className="pet-panel-tabs">
            <button type="button" className={panelTab === 'ideas' ? 'active' : ''} onClick={() => setPanelTab('ideas')}>
              <Icon name="sparkles" size={12} />
              灵感便签 ({ideas.length})
            </button>
            <button
              type="button"
              className={panelTab === 'tasks' ? 'active' : ''}
              onClick={() => {
                setPanelTab('tasks');
                clearUnread();
              }}
            >
              <Icon name="history" size={12} />
              任务动态 {runningTask ? '●' : unreadDone > 0 ? `(${unreadDone} 完成)` : tasks.length ? `(${tasks.length})` : ''}
            </button>
          </div>

          {panelTab === 'ideas' ? (
            <div className="pet-panel-body">
              <form className="pet-idea-form" onSubmit={handleIdeaSubmit}>
                <input
                  className="input"
                  value={ideaInput}
                  onChange={(e) => setIdeaInput(e.target.value)}
                  placeholder="记一个 PPT 灵感、标题或修改想法…"
                  style={{ height: 30, fontSize: 12 }}
                />
                <button type="submit" className="btn primary sm" disabled={!ideaInput.trim()}>
                  记下
                </button>
              </form>
              <div className="pet-list">
                {ideas.length === 0 ? (
                  <div className="pet-empty">
                    还没有灵感记录。做 PPT 时冒出的金句、结构想法都可以先丢给我保管 ✨
                  </div>
                ) : (
                  ideas.map((item) => (
                    <div key={item.id} className="pet-idea-item">
                      <div className="pet-idea-txt">{item.text}</div>
                      <div className="pet-idea-ops">
                        {compact ? (
                          <>
                            <button type="button" onClick={() => sendIdeaToNotes(item.text)} title="追加到当前页演讲者备注">
                              写入备注
                            </button>
                            <button type="button" onClick={() => sendIdeaToAi(item.text)} title="直接发给 AI 助手执行">
                              发给 AI
                            </button>
                          </>
                        ) : (
                          <button type="button" onClick={() => sendIdeaToNewPpt(item.text)} title="以此灵感新建 PPT">
                            → 新建 PPT
                          </button>
                        )}
                        <span style={{ flex: 1 }} />
                        <button type="button" className="danger" onClick={() => removeIdea(item.id)} title="删除灵感">
                          删除
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="pet-panel-body">
              <div className="pet-list">
                {tasks.length === 0 ? (
                  <div className="pet-empty">暂无任务记录。生成大纲、评审页面或导出 PPTX 时，我会在这里播报进度，做完也会提醒你。</div>
                ) : (
                  tasks.map((t) => (
                    <div
                      key={t.id}
                      className={`pet-task-item st-${t.status} ${t.route ? 'has-link' : ''}`}
                      onClick={() => t.route && jumpToTaskRoute(t.route)}
                      title={t.route ? '点击进入查看' : undefined}
                    >
                      <div className="pet-task-top">
                        <span className={`pet-task-dot st-${t.status}`} />
                        <b>{t.title}</b>
                        <span className="faint" style={{ marginLeft: 'auto', fontSize: 10.5, fontFamily: 'var(--font-mono)' }}>
                          {t.status === 'running' ? (t.progress == null ? '进行中' : `${t.progress}%`) : t.status === 'done' ? '完成' : '失败'}
                        </span>
                      </div>
                      {t.detail ? <div className="pet-task-detail">{t.detail}</div> : null}
                      {t.status === 'running' ? (
                        <div className={`pet-task-bar ${t.progress == null ? 'unknown' : ''}`}>
                          <span style={t.progress == null ? undefined : { width: `${t.progress}%` }} />
                        </div>
                      ) : null}
                      {t.route ? (
                        <div className="pet-task-go-row">
                          <span className="pet-task-go-btn">
                            {t.actionLabel ?? (t.status === 'running' ? '查看实时进度' : '进入查看')} →
                          </span>
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
              {tasks.some((t) => t.status !== 'running') ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                  <button type="button" className="btn ghost sm" style={{ height: 24, fontSize: 11 }} onClick={clearFinishedTasks}>
                    清空已完成
                  </button>
                </div>
              ) : null}
            </div>
          )}

          <div className="pet-panel-foot">
            <button type="button" className="pet-foot-btn" onClick={tellTip}>
              <Icon name="sparkles" size={12} />
              排版小贴士
            </button>
            <button
              type="button"
              className="pet-foot-btn"
              onClick={() => {
                cycleTheme();
                say('换好新涂装啦，怎么样？✨', 'happy', 2200);
              }}
            >
              <Icon name="palette" size={12} />
              给我换装
            </button>
          </div>
        </div>
      ) : null}

      {/* 机器人本体（支持拖拽 + 点击展开） */}
      <button
        ref={avatarRef}
        type="button"
        className={`pet-avatar mood-${mood} ${open ? 'open' : ''}`}
        onMouseDown={onAvatarMouseDown}
        onClick={handleAvatarClick}
        aria-label="页仔 · SlideBot（点击打开灵感与任务面板，按住可拖拽）"
        title="点击打开灵感与任务 · 按住可拖拽位置"
      >
        <RobotSvg theme={theme} mood={mood} look={look} blink={blink} progress={runningTask?.progress ?? null} />
        {runningTask ? (
          <span className="pet-badge working" />
        ) : unreadDone > 0 ? (
          <span className="pet-badge done" title="有已完成任务可查看">✓</span>
        ) : ideas.length > 0 ? (
          <span className="pet-badge">{Math.min(9, ideas.length)}</span>
        ) : null}
      </button>
    </div>
  );
}
