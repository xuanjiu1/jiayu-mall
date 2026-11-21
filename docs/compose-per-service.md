# 每个中间件一个独立 compose 项目

> 解决的问题：`docker run` 一条条敲出来的中间件，参数只活在 bash history 里。
> 换成「一套文件 + 每台一个 .env」之后，运维交接变成 `git pull && docker compose up -d`。

---

## 一、和「一个 compose 塞所有服务」有什么区别

| | 单文件塞全部 | 每中间件一套 |
|---|---|---|
| 启动一个组件 | 要 `--no-deps` 绕过依赖 | 只管自己，互不影响 |
| 重启 MySQL | 容易顺手把 app 一起重启 | `docker compose restart` 只动 MySQL |
| 谁能改 | 一份文件、多人改、冲突多 | 按目录划分职责 |
| 换实现 | 改动牵连全局 | 只替换那一个目录 |
| 学习成本 | 一个文件 200 行 | 每份 40 行，各管一件事 |

本项目的应用编排之所以需要 `--no-deps`，根本原因就是**它同时描述了应用和中间件**。拆开之后这个技巧就不需要了。

## 二、四个必须理解的点

### 1. `name:` 决定项目名与容器前缀

```yaml
name: jiayu-mysql
```

不写的话默认用**目录名**做项目名（`mysql`），换目录就变。写死更稳。

### 2. `container_name` 让你保留既有命令

```yaml
container_name: mysql
```

固定成 `mysql` 后，之前所有 `docker exec mysql ...`、`docker logs mysql` 都能继续用。
代价是不能横向扩副本（`--scale`），但中间件本来也不会 scale。

### 3. 相对路径以**compose 文件所在目录**为基准

```yaml
volumes:
  - ./source.cnf:/etc/mysql/conf.d/zz-ha.cnf:ro
```

`./source.cnf` 指的是 `deploy/mysql/source.cnf`，**不是**你当前所在目录。所以 `-f` 指定绝对路径也不会找错文件。

### 4. 三台的差异只在 `.env`

同一份 `docker-compose.yml`，靠环境变量区分身份：

| 机器 | `ROLE` | `SERVER_ID` | `PRIVATE_IP` |
|---|---|---|---|
| node3 | `source` | 13 | 172.25.133.218 |
| node1 | `replica` | 11 | 172.25.133.216 |
| node2 | `replica` | 12 | 172.25.133.217 |

`${VAR:?...}` 的写法表示「没填就报错退出」，比默认值更安全——不会出现忘填一项却悄悄用了 `127.0.0.1` 的情况。

## 三、目录结构

```
deploy/mysql/
├── docker-compose.yml          # 一套，三台共用
├── .env.example                # 三台差异的模板
├── source.cnf                  # 主库参数（GTID、binlog）
├── replica.cnf                 # 从库参数（只读、relay log）
└── README.md

deploy/redis/
├── docker-compose.yml          # 数据节点（主）
├── docker-compose.replica.yml  # 从节点覆盖层：只加 --replicaof
├── docker-compose.sentinel.yml # 哨兵（三台各一个）
├── .env.example
├── redis.conf
├── sentinel.conf
└── README.md
```

## 四、怎么用

```bash
# ---------- MySQL ----------
cd /opt/jiayu/deploy/mysql
cp .env.example .env && vi .env      # 填 ROLE / SERVER_ID / PRIVATE_IP / 密码
docker compose up -d
docker compose ps                    # 期望 healthy

# ---------- Redis 主节点（node1）----------
cd /opt/jiayu/deploy/redis
cp .env.example .env && vi .env
docker compose up -d

# ---------- Redis 从节点（node2 / node3）----------
docker compose -f docker-compose.yml -f docker-compose.replica.yml up -d

# ---------- 哨兵（三台都跑）----------
docker compose -f docker-compose.sentinel.yml up -d
```

## 五、从「手工 run」迁移过来（保留数据）

关键认知：**数据在 `/data`，不在容器里。** 所以换容器方式不会丢数据。

```bash
# ① 停掉并按旧方式删掉容器（容器删了，/data 还在）
docker rm -f mysql        # 或 redis / sentinel

# ② 起 compose 版
cd /opt/jiayu/deploy/mysql
docker compose up -d

# ③ 确认数据还在
docker exec mysql mysql -uroot -p'***' -e "SELECT COUNT(*) FROM jiayu.products;"
#   期望 40
```

⚠️ **顺序不能反**：先 `docker rm -f` 再 `up`，否则 `container_name` 冲突，报
`Conflict. The container name "/mysql" is already in use`。

⚠️ **数据目录非空时，`MYSQL_ROOT_PASSWORD` 不生效。** 官方镜像只在**首次初始化空目录**时使用这些环境变量。
你的库已经初始化过，所以 .env 里的密码只是给 healthcheck 用，必须填成**真实密码**，否则健康检查永远失败。

## 六、验证清单

```bash
# MySQL
docker compose -f deploy/mysql/docker-compose.yml ps            # healthy
docker exec mysql mysql -uroot -p'***' -e "SHOW VARIABLES WHERE Variable_name IN ('server_id','gtid_mode')\G"

# Redis 数据节点
docker compose -f deploy/redis/docker-compose.yml ps
docker exec -e REDISCLI_AUTH='***' redis redis-cli info replication | head -3

# 哨兵
docker exec -e REDISCLI_AUTH='***' sentinel redis-cli -p 26379 \
  sentinel master mall-master | grep -A1 -E 'num-slaves|num-other-sentinels'
#   2 / 2 才算正常
```

一个额外好处：`REDISCLI_AUTH` 写进编排后，`docker exec` 排查时**不用再带 `-a` 密码**，也不会刷那条警告。

## 七、六个容易踩的坑

| 坑 | 现象 | 原因 / 处理 |
|---|---|---|
| `command` 是整体替换 | 覆盖层加了 `--replicaof`，`--port` 丢了 | 覆盖时把基础命令完整重写 |
| `${VAR}` 在容器内不展开 | healthcheck 里写 `$MYSQL_ROOT_PASSWORD` 永远为空 | compose 里要写 `$$` 转义 |
| `PRIMARY_IP` 带端口 | `--replicaof 172.25.133.216:6379 6379` 语法错 | 只填 IP，端口单独一个参数 |
| 哨兵配置指向仓库目录 | `git status` 一直有改动，切换后仓库被改写 | 模板挂 `/cfg` 只读，运行态挂 `/data/...` |
| 用 `redis-server --sentinel` 启动哨兵 | `Permission denied` 反复重启 | 用 `redis-sentinel`（不降权） |
| 数据目录有旧数据 | 改 `.env` 密码不生效 | 环境变量只在首次初始化时使用 |

## 八、什么时候该换更强的方案

| 规模 / 约束 | 方案 |
|---|---|
| 3 台以内、单机或少量节点 | **本方案（每中间件一套 compose）** |
| 几十台裸机、已有 systemd 体系 | Ansible / SaltStack（幂等 + 批量） |
| 已有 K8s | MySQL / Redis Operator（声明式、自动故障转移） |
| 不想值班、预算允许 | 云 RDS / 云 Redis（托管，最省事） |

本项目停在第一档是合理的：**把「可复现」做出来，比把「高可用」堆满更重要**。

---

## 九、nginx 能不能也拆出来

**能，但只限双机形态。** 约束只有一条：

```nginx
upstream mall_app {
    server app:3000;          # 单机版：容器名，靠 compose 内部 DNS 解析
}
```

```nginx
upstream mall_app {
    server 172.25.133.216:3000;   # 双机版：内网 IP，不需要解析
    server 172.25.133.217:3000;
}
```

nginx 启动时会校验 upstream 主机名能否解析：

- **容器名** → 必须和 app 在同一个 compose 项目（同一网络），拆开直接 `host not found in upstream`
- **IP** → 不解析，能起；upstream 不可达只在请求时 502，不会导致启动失败

### 拆成独立入口层长什么样

```yaml
# deploy/nginx/docker-compose.yml
name: jiayu-nginx

services:
  nginx:
    image: nginx:1.27-alpine
    container_name: nginx
    restart: always
    ports:
      - "${HTTP_PORT:-80}:80"
    volumes:
      - /opt/jiayu/deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./upstream.conf:/etc/nginx/conf.d/00-upstream.conf:ro
    logging:
      driver: json-file
      options: { max-size: "20m", max-file: "3" }
```

没有 `depends_on` —— 入口层不该依赖应用编排的启动顺序，健康由 keepalived 的
`chk_mall.sh` 判断（它在宿主上 curl 本机 80，比容器间依赖更贴近真实用户路径）。

### 拆的代价

| 代价 | 说明 |
|---|---|
| 单机形态不支持 | 本地开发仍需 app+nginx 同一项目 |
| 多一条命令 | 发布要记得两个目录各 `up -d` |
| 迁移时端口冲突 | 应用项目的 nginx 还在跑，先 `docker compose down` 再起入口项目 |
| `down` 不再一键清空 | 要分别进两个目录 |

### 判断标准：什么时候值得拆

| 情况 | 建议 |
|---|---|
| 只是转发 80 → 3000，配置几乎不变 | 不拆，同项目更省事 |
| 要上 HTTPS、多域名、安全头、限流、gzip | **拆**，这些是入口层职责 |
| 入口层由运维管、应用由开发管 | **拆**，目录即职责边界 |
| 入口要独立发版（换证书不停应用） | **拆** |

### 本项目的实际做法：**已拆分**

```yaml
# deploy/nginx/docker-compose.yml
name: jiayu-nginx
services:
  nginx:
    container_name: nginx
    ports: ["${HTTP_PORT:-80}:80"]
    volumes:
      - ../nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ../${UPSTREAM_FILE:-ha/upstream.conf}:/etc/nginx/conf.d/00-upstream.conf:ro
networks:
  default: { name: jiayu_default, external: true }
```

两个设计细节值得记：

| 细节 | 为什么 |
|---|---|
| `UPSTREAM_FILE` 变量选择 upstream 文件 | 双机用 `ha/upstream.conf`（内网 IP），单机用 `upstream.conf`（容器名），**一份编排两种形态** |
| 默认网络指向 `jiayu_default`（external） | 单机形态要靠应用网络解析 `app`；双机形态用 IP，这个网络只是摆设 |

启动顺序因此变成两步（先应用、后入口）：

```bash
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml up -d --no-deps app
cd deploy/nginx && docker compose up -d
```

代价要说清楚：**多一条命令、且有启动顺序依赖**（入口后起）。
收益是入口层可以独立发版——换证书、加域名、调限流都不动应用编排。
