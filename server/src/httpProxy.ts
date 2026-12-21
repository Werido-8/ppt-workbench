/**
 * 代理感知 HTTP(S) / SSE 请求封装：
 * - Node 内置 fetch (undici) 默认不读取 Windows 系统代理，国内代理环境下直连海外接口会触发 UND_ERR_CONNECT_TIMEOUT ("fetch failed")。
 * - 按优先级解析：环境变量 (HTTPS_PROXY / HTTP_PROXY / ALL_PROXY) → Windows 注册表系统代理 (HKCU Internet Settings，15s 缓存)，并自动跳过 localhost/127.0.0.1。
 * - 返回标准 Web Response（含 ReadableStream body），无缝支持流式 SSE。
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';

interface CachedWinProxy {
  at: number;
  httpsProxy: string | null;
  httpProxy: string | null;
  override: string[];
}

let winProxyCache: CachedWinProxy | null = null;

export function parseWindowsProxyValue(rawServer: string, rawOverride = ''): { httpProxy: string | null; httpsProxy: string | null; override: string[] } {
  const s = rawServer.trim();
  const override = rawOverride
    .split(/[;,\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (!s) return { httpProxy: null, httpsProxy: null, override };

  const normalizeUrl = (hp: string) => {
    const t = hp.trim();
    if (!t) return null;
    if (/^https?:\/\//i.test(t)) return t;
    if (/^socks/i.test(t)) return null; // CONNECT 隧道支持 HTTP 代理（如 Clash 混合端口 7897 / v2rayN 10809）
    return `http://${t}`;
  };

  if (s.includes('=')) {
    let httpProxy: string | null = null;
    let httpsProxy: string | null = null;
    for (const part of s.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = normalizeUrl(part.slice(idx + 1));
      if (k === 'http' && v) httpProxy = v;
      else if (k === 'https' && v) httpsProxy = v;
    }
    return { httpProxy, httpsProxy: httpsProxy ?? httpProxy, override };
  }

  const single = normalizeUrl(s);
  return { httpProxy: single, httpsProxy: single, override };
}

async function readWindowsSystemProxy(): Promise<CachedWinProxy> {
  const now = Date.now();
  if (winProxyCache && now - winProxyCache.at < 15_000) return winProxyCache;
  if (process.platform !== 'win32') {
    winProxyCache = { at: now, httpsProxy: null, httpProxy: null, override: [] };
    return winProxyCache;
  }
  const res = await new Promise<CachedWinProxy>((resolve) => {
    execFile(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 1500 },
      (err, stdout) => {
        if (err || !stdout) {
          return resolve({ at: Date.now(), httpsProxy: null, httpProxy: null, override: [] });
        }
        const enabledMatch = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i);
        const enabled = enabledMatch ? parseInt(enabledMatch[1], 16) === 1 : false;
        if (!enabled) {
          return resolve({ at: Date.now(), httpsProxy: null, httpProxy: null, override: [] });
        }
        const srvMatch = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
        const ovMatch = stdout.match(/ProxyOverride\s+REG_SZ\s+(.+)/i);
        const parsed = parseWindowsProxyValue(srvMatch?.[1] ?? '', ovMatch?.[1] ?? '');
        resolve({ at: Date.now(), ...parsed });
      },
    );
  });
  winProxyCache = res;
  return res;
}

function isLoopbackOrBypassed(hostname: string, extraBypass: string[] = []): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
  const noProxy = [
    ...(process.env.NO_PROXY || process.env.no_proxy || '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
    ...extraBypass,
  ];
  for (const pat of noProxy) {
    if (pat === '<local>' && !h.includes('.')) return true;
    const clean = pat.replace(/^\*\./, '.');
    if (clean.endsWith('*') && h.startsWith(clean.slice(0, -1))) return true;
    if (h === clean || (clean.startsWith('.') && h.endsWith(clean))) return true;
  }
  return false;
}

export async function resolveProxyForUrl(targetUrl: string): Promise<string | null> {
  let u: URL;
  try {
    u = new URL(targetUrl);
  } catch {
    return null;
  }
  const envProxy =
    u.protocol === 'https:'
      ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || ''
      : process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy || '';
  if (envProxy.trim()) {
    if (isLoopbackOrBypassed(u.hostname)) return null;
    return /^https?:\/\//i.test(envProxy.trim()) ? envProxy.trim() : null;
  }
  const win = await readWindowsSystemProxy();
  if (isLoopbackOrBypassed(u.hostname, win.override)) return null;
  return u.protocol === 'https:' ? win.httpsProxy : win.httpProxy;
}

export function formatFetchError(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as { cause?: { code?: string; message?: string } }).cause;
  if (cause) {
    const code = cause.code ? `[${cause.code}] ` : '';
    const detail = cause.message || '';
    if (detail && detail !== e.message) return `${e.message}: ${code}${detail}`;
    if (code) return `${e.message} (${code.trim()})`;
  }
  return e.message;
}

async function fetchViaHttpProxy(
  targetUrl: string,
  proxyUrl: string,
  init: RequestInit,
): Promise<Response> {
  const target = new URL(targetUrl);
  const proxy = new URL(proxyUrl);
  const method = (init.method || 'GET').toUpperCase();
  const signal = init.signal ?? undefined;

  const outHeaders: Record<string, string> = {};
  if (init.headers) {
    new Headers(init.headers).forEach((v, k) => {
      outHeaders[k] = v;
    });
  }
  const bodyBuf =
    init.body == null
      ? undefined
      : typeof init.body === 'string'
        ? Buffer.from(init.body, 'utf8')
        : Buffer.isBuffer(init.body)
          ? init.body
          : Buffer.from(String(init.body), 'utf8');
  if (bodyBuf && !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-length')) {
    outHeaders['content-length'] = String(bodyBuf.byteLength);
  }

  const proxyAuth =
    proxy.username || proxy.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
      : undefined;

  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    if (target.protocol === 'https:') {
      const port = Number(target.port || 443);
      const connectReq = http.request({
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method: 'CONNECT',
        path: `${target.hostname}:${port}`,
        headers: {
          host: `${target.hostname}:${port}`,
          ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
        },
      });

      const onAbort = () => {
        connectReq.destroy();
        fail(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      connectReq.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        fail(err);
      });

      connectReq.on('connect', (connectRes, socket) => {
        if (connectRes.statusCode !== 200) {
          socket.destroy();
          signal?.removeEventListener('abort', onAbort);
          return fail(new Error(`代理 CONNECT 失败：HTTP ${connectRes.statusCode}`));
        }
        const tlsSocket = tls.connect({ socket, servername: target.hostname });
        tlsSocket.on('error', (err) => {
          signal?.removeEventListener('abort', onAbort);
          fail(err);
        });

        const req = https.request(
          {
            host: target.hostname,
            port,
            path: `${target.pathname}${target.search}`,
            method,
            headers: { ...outHeaders, host: target.host },
            createConnection: () => tlsSocket,
          },
          (res) => {
            signal?.removeEventListener('abort', onAbort);
            const webHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (Array.isArray(v)) v.forEach((x) => webHeaders.append(k, x));
              else if (v !== undefined) webHeaders.set(k, v);
            }
            const onStreamAbort = () => res.destroy();
            signal?.addEventListener('abort', onStreamAbort, { once: true });
            res.on('close', () => signal?.removeEventListener('abort', onStreamAbort));
            const webBody = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
            settled = true;
            resolve(new Response(webBody, { status: res.statusCode ?? 200, statusText: res.statusMessage ?? '', headers: webHeaders }));
          },
        );
        req.on('error', (err) => {
          signal?.removeEventListener('abort', onAbort);
          fail(err);
        });
        if (bodyBuf) req.write(bodyBuf);
        req.end();
      });

      connectReq.end();
      return;
    }

    // 明文 HTTP 走正向代理
    const req = http.request(
      {
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method,
        path: targetUrl,
        headers: {
          ...outHeaders,
          host: target.host,
          ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
        },
      },
      (res) => {
        const webHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) v.forEach((x) => webHeaders.append(k, x));
          else if (v !== undefined) webHeaders.set(k, v);
        }
        const webBody = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
        settled = true;
        resolve(new Response(webBody, { status: res.statusCode ?? 200, statusText: res.statusMessage ?? '', headers: webHeaders }));
      },
    );
    const onAbort = () => {
      req.destroy();
      fail(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      fail(err);
    });
    req.on('close', () => signal?.removeEventListener('abort', onAbort));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function proxyFetch(targetUrl: string, init: RequestInit = {}): Promise<Response> {
  const proxyUrl = await resolveProxyForUrl(targetUrl);
  if (proxyUrl) {
    return fetchViaHttpProxy(targetUrl, proxyUrl, init);
  }
  return fetch(targetUrl, init);
}
