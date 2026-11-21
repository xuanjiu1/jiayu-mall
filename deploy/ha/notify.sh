#!/bin/sh
# VIP 状态切换记录
#
# 为什么值得单独记一个文件：
#   面试问「你们切换要多久」，凭记忆只能答"两三秒"；
#   有了这份日志，就能答"最近 5 次平均 2.4 秒，最长 3.1 秒"。
#   它也是排查"为什么半夜掉了两次"的唯一线索 —— keepalived 自己的
#   journal 会被 rotate，这份 append 小文件不会。
#
# 用法：由 keepalived.conf 的 notify_master / notify_backup / notify_fault 调用

set -u

LOG="${STATE_LOG:-/var/log/keepalived-state.log}"
STATE="${1:-unknown}"

printf '%s\t%-6s\t%s\t%s\n' \
    "$(date '+%F %T')" "$STATE" "$(hostname)" "${VIRTUAL_IP:-10.0.0.100}" >> "$LOG"

# 想接告警就在这里加一行，例如：
#   curl -s -m 2 -X POST "$WEBHOOK" -H 'Content-Type: application/json' \
#        -d "{\"text\":\"$(hostname) 进入 $STATE\"}" >/dev/null
exit 0
