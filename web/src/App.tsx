import React from 'react';
import { Modal, Toasts, useAsync, useRoute } from './ui';
import { api, setAccessToken } from './api';
import { Home } from './pages/Home';
import { NewProject } from './pages/NewProject';
import { Templates } from './pages/Templates';
import { Prompts } from './pages/Prompts';
import { Settings } from './pages/Settings';
import { Workbench } from './editor/Workbench';
import { SlideView } from './render/SlideView';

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
    <Modal title="需要访问令牌" onClose={() => setOpen(false)} footer={<button className="btn primary" onClick={ok}>确定</button>}>
      <p className="small muted">本服务已开启访问控制，请输入管理员提供的访问令牌（PPTW_ACCESS_TOKEN）。令牌仅保存在本浏览器。</p>
      <input className="input" type="password" autoFocus value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok()} style={{ width: '100%' }} />
    </Modal>
  );
}

const NAV = [
  ['', '项目'],
  ['templates', '模板中心'],
  ['prompts', '提示词中心'],
  ['settings', '模型与流程'],
] as const;

export function App() {
  const route = useRoute();
  const cfg = useAsync(() => api.config(), []);
  // 单页渲染（用于一致性校验与自动化截图）：#/render/<projectId>/<页序号>
  if (route[0] === 'render' && route[1]) return <RenderOnly projectId={route[1]} index={Number(route[2] ?? 0)} />;
  // 工作台全屏
  if (route[0] === 'p' && route[1]) {
    return (
      <>
        <Workbench key={route[1]} projectId={route[1]} />
        <Toasts />
        <TokenGate />
      </>
    );
  }
  let page: React.ReactNode;
  switch (route[0]) {
    case 'new':
      page = <NewProject projectId={route[1]} />;
      break;
    case 'templates':
      page = <Templates />;
      break;
    case 'prompts':
      page = <Prompts />;
      break;
    case 'settings':
      page = <Settings />;
      break;
    default:
      page = <Home />;
  }
  return (
    <div className="app">
      <div className="topnav">
        <a className="logo" href="#/">
          <i /> PPT 工作台
        </a>
        {NAV.map(([k, label]) => (
          <a key={k} href={`#/${k}`} className={`nav ${(route[0] ?? '') === k || (k === '' && route[0] === 'new') ? 'active' : ''}`}>
            {label}
          </a>
        ))}
        <span className="spacer" />
        {cfg.data ? (
          cfg.data.offline ? (
            <a href="#/settings" className="tag warn" title="未配置模型密钥：生成与修改使用确定性规则，非 AI">
              离线规则模式
            </a>
          ) : (
            <span className="tag ok" title="当前默认模型">
              模型：{cfg.data.activeModel}
            </span>
          )
        ) : null}
      </div>
      <div className="page">{page}</div>
      <Toasts />
      <TokenGate />
    </div>
  );
}
