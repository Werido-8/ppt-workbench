/**
 * 登录页右侧的方柱幻灯片：真实成稿平时清晰静止，翻页时一道波浪推过去，鼠标经过会鼓起。
 * WebGL2 实例化方柱 + 正交斜投影；画面静止后停止渲染，不占显卡。不支持 WebGL2 时退回普通图片。
 */
const FILES = import.meta.glob<string>('./img/*.webp', { eager: true, query: '?url', import: 'default' });
const img = (key: string) => FILES[`./img/${key}.webp`];

interface Deck { key: string; name: string; pages: number; color: string; say: string }
/** say 是做这份稿子时实际写的需求 */
const DECKS: Deck[] = [
  { key: 'p', name: '园区能源方案', pages: 6, color: '#1d4ed8', say: '智慧园区能源管理方案，向园区管理层汇报，6 页。每页一个大画面：白色建筑模型大幅铺开、出血到页边，配钴蓝点缀；文字尽量少，不要卡片堆叠' },
  { key: 'w', name: '风电季度复盘', pages: 5, color: '#0d9488', say: '海上风电项目季度复盘，向公司管理层汇报，5 页。每页一个大画面：白色风机和海面模型大幅铺开、出血到页边，配青绿点缀；文字尽量少，不要卡片堆叠' },
  { key: 'c', name: '咖啡机新品介绍', pages: 4, color: '#e5662b', say: '桌面咖啡机新品介绍，给经销商看，4 页。每页一个大画面：白色咖啡机实物大幅铺开、出血到页边，配暖橙点缀；文字尽量少，不要卡片堆叠' },
];
/** 自动轮播只放这几页：[第几份, 第几页]；每份的其他页点缩略图看 */
const SHOTS: [number, number][] = [[0, 3], [1, 3], [2, 3], [0, 5], [1, 2], [2, 2]];
const HOLD = 6500;
/** 鼠标在右侧动过之后，静下来多久接着轮播；自己点过某一页的，多留一会儿 */
const REST = 3000;
const REST_PICKED = 8000;
const WAVE = 1.55;

const VS = `#version 300 es
precision highp float;layout(location=0) in vec3 q;layout(location=1) in float h;
uniform vec2 R,G;uniform vec4 P;uniform float S;out vec2 uv,loc;out float vh,side,sy;flat out ivec2 cell;
void main(){int i=gl_InstanceID%int(G.x),j=gl_InstanceID/int(G.x);cell=ivec2(i,j);vec2 a=vec2(i,j)*S;vec2 b=min(a+S,P.zw);
 vec2 p=mix(a,b,q.xy);side=q.z;vh=h;sy=q.y;
 float y=q.z>.5?b.y-h*(1.-q.y):p.y-h;uv=vec2(p.x,q.z>.5?b.y-1.5:p.y)/P.zw;loc=vec2(p.x,p.y);
 vec2 s=(P.xy+vec2(p.x,y))/R*2.-1.;gl_Position=vec4(s.x,-s.y,.9-(float(j)+q.z*.5)/G.y*1.8,1.);}`;
const FS = `#version 300 es
precision highp float;precision highp int;in vec2 uv,loc;in float vh,side,sy;flat in ivec2 cell;
uniform sampler2D A,B,HT;uniform vec2 G,O;uniform vec4 P;uniform float S,rad,hasA;out vec4 o;
float cl(float x){return clamp(x,0.,1.);}
float ht(ivec2 c){return (c.x<0||c.y<0||c.x>=int(G.x)||c.y>=int(G.y))?0.:texelFetch(HT,c,0).r;}
void main(){vec2 c=(vec2(cell)+.5)*S;bool nw=distance(c,O)<rad;
 vec3 col=nw?texture(B,uv).rgb:(hasA>.5?texture(A,uv).rgb:vec3(1));
 if(side>.5){float k=cl(sy);col=mix(col,col*vec3(.63,.67,.735),.45+.55*k);}
 else{float sh=0.;for(int k=1;k<=7;k++){float d=ht(cell-ivec2(k,(k+1)/2))-vh-float(k)*S*.62;sh=max(sh,cl(d/(S*2.2)));}
  col*=1.-sh*vec3(.30,.26,.18);col+=vec3(.05)*cl(vh/60.)*step(loc.y-float(cell.y)*S,1.2);}
 vec2 e=loc/P.zw;
 float m=smoothstep(0.,.030,e.x)*smoothstep(0.,.05,1.-e.x)*smoothstep(0.,.050,e.y)*smoothstep(0.,.055,1.-e.y);
 o=vec4(mix(vec3(1),col,m),1);if(m<.004)discard;}`;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const bell = (d: number, s: number) => Math.exp((-d * d) / (2 * s * s));

export interface Wave {
  /** 打字时从左侧传来的一圈涟漪，amount 0–1.5 */
  ripple: (amount: number) => void;
  next: () => void;
  destroy: () => void;
}

/** root 内需要有：canvas、.pic、.side、.gap、.ths、.say span、.say b */
export function mountWave(root: HTMLElement): Wave {
  const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const cv = $<HTMLCanvasElement>('canvas');
  const pic = $<HTMLImageElement>('.pic');
  const side = $('.side');
  const ths = $('.ths');
  const sayBox = $('.say');
  const say = $('.say span');
  const tip = $('.say b');
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const off = new AbortController();
  const on = { signal: off.signal };

  let gl: WebGL2RenderingContext | null = null;
  let W = 0;
  let H = 0;
  const P = { x: 0, y: 0, w: 0, h: 0 };
  let S = 13;
  let NX = 0;
  let NY = 0;
  let hs = new Float32Array(0);
  let vs = new Float32Array(0);
  let rn = new Float32Array(0);
  let dpr = 1;
  let t = 0;
  let last = 0;
  let running = false;
  let dead = false;
  /** 轮播到第几个，和正在看的 [第几份, 第几页] */
  let at = 0;
  let here: [number, number] = SHOTS[0];
  let touched = -1e9;
  let picked = false;
  let halt = calm;
  let spent = 0;
  let seq = 0;
  let cur: WebGLTexture | null = null;
  let old: WebGLTexture | null = null;
  let wave: { t: number; x: number; y: number; R: number; far: number } | null = null;
  let rips: { x: number; y: number; a: number; t: number }[] = [];
  const ptr = { x: 0, y: 0, a: 0, want: 0 };
  const U: Record<string, WebGLUniformLocation | null> = {};
  let heightTex: WebGLTexture | null = null;
  let heightBuf: WebGLBuffer | null = null;

  function layout() {
    W = root.clientWidth;
    if (!W) return;
    const nar = W < 760;
    root.classList.toggle('nar', nar);
    const set = (k: string, v: string | number) => root.style.setProperty(k, String(v));
    const pad = nar ? 20 : clamp(W * 0.04, 26, 110);
    set('--w', W);
    set('--pad', `${pad}px`);
    if (nar) {
      P.w = W - 16;
      P.x = 8;
      P.h = (P.w * 9) / 16;
      set('--pw', `${P.w}px`);
      set('--px', '8px');
      set('--gap', `${P.h + 240}px`);
      set('--tw', '56px');
      H = root.clientHeight;
      P.y = $('.gap').offsetTop + 34;
      set('--ny', `${P.y + P.h + 20}px`);
    } else {
      const sw = Math.max(W * 0.235, Math.min(290, W * 0.33));
      set('--sw', `${sw}px`);
      const sh = side.offsetHeight;
      H = Math.max(innerHeight, sh + 130);
      set('--h', `${H}px`);
      const x0 = pad + sw + W * 0.026;
      P.w = Math.min(W - x0 - W * 0.004, ((H - H * 0.345) * 16) / 9, W * 0.66);
      P.h = (P.w * 9) / 16;
      P.x = x0 + (W - x0 - P.w) * 0.45;
      P.y = Math.max(62, (H - P.h) * 0.33);
      set('--px', `${P.x + P.w * 0.035}px`);
      const pw = Math.min(P.w * 0.965, W - P.x - P.w * 0.035 - pad);
      set('--pw', `${pw}px`);
      // 最多同时排 6 页加两叠
      set('--tw', `${Math.min((pw - 140) / 8, W * 0.055, 112)}px`);
      set('--ny', `${P.y + P.h + Math.max(6, (H - P.y - P.h) * 0.07)}px`);
      set('--st', `${Math.max(H * 0.51 - sh / 2, 92)}px`);
    }
    set('--py', `${P.y}px`);

    S = clamp(P.w / 84, 7, 21);
    const nx = Math.ceil(P.w / S - 0.001);
    const ny = Math.ceil(P.h / S - 0.001);
    if (nx !== NX || ny !== NY) {
      NX = nx;
      NY = ny;
      hs = new Float32Array(nx * ny);
      vs = new Float32Array(nx * ny);
      rn = new Float32Array(nx * ny);
      for (let i = 0; i < rn.length; i++) {
        const s = Math.sin((i % nx) * 127.1 + ((i / nx) | 0) * 311.7) * 43758.5453;
        rn[i] = s - Math.floor(s);
      }
    }
    dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(W * dpr);
    const h = Math.round(H * dpr);
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    kick();
  }

  function initGL() {
    const g = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!g) return;
    const shader = (type: number, src: string) => {
      const x = g.createShader(type)!;
      g.shaderSource(x, src);
      g.compileShader(x);
      if (!g.getShaderParameter(x, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(x) ?? 'shader');
      return x;
    };
    const prog = g.createProgram();
    g.attachShader(prog, shader(g.VERTEX_SHADER, VS));
    g.attachShader(prog, shader(g.FRAGMENT_SHADER, FS));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog) ?? 'link');
    g.useProgram(prog);
    for (const n of ['R', 'G', 'P', 'S', 'A', 'B', 'HT', 'O', 'rad', 'hasA']) U[n] = g.getUniformLocation(prog, n);
    const v: number[] = [];
    for (const z of [1, 0]) for (const [x, y] of [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]]) v.push(x, y, z);
    g.bindVertexArray(g.createVertexArray());
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, new Float32Array(v), g.STATIC_DRAW);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 3, g.FLOAT, false, 0, 0);
    heightBuf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, heightBuf);
    g.enableVertexAttribArray(1);
    g.vertexAttribPointer(1, 1, g.FLOAT, false, 0, 0);
    g.vertexAttribDivisor(1, 1);
    heightTex = g.createTexture();
    g.uniform1i(U.A, 0);
    g.uniform1i(U.B, 1);
    g.uniform1i(U.HT, 2);
    g.enable(g.DEPTH_TEST);
    g.clearColor(1, 1, 1, 1);
    gl = g;
  }

  const textures = new Map<string, Promise<WebGLTexture>>();
  function load(key: string): Promise<WebGLTexture> {
    const hit = textures.get(key);
    if (hit) return hit;
    const p = new Promise<WebGLTexture>((ok, no) => {
      const m = new Image();
      m.onload = () => {
        if (!gl || dead) return;
        const x = gl.createTexture()!;
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, x);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, m);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        const an = gl.getExtension('EXT_texture_filter_anisotropic');
        if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        ok(x);
      };
      m.onerror = () => {
        textures.delete(key);
        no(new Error(`图片没载入 ${key}`));
      };
      m.src = img(key);
    });
    textures.set(key, p);
    return p;
  }

  function step(dt: number): boolean {
    ptr.a += (ptr.want - ptr.a) * Math.min(1, dt * 7);
    let live = ptr.a > 0.004 || ptr.want > 0;
    const u = P.w / 1040;
    let R = 0;
    if (wave) {
      const q = (t - wave.t) / WAVE;
      if (q >= 1.18) {
        wave = null;
        old = null;
      } else {
        live = true;
        const e = q < 0.5 ? 1.7 * q * q + 0.15 * q : 1 - (1 - q) * (1 - q) * 1.7 - 0.15 * (1 - q);
        R = wave.R = e * (wave.far + 330 * u) - 120 * u;
      }
    }
    rips = rips.filter((r) => t - r.t < 1.1);
    if (rips.length) live = true;
    let moving = false;
    const sr = 54 * u;
    const k = wave ? 420 : 150;
    const c = wave ? 34 : 19;
    for (let i = 0; i < hs.length; i++) {
      const x = ((i % NX) + 0.5) * S;
      const y = (((i / NX) | 0) + 0.5) * S;
      const n = rn[i];
      let g = 0;
      if (wave) {
        const d = Math.hypot(x - wave.x, y - wave.y) - R;
        if (d > -420 * u && d < 210 * u) g += (142 * bell(d, 60 * u) * (0.7 + 0.3 * n) + 22 * bell(d + 175 * u, 52 * u) * (0.5 + 0.5 * n)) * u;
      }
      if (ptr.a > 0.004) {
        const d = Math.hypot(x - ptr.x, (y - ptr.y) * 1.12);
        if (d < sr * 3.4) g += 46 * u * ptr.a * bell(d, sr) * (0.5 + 0.5 * n);
      }
      for (const r of rips) {
        const q = t - r.t;
        const d = Math.hypot(x - r.x, y - r.y) - q * 620 * u;
        if (Math.abs(d) < 120 * u) g += r.a * 34 * u * bell(d, 34 * u) * (1 - q / 1.1) * (0.5 + 0.5 * n);
      }
      g *= clamp((P.h - y) / (P.h * 0.17));
      vs[i] += ((g - hs[i]) * k - vs[i] * c) * dt;
      hs[i] += vs[i] * dt;
      if (hs[i] < 0) {
        hs[i] = 0;
        if (vs[i] < 0) vs[i] *= -0.2;
      }
      if (hs[i] > 0.15 || Math.abs(vs[i]) > 1.5) moving = true;
      else if (!g) {
        hs[i] = 0;
        vs[i] = 0;
      }
    }
    return live || moving;
  }

  function draw() {
    if (!gl || !cur) return;
    gl.viewport(0, 0, cv.width, cv.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, heightBuf);
    gl.bufferData(gl.ARRAY_BUFFER, hs, gl.DYNAMIC_DRAW);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, heightTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, NX, NY, 0, gl.RED, gl.FLOAT, hs);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, old ?? cur);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, cur);
    gl.uniform2f(U.R, W, H);
    gl.uniform2f(U.G, NX, NY);
    gl.uniform4f(U.P, Math.round(P.x * dpr) / dpr, Math.round(P.y * dpr) / dpr, P.w, P.h);
    gl.uniform1f(U.S, S);
    gl.uniform2f(U.O, wave?.x ?? 0, wave?.y ?? 0);
    gl.uniform1f(U.rad, wave?.R ?? 1e6);
    gl.uniform1f(U.hasA, old ? 1 : 0);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, hs.length);
  }

  function kick() {
    if (running || !gl || dead) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(loop);
  }
  function loop(now: number) {
    if (dead) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt;
    const n = Math.max(1, Math.ceil(dt / 0.0085));
    let live = false;
    for (let i = 0; i < n; i++) live = step(dt / n);
    draw();
    if (live) requestAnimationFrame(loop);
    else running = false;
  }

  // ---------- 翻页 ----------
  const groups: HTMLElement[] = [];
  const thumbs = new Map<string, HTMLButtonElement>();
  const keyOf = ([d, page]: [number, number]) => DECKS[d].key + page;
  async function show(ox: number, oy: number, first = false) {
    const [d, page] = here;
    const deck = DECKS[d];
    const my = ++seq;
    root.style.setProperty('--c', deck.color);
    groups.forEach((g, i) => {
      g.classList.toggle('open', i === d);
      // 收成一叠的只留最上面一张能用键盘选中
      g.querySelectorAll('button').forEach((b, k) => (b.tabIndex = i === d || !k ? 0 : -1));
    });
    thumbs.forEach((b, k) => (k === deck.key + page ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
    if (root.classList.contains('nar')) ths.scrollTo({ left: groups[d].offsetLeft - ths.offsetLeft, behavior: 'smooth' });
    pic.src = img(deck.key + page);
    pic.alt = `${deck.name} 第 ${page} 页`;
    if (!gl) return;
    const x = await load(deck.key + page).catch(() => null);
    if (!x || my !== seq || dead) return;
    old = first || calm ? null : cur;
    cur = x;
    const far = Math.max(...[[0, 0], [P.w, 0], [0, P.h], [P.w, P.h]].map(([a, b]) => Math.hypot(a - ox, b - oy)));
    wave = calm ? null : { t, x: ox, y: oy, R: -1e4, far };
    kick();
  }

  // 需求一个字一个字打出来：每个字先是一块点阵，再变成字
  let typing: number | undefined;
  function tell() {
    const s = DECKS[here[0]].say;
    window.clearTimeout(typing);
    sayBox.setAttribute('aria-label', s);
    if (calm) {
      say.textContent = s;
      return;
    }
    let n = 0;
    let raw = true;
    say.textContent = '';
    sayBox.classList.add('ty');
    const key = () => {
      say.textContent = s.slice(0, n);
      tip.textContent = n < s.length ? (raw ? '▚▞▙▟■□'[(Math.random() * 6) | 0] : s[n]) : '';
      if (n >= s.length) return sayBox.classList.remove('ty');
      const pause = !raw && /[，。：；、]/.test(s[n]) ? 170 : 0;
      if (!raw) n++;
      raw = !raw;
      typing = window.setTimeout(key, 14 + Math.random() * 16 + pause);
    };
    key();
  }

  function to(next: [number, number], x?: number, y?: number) {
    const was = here[0];
    here = next;
    spent = 0;
    const i = SHOTS.findIndex((q) => keyOf(q) === keyOf(next));
    // 手动翻过之后，从这一页往后接着轮播
    if (i >= 0) at = i;
    if (here[0] !== was) tell();
    if (x === undefined) {
      const e = thumbs.get(keyOf(here))!.getBoundingClientRect();
      const q = cv.getBoundingClientRect();
      x = e.left + e.width / 2 - q.left - P.x;
      y = P.h + 40;
    }
    void show(x, y ?? P.h * 0.6);
  }
  /** 用户自己选的：先停住轮播 */
  function pick(next: [number, number], x?: number, y?: number) {
    touched = performance.now();
    picked = true;
    if (keyOf(next) !== keyOf(here)) to(next, x, y);
  }
  /** 用户点画面或按方向键：在这一份里往前往后翻，翻到头进入下一份 */
  function flip(dir: number, x: number, y = P.h * 0.6) {
    let [d, page] = here;
    page += dir;
    if (page < 1 || page > DECKS[d].pages) {
      d = (d + dir + DECKS.length) % DECKS.length;
      page = dir > 0 ? 1 : DECKS[d].pages;
    }
    pick([d, page], x, y);
  }
  function auto() {
    at = (at + 1) % SHOTS.length;
    if (keyOf(SHOTS[at]) === keyOf(here)) at = (at + 1) % SHOTS.length;
    picked = false;
    to(SHOTS[at], -60, P.h * 0.6);
  }

  ths.replaceChildren();
  DECKS.forEach((deck, d) => {
    const g = document.createElement('div');
    g.className = 'grp';
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', deck.name);
    g.style.setProperty('--c', deck.color);
    for (let page = 1; page <= deck.pages; page++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.backgroundImage = `url("${img(`${deck.key}${page}t`)}")`;
      b.style.setProperty('--i', String(page - 1));
      b.setAttribute('aria-label', `${deck.name}，第 ${page} 页`);
      b.append(document.createElement('i'));
      // 点一叠先展开，停在这份最好看的那一页
      b.addEventListener('click', () => pick(here[0] === d ? [d, page] : SHOTS.find((q) => q[0] === d)!), on);
      thumbs.set(deck.key + page, b);
      g.append(b);
    }
    groups.push(g);
    ths.append(g);
  });
  const pause = document.createElement('button');
  pause.type = 'button';
  pause.className = 'pp';
  const drawPause = () => {
    pause.setAttribute('aria-label', halt ? '继续轮播' : '暂停轮播');
    pause.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${halt ? 'M8 5.5v13l10.5-6.5z' : 'M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z'}"/></svg>`;
  };
  pause.addEventListener('click', () => {
    halt = !halt;
    touched = -1e9;
    drawPause();
  }, on);
  drawPause();
  ths.append(pause);

  // 用户在右侧看的时候不自动翻；停下来一阵没动作，或者转去登录注册，就接着轮播
  const nav = $('.nav');
  const resume = () => {
    touched = -1e9;
    picked = false;
  };
  side.addEventListener('focusin', resume, on);
  side.addEventListener('pointerdown', resume, on);
  let tick = performance.now();
  const timer = window.setInterval(() => {
    const n = performance.now();
    const dt = Math.min(n - tick, 300);
    tick = n;
    const wait = halt || document.hidden || n - touched < (picked ? REST_PICKED : REST);
    if (!wait) spent += dt;
    thumbs.get(keyOf(here))!.style.setProperty('--p', String(halt || (wait && picked) ? 0 : Math.min(1, spent / HOLD)));
    if (spent >= HOLD) auto();
  }, 100);

  // ---------- 鼠标、触摸、键盘 ----------
  const pos = (e: PointerEvent) => {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left - P.x, e.clientY - r.top - P.y] as const;
  };
  const inside = (x: number, y: number) => x > 0 && y > 0 && x < P.w && y < P.h;
  let down: readonly [number, number] | null = null;
  root.addEventListener('pointermove', (e) => {
    const [x, y] = pos(e);
    const over = e.target === cv && inside(x, y);
    if (over || nav.contains(e.target as Node)) touched = performance.now();
    if (calm || !gl || e.pointerType === 'touch') return;
    ptr.want = over ? 1 : 0;
    if (over) {
      ptr.x = x;
      ptr.y = y;
      kick();
    }
    cv.style.cursor = over ? 'pointer' : '';
  }, on);
  root.addEventListener('pointerleave', () => {
    ptr.want = 0;
    kick();
  }, on);
  cv.addEventListener('pointerdown', (e) => (down = pos(e)), on);
  cv.addEventListener('pointerup', (e) => {
    if (!down) return;
    const [x, y] = pos(e);
    const dx = x - down[0];
    const ok = inside(...down);
    down = null;
    if (!ok) return;
    if (Math.abs(dx) > 40) flip(dx < 0 ? 1 : -1, dx < 0 ? P.w + 60 : -60);
    else flip(1, x, y);
  }, on);
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'ArrowRight') flip(1, P.w + 60);
    if (e.key === 'ArrowLeft') flip(-1, -60);
  }, on);
  // 显卡重置时退回普通图片，避免留下一片空白
  cv.addEventListener('webglcontextlost', () => {
    gl = null;
    root.classList.add('flat');
  }, on);

  // ---------- 开始 ----------
  tell();
  try {
    initGL();
  } catch (e) {
    console.error(e);
  }
  root.classList.toggle('flat', !gl);
  const ro = new ResizeObserver(layout);
  ro.observe(root);
  ro.observe(side);
  addEventListener('resize', layout, on);
  layout();
  void show(-80, P.h * 0.62, true).then(async () => {
    if (gl) for (const q of SHOTS) await load(keyOf(q)).catch(() => null);
  });

  return {
    ripple(amount) {
      if (calm || !gl || wave) return;
      rips.push({ x: -20, y: P.h * 0.5, a: amount, t });
      if (rips.length > 3) rips.shift();
      kick();
    },
    next: auto,
    destroy() {
      dead = true;
      off.abort();
      ro.disconnect();
      window.clearInterval(timer);
      window.clearTimeout(typing);
    },
  };
}
