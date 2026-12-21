import { describe, expect, it } from 'vitest';
import { chatJson, extractJson, type LlmClient } from '../src/llm';

describe('JSON 提取与容错修复', () => {
  it('能自动修复数组元素中未转义的双引号、裸换行和尾随逗号', () => {
    const malformed =
      '```json\n{"title":"厂站"智慧化"项目","slides":[{"layout":"bullets","title":"一期目标","bullets":["突破"卡脖子"技术","实现\n全覆盖",],},]}\n```';
    const parsed = extractJson<{ title: string; slides: { title: string; bullets: string[] }[] }>(malformed);
    expect(parsed.title).toBe('厂站"智慧化"项目');
    expect(parsed.slides[0].bullets[0]).toBe('突破"卡脖子"技术');
    expect(parsed.slides[0].bullets[1]).toBe('实现\n全覆盖');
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
});
