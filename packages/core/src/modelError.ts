/** 把模型接口的原始报错翻译成“发生了什么、该怎么办”。不是模型接口的报错返回 null */
export interface ModelErrorInfo {
  title: string;
  hint: string;
  /** 建议去哪里处理 */
  action?: 'aistudio' | 'settings';
}

export function explainModelError(raw: string): ModelErrorInfo | null {
  const status = Number(/接口返回 (\d{3})/.exec(raw)?.[1] ?? 0);
  if (!status) {
    if (/(?:模型|生图).*超时|生图超时/.test(raw)) return { title: '模型响应超时', hint: '这次等得太久没有结果。稍后重试，或把推理能力调低一档。' };
    if (/网络请求失败|fetch failed/.test(raw)) return { title: '连不上模型服务', hint: '服务器到模型接口的网络不通。稍后重试，仍不行就检查 Base URL。', action: 'settings' };
    return null;
  }
  if (/spend(?:ing)?[ -]cap|exceed(?:ed|ing) its month/i.test(raw))
    return { title: 'Gemini 本月额度已用完', hint: '项目达到了 AI Studio 里设置的每月支出上限。调高上限后重试，或换一个模型。', action: 'aistudio' };
  if (status === 402 || /credits? (?:are|is|has been) (?:depleted|exhausted)|insufficient.{0,12}(?:balance|credit|quota|funds)|insufficient_quota|余额不足|欠费/i.test(raw))
    return { title: '模型账户余额不足', hint: '到模型平台充值后重试，或换一个模型。', action: 'settings' };
  if (/location is not supported/i.test(raw)) return { title: '所在地区不能使用这个模型', hint: '检查 Base URL 是否走了转发地址，或换一个模型。', action: 'settings' };
  if (status === 401 || status === 403 || /API key not valid|invalid api key/i.test(raw))
    return { title: '模型密钥无效', hint: '密钥填错、已停用，或没有这个模型的权限。', action: 'settings' };
  if (status === 404) return { title: '找不到这个模型', hint: '模型可能已下线，或 Base URL 不对。请重新选择模型。', action: 'settings' };
  if (status === 429) return { title: '请求太频繁', hint: '达到了模型平台的速率限制，等一分钟再重试。' };
  if (status >= 500) return { title: '模型服务暂时不可用', hint: '平台繁忙或正在维护，稍后重试，或换一个模型。' };
  return { title: '模型没有接受这次请求', hint: '可能是模型不支持当前内容或设置，换一个模型再试。', action: 'settings' };
}

/** 一行说明，用在对话、卡片这类放不下原始报错的地方 */
export function briefModelError(raw: string): string {
  const info = explainModelError(raw);
  return info ? `${info.title}。${info.hint}` : raw;
}
