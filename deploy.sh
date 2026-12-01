#!/usr/bin/env bash
#
# 佳屿商城 · 部署脚本（由 Jenkins 通过 SSH 调用）
#
# 用法：deploy.sh <完整镜像地址>
#   例：deploy.sh 10.0.1.11:8081/jiayu/jiayu-mall:5f0212e
#
# 设计要点：
#   1. 先 pull 再改 .env —— 镜像拉不到时线上完全没被动过，不留中间态
#   2. 部署后做健康检查，走 nginx 的 https 端口（app 的 3000 不对外）
#   3. 检查失败自动回滚到 last_good_tag.txt 记录的版本
#   4. 回滚成功也返回非 0 —— 站点恢复了，但这次发布是失败的，Jenkins 必须标红
#
# 退出码约定：
#   0 = 部署成功
#   1 = 部署失败（已回滚或无需回滚，站点正常）
#   2 = 回滚后仍不健康，需要人工介入
#
set -euo pipefail

IMAGE="${1:?用法: deploy.sh <镜像地址>}"

# 不依赖调用者的当前目录
cd "$(dirname "$0")"

PREV=""
[ -f last_good_tag.txt ] && PREV=$(cat last_good_tag.txt)

echo "→ 目标镜像: $IMAGE"
echo "→ 当前基线: ${PREV:-（无）}"

apply() {
  local img="$1"

  # 先拉镜像：拉不到就直接失败，此时 .env 和容器都没动
  docker pull "$img" >/dev/null

  sed -i "s#^APP_IMAGE=.*#APP_IMAGE=${img}#" .env
  docker compose up -d --no-deps app

  # 重建 app 容器会分配新 IP，而 nginx 只在启动时解析 upstream 的容器名，
  # 之后不会自动刷新 —— 不重启 nginx 就会一直连已消失的旧 IP，站点 502。
  # 每次部署重启一次 nginx（约 1 秒），比改 nginx 的动态解析配置简单可靠。
  ( cd deploy/nginx && docker compose restart >/dev/null )
}

health() {
  local code="000"
  for i in $(seq 1 12); do
    code=$(curl -sk -o /dev/null -w "%{http_code}" https://127.0.0.1/api/health/ready || true)
    [ "$code" = "200" ] && return 0
    echo "  等待就绪 ($i/12) HTTP $code"
    sleep 5
  done
  echo "  健康检查未通过，最后 HTTP $code" >&2
  return 1
}

apply "$IMAGE"

if health; then
  echo "$IMAGE" > last_good_tag.txt
  echo "✓ 部署成功: $IMAGE"
  exit 0
fi

echo "✗ 新版本健康检查未通过"

if [ -z "$PREV" ]; then
  echo "✗ 没有可回滚的基线，需要人工介入" >&2
  exit 1
fi

echo "↩ 回滚到 $PREV"
apply "$PREV"

if health; then
  echo "↩ 已回滚到 $PREV，站点已恢复（本次发布判定为失败）" >&2
  exit 1
fi

echo "✗ 回滚后仍不健康，需要人工介入" >&2
exit 2
