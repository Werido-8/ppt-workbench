/** 登录框上的页仔：和工作台右下角是同一个小机器人，多了一双会捂眼睛的手 */
import { useEffect, useState } from 'react';

export type PetPose = 'watch' | 'cover' | 'peek' | 'happy' | 'cheer' | 'star' | 'error';

/** look：-1 到 1，眼睛看向哪里 */
export function LoginPet({ pose, look }: { pose: PetPose; look: { x: number; y: number } }) {
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    let t: number;
    const next = () => {
      t = window.setTimeout(() => {
        setBlink(true);
        t = window.setTimeout(() => {
          setBlink(false);
          next();
        }, 130);
      }, 2600 + Math.random() * 3000);
    };
    next();
    return () => window.clearTimeout(t);
  }, []);

  const shut = pose === 'cover' || (pose === 'watch' && blink);
  const eye = (cx: number, open: boolean) =>
    open ? (
      <rect x={cx - 3.5} y={28.5} width="7" height="9.5" rx="3.5" fill="#fff" />
    ) : (
      <path d={`M ${cx - 3.5} 33.5 Q ${cx} 35.8 ${cx + 3.5} 33.5`} fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" />
    );
  return (
    <svg className={`lpet ${pose}`} viewBox="0 0 64 60" aria-hidden="true">
      <line x1="32" y1="15" x2="32" y2="8.5" stroke="#cbc7bd" strokeWidth="2.2" strokeLinecap="round" />
      <circle className="lpet-orb" cx="32" cy="7" r="3.4" />
      <rect x="7" y="29" width="4.5" height="12" rx="2.2" fill="#ebe8e1" stroke="#cbc7bd" strokeWidth="1.2" />
      <rect x="52.5" y="29" width="4.5" height="12" rx="2.2" fill="#ebe8e1" stroke="#cbc7bd" strokeWidth="1.2" />
      <rect x="11" y="15" width="42" height="38" rx="13" fill="#faf9f6" stroke="#cbc7bd" strokeWidth="1.5" />
      <rect x="16" y="21" width="32" height="24" rx="8.5" fill="#161619" stroke="#2b2b30" strokeWidth="1.2" />
      <g className="lpet-eyes" style={{ transform: `translate(${look.x * 3.6}px, ${look.y * 2.6}px)` }}>
        {pose === 'happy' || pose === 'cheer' ? (
          <path d="M 21 34 Q 25 28.5 29 34 M 35 34 Q 39 28.5 43 34" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
        ) : pose === 'star' ? (
          <path d="M25 28.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.200zM39 28.5l1.2 3.1 3.1 1.2-3.1 1.2-1.2 3.1-1.2-3.1-3.1-1.2 3.1-1.200z" fill="#ff8a5c" />
        ) : pose === 'error' ? (
          <path d="M22 30l6 6M28 30l-6 6M36 30l6 6M42 30l-6 6" stroke="#ff8a7a" strokeWidth="2.2" strokeLinecap="round" />
        ) : (
          <>
            {eye(25, !shut)}
            {eye(39, !shut && pose !== 'peek')}
          </>
        )}
      </g>
      {pose === 'cheer' ? (
        <g className="lpet-blush">
          <rect x="19" y="37" width="5" height="2.6" rx="1.3" />
          <rect x="40" y="37" width="5" height="2.6" rx="1.3" />
          <path d="M 29.5 37.5 Q 32 41.5 34.5 37.5 Z" />
        </g>
      ) : null}
      {/* 两只手平时搭在身侧，输密码时抬起来捂住眼睛；显示密码时左手放下来偷看 */}
      <g className="lpet-hand l"><rect x="17.5" y="27" width="14" height="12.5" rx="6" /><path d="M22 30.5v4M26.5 30.5v4" /></g>
      <g className="lpet-hand r"><rect x="32.5" y="27" width="14" height="12.5" rx="6" /><path d="M37.5 30.5v4M42 30.5v4" /></g>
    </svg>
  );
}
