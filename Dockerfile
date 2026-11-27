# ---------- 佳屿商城镜像 ----------
# 基础镜像可通过构建参数替换：
#   生产：BASE_IMAGE=YOUR_REGISTRY_HOST/dockerhub/library/node:22-alpine（内网 Harbor 代理缓存）
#   本地：留默认，走 Docker Hub
ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE}

RUN apk add --no-cache tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# 先装依赖再拷代码，改代码不会让依赖层失效
COPY package*.json ./
# express + mysql2 + redis，都是纯 JS，无需编译工具链
#
# --ignore-scripts 不是随手加的：
#   package.json 里有 "prepare": "node scripts/install-hooks.js"，npm ci 结束后会自动执行它。
#   但这一层只拷了 package*.json，scripts/ 排在后面才进来 → 报
#   "Cannot find module '/app/scripts/install-hooks.js'" 构建失败。
#   镜像里跑的是服务，本来也不需要 git 提交规范钩子，所以直接跳过所有生命周期脚本。
#   （本地和 CI 不会暴露此问题：它们是在完整仓库里执行 npm ci。）
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY server ./server
COPY public ./public
COPY scripts ./scripts

# 应用本身不写本地磁盘（数据在 MySQL、缓存在 Redis），
# 这里只是为了 node 用户能创建临时文件
RUN mkdir -p /tmp/app && chown -R node:node /tmp/app
USER node

ENV NODE_ENV=production \
    PORT=3000 \
    CACHE_DRIVER=redis

EXPOSE 3000

# 就绪探针会真读一次数据库，MySQL 没起来时不会被判定为健康
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 用 node 直接起，让 SIGTERM 能传到进程（npm start 会把信号收走）
CMD ["node", "server/index.js"]
