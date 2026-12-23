#!/bin/bash
# 在自己电脑上运行（Git Bash）：bash deploy/deploy.sh
# 本地构建前端，把代码传到服务器再切换版本。不会上传本机的数据、.env 和模型密钥。
set -euo pipefail
cd "$(dirname "$0")/.."
# 服务器地址写在 deploy/.host（不入库），如 root@1.2.3.4；也可用环境变量 PPTW_DEPLOY_HOST
HOST=${PPTW_DEPLOY_HOST:-$(cat deploy/.host 2>/dev/null || true)}
[ -n "$HOST" ] || { echo "请先在 deploy/.host 写入服务器地址"; exit 1; }
KEY=${PPTW_DEPLOY_KEY:-$HOME/.ssh/pptw}
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$HOST")

(cd web && node node_modules/vite/bin/vite.js build)
# 预压缩前端文件，减少带宽占用
node -e '
  const fs = require("fs"), path = require("path"), zlib = require("zlib");
  for (const f of fs.readdirSync("web/dist", { recursive: true })) {
    const p = path.join("web/dist", f);
    if (/\.(js|css|html|svg)$/.test(p)) {
      const raw = fs.readFileSync(p);
      fs.writeFileSync(p + ".br", zlib.brotliCompressSync(raw));
      fs.writeFileSync(p + ".gz", zlib.gzipSync(raw, { level: 9 }));
    }
  }'
rel=/opt/ppt-workbench/releases/$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)
{ git ls-files -z -co --exclude-standard; find web/dist -type f -print0; } \
  | tar -czf - --null -T - \
  | "${SSH[@]}" "mkdir -p $rel && tar -xzf - --no-same-owner -C $rel"
"${SSH[@]}" "bash $rel/deploy/install.sh $rel"
