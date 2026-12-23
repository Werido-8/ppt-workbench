/**
 * AI 直出画布的追问意图识别。前后端共用一份，保证界面显示的「正在修改哪几页」与服务端实际改动一致。
 * 原则：没写页码只改当前页；明确说「整套 / 所有页」才逐页改全部；只有增减页数、换主题才整份重写。
 */
export type CanvasGenIntent =
  | { mode: 'full' }
  | { mode: 'append' }
  /** 逐页修改整套；textOnly 表示只改文案 */
  | { mode: 'deck'; textOnly?: boolean }
  /** implicit：用户没写页码，默认落在当前页 */
  | { mode: 'replace'; pageNumber: number; implicit?: boolean }
  | { mode: 'background'; pageNumber: number }
  | { mode: 'text-patch'; pageNumber: number; implicit?: boolean };

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const PAGE = '第\\s*(?:\\d+|[一二两三四五六七八九十])\\s*页';
const DECK = '整套|整份|整个(?:PPT|幻灯片|演示|文稿)|所有的?(?:页|幻灯片)|全部的?(?:页|幻灯片)|每一?页|各页|全篇|通篇|整体(?:风格|配色|色调|主题|设计|视觉)';

const DECK_RE = new RegExp(DECK, 'i');
/** 「把第 2 页的风格应用到所有页」「所有页都参考封面」：虽然带页码，目标仍是整套 */
const SPREAD_RE = new RegExp(
  `(?:应用|套用|推广|同步)[^，。；]{0,4}(?:${DECK})|(?:${DECK})[^，。；]{0,8}(?:和|与|按|照|参考|参照)[^，。；]{0,6}(?:${PAGE}|封面|首页)`,
  'i',
);
/** 换主题、清空重来：旧稿不再有参考价值 */
const FRESH_RE = /清空重来|全部重写|换(?:一)?个(?:主题|话题|题目)(?!色)|改成?讲/;
/** 增减页数、调整顺序：只能整份重写 */
const RESTRUCTURE_RE =
  /(?:压缩|精简|缩减|减少|扩充|扩展|增加|改|变|合并|拆分)(?:成|到|为|至)\s*(?:\d{1,2}|[一二两三四五六七八九十]+)\s*页|合并[^，。；]{0,8}页|拆分?成[^，。；]{0,4}页|(?:调整|重排)[^，。；]{0,6}顺序|(?:删除|删掉|去掉)(?:最后|末尾|多余|重复)[^，。；]{0,4}页/;
const APPEND_RE = /继续生成|新增|加一页|再加|追加|下一页|补充.*页|再生成.*页/i;
const APPEND_PAGE_RE = /继续生成|加一页|下一页|(?:新增|追加|再加|再生成|补充)\s*(?:\d+|[一二两三四五六七八九十])\s*(?:个|张)?页/;
const TEXT_RE = /(?:标题|副标题|文案|文字|措辞|字数|精简|润色|改写|换个说法|错别字|改名|页脚)/i;
const VISUAL_RE = /排版|布局|配色|颜色|风格|背景|图片|插图|图标|矢量|图表|重绘|重画|重做|重新生成|视觉|卡片|模块|结构|深色|浅色/i;

export function parseCanvasPage(prompt: string, slideCount: number, currentSlideIndex: number): number | null {
  const m = prompt.match(/第\s*(\d+|[一二两三四五六七八九十])\s*页/);
  if (m) return /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : CN_NUM[m[1]];
  if (/封面|首页|第一张/.test(prompt)) return 1;
  if (/本页|当前页|这一页|这页/.test(prompt)) return Math.max(1, Math.min(slideCount, currentSlideIndex + 1));
  return null;
}

/** 允许改写后页数变少的指令；其余情况页数变少一律视为模型漏页 */
export function allowsFewerPages(prompt: string): boolean {
  return FRESH_RE.test(prompt) || /压缩|精简|缩减|减少|合并|删除|删掉|去掉|(?:改|变)(?:成|为|到)[^，。；]{0,4}页/.test(prompt);
}

export function detectCanvasIntent(prompt: string, prevSlideCount: number, currentSlideIndex = 0): CanvasGenIntent {
  if (prevSlideCount <= 0) return { mode: 'full' };
  if (FRESH_RE.test(prompt)) return { mode: 'full' };

  const page = parseCanvasPage(prompt, prevSlideCount, currentSlideIndex);
  const current = Math.max(1, Math.min(prevSlideCount, currentSlideIndex + 1));
  const textOnly = TEXT_RE.test(prompt) && !VISUAL_RE.test(prompt);

  if (!page && RESTRUCTURE_RE.test(prompt)) return { mode: 'full' };
  const wholeDeck =
    /重做整份|重新生成整份|替换全部/.test(prompt) || (page ? SPREAD_RE.test(prompt) : DECK_RE.test(prompt) && !APPEND_PAGE_RE.test(prompt));
  if (wholeDeck) return textOnly ? { mode: 'deck', textOnly: true } : { mode: 'deck' };

  if ((page && page > prevSlideCount) || APPEND_RE.test(prompt)) return { mode: 'append' };

  const target = page && page >= 1 ? page : current;
  // 纯“换背景图”：走独立生图快速替换，不重跑 HTML
  const isBgSwap =
    /(?:背景图|底图|背景).*(?:换|改|重|生|新|替换|更新)|(?:换|更换|替换|重新生成|重画).*(?:背景图|底图|背景)/i.test(prompt) &&
    !/文案|文字|标题|内容|布局|排版|重做整页|重新生成第/i.test(prompt);
  if (isBgSwap) return { mode: 'background', pageNumber: target };

  const implicit = page ? {} : { implicit: true };
  return { mode: textOnly ? 'text-patch' : 'replace', pageNumber: target, ...implicit };
}

const COMPLAINT_RE = /换|改|调|重做|重画|重绘|重新|优化|美化|去掉|删|不好看|难看|太丑|不如|不满意|没有[^，。；]{0,8}(?:好看|好|精致)/;
const KEEP_RE = /(?:不用|不要|不必|别|无需)(?:再)?(?:改|动|换|调)|保持不变|(?:参考|参照|按照?|延续|沿用|保持)[^，。；]{0,3}(?:第|封面|首页)/;

/**
 * 一句话里既要改已有的某页、又要继续生成新页时，拆成两件事；不是这种情况返回 null。
 * 例：「第一页的配图没有参考图好看，继续生成第 2 页」
 */
export function splitEditThenAppend(prompt: string, slideCount: number): { page: number; edit: string; append: string } | null {
  if (slideCount <= 0 || detectCanvasIntent(prompt, slideCount).mode !== 'append') return null;
  const parts = prompt.split(/(?<=[，,。；;\n])/);
  const isAppend = (t: string) => {
    const pages = [...t.matchAll(/第\s*(\d+|[一二两三四五六七八九十])\s*页/g)].map((m) => (/^\d+$/.test(m[1]) ? parseInt(m[1], 10) : CN_NUM[m[1]]));
    return APPEND_RE.test(t) || pages.some((n) => n > slideCount);
  };
  const at = parts.findIndex(isAppend);
  if (at < 1) return null;
  const edit = parts.slice(0, at).join('').trim().replace(/[，,；;]$/, '');
  const page = parseCanvasPage(edit, slideCount, 0);
  if (!page || page > slideCount || !COMPLAINT_RE.test(edit) || KEEP_RE.test(edit)) return null;
  return { page, edit, append: parts.slice(at).join('').trim() };
}
