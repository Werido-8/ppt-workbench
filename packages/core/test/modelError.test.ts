import { describe, expect, it } from 'vitest';
import { briefModelError, explainModelError } from '../src/modelError';

describe('模型报错翻译', () => {
  it.each([
    ['模型接口返回 429: { "error": { "code": 429, "message": "Your project has exceeded its monthly spending cap. Please go to AI Studio"', 'Gemini 本月额度已用完'],
    ['AI 生图失败（gemini-nano-banana-3）：生图接口返回 429: {"message":"exceeded its monthly spending cap"}', 'Gemini 本月额度已用完'],
    ['生图接口返回 429: { "error": { "code": 429, "message": "Your project is temporarily rate-limited to prevent exceeding its month', 'Gemini 本月额度已用完'],
    ['模型接口返回 429: {"error":{"message":"Your prepayment credits are depleted."}}', '模型账户余额不足'],
    ['模型接口返回 429: {"message":"TPM limit reached"}', '请求太频繁'],
    ['模型接口返回 400: {"error":{"message":"API key not valid. Please pass a valid API key."}}', '模型密钥无效'],
    ['模型接口返回 400: {"error":{"message":"User location is not supported for the API use."}}', '所在地区不能使用这个模型'],
    ['模型接口返回 404: {}', '找不到这个模型'],
    ['模型接口返回 503: overloaded', '模型服务暂时不可用'],
    ['模型请求超时（180s）', '模型响应超时'],
    ['网络请求失败：fetch failed', '连不上模型服务'],
  ])('%s', (raw, title) => expect(explainModelError(raw)?.title).toBe(title));

  it('不是模型接口的报错保持原文', () => {
    expect(explainModelError('标题不能为空')).toBeNull();
    expect(briefModelError('标题不能为空')).toBe('标题不能为空');
    expect(briefModelError('模型接口返回 503: {"error"')).not.toContain('{');
  });
});
