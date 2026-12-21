/**
 * 首页 Hero 专属轻盈落雪与输入框顶部积雪帽（纯 Canvas 2D + SVG，零外部依赖）。
 * 仅用于 Home 顶部区域；遵循 prefers-reduced-motion 与页面可见性，支持一键开关与三套主题自适应。
 */
import { useEffect, useRef } from 'react';
import { useTheme } from '../theme';

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

const SNOW_PALETTE = {
  obsidian: {
    flake: [232, 241, 255] as const,
    capFill: '#dde9f8',
    capFill2: '#c5d8f0',
    capStroke: 'rgba(255, 255, 255, 0.55)',
    capGlow: 'rgba(186, 214, 248, 0.22)',
  },
  swiss: {
    flake: [148, 174, 204] as const,
    capFill: '#f7f9fc',
    capFill2: '#e6eef7',
    capStroke: 'rgba(130, 156, 188, 0.28)',
    capGlow: 'rgba(160, 184, 214, 0.18)',
  },
  atelier: {
    flake: [178, 165, 146] as const,
    capFill: '#fcfaf5',
    capFill2: '#eee7d9',
    capStroke: 'rgba(168, 152, 128, 0.28)',
    capGlow: 'rgba(180, 164, 138, 0.16)',
  },
};

export function HeroSnowfall({ enabled }: { enabled: boolean }) {
  const { theme } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const [r, g, b] = SNOW_PALETTE[theme].flake;

    let w = 0;
    let h = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const flakes: Flake[] = [];

    const seed = () => {
      flakes.length = 0;
      const count = Math.max(24, Math.min(48, Math.round((w * h) / 7200)));
      for (let i = 0; i < count; i++) {
        flakes.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 0.9 + Math.random() * 2.1,
          vy: 0.35 + Math.random() * 0.65,
          vx: (Math.random() - 0.5) * 0.25,
          phase: Math.random() * Math.PI * 2,
          alpha: 0.28 + Math.random() * 0.55,
        });
      }
    };

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      w = parent.clientWidth;
      h = parent.clientHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed();
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const drawFrame = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        if (!reduced) {
          f.y += f.vy;
          f.x += f.vx + Math.sin(t * 0.0012 + f.phase) * 0.28;
          if (f.y > h + 6) {
            f.y = -6;
            f.x = Math.random() * w;
          }
          if (f.x < -6) f.x = w + 6;
          if (f.x > w + 6) f.x = -6;
        }
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${f.alpha})`;
        ctx.fill();
      }
    };

    if (reduced) {
      drawFrame(0);
      return () => ro.disconnect();
    }

    let raf = 0;
    const loop = (t: number) => {
      if (!document.hidden) drawFrame(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [enabled, theme]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} className="hero-snow-canvas" aria-hidden="true" />;
}

/** 贴合在首页智能输入框上沿的柔美积雪起伏轮廓 */
export function ComposerSnowCap({ enabled }: { enabled: boolean }) {
  const { theme } = useTheme();
  if (!enabled) return null;
  const pal = SNOW_PALETTE[theme];
  const gradId = `snow-cap-${theme}`;
  return (
    <div className="composer-snowcap" aria-hidden="true">
      <svg viewBox="0 0 760 22" preserveAspectRatio="none" width="100%" height="22">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pal.capFill} />
            <stop offset="100%" stopColor={pal.capFill2} />
          </linearGradient>
        </defs>
        <path
          d="M 18 21 C 28 11, 52 9, 86 12 C 118 15, 146 6, 184 9 C 224 12, 250 15, 290 10 C 332 5, 366 13, 408 11 C 452 9, 488 5, 532 10 C 574 15, 610 8, 654 11 C 692 13, 722 9, 742 21 Z"
          fill={`url(#${gradId})`}
          stroke={pal.capStroke}
          strokeWidth="1"
          style={{ filter: `drop-shadow(0 -2px 6px ${pal.capGlow})` }}
        />
      </svg>
    </div>
  );
}
