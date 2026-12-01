#!/usr/bin/env bash
#
# 钉钉构建通知
#
# 为什么单独成文件而不是内联在 Jenkinsfile 里：
#   JSON 转义 + Groovy 插值 + shell 引号三层叠加，内联写法极易出错，
#   而且出错时只表现为"通知没发出来"，很难排查。独立脚本只有一层 shell 转义。
#
# 用法：
#   DING_URL='https://oapi.dingtalk.com/robot/send?access_token=xxx' \
#     ./scripts/notify.sh 成功 main a1b2c3d 1分23秒 http://jenkins/job/x/26/
#
# 约定：
#   - DING_URL 由 Jenkins 凭据注入，不落盘、不进仓库
#   - 通知失败不影响构建结果（末尾 || true）
#   - 机器人安全设置为「自定义关键词: 部署」，所以标题必须含"部署"二字
#
set -euo pipefail

STATUS="${1:-未知}"
BRANCH="${2:-}"
SHA="${3:-}"
DURATION="${4:-}"
BUILD_URL="${5:-}"

if [ -z "${DING_URL:-}" ]; then
  echo "[notify] 未提供 DING_URL，跳过通知"
  exit 0
fi

# 单行格式：JSON 字符串里不能有裸换行，用 | 分隔最简单可靠
CONTENT="【部署${STATUS}】佳屿商城 | 分支:${BRANCH} | 提交:${SHA} | 耗时:${DURATION} | ${BUILD_URL}"

RESP=$(curl -s -H 'Content-Type: application/json' \
  -d "{\"msgtype\":\"text\",\"text\":{\"content\":\"${CONTENT}\"}}" \
  "${DING_URL}" 2>&1) || true

# 钉钉成功返回 {"errcode":0,...}，非 0 时打出来方便排查（比如关键词不匹配）
echo "[notify] ${RESP}"
