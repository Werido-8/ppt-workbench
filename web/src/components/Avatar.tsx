/** 随机头像：同一个种子永远画出同一个小机器人，和页仔是一家子 */
import React, { useMemo } from 'react';

/** 背景、身体、描边、点缀 */
const SKINS = [
  ['#ffd9c7', '#fffaf6', '#e0a489', '#e4572e'],
  ['#cfe0ff', '#fbfdff', '#93b0e6', '#2457d6'],
  ['#c9efe2', '#f8fffc', '#86c6b1', '#0b8a68'],
  ['#ffe6a8', '#fffdf5', '#dcb65a', '#c77700'],
  ['#e5d8ff', '#fdfbff', '#b49ddf', '#7446d1'],
  ['#ffd3e0', '#fffafc', '#e29ab2', '#d02f68'],
  ['#d3ecf5', '#f8feff', '#8fc0d1', '#0c7f9f'],
  ['#dfe8bd', '#fdfff4', '#adbd70', '#64801a'],
  ['#2b2f3a', '#f3f4f7', '#a9afbd', '#ffb224'],
  ['#e2ded4', '#ffffff', '#b7b0a1', '#3a3a3a'],
] as const;

/** 由种子得到一串固定的随机数 */
function dice(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (n: number) => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

export const randomSeed = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function Avatar({ seed, size = 38 }: { seed: string; size?: number }) {
  const art = useMemo(() => {
    const roll = dice(seed);
    const [bg, body, edge, hot] = SKINS[roll(SKINS.length)];
    const line = { stroke: edge, strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
    const eye = { fill: 'none', stroke: '#fff', strokeWidth: 2, strokeLinecap: 'round' as const };
    const tops = [
      <g key="t"><path d="M24 14V8.5" {...line} fill="none" /><circle cx="24" cy="7.5" r="2.8" fill={hot} /></g>,
      <g key="t"><path d="M19 14l-3-5.500M29 14l3-5.5" {...line} fill="none" /><circle cx="15.6" cy="7.6" r="2.2" fill={hot} /><circle cx="32.4" cy="7.6" r="2.2" fill={hot} /></g>,
      <path key="t" d="M24 14c0-4 0-5 0-6 0-3-4-4-7-3.5 0 3.5 3 5 7 4.5 0-3 3-5 7-4.5 0 3-3 5-7 4.5" fill={hot} />,
      <path key="t" d="M16 14l-1.5-7 5 3L24 5l4.5 5 5-3-1.5 7z" fill={hot} />,
      <g key="t"><path d="M24 14v-4" {...line} fill="none" /><rect x="13" y="6.5" width="22" height="3.6" rx="1.8" fill={hot} /></g>,
      <path key="t" d="M12.5 17a11.5 9.5 0 0 1 23 0h5a1.2 1.2 0 0 1 0 2.400h-28z" fill={hot} />,
      <path key="t" d="M24 11.500l-7-3.500v7zM24 11.500l7-3.500v7z" fill={hot} />,
    ];
    const heads = [
      <rect key="h" x="9.5" y="14" width="29" height="26" rx="9" fill={body} {...line} />,
      <rect key="h" x="8" y="15" width="32" height="24" rx="12" fill={body} {...line} />,
      <path key="h" d="M15 14h18a5 5 0 0 1 5 4.500l1.5 16a5 5 0 0 1-5 5.500h-21a5 5 0 0 1-5-5.500l1.5-16A5 5 0 0 1 15 14z" fill={body} {...line} />,
      <path key="h" d="M24 13.500c9 0 14.5 5.5 14.5 13.500S33 40 24 40 9.5 35 9.5 27 15 13.5 24 13.500z" fill={body} {...line} />,
      <rect key="h" x="10.5" y="14" width="27" height="27" rx="5" fill={body} {...line} />,
    ];
    const sides = [
      <path key="s" d="M8 24.500v6M40 24.500v6" {...line} strokeWidth={4} />,
      <g key="s" fill={hot}><rect x="5" y="22" width="5.5" height="10" rx="2.6" /><rect x="37.5" y="22" width="5.5" height="10" rx="2.6" /></g>,
      null,
    ];
    const eyes = [
      <g key="e" fill="#fff"><rect x="17" y="23.5" width="4.4" height="6.5" rx="2.2" /><rect x="26.6" y="23.5" width="4.4" height="6.5" rx="2.2" /></g>,
      <path key="e" d="M16.5 28q2.5-4.5 5 0M26.5 28q2.5-4.5 5 0" {...eye} />,
      <g key="e"><rect x="17" y="23.5" width="4.4" height="6.5" rx="2.2" fill="#fff" /><path d="M26.5 27.200h5" {...eye} /></g>,
      <g key="e" fill="#fff"><circle cx="19.2" cy="26.5" r="3.3" /><circle cx="28.8" cy="26.5" r="3.3" /><circle cx="20" cy="27" r="1.4" fill="#17181c" /><circle cx="29.6" cy="27" r="1.4" fill="#17181c" /></g>,
      <path key="e" d="M17 24.500l3.5 2.5-3.5 2.500M31 24.500L27.5 27l3.5 2.5" {...eye} strokeLinejoin="round" />,
      <rect key="e" x="16" y="25" width="16" height="3.6" rx="1.8" fill={hot} />,
      <path key="e" d="M19.2 23l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1zM28.8 23l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1z" fill="#ffd76a" />,
    ];
    const mouths = [
      <path key="m" d="M22 32.200q2 1.9 4 0" {...eye} strokeWidth={1.7} />,
      <circle key="m" cx="24" cy="32.6" r="1.4" fill="#fff" />,
      <path key="m" d="M22.3 32.600h3.4" {...eye} strokeWidth={1.7} />,
      null,
    ];
    const top = tops[roll(tops.length)];
    return (
      <>
        <rect width="48" height="48" fill={bg} />
        {sides[roll(sides.length)]}
        {heads[roll(heads.length)]}
        {top}
        <rect x="13.5" y="19.5" width="21" height="15.5" rx={roll(2) ? 7 : 4.5} fill="#17181c" />
        {eyes[roll(eyes.length)]}
        {mouths[roll(mouths.length)]}
      </>
    );
  }, [seed]);
  return <svg className="avatar" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">{art}</svg>;
}
