/** 用量记账：每次调用模型都记到当时操作的人名下，个人页和用户管理页据此统计 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { db } from './db';
import type { LlmUsage } from './llmPricing';

db.exec(`
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  project_id TEXT,
  kind TEXT NOT NULL,                          -- text | image
  model TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  cost_usd REAL,                               -- 按官方公开单价估算；没有公开单价的为空
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage(user_id, at);
`);

/** 谁在用、用在哪份稿件上。请求里启动的后台任务会一直带着它，关掉网页后继续生成的也算得到 */
export const usageScope = new AsyncLocalStorage<{ userId: string; projectId: string | null }>();

export function recordUsage(kind: 'text' | 'image', model: string, u?: LlmUsage | null) {
  const who = usageScope.getStore();
  if (!who) return;
  try {
    db.prepare('INSERT INTO usage (user_id, project_id, kind, model, tokens, cost_usd, at) VALUES (?,?,?,?,?,?,?)').run(who.userId, who.projectId, kind, u?.model ?? model, u?.totalTokens ?? 0, u?.estimatedCostUsd ?? null, new Date().toISOString());
  } catch (e) {
    // 记账失败不能让已经付过费的生成结果丢掉
    console.error('用量没记上', e);
  }
}

const num = (v: unknown) => Number(v ?? 0);

/** tz：浏览器时区与 UTC 相差的分钟数，按用户所在地的日期分天、分月 */
export function usageOf(userId: string, tz: number) {
  const shift = `${tz >= 0 ? '+' : ''}${tz} minutes`;
  const all = db
    .prepare(
      `SELECT COUNT(*) AS calls, SUM(cost_usd) AS usd, SUM(kind = 'image') AS images, SUM(cost_usd IS NULL) AS unpriced, MIN(at) AS since,
        SUM(CASE WHEN strftime('%Y-%m', at, ?) = strftime('%Y-%m', 'now', ?) THEN cost_usd END) AS month
       FROM usage WHERE user_id = ?`,
    )
    .get(shift, shift, userId)!;
  return {
    totalUsd: num(all.usd),
    monthUsd: num(all.month),
    calls: num(all.calls),
    images: num(all.images),
    unpriced: num(all.unpriced),
    since: (all.since as string) ?? null,
    days: db
      .prepare("SELECT date(at, ?) AS day, SUM(cost_usd) AS usd FROM usage WHERE user_id = ? AND date(at, ?) > date('now', ?, '-30 days') GROUP BY day ORDER BY day")
      .all(shift, userId, shift, shift)
      .map((r) => ({ day: r.day as string, usd: num(r.usd) })),
    projects: db
      .prepare(
        `SELECT u.project_id AS id, p.title, SUM(u.cost_usd) AS usd, SUM(u.kind = 'image') AS images, MAX(u.at) AS at
         FROM usage u LEFT JOIN projects p ON p.id = u.project_id
         WHERE u.user_id = ? GROUP BY u.project_id ORDER BY at DESC LIMIT 8`,
      )
      .all(userId)
      .map((r) => ({ id: (r.id as string) ?? null, title: (r.title as string) ?? null, usd: num(r.usd), images: num(r.images), at: r.at as string })),
  };
}

/** 每个人的累计消费 */
export const usageTotals = () => new Map(db.prepare('SELECT user_id, SUM(cost_usd) AS usd FROM usage GROUP BY user_id').all().map((r) => [r.user_id as string, num(r.usd)]));
