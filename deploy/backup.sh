#!/bin/bash
# 备份数据库、素材、母版和模型配置，保留最近 7 份。以 pptw 用户运行。
set -euo pipefail
umask 077
DATA=/var/lib/ppt-workbench
OUT=/var/backups/ppt-workbench
[ -f "$DATA/pptw.sqlite" ] || { echo "还没有数据，跳过"; exit 0; }
work=$(mktemp -d "$OUT/.work-XXXXXX")
trap 'rm -rf "$work"' EXIT
# 数据库正在使用，不能直接复制文件；VACUUM INTO 会得到一份完整一致的副本
/opt/ppt-workbench/node/bin/node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1]);
  db.exec("PRAGMA busy_timeout = 10000");
  db.prepare("VACUUM INTO ?").run(process.argv[2]);
  const copy = new DatabaseSync(process.argv[2], { readOnly: true });
  const r = Object.values(copy.prepare("PRAGMA integrity_check").get())[0];
  if (r !== "ok") throw new Error("备份校验失败：" + r);
' "$DATA/pptw.sqlite" "$work/database.sqlite"
name="pptw-$(date +%Y%m%d-%H%M%S).tar.gz"
# 返回码 1 只表示打包时有文件正被写入，可以接受
tar -czf "$work/$name" --exclude='./pptw.sqlite*' --exclude='./renders' -C "$DATA" . -C "$work" ./database.sqlite || [ $? -eq 1 ]
tar -tzf "$work/$name" | grep -qx './database.sqlite'
mv "$work/$name" "$OUT/$name"
ls -1t "$OUT"/pptw-*.tar.gz | tail -n +8 | xargs -r rm -f
echo "已备份到 $OUT/$name（$(du -h "$OUT/$name" | cut -f1)）"
