/** 通用 UI：路由、弹窗、提示、基础 hooks */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { Icon, type IconName } from './components/Icons';

// ---------- 极简 hash 路由与离开守卫 ----------
type NavigateGuard = (targetHash: string) => boolean;
let navGuard: NavigateGuard | null = null;
let lastSafeHash = typeof window !== 'undefined' ? (window.location.hash || '#/') : '#/';

export function setBeforeNavigateGuard(fn: NavigateGuard | null) {
  navGuard = fn;
  if (typeof window !== 'undefined') lastSafeHash = window.location.hash || '#/';
}

function normalizeHash(path: string): string {
  if (path.startsWith('#')) return path || '#/';
  return `#${path.startsWith('/') ? path : `/${path}`}`;
}

function subscribe(cb: () => void) {
  const onHashChange = () => {
    const cur = window.location.hash || '#/';
    if (navGuard && cur !== lastSafeHash && !navGuard(cur)) {
      window.history.replaceState(null, '', lastSafeHash);
      return;
    }
    lastSafeHash = cur;
    cb();
  };
  window.addEventListener('hashchange', onHashChange);
  return () => window.removeEventListener('hashchange', onHashChange);
}
export function useRoute(): string[] {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
}
export function navigate(path: string) {
  const target = normalizeHash(path);
  const cur = window.location.hash || '#/';
  if (navGuard && target !== cur && !navGuard(target)) return;
  lastSafeHash = target;
  window.location.hash = target;
}

// ---------- 提示 ----------
interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}
const useToasts = create<{ list: Toast[]; push: (t: string, k?: Toast['kind']) => void }>((set) => ({
  list: [],
  push: (text, kind = 'info') => {
    const id = Date.now() + Math.random();
    set((s) => ({ list: [...s.list, { id, text, kind }] }));
    setTimeout(() => set((s) => ({ list: s.list.filter((x) => x.id !== id) })), kind === 'error' ? 6000 : 3000);
  },
}));
export const toast = (text: string) => useToasts.getState().push(text);
export const toastError = (e: unknown) => useToasts.getState().push(e instanceof Error ? e.message : String(e), 'error');

interface ConfirmReq {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  icon?: IconName;
  resolve: (ok: boolean) => void;
}
const useConfirm = create<{ current: ConfirmReq | null; open: (r: ConfirmReq) => void; close: (ok: boolean) => void }>((set, get) => ({
  current: null,
  open: (r) => {
    get().current?.resolve(false);
    set({ current: r });
  },
  close: (ok) => {
    const cur = get().current;
    if (!cur) return;
    set({ current: null });
    cur.resolve(ok);
  },
}));

export function confirmDialog(opts: {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  icon?: IconName;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    useConfirm.getState().open({ ...opts, resolve });
  });
}

function ConfirmDialogHost() {
  const cur = useConfirm((s) => s.current);
  const close = useConfirm((s) => s.close);
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        close(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cur, close]);

  if (!cur) return null;
  const danger = cur.danger !== false;
  return (
    <div className="modal-mask confirm-mask" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div className="modal confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div className="modal-head">
          <span className={`modal-title-ico ${danger ? 'danger' : ''}`}>
            <Icon name={cur.icon ?? (danger ? 'trash' : 'sparkles')} size={15} />
          </span>
          <div id="confirm-title" className="modal-title-txt">{cur.title}</div>
          <button type="button" className="btn ghost icon x" onClick={() => close(false)} aria-label="关闭">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="modal-body confirm-body">{cur.message}</div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={() => close(false)}>
            <Icon name="x" size={13} />
            {cur.cancelText ?? '取消'}
          </button>
          <button type="button" className={`btn ${danger ? 'btn-danger-solid' : 'primary'}`} autoFocus onClick={() => close(true)}>
            <Icon name={danger ? 'trash' : 'check'} size={13} />
            {cur.confirmText ?? (danger ? '确认删除' : '确定')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts() {
  const list = useToasts((s) => s.list);
  return (
    <>
      <div className="toasts">
        {list.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
      <ConfirmDialogHost />
    </>
  );
}

// ---------- 弹窗 ----------
export function Modal({
  title,
  icon = 'sparkles',
  onClose,
  children,
  footer,
  wide,
}: {
  title: React.ReactNode;
  icon?: IconName;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  // 用 ref 保存回调：避免每次渲染重新绑定监听（同步重渲染时会导致本次 Esc 事件丢失）
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="modal-head">
          <span className="modal-title-ico">
            <Icon name={icon} size={15} />
          </span>
          <div className="modal-title-txt">{title}</div>
          <button className="btn ghost icon x" onClick={onClose} aria-label="关闭">
            <Icon name="x" size={14} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------- 数据加载 ----------
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: Error | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data?: T; error: Error | null; loading: boolean }>({ error: null, loading: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => alive && setState({ data, error: null, loading: false }),
      (error) => alive && setState({ error, loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data: state.data, error: state.error, loading: state.loading, reload: () => setN((x) => x + 1) };
}

/** 容器宽度（用于按宽度缩放幻灯片） */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export const fmtTime = (s: string) => {
  const d = new Date(s);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
