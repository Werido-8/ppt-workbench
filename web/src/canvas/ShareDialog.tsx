/** 在线演示分享设置：画布顶栏与首页卡片共用 */
import React, { useEffect, useRef, useState } from 'react';
import { api, type PresentMotion, type ShareConfig } from '../api';
import { Icon } from '../components/Icons';
import { Modal, toast, toastError } from '../ui';

export function ShareDialog({
  projectId,
  motion: initialMotion = 'stagger',
  onMotion,
  manageLink = true,
  onClose,
}: {
  projectId: string;
  motion?: PresentMotion;
  onMotion?: (m: PresentMotion) => void;
  /** 在分享管理页内打开时不再显示跳转入口 */
  manageLink?: boolean;
  onClose: () => void;
}) {
  const [cfg, setCfg] = useState<ShareConfig | null>(null);
  const [busy, setBusy] = useState(true);
  const [pass, setPass] = useState('');
  const linkRef = useRef<HTMLInputElement>(null);
  const motion = cfg?.motion ?? initialMotion;

  const accept = (next: ShareConfig) => {
    setCfg(next);
    onMotion?.(next.motion);
  };

  useEffect(() => {
    let alive = true;
    api
      .canvasGetShare(projectId)
      .then((next) => alive && accept(next), (e) => alive && toastError(e))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [projectId]);

  const update = async (patch: { enabled?: boolean; regenerate?: boolean; passcode?: string | null; motion?: PresentMotion; notes?: boolean }) => {
    setBusy(true);
    try {
      const next = await api.canvasUpdateShare(projectId, patch);
      accept(next);
      if (patch.passcode !== undefined) setPass('');
      if (patch.enabled === true && next.url) toast('已开启在线演示分享链接');
      else if (patch.enabled === false) toast('已关闭在线演示分享链接');
      else if (patch.regenerate) toast('已重置分享链接，旧链接自动失效');
      else if (patch.passcode === null) toast('已清除访问口令');
      else if (patch.passcode) toast('已设置访问口令');
      else if (patch.notes !== undefined) toast(patch.notes ? '分享页会显示讲稿' : '分享页不再显示讲稿');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="在线演示分享链接"
      icon="share"
      onClose={onClose}
      footer={
        <>
          {manageLink ? (
            <a className="hc-share-manage" href="#/shares">
              管理全部分享
            </a>
          ) : null}
          <button type="button" className="btn primary sm" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="hc-share-body">
        <div className="hc-share-row">
          <div>
            <b>开启只读在线演示</b>
            <p>开启后，任何拿到链接的人都可在浏览器、会议室大屏或手机直接全屏放映（只读，不可改稿）。</p>
          </div>
          <button
            type="button"
            className={`btn sm ${cfg?.enabled ? 'primary' : ''}`}
            disabled={busy}
            onClick={() => void update({ enabled: !cfg?.enabled })}
          >
            {cfg?.enabled ? '已开启' : '点击开启'}
          </button>
        </div>

        {cfg?.enabled && cfg.url ? (
          <div className="hc-share-link-box">
            <input
              ref={linkRef}
              className="input"
              readOnly
              value={`${window.location.origin}${cfg.url}`}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              type="button"
              className="btn primary sm"
              onClick={() => {
                const full = `${window.location.origin}${cfg.url}`;
                const failed = () => toastError(new Error('复制失败，请手动选中复制'));
                if (navigator.clipboard) return void navigator.clipboard.writeText(full).then(() => toast('已复制在线演示链接'), failed);
                // 非 HTTPS 访问时浏览器不提供剪贴板接口，退回选中复制
                linkRef.current?.select();
                if (document.execCommand('copy')) toast('已复制在线演示链接');
                else failed();
              }}
            >
              <Icon name="copy" size={13} />
              复制链接
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => window.open(`${window.location.origin}${cfg.url}`, '_blank', 'noopener')}
            >
              <Icon name="play" size={13} />
              打开预览
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy}
              onClick={() => void update({ regenerate: true })}
              title="生成全新链接并作废旧链接"
            >
              重置
            </button>
          </div>
        ) : null}

        <div className="hc-share-row">
          <div>
            <b id="share-notes-label">分享时带上讲稿</b>
            <p>开启后，拿到链接的人可以在演示页查看每页讲稿。发给客户时建议关闭。</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={cfg?.notes ?? false}
            aria-labelledby="share-notes-label"
            className="hc-share-switch"
            disabled={busy}
            onClick={() => void update({ notes: !cfg?.notes })}
          >
            <i />
          </button>
        </div>

        <div className="hc-share-section">
          <label className="hc-ol-field">
            <span>
              <Icon name="sparkles" size={12} />
              演示入场动效（本地全屏与在线分享同步生效，零额外 Token 消耗）
            </span>
            <div className="hc-motion-group">
              {(
                [
                  ['stagger', '错峰浮现（推荐）'],
                  ['fade', '轻盈淡入'],
                  ['slide', '横向推入'],
                  ['zoom', '景深聚焦'],
                  ['none', '关闭动效'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`btn sm ${motion === k ? 'primary' : ''}`}
                  disabled={busy}
                  onClick={() => void update({ motion: k })}
                >
                  {label}
                </button>
              ))}
            </div>
          </label>
        </div>

        {cfg?.enabled ? (
          <div className="hc-share-section">
            <label className="hc-ol-field">
              <span>
                <Icon name="shieldCheck" size={12} />
                访问口令保护（可选{cfg.hasPasscode ? ' · 当前已启用口令' : ' · 当前公开只读'}）
              </span>
              <div className="hc-share-pass-row">
                <input
                  className="input"
                  type="password"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  placeholder={cfg.hasPasscode ? '输入新口令可覆盖…' : '留空则免口令直接访问…'}
                />
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy || !pass.trim()}
                  onClick={() => void update({ passcode: pass.trim() })}
                >
                  设置口令
                </button>
                {cfg.hasPasscode ? (
                  <button
                    type="button"
                    className="btn ghost sm danger"
                    disabled={busy}
                    onClick={() => void update({ passcode: null })}
                  >
                    清除
                  </button>
                ) : null}
              </div>
            </label>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
