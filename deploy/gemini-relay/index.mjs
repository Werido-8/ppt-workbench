// Gemini 转发：只接受带密钥的地址，只转发 /v1beta/models，不保存任何内容
import http from 'node:http';
import { Readable } from 'node:stream';

const SECRET = process.env.RELAY_SECRET ?? '';
const UPSTREAM = process.env.UPSTREAM ?? 'https://generativelanguage.googleapis.com';
if (SECRET.length < 24) throw new Error('RELAY_SECRET 至少 24 位');

http.createServer(async (req, res) => {
  const prefix = `/${SECRET}/`;
  const path = req.url.startsWith(prefix) ? req.url.slice(prefix.length) : '';
  if (!/^v1beta\/models(?:[/?]|$)/.test(path) || path.includes('..') || !['GET', 'POST'].includes(req.method)) {
    return res.writeHead(404).end();
  }
  const ac = new AbortController();
  res.on('close', () => ac.abort()); // 点了停止就不再让模型继续跑
  try {
    const headers = {};
    for (const k of ['content-type', 'x-goog-api-key']) if (req.headers[k]) headers[k] = req.headers[k];
    const up = await fetch(`${UPSTREAM}/${path}`, {
      method: req.method,
      headers,
      signal: ac.signal,
      ...(req.method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
    });
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' });
    if (up.body) for await (const chunk of up.body) res.write(chunk);
    res.end();
  } catch (e) {
    if (ac.signal.aborted) return;
    console.error('转发失败', e.message);
    if (res.headersSent) res.destroy();
    else res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":{"message":"转发节点连接 Gemini 失败"}}');
  }
}).listen(process.env.PORT ?? 8080);
