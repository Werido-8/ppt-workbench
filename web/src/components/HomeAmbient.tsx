/**
 * 首页三套主题专属克制交互式底部氛围画布（纯 Canvas 2D，零外部依赖）：
 *  - swiss    ：包豪斯引力标尺网格（鼠标柔顺扰动十字标点，点击空白激起极简制图涟漪）
 *  - obsidian ：曜石精密星轨微粒（鼠标引力连结冷蓝微粒与柔光探针，点击释放声呐脉冲）
 *  - atelier  ：宣纸枯山水岚纹（鼠标轻拂底部水墨山岚波纹，点击空白点墨散开双环涟漪）
 * 严格遵循 prefers-reduced-motion 与 document.hidden，不影响卡片与输入操作。
 */
import { useEffect, useRef } from 'react';
import { useTheme, type ThemeId } from '../theme';

interface Ripple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
}

interface TrailPt {
  x: number;
  y: number;
  life: number;
}

export const AMBIENT_META: Record<ThemeId, { tag: string; name: string; hint: string }> = {
  swiss: {
    tag: 'SWISS GRID',
    name: '画廊标尺',
    hint: '轻移鼠标扰动包豪斯标尺网格 · 点击空白处激起制图涟漪',
  },
  obsidian: {
    tag: 'OBSIDIAN TELEMETRY',
    name: '曜石星轨',
    hint: '轻移鼠标引力连结星轨微粒 · 点击空白处释放精密声呐脉冲',
  },
  atelier: {
    tag: 'ATELIER ZEN',
    name: '纸感墨涟',
    hint: '轻移鼠标轻拂宣纸山岚波纹 · 点击空白处点墨散开水韵涟漪',
  },
};

export function HomeAmbientCanvas({ enabled }: { enabled: boolean }) {
  const { theme } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let w = 0;
    let h = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false };
    const ripples: Ripple[] = [];
    const trail: TrailPt[] = [];
    const particles: Particle[] = [];

    const seedParticles = () => {
      particles.length = 0;
      const count = theme === 'obsidian' ? Math.max(26, Math.min(52, Math.round((w * h) / 16000))) : 18;
      for (let i = 0; i < count; i++) {
        particles.push({
          x: Math.random() * w,
          y: h * 0.25 + Math.random() * h * 0.75,
          vx: (Math.random() - 0.5) * 0.35,
          vy: (Math.random() - 0.5) * 0.28,
          r: 1.1 + Math.random() * 1.6,
          phase: Math.random() * Math.PI * 2,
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
      seedParticles();
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const onMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (lx >= 0 && lx <= w && ly >= 0 && ly <= h) {
        pointer.tx = lx;
        pointer.ty = ly;
        pointer.active = true;
        if (theme === 'atelier' && !reduced) {
          trail.push({ x: lx, y: ly, life: 1 });
          if (trail.length > 26) trail.shift();
        }
      } else {
        pointer.active = false;
      }
    };

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || reduced) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, textarea, select, .deck-card, .composer, .modal, .home-ambient-bar')) return;
      const rect = canvas.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (lx < 0 || lx > w || ly < 0 || ly > h) return;
      ripples.push({
        x: lx,
        y: ly,
        r: 6,
        maxR: theme === 'obsidian' ? 190 : theme === 'atelier' ? 175 : 155,
        alpha: 0.72,
      });
      if (theme === 'obsidian') {
        // 声呐脉冲轻推周围微粒
        for (const p of particles) {
          const dx = p.x - lx;
          const dy = p.y - ly;
          const dist = Math.hypot(dx, dy);
          if (dist > 1 && dist < 210) {
            const push = ((210 - dist) / 210) * 2.1;
            p.vx += (dx / dist) * push;
            p.vy += (dy / dist) * push;
          }
        }
      }
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('mousedown', onDown);

    // ---- 主题 1：瑞士画廊极简 · 包豪斯引力标尺网格 ----
    const drawSwiss = (t: number) => {
      const spacing = 46;
      const startY = Math.max(h * 0.32, 220);
      const cols = Math.ceil(w / spacing) + 1;
      const rows = Math.ceil((h - startY) / spacing) + 1;

      // 极淡水平渐变基准线
      const grad = ctx.createLinearGradient(0, startY, 0, h);
      grad.addColorStop(0, 'rgba(17, 17, 17, 0)');
      grad.addColorStop(0.35, 'rgba(17, 17, 17, 0.035)');
      grad.addColorStop(1, 'rgba(17, 17, 17, 0.06)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, startY, w, h - startY);

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const bx = c * spacing + (spacing * 0.5);
          const by = startY + r * spacing;
          const fadeY = Math.min(1, Math.max(0, (by - startY) / 140));
          if (fadeY <= 0.02) continue;

          let ox = 0;
          let oy = 0;
          let hot = 0;

          if (pointer.active) {
            const dx = bx - pointer.x;
            const dy = by - pointer.y;
            const d = Math.hypot(dx, dy);
            const radius = 140;
            if (d < radius && d > 0.1) {
              const f = Math.pow(1 - d / radius, 2);
              ox += (dx / d) * f * 12;
              oy += (dy / d) * f * 12;
              hot = Math.max(hot, f);
            }
          }

          for (const rp of ripples) {
            const dx = bx - rp.x;
            const dy = by - rp.y;
            const d = Math.hypot(dx, dy);
            const band = Math.abs(d - rp.r);
            if (band < 28 && d > 0.1) {
              const wf = (1 - band / 28) * rp.alpha;
              ox += (dx / d) * wf * 9;
              oy += (dy / d) * wf * 9;
              hot = Math.max(hot, wf * 0.85);
            }
          }

          const px = bx + ox;
          const py = by + oy;
          const isCross = (r + c) % 4 === 0;

          if (hot > 0.08) {
            ctx.strokeStyle = `rgba(217, 78, 31, ${(0.12 + hot * 0.42) * fadeY})`;
            ctx.fillStyle = `rgba(217, 78, 31, ${(0.16 + hot * 0.46) * fadeY})`;
          } else {
            ctx.strokeStyle = `rgba(17, 17, 17, ${0.09 * fadeY})`;
            ctx.fillStyle = `rgba(17, 17, 17, ${0.11 * fadeY})`;
          }

          if (isCross) {
            const arm = 3.2 + hot * 2.2;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(px - arm, py);
            ctx.lineTo(px + arm, py);
            ctx.moveTo(px, py - arm);
            ctx.lineTo(px, py + arm);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(px, py, 1.15 + hot * 1.1, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // 底部极细建筑比例标尺线
      const ruleY = h - 54;
      ctx.strokeStyle = 'rgba(17, 17, 17, 0.07)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(40, ruleY);
      ctx.lineTo(w - 40, ruleY);
      ctx.stroke();
      for (let x = 40; x <= w - 40; x += 24) {
        const tall = (x - 40) % 120 === 0;
        ctx.beginPath();
        ctx.moveTo(x, ruleY);
        ctx.lineTo(x, ruleY + (tall ? 8 : 4));
        ctx.stroke();
      }
      // 漂浮朱红微游标
      const markerX = 40 + ((Math.sin(t * 0.00045) * 0.5 + 0.5) * Math.max(100, w - 80));
      ctx.fillStyle = 'rgba(217, 78, 31, 0.52)';
      ctx.fillRect(markerX - 10, ruleY - 1.5, 20, 3);

      // 极简制图涟漪
      for (const rp of ripples) {
        ctx.strokeStyle = `rgba(217, 78, 31, ${rp.alpha * 0.42})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(17, 17, 17, ${rp.alpha * 0.16})`;
        ctx.beginPath();
        ctx.moveTo(rp.x - 8, rp.y);
        ctx.lineTo(rp.x + 8, rp.y);
        ctx.moveTo(rp.x, rp.y - 8);
        ctx.lineTo(rp.x, rp.y + 8);
        ctx.stroke();
      }
    };

    // ---- 主题 2：曜石工业精密 · 星轨微粒与仪器探针 ----
    const drawObsidian = (t: number) => {
      const startY = Math.max(h * 0.25, 180);

      // 指针精密冷蓝柔光探针
      if (pointer.active && pointer.y > startY - 80) {
        const rg = ctx.createRadialGradient(pointer.x, pointer.y, 4, pointer.x, pointer.y, 170);
        rg.addColorStop(0, 'rgba(56, 189, 248, 0.085)');
        rg.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, 170, 0, Math.PI * 2);
        ctx.fill();
      }

      // 底部精密同心刻度弧
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(w * 0.5, h + 220, 320, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(w * 0.5, h + 220, 365, Math.PI * 1.2, Math.PI * 1.8);
      ctx.stroke();

      // 更新并绘制星轨粒子
      for (const p of particles) {
        if (!reduced) {
          p.x += p.vx + Math.sin(t * 0.0007 + p.phase) * 0.12;
          p.y += p.vy + Math.cos(t * 0.0006 + p.phase) * 0.1;
          p.vx *= 0.992;
          p.vy *= 0.992;
          if (Math.abs(p.vx) < 0.08) p.vx += (Math.random() - 0.5) * 0.03;
          if (Math.abs(p.vy) < 0.08) p.vy += (Math.random() - 0.5) * 0.03;
          if (p.x < -10) p.x = w + 10;
          if (p.x > w + 10) p.x = -10;
          if (p.y < startY) p.y = h - 10;
          if (p.y > h + 10) p.y = startY + 10;
        }
      }

      // 粒子连线（克制低透明）
      ctx.lineWidth = 0.8;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];
        const fadeA = Math.min(1, Math.max(0, (a.y - startY) / 110));
        if (fadeA <= 0.02) continue;

        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 115) {
            const alpha = (1 - d / 115) * 0.12 * fadeA;
            ctx.strokeStyle = `rgba(56, 189, 248, ${alpha})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        if (pointer.active) {
          const dp = Math.hypot(a.x - pointer.x, a.y - pointer.y);
          if (dp < 155) {
            const alpha = (1 - dp / 155) * 0.34 * fadeA;
            ctx.strokeStyle = `rgba(56, 189, 248, ${alpha})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.stroke();
          }
        }

        ctx.fillStyle = `rgba(125, 211, 252, ${0.38 * fadeA})`;
        ctx.beginPath();
        ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 声呐脉冲环
      for (const rp of ripples) {
        ctx.strokeStyle = `rgba(56, 189, 248, ${rp.alpha * 0.55})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(125, 211, 252, ${rp.alpha * 0.22})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r * 0.62, 0, Math.PI * 2);
        ctx.stroke();
      }
    };

    // ---- 主题 3：东方建筑纸感 · 宣纸山岚与枯山水墨涟 ----
    const drawAtelier = (t: number) => {
      const baseH = h - 42;
      const layers = [
        { yOff: 92, amp: 20, freq: 0.0032, speed: 0.00035, fill: 'rgba(18, 55, 42, 0.032)', stroke: 'rgba(18, 55, 42, 0.09)' },
        { yOff: 62, amp: 16, freq: 0.0044, speed: -0.00042, fill: 'rgba(18, 55, 42, 0.045)', stroke: 'rgba(18, 55, 42, 0.12)' },
        { yOff: 34, amp: 12, freq: 0.0056, speed: 0.0005, fill: 'rgba(180, 83, 9, 0.03)', stroke: 'rgba(180, 83, 9, 0.13)' },
      ];

      // 远山与枯山水流动等高线（受鼠标轻拂微微起伏）
      layers.forEach((ly, idx) => {
        ctx.beginPath();
        const step = 18;
        for (let x = 0; x <= w + step; x += step) {
          let y = baseH - ly.yOff + Math.sin(x * ly.freq + t * ly.speed + idx * 1.9) * ly.amp + Math.cos(x * ly.freq * 0.55 - t * 0.00025) * (ly.amp * 0.45);
          if (pointer.active) {
            const dx = x - pointer.x;
            const dy = y - pointer.y;
            const d = Math.hypot(dx, dy);
            if (d < 160) {
              y += Math.sin((1 - d / 160) * Math.PI) * 14 * (dy >= 0 ? 1 : -1);
            }
          }
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = ly.stroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fillStyle = ly.fill;
        ctx.fill();
      });

      // 淡雅水墨拂痕
      for (let i = 1; i < trail.length; i++) {
        const a = trail[i - 1];
        const b = trail[i];
        ctx.strokeStyle = `rgba(18, 55, 42, ${b.life * 0.13})`;
        ctx.lineWidth = 1.5 + b.life * 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (let i = trail.length - 1; i >= 0; i--) {
        trail[i].life -= 0.028;
        if (trail[i].life <= 0) trail.splice(i, 1);
      }

      // 轻缓漂浮纸纤微尘
      for (const p of particles) {
        if (!reduced) {
          p.x += 0.18 + Math.sin(t * 0.0005 + p.phase) * 0.12;
          p.y += Math.cos(t * 0.0006 + p.phase) * 0.1;
          if (p.x > w + 8) p.x = -8;
        }
        const fade = Math.min(1, Math.max(0, (p.y - h * 0.35) / 140));
        if (fade > 0.02) {
          ctx.fillStyle = `rgba(180, 83, 9, ${0.16 * fade})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 点墨双环涟漪
      for (const rp of ripples) {
        ctx.strokeStyle = `rgba(18, 55, 42, ${rp.alpha * 0.32})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.stroke();
        if (rp.r > 18) {
          ctx.strokeStyle = `rgba(180, 83, 9, ${rp.alpha * 0.24})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(rp.x, rp.y, rp.r * 0.65, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      if (pointer.active) {
        if (pointer.x < -500) {
          pointer.x = pointer.tx;
          pointer.y = pointer.ty;
        } else {
          pointer.x += (pointer.tx - pointer.x) * 0.18;
          pointer.y += (pointer.ty - pointer.y) * 0.18;
        }
      }
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += theme === 'obsidian' ? 3.2 : 2.1;
        rp.alpha = Math.max(0, 1 - rp.r / rp.maxR) * 0.72;
        if (rp.r >= rp.maxR) ripples.splice(i, 1);
      }

      if (theme === 'swiss') drawSwiss(t);
      else if (theme === 'obsidian') drawObsidian(t);
      else drawAtelier(t);
    };

    if (reduced) {
      draw(0);
      return () => {
        ro.disconnect();
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mousedown', onDown);
      };
    }

    let raf = 0;
    // 粒子和涟漪按帧推进，锁定约 60 帧，避免在 120/144Hz 显示器上变快
    const FRAME = 1000 / 60;
    let last = 0;
    const loop = (t: number) => {
      const passed = t - last;
      if (!document.hidden && passed >= FRAME - 0.5) {
        last = passed > FRAME * 4 ? t : last + FRAME;
        draw(t);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mousedown', onDown);
    };
  }, [enabled, theme]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} className="home-ambient-canvas" aria-hidden="true" />;
}
