/** 管理员自己忘了密码时，在服务器上运行：pnpm --filter @pptw/server reset-password <账号> */
import crypto from 'node:crypto';
import { db } from './db';
import { hashPassword, nameKey, Sessions, Users } from './users';

const row = db.prepare('SELECT id FROM users WHERE name_key = ?').get(nameKey(process.argv[2] ?? ''));
if (!row) {
  console.error('没有这个账号。用法：reset-password <账号>');
  process.exit(1);
}
const password = crypto.randomBytes(9).toString('base64url');
Users.setPassword(row.id as string, await hashPassword(password));
Users.clearRecovery(row.id as string);
Users.setFlags(row.id as string, { disabled: false });
Sessions.endAll(row.id as string);
console.log(`新密码：${password}`);
