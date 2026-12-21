import { describe, expect, it } from 'vitest';
import http from 'node:http';
import { chatJson, extractJson, makeDraftClient, type LlmClient } from '../src/llm';

describe('JSON 提取与容错修复', () => {
  it('能自动修复数组元素中未转义的双引号、裸换行和尾随逗号', () => {
    const malformed =
      '```json\n{"title":"厂站"智慧化"项目","slides":[{"layout":"bullets","title":"一期目标","bullets":["突破"卡脖子"技术","实现\n全覆盖",],},]}\n```';
    const parsed = extractJson<{ title: string; slides: { title: string; bullets: string[] }[] }>(malformed);
    expect(parsed.title).toBe('厂站"智慧化"项目');
    expect(parsed.slides[0].bullets[0]).toBe('突破"卡脖子"技术');
    expect(parsed.slides[0].bullets[1]).toBe('实现\n全覆盖');
  });

  it('空返回不会抛出晦涩的 Unexpected end of JSON input', () => {
    expect(() => extractJson('')).toThrow(/未生成 JSON/);
  });

  it('当容错修复仍不合规时，chatJson 携带定位片段重试最多 3 次并恢复', async () => {
    let calls = 0;
    const llm: LlmClient = {
      label: 'mock',
      async chat() {
        calls++;
        if (calls < 3) return '完全不是 JSON 的输出';
        return JSON.stringify({ ok: true, count: 8 });
      },
    };
    const r = await chatJson<{ ok: boolean; count: number }>(llm, [{ role: 'user', content: 'hi' }]);
    expect(calls).toBe(3);
    expect(r).toEqual({ ok: true, count: 8 });
  });

  it('Gemini 流式模式能拆分 thought 与正文，并仅返回正文 JSON', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url?.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: '先思考大纲结构…' }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"title":"厂站智能化项目介绍",' }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '"slides":[{"layout":"cover","title":"厂站智能化项目介绍"}]}' }] } }] })}\n\n`);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    try {
      const addr = srv.address() as { port: number };
      const llm = makeDraftClient({
        type: 'gemini',
        baseUrl: `http://127.0.0.1:${addr.port}`,
        model: 'gemini-4-hydrogen',
        noAuth: true,
        reasoningEffort: 'high',
      })!;
      let thoughts = '';
      let texts = '';
      const out = await llm.chat([{ role: 'user', content: 'test' }], {
        json: true,
        onChunk: (d, k) => {
          if (k === 'thought') thoughts += d;
          else texts += d;
        },
      });
      expect(thoughts).toBe('先思考大纲结构…');
      expect(texts).toBe(out);
      expect(JSON.parse(out).title).toBe('厂站智能化项目介绍');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
