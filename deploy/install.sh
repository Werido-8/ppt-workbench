#!/bin/bash
# 在服务器上以 root 运行：安装依赖、切换版本、启动服务。由 deploy.sh 调用。
# 只写这几处：/opt/ppt-workbench /var/lib/ppt-workbench /var/backups/ppt-workbench /etc/ppt-workbench.env /etc/systemd/system/pptw*
set -euo pipefail
REL=$1
BASE=/opt/ppt-workbench
NODE_VER=v22.24.0
MIRROR=https://registry.npmmirror.com
PORT=${PPTW_PORT:-8787}

id pptw >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ppt-workbench --shell /usr/sbin/nologin pptw
install -d -o pptw -g pptw -m 750 /var/lib/ppt-workbench
install -d -o pptw -g pptw -m 700 /var/backups/ppt-workbench

if [ "$("$BASE/node/bin/node" -v 2>/dev/null)" != "$NODE_VER" ]; then
  f="node-$NODE_VER-linux-x64.tar.xz"
  tmp=$(mktemp -d)
  curl -fsSL -m 300 -o "$tmp/$f" "$MIRROR/-/binary/node/$NODE_VER/$f"
  curl -fsSL -m 30 "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt" | grep " $f\$" > "$tmp/sum"
  (cd "$tmp" && sha256sum -c sum)
  rm -rf "$BASE/node" && mkdir -p "$BASE/node"
  tar -xJf "$tmp/$f" --strip-components=1 -C "$BASE/node"
  rm -rf "$tmp"
fi
export PATH="$BASE/node/bin:$PATH"
[ -x "$BASE/node/bin/pnpm" ] || npm install -g --silent --registry="$MIRROR" pnpm@10

cd "$REL"
pnpm install --prod --frozen-lockfile --filter '@pptw/server...' --registry="$MIRROR" --store-dir "$BASE/pnpm-store" --reporter=append-only | tail -3
chmod +x deploy/*.sh

if [ ! -f /etc/ppt-workbench.env ]; then
  (umask 077; printf 'HOST=0.0.0.0\nPORT=%s\nPPTW_ACCESS_TOKEN=%s\n' "$PORT" "$(openssl rand -hex 12)" > /etc/ppt-workbench.env)
fi

cp deploy/pptw.service deploy/pptw-backup.service deploy/pptw-backup.timer /etc/systemd/system/
systemctl daemon-reload
prev=$(readlink -f "$BASE/current" 2>/dev/null || true)
# 已有旧版本时，先备份再切换
[ -n "$prev" ] && [ -d "$prev" ] && systemctl start pptw-backup.service
ln -sfn "$REL" "$BASE/current"
systemctl enable -q pptw.service
systemctl enable -q --now pptw-backup.timer
systemctl restart pptw.service

port=$(sed -n 's/^PORT=//p' /etc/ppt-workbench.env)
for _ in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
    ls -1dt "$BASE"/releases/*/ | tail -n +4 | xargs -r rm -rf
    echo "部署成功：$(basename "$REL")，端口 $port"
    exit 0
  fi
  sleep 1
done
echo "新版本没有启动成功，最近日志："; journalctl -u pptw -n 30 --no-pager
if [ -n "$prev" ] && [ -d "$prev" ]; then
  ln -sfn "$prev" "$BASE/current"; systemctl restart pptw.service; echo "已退回上一版：$(basename "$prev")"
fi
exit 1
