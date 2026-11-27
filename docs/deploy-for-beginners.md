# 从零部署指南（新手版）

> 这份文档假设你**没有部署过 Node + MySQL 项目**，只想把它跑起来看看。
> 不需要先读懂架构，照着做就行；每一步都写了「看到什么算成功」。
>
> 想要完整的高可用架构（双机 + VIP + 主从），跳到 [路线 B](#路线-b双机高可用可选)。
> 那份更复杂，建议先把路线 A 跑通再回来。

---

## 目录

- [0. 先选路线](#0-先选路线)
- [路线 A：单机跑通（约 30 分钟）](#路线-a单机跑通约-30-分钟)
- [路线 B：双机高可用（可选）](#路线-b双机高可用可选)
- [监控（可选）](#监控可选)
- [常见问题](#常见问题)
- [术语表](#术语表)
- [复刻检查清单](#复刻检查清单)

---

## 0. 先选路线

| | 路线 A | 路线 B |
|---|---|---|
| 机器 | 1 台（2 核 4G 够用） | 3 台 |
| 时间 | 30 分钟 | 半天 |
| 能做到 | 完整功能可访问 | 入口高可用 + 数据库读写分离 |
| 适合 | 学习、演示、二次开发 | 想练 HA 架构 |
| 需要域名 | 不需要（用 IP 即可） | 建议有（HTTPS 需要） |

**建议：先走 A。** A 跑通说明你对 Docker、端口、环境变量有了直觉，再看 B 就不会一头雾水。

---

## 路线 A：单机跑通（约 30 分钟）

### A1. 准备机器

任选一种：

- **云服务器**：2 核 4G，Ubuntu 22.04 或 CentOS 7+，能 SSH 登录
- **你自己的电脑**：装 Docker Desktop（Windows/Mac）

先装 Docker 和 Compose 插件：

```bash
# Ubuntu / Debian
curl -fsSL https://get.docker.com | sh
sudo systemctl enable --now docker
docker --version
docker compose version        # 注意是 "docker compose"（v2），不是 "docker-compose"
```

> **新手最容易卡在这**：老教程写的是 `docker-compose`（带横杠，v1），
> 新版是 `docker compose`（空格，v2）。本文全部用 v2 写法。

**看到什么算成功**：

```
Docker version 27.x.x
Docker Compose version v2.x.x
```

### A2. 拿代码

```bash
git clone <你的仓库地址> jiayu-mall
cd jiayu-mall
ls
```

**应该看到**：`docker-compose.yml`、`package.json`、`server/`、`public/`。

### A3. 写配置

项目所有可变配置都在一个 `.env` 文件里。仓库只提供模板：

```bash
cp .env.example .env
```

打开 `.env`，**至少要改这三个值**：

```ini
MALL_SECRET=随便一串很长的随机字符        # 登录令牌的签名密钥，泄露等于别人能伪造登录
MYSQL_PASSWORD=你的数据库密码
MYSQL_ROOT_PASSWORD=你的数据库root密码
```

生成随机串最简单的方法：

```bash
openssl rand -hex 32
```

> ⚠️ `.env` 里是明文密码，**绝对不能提交到 Git**。仓库的 `.gitignore` 已经排除了它。

其他配置项在模板里都有注释，先不用管。

### A4. 启动

```bash
docker compose up -d
```

**第一次会慢**（要拉 MySQL、Redis、Node 镜像，约 2~5 分钟）。看着它跑完。

**看到什么算成功**：

```bash
docker compose ps
```

三个容器都是 `Up`：

```
NAME            STATUS
jiayu-mysql     Up (healthy)
jiayu-redis     Up
jiayu-app       Up
```

如果有 `Restarting`，跳到[常见问题](#常见问题)第 1 条。

### A5. 等它初始化

应用启动时会**自动建表 + 写入演示数据**（约 40 个商品、几个演示账号），第一次需要 20~60 秒。

看日志确认：

```bash
docker compose logs --tail=30 app
```

**应该看到**：

```
[db] 种子数据写入完成：40 件商品 / xxx 个 SKU
佳屿商城已启动
├ 客户端商城  →  http://localhost:3000/
├ 商家工作台  →  http://localhost:3000/merchant/
└ 平台管理端  →  http://localhost:3000/admin/
```

看到这段就说明成功了。

### A6. 验证

三条命令，都通过就说明服务真的可用：

```bash
# 1) 健康检查（最关键）
curl -s http://127.0.0.1:3000/api/health/ready
```

**应该返回**类似：

```json
{"code":0,"status":"ready","db":"ok","cache":{"driver":"redis","healthy":true}}
```

`"db":"ok"` 说明数据库连上了，`"healthy":true` 说明 Redis 连上了。这两个不对，后面全是白搭。

```bash
# 2) 首页有内容
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/
# 2xx 就对

# 3) 商品接口有数据
curl -s "http://127.0.0.1:3000/api/products?size=1" | head -c 200
```

### A7. 打开浏览器

- 本机部署：访问 `http://localhost:3000`
- 云服务器：访问 `http://你的服务器公网IP:3000`

三个端：

| 端 | 地址 |
|---|---|
| 买家商城 | `/` |
| 商家工作台 | `/merchant/` |
| 平台管理端 | `/admin/` |

演示账号在 `server/db/seed.js` 里，注释写明了哪个是买家、哪个是管理员。

> **云服务器访问不了？** 99% 是**安全组/防火墙没放行 3000 端口**。
> 阿里云/腾讯云在控制台「安全组」里加一条入方向规则：`TCP:3000`，来源填你的 IP。

### A8. 停止与清理

```bash
docker compose stop          # 停止，数据保留
docker compose start         # 再次启动
docker compose down          # 停止并删除容器（数据卷保留）
docker compose down -v       # 连数据一起删（下次启动会重新初始化）
```

> `-v` 会删掉数据库数据。演示环境随便用，别在有真实数据时手滑。

---

## 路线 B：双机高可用（可选）

### B1. 你要搭的是什么

```
        用户
         │ 443
      HaVip（虚拟 IP，跟着主节点走）
         │
   ┌─────┴─────┐
 node1        node2        两台都跑 nginx + 应用，keepalived 决定谁接流量
   │            │
   └─────┬──────┘
      node3                 数据库主库 + 监控
```

### B2. 需要准备什么

| 项 | 说明 |
|---|---|
| 3 台 ECS | 同 VPC、同子网，能互相内网通信 |
| HaVip | 云平台的「高可用虚拟 IP」，绑定到两台应用节点 |
| 域名 | 可选。要 HTTPS 就必须有 |
| 安全组 | 内网互通；对外只开 80/443 |

**机器角色**：

| 机器 | 建议配置 | 跑什么 |
|---|---|---|
| node1 | 2C4G | nginx + 应用 + MySQL 从库 + Redis |
| node2 | 2C4G | 同上（备机） |
| node3 | 2C4G | MySQL 主库 + 监控栈 |

### B3. 五层，逐层搭

**顺序不能乱**：数据库 → 缓存 → 应用 → 入口 → 高可用。
每层验证通过再往上走，否则出问题分不清是哪层。

| 层 | 编目位置 | 干什么 |
|---|---|---|
| 1 数据库 | `deploy/mysql/` | 三台各起一个 MySQL，配主从 |
| 2 缓存 | `deploy/redis/` | 主从 + 三个哨兵 |
| 3 应用 | 根目录 `docker-compose.yml` + `deploy/ha/*.yml` | 三个 compose 文件叠加 |
| 4 入口 | `deploy/nginx/` | 反代两台应用 |
| 5 高可用 | `deploy/ha/keepalived-*.conf` | VIP 漂移 |

每一层在自己的 `README.md` 里都有详细步骤，这里只说**必须改哪里**。

### B4. 必须修改的 8 处（新手最容易漏）

把下表里的示例值换成你自己的。**一个都不能漏**，漏了就是启动失败或者连错库。

| # | 文件 | 改什么 | 示例值 |
|---|---|---|---|
| 1 | 三台的 `deploy/mysql/.env` | `ROLE` / `SERVER_ID` / `PRIVATE_IP` | `master` / `11` / `10.0.0.13` |
| 2 | 三台的 `deploy/redis/.env` | 密码（三台一致） | 随机串 |
| 3 | 两台应用节点的 `.env` | `PRIVATE_IP` | node1 `10.0.0.11` |
| 4 | 两台应用节点的 `.env` | `MYSQL_READ_HOSTS` | 各自本机 `10.0.0.11:3306` |
| 5 | 两台应用节点的 `.env` | `UPLOADS_PEER` | **填对方**的地址 |
| 6 | `deploy/ha/docker-compose.app.yml` | `MYSQL_HOST`（主库地址） | `10.0.0.13` |
| 7 | `deploy/ha/keepalived-*.conf` | `unicast_src_ip` / 对端 IP / HaVip | 见文件注释 |
| 8 | `deploy/nginx.conf` | `server_name` + upstream 两个 IP | 你的域名 / 两台内网 IP |

> 第 5 条特别容易忘：`UPLOADS_PEER` 是"从对端取图片"的兜底，两台填的**必须是对方地址**，
> 填成自己不会报错，但用户上传的头像会有一半概率看不到。

### B5. 三个必须记住的坑（都是真踩过的）

**坑 1：应用必须用三个 compose 文件叠加启动**

```bash
docker compose -f docker-compose.yml \
               -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml \
               up -d --no-deps app
```

只跑 `docker compose up -d` 会漏掉 `deploy/ha/*.yml`，于是 `MYSQL_HOST` 回落到容器名 `mysql`，
日志里刷 `getaddrinfo ENOTFOUND mysql`，容器无限重启。

**坑 2：改过被挂载的配置文件，要重启容器，不是 reload**

`deploy/nginx.conf` 这类文件是「单个文件挂进容器」的。用 git 更新文件时，
git 的做法是「写临时文件 → 改名覆盖」，**inode 变了**，容器还指着旧 inode，
所以 `nginx -s reload` 读到的还是旧内容（表现：宿主机 `grep` 是新内容，容器里 `grep` 是旧内容）。

```bash
docker exec nginx nginx -t && docker restart nginx     # 确认语法后重启
```

**坑 3：容器不是 root，挂进去的配置不能用 600 权限**

Prometheus / Alertmanager 等镜像以 `nobody(65534)` 运行，root 独占（`600`）的文件它读不到，
日志报 `permission denied`，但你在宿主机 `cat` 一切正常。

```bash
chown 65534:65534 配置文件 && chmod 640 配置文件
```

### B6. 验证清单

| # | 检查 | 命令 | 期望 |
|---|---|---|---|
| 1 | 主从同步 | 从库执行 `SHOW REPLICA STATUS\G` | `Replica_IO_Running: Yes`、`Replica_SQL_Running: Yes` |
| 2 | 应用健康 | `curl -s 内网IP:3000/api/health/ready` | `"db":"ok"`、`"replicaUp":"1/1"` |
| 3 | 读写分离生效 | 同上，看 `"routing"` 字段 | `"split":true`，主库和从库计数都在涨 |
| 4 | VIP 在主节点 | `ip -br a \| grep HaVip地址` | 只在 node1 上出现 |
| 5 | 漂移可用 | 停掉 node1 的 keepalived | VIP 约 1~2 秒内出现在 node2 |
| 6 | 公网可访问 | `curl -I https://你的域名` | `200` |

第 5 条**一定要试**，不然等于没做高可用。

---

## 监控（可选）

`deploy/monitor/` 是一套自建的 Prometheus + Grafana + Alertmanager。

单机看不需要装，双机建议装。三个要点：

1. **数据目录属主必须对**，否则容器写不进去、无限重启：
   ```bash
   chown -R 65534:65534 /data/monitor/prometheus /data/monitor/alertmanager
   chown -R 472:472 /data/monitor/grafana
   ```
2. **配置文件 640 + 属主 65534**（见 B5 坑 3）
3. **面板不对外暴露**：Prometheus（9090）、Alertmanager（9093）、Grafana（3001）只绑 `127.0.0.1`，
   看的时候用 SSH 隧道：
   ```bash
   ssh -L 3001:127.0.0.1:3001 用户名@服务器IP
   ```
   然后浏览器开 `http://127.0.0.1:3001`。

告警规则有单元测试，改了规则先跑一遍：

```bash
docker run --rm --entrypoint promtool \
  -v "$PWD/deploy/monitor/alerts.yml:/etc/prometheus/alerts.yml:ro" \
  -v "$PWD/deploy/monitor/rules.test.yml:/etc/prometheus/rules.test.yml:ro" \
  prom/prometheus:v2.54.0 test rules /etc/prometheus/rules.test.yml
```

---

## 常见问题

### 1. 容器一直 Restarting

先看日志，**不要猜**：

```bash
docker compose logs --tail=50 app
```

| 日志关键字 | 原因 | 解决 |
|---|---|---|
| `ENOTFOUND mysql` | 连不上数据库，主机名解析失败 | 单机：确认 mysql 容器在跑；双机：检查是否漏了 `-f deploy/ha/*.yml` |
| `Access denied for user` | 密码不对 | 对比 `.env` 的 `MYSQL_PASSWORD` 和 compose 里传给 MySQL 的值 |
| `permission denied` | 挂载的文件权限不对 | 见 B5 坑 3 |
| `EADDRINUSE` | 端口被占用 | `ss -lntp \| grep 3000` 找到占用进程 |

### 2. 页面打开是空白

按顺序排：

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/     # 应用通不通
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/api/health/ready
docker compose logs --tail=20 app
```

- 应用 200 但浏览器白屏 → 浏览器控制台（F12）看 JS 报错
- 应用不通 → 看容器日志
- 云服务器上本机通、你电脑不通 → 安全组没放行

### 3. 健康检查 `"db":"ok"` 但页面没数据

数据没初始化。单机首次启动会自动灌种子，如果之前跑过 `down -v` 或者只建了空表：

```bash
docker compose exec app npm run reset
```

⚠️ **`reset` 会删表重建**，有真实数据时不要用。

### 4. 图片 404

- 商品图在仓库里（`public/img/`），如果打进镜像就有
- **用户上传的图**（头像、评价晒图）不在仓库里，存在 `/data/uploads`。
  换机器时会丢，双机之间要靠 `UPLOADS_PEER` 互相取。

### 5. 端口怎么改

单机改 `docker-compose.yml` 里 app 的 `ports`：

```yaml
ports:
  - "8080:3000"      # 左边是宿主机端口，右边是容器内端口
```

---

## 术语表

新手最容易卡在这几个词上：

| 词 | 一句话解释 |
|---|---|
| **镜像（image）** | 一个打包好的程序 + 运行环境，只读 |
| **容器（container）** | 镜像跑起来的实例，可以启动/停止/删除 |
| **volume / 挂载** | 把宿主机目录"接"进容器，容器删了数据还在 |
| **compose** | 用一个 YAML 描述"要起哪几个容器、怎么连"，一条命令全起来 |
| **upstream** | nginx 里配的"后端服务器列表"，请求按规则分给它们 |
| **VIP / HaVip** | 一个能"跟着主节点走"的虚拟 IP，用户只需要记它 |
| **keepalived** | 用 VRRP 协议决定"谁是主"，主挂了备机接管 VIP |
| **主从复制** | 主库写入，从库自动跟着改；写主读从 = 读写分离 |
| **哨兵（sentinel）** | Redis 的"监工"，主挂了自动选一个新主 |
| **exporter** | 把系统/数据库指标翻译成 Prometheus 能读的格式 |

---

## 复刻检查清单

照着打勾，任何一项没勾就别继续往下走：

**路线 A**

- [ ] `docker --version` 和 `docker compose version` 都有输出
- [ ] `cp .env.example .env`，三个必填项都改了
- [ ] `docker compose up -d` 后三个容器都 `Up`
- [ ] 日志里有「种子数据写入完成」和「佳屿商城已启动」
- [ ] `curl /api/health/ready` 返回 `"db":"ok"`
- [ ] 浏览器能打开首页，能登录、能加购
- [ ] 云服务器的话：安全组放行了 3000

**路线 B（在 A 的基础上）**

- [ ] 三台 MySQL 的 `server-id` 不重复，主从 `Running: Yes`
- [ ] 两台 `.env` 的 `UPLOADS_PEER` 互指对方（不是自己）
- [ ] `deploy/ha/docker-compose.app.yml` 的 `MYSQL_HOST` 指向主库
- [ ] 应用是三个 compose 文件叠加启动的
- [ ] `health/ready` 里 `"split":true`
- [ ] VIP 在主节点上，且**停掉 keepalived 后能漂到备机**
- [ ] 两台 `.env` 的 `MALL_SECRET` 完全一致（否则登录会随机掉线）

最后一条特别隐蔽：两台密钥不一致时，token 在 A 签发、B 验不过，表现是"登录成功后点一下就退出"，
而且时好时坏（取决于请求落到哪台）。
