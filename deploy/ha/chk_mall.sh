#!/bin/sh
# keepalived 健康检查：判断「这台还能不能承接流量」
#
# 退出码：0 = 健康（保留 VIP）；1 = 不健康（让出 VIP，由对端接管）
#
# 探针地址：http://127.0.0.1:8081/readyz
#   8081 是入口层 nginx 的探针端口，**只绑 127.0.0.1**（见 deploy/nginx/docker-compose.yml
#   的 ports 行），公网和内网都访问不到。它有两个端点：
#     /healthz  liveness  —— nginx 自己活着就 200
#     /readyz   readiness —— 代理到 app 的 /api/health/ready，含 db/replica/cache
#
# 为什么 keepalived 用 readiness 而不是 liveness：
#   nginx 活着、80/443 都开着，但后端应用全挂时，用户拿到的是 502。
#   这种机器占着 VIP 只会把所有人带进错误页，不如让给对端。
#
# 为什么探针走 8081 而不是 80/443：
#   80 现在是纯 301 跳转，拿不到业务状态；
#   443 要校验证书，用 127.0.0.1 访问会因域名不符失败，只能用 -k 跳过校验 ——
#   那样证书坏了探针还说健康。走回环的明文端口最干净。
#
# 为什么 503 算健康：
#   503 是应用自己报的「数据库不通」。数据库挂了是全局故障，两台都会 503，
#   切 VIP 没有任何意义，只会多一次脑裂风险。这种问题应该由告警处理，
#   不能让 VIP 在故障期间来回跳。
#
# 判定表：
#   200/301/302/503 → 健康（能响应就是活着）
#   000             → 不健康（连不上：nginx 容器挂了 / 8081 没监听）
#   502/504         → 不健康（本机后端全部不可用，对端可能还是好的）
set -u

URL="${CHK_URL:-http://127.0.0.1:8081/readyz}"

# -m 1 是必须的：不设超时的话，TCP 半开时 curl 会挂很久，
# 超过 keepalived 的 timeout 被 SIGKILL —— 日志里只看到「超时」，
# 分不清是脚本慢还是服务真挂了。
code=$(curl -s -o /dev/null -m 1 -w '%{http_code}' "$URL" 2>/dev/null || true)

case "$code" in
    200|301|302|503) exit 0 ;;
    *)               exit 1 ;;
esac
