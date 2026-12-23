import React from 'react';
import { Modal, Toasts, useAsync, useRoute } from './ui';
import { api, setAccessToken } from './api';
import { Home } from './pages/Home';
import { NewProject } from './pages/NewProject';
import { Templates } from './pages/Templates';
import { Prompts } from './pages/Prompts';
import { Shares } from './pages/Shares';
import { Settings } from './pages/Settings';
import { HtmlCanvas } from './pages/HtmlCanvas';
import { Workbench } from './editor/Workbench';
import { SlideView } from './render/SlideView';
import { ThemeSwitcher } from './theme';
import { Icon } from './components/Icons';
import { DeskPet } from './components/DeskPet';
import { useGenTasks } from './gen/genTaskStore';
import { syncCanvasTasks } from './canvas/canvasTaskStore';

function RenderOnly({ projectId, index }: { projectId: string; index: number }) {
  const p = useAsync(() => api.project(projectId), [projectId]);
  const deck = p.data?.deck;
  if (!deck?.slides[index]) return <div id="render-pending" />;
  return (
    <div id="render-ready" style={{ width: 1280, height: 720 }}>
      <SlideView deck={deck} slide={deck.slides[index]} index={index} />
    </div>
  );
}

/** 服务端启用 PPTW_ACCESS_TOKEN 时，接口返回 401 后弹出令牌输入框 */
function TokenGate() {
  const [open, setOpen] = React.useState(false);
  const [val, setVal] = React.useState('');
  React.useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener('pptw:need-token', h);
    return () => window.removeEventListener('pptw:need-token', h);
  }, []);
  if (!open) return null;
  const ok = () => {
    setAccessToken(val.trim() || null);
    location.reload();
  };
  return (
    <Modal title="需要访问令牌" icon="key" onClose={() => setOpen(false)} footer={<button className="btn primary" onClick={ok}><Icon name="check" size={14} />确定</button>}>
      <p className="small muted">本服务已开启访问控制，请输入管理员提供的访问令牌（PPTW_ACCESS_TOKEN）。令牌仅保存在本浏览器。</p>
      <div className="field" style={{ marginBottom: 0 }}>
        <label><Icon name="key" size={13} />访问令牌</label>
        <input className="input" type="password" autoFocus value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok()} style={{ width: '100%' }} />
      </div>
    </Modal>
  );
}

/** 1.5px 极细线性 SVG 导航图标（去 Emoji 化） */
function NavIcon({ kind }: { kind: '' | 'new' | 'templates' | 'prompts' | 'shares' | 'settings' }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (kind) {
    case '':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case 'new':
      return (
        <svg {...common}>
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
        </svg>
      );
    case 'templates':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16M9 11h12" />
        </svg>
      );
    case 'prompts':
      return (
        <svg {...common}>
          <path d="M4 6h16M4 12h10M4 18h13" />
          <circle cx="19" cy="12" r="1.5" />
        </svg>
      );
    case 'shares':
      return (
        <svg {...common}>
          <circle cx="18" cy="5" r="2.6" />
          <circle cx="6" cy="12" r="2.6" />
          <circle cx="18" cy="19" r="2.6" />
          <path d="M8.3 10.7l7.4-4.3M8.3 13.3l7.4 4.3" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
        </svg>
      );
  }
}

const NAV = [
  ['', '工作区与画廊'],
  ['new', '新建与大纲'],
  ['templates', '企业母版库'],
  ['prompts', '提示词中心'],
  ['shares', '分享管理'],
  ['settings', '模型与流程'],
] as const;

interface BoundaryState {
  err: Error | null;
}

class ErrorBoundary extends React.Component<{ resetKey: string; children: React.ReactNode }, BoundaryState> {
  state: BoundaryState = { err: null };
  static getDerivedStateFromError(err: Error): BoundaryState {
    return { err };
  }
  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.err) this.setState({ err: null });
  }
  render() {
    if (this.state.err) {
      return (
        <div className="wb-load-err">
          <div className="wb-load-err-card">
            <h3>页面渲染出现异常</h3>
            <p className="muted small">{this.state.err.message}</p>
            <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
              <button type="button" className="btn" style={{ flex: 'none' }} onClick={() => { window.location.hash = '#/'; }}>返回首页</button>
              <button type="button" className="btn primary" style={{ flex: 'none' }} onClick={() => window.location.reload()}>刷新页面</button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const route = useRoute();
  const cfg = useAsync(() => api.config(), []);
  React.useEffect(() => {
    void useGenTasks.getState().syncActiveFromServer();
    void syncCanvasTasks();
  }, []);
  // 单页渲染（用于一致性校验与自动化截图）：#/render/<projectId>/<页序号>
  if (route[0] === 'render' && route[1]) return <RenderOnly projectId={route[1]} index={Number(route[2] ?? 0)} />;
  // 工作台全屏（矢量工作台 #/p/:id 与 直出画布三栏工作台 #/canvas/:id）
  if (route[0] === 'p' && route[1]) {
    return (
      <ErrorBoundary resetKey={route.join('/')}>
        <Workbench key={route[1]} projectId={route[1]} autoPresent={route[2] === 'present'} />
        <DeskPet compact />
        <Toasts />
        <TokenGate />
      </ErrorBoundary>
    );
  }
  if (route[0] === 'canvas' && route[1]) {
    return (
      <ErrorBoundary resetKey={route.join('/')}>
        <HtmlCanvas
          key={route[1]}
          projectId={route[1]}
          autoPresent={route[2] === 'present'}
          focus={(route[2] === 'review' || route[2] === 'ai') && Number(route[3]) > 0 ? { tab: route[2], page: Number(route[3]) - 1 } : undefined}
        />
        <DeskPet compact />
        <Toasts />
        <TokenGate />
      </ErrorBoundary>
    );
  }
  const activeKey = route[0] ?? '';
  const crumbTitle = NAV.find(([k]) => k === activeKey)?.[1] ?? '工作区与画廊';
  let page: React.ReactNode;
  switch (activeKey) {
    case 'new':
      page = <NewProject projectId={route[1]} />;
      break;
    case 'templates':
      page = <Templates />;
      break;
    case 'prompts':
      page = <Prompts />;
      break;
    case 'shares':
      page = <Shares />;
      break;
    case 'settings':
      page = <Settings />;
      break;
    default:
      page = <Home />;
  }
  return (
    <div className="app">
      <aside className="app-rail" aria-label="主导航">
        <a className="rail-brand" href="#/" aria-label="PPT Workbench 工作台">
          <Icon name="workbenchMark" size={20} />
          <span className="rail-tip" role="tooltip">PPT 工作台</span>
        </a>
        {NAV.map(([k, label]) => (
          <a key={k} href={`#/${k}`} className={`rail-nav ${activeKey === k ? 'active' : ''}`} aria-label={label}>
            <NavIcon kind={k} />
            <span className="rail-tip" role="tooltip">{label}</span>
          </a>
        ))}
        <span className="rail-spacer" />
        <ThemeSwitcher variant="rail" />
      </aside>
      <div className="app-main">
        <header className="topbar">
          <div className="topbar-crumb">
            <strong>PPT Workbench</strong>
            <span className="slash">/</span>
            <span>{crumbTitle}</span>
          </div>
          <span className="spacer" />
          <ThemeSwitcher variant="pill" />
          {cfg.data ? (
            cfg.data.activeModel ? (
              <a href="#/settings" className="tag ok" title="点击切换或配置默认模型">
                <span className="status-dot" />
                {cfg.data.activeModel}
              </a>
            ) : (
              <a href="#/settings" className="tag warn" title="点击添加模型供应商与 API 密钥">
                <span className="status-dot" />
                配置模型
              </a>
            )
          ) : null}
          <a href="#/new" className="btn primary sm">
            <Icon name="plus" size={14} />
            新建演示
          </a>
        </header>
        <div className="page">{page}</div>
      </div>
      <DeskPet compact={false} />
      <Toasts />
      <TokenGate />
    </div>
  );
}
