import { describe, expect, it } from 'vitest';
import http from 'node:http';
import { formatFetchError, parseWindowsProxyValue, proxyFetch, resolveProxyForUrl } from '../src/httpProxy';

describe('系统代理感知与连接隧道', () => {
  it('能正确解析 Windows 注册表单端口与分协议代理配置', () => {
    expect(parseWindowsProxyValue('127.0.0.1:7897', 'localhost;127.*')).toEqual({
      httpProxy: 'http://127.0.0.1:7897',
      httpsProxy: 'http://127.0.0.1:7897',
      override: ['localhost', '127.*'],
    });
    expect(parseWindowsProxyValue('http=127.0.0.1:7897;https=127.0.0.1:7898')).toEqual({
      httpProxy: 'http://127.0.0.1:7897',
      httpsProxy: 'http://127.0.0.1:7898',
      override: [],
    });
  });

  it('能展开 fetch failed 的底层 cause 错误码', () => {
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
    expect(formatFetchError(err)).toContain('UND_ERR_CONNECT_TIMEOUT');
    expect(formatFetchError(err)).toContain('Connect Timeout Error');
  });

  it('当配置了环境变量代理时，外网域名走代理且支持流式读取，localhost 自动绕过', async () => {
    const prevHttps = process.env.HTTPS_PROXY;
    const prevHttp = process.env.HTTP_PROXY;
    let proxiedUrl = '';

    const proxySrv = http.createServer((req, res) => {
      proxiedUrl = req.url ?? '';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"ok":true}\n\n');
      res.end();
    });
    await new Promise<void>((r) => proxySrv.listen(0, '127.0.0.1', () => r()));
    const pAddr = proxySrv.address() as { port: number };
    process.env.HTTP_PROXY = `http://127.0.0.1:${pAddr.port}`;
    process.env.HTTPS_PROXY = `http://127.0.0.1:${pAddr.port}`;

    try {
      expect(await resolveProxyForUrl('http://127.0.0.1:8787/api/health')).toBeNull();
      expect(await resolveProxyForUrl('http://example.com/v1/chat')).toBe(`http://127.0.0.1:${pAddr.port}`);

      const res = await proxyFetch('http://example.com/v1/chat', { method: 'POST', body: '{"hi":1}' });
      expect(res.status).toBe(200);
      expect(proxiedUrl).toBe('http://example.com/v1/chat');
      const bodyText = await res.text();
      expect(bodyText).toContain('{"ok":true}');
    } finally {
      if (prevHttps === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prevHttps;
      if (prevHttp === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = prevHttp;
      await new Promise<void>((r) => proxySrv.close(() => r()));
    }
  });
});
