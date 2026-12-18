import { Toasts, useAsync, useRoute } from './ui';
import { api } from './api';
import { Home } from './pages/Home';
import { NewProject } from './pages/NewProject';
import { Templates } from './pages/Templates';
import { Prompts } from './pages/Prompts';
import { Settings } from './pages/Settings';
import { Workbench } from './editor/Workbench';

const NAV = [
  ['', '项目'],
  ['templates', '模板中心'],
  ['prompts', '提示词中心'],
  ['settings', '模型与流程'],
] as const;

export function App() {
  const route = useRoute();
  const cfg = useAsync(() => api.config(), []);
  // 工作台全屏
  if (route[0] === 'p' && route[1]) {
    return (
      <>
        <Workbench key={route[1]} projectId={route[1]} />
        <Toasts />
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
    </div>
  );
}
