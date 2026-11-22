# 开发与运维对接流程（本项目完整演练）

> 目的：把「开发写完代码」到「线上稳定运行」之间那些默认由人脑记住的环节，全部写成可执行、可验收的步骤。
> 适用对象：本项目（佳屿商城，3 台 ECS，MySQL 主从 + Redis 哨兵 + nginx 双机 + HaVip）。

---

## 0. 角色与产物（先看清楚谁交什么）

```
开发（应用团队）                      运维（SRE / 后端运维）
├── 代码 + Dockerfile                 ├── 基础设施（VPC / ECS / 安全组 / HaVip）
├── docker-compose.yml（基线）         ├── 中间件（MySQL / Redis）
├── .env.example（变量清单）           ├── 环境层编排（compose.ha / compose.app）
├── 数据库初始化脚本（init.js）         ├── 凭据与密钥管理
├── 健康检查端点 /api/health/ready      ├── 发布、回滚、备份、监控
└── README / 部署说明                  └── Runbook（操作手册）
                ↓ 交付                        ↓ 验收
        「能跑的东西」                「能值班、能回滚的东西」
```

一句话分工：**开发对「程序能不能跑」负责，运维对「线上跑不跑得住」负责。**

---

## 阶段 1：开发交付（开发的工作）

### 1.1 交付物清单

| 交付物 | 本项目的具体文件 | 验收标准 |
|---|---|---|
| 应用镜像定义 | `Dockerfile` | 非 root 运行、有 HEALTHCHECK、时区正确、不含密钥 |
| 单机编排 | `docker-compose.yml` | `docker compose up -d` 能在干净机器上一键起全栈 |
| 环境变量清单 | `.env.example` | 每个变量都有注释，必填项用 `${VAR:?}` 强制校验 |
| 数据库结构 | `server/db/schema.js` + `init.js` | 空库启动自动建表、幂等可重跑 |
| 种子数据 | `server/db/seed-data.js` | 40 商品 / 9 商家 / 券模板 |
| 健康检查 | `GET /api/health/ready` | 真读一次 DB 与缓存，返回 `db/replica/cache` 三段状态 |
| 部署说明 | `README.md`、`deploy/*/README.md` | 从零到可访问，命令可复制执行 |

### 1.2 交付前开发自检（Definition of Done）

```bash
npm run check:arch        # 架构约束 7 项
npm run test:unit         # 单元测试 139 项
npm run check:deploy      # 部署自检 182 项
docker compose config > /dev/null   # 编排语法有效
```

四项全过才提交「可部署」状态。**没过不要交给运维**——运维拿到不能跑的东西，只会退回，来回一次就是半天。

### 1.3 交付时必须说明的三件事

1. **有状态的东西在哪**：MySQL 数据在 `/data/mysql`，上传文件在 `/data/uploads`（都不在镜像里）
2. **哪些是手工步骤**：数据库导入、上传文件同步
3. **端口与依赖**：app 3000、nginx 80、MySQL 3306、Redis 6379/26379

---

## 阶段 2：运维接单与评审（运维的核心工作之一）

### 2.1 四类评审

| 评审对象 | 看什么 | 不合格的典型后果 |
|---|---|---|
| 镜像 | 是否 root 运行、基础镜像是否固定版本、是否含密钥、体积 | root 逃逸风险、构建不可复现 |
| 编排 | 端口暴露范围、`restart` 策略、日志轮转、资源限制 | 3000 直连公网、磁盘被日志吃满 |
| 配置 | 是否全部外部化、必填项是否强制、默认值是否危险 | 忘配一项就启动，线上连错库 |
| 文档 | 有没有 Runbook、有没有回滚步骤 | 出事时没人知道怎么退回 |

### 2.2 本项目实际会提的 5 条评审意见

| # | 意见 | 处理结果 |
|---|---|---|
| 1 | `node:22-alpine` 是浮动 tag，构建不可复现 | **待改**：固定到 `node:22.23.5-alpine` 或 digest |
| 2 | `npm ci` 未跳过生命周期脚本，分层构建会失败 | 已修：`--ignore-scripts` |
| 3 | MySQL 容器端口发布到 `0.0.0.0`，靠安全组兜底 | **待改**：`-p 172.25.133.x:3306:3306` |
| 4 | 两台各自 `docker compose build`，无法保证镜像字节一致 | **待改**：CI 单点构建 + 推 registry + 各节点 pull |
| 5 | 编排里同时存在「自带 MySQL」和「外部 MySQL」两套定义，易误启动 | 已缓解：`--no-deps` + 文档说明；彻底解需拆 dev 层 |

> 第 5 条是真实踩过的坑：开发以为 `docker compose up -d` 就全起来了，运维知道库在宿主机上。
> **认知不一致是交接事故的第一来源**，靠文档消掉。

### 2.3 评审产出：变更单

```
变更单号：CHG-2026-1121-01
变更内容：应用双机部署 + MySQL 主从 + Redis 哨兵
影响范围：新建环境，无存量业务
回滚方式：docker compose down；数据卷 /data 保留
窗口时间：2026-11-21 20:00 - 23:00
执行人 / 复核人：___
```

---

## 阶段 3：基础设施（运维）

### 3.1 清单与验收

| 工作项 | 具体内容 | 验收标准 |
|---|---|---|
| 配额申请 | HaVip 权益配额（`vpc_privilege_allow_buy_havip_instance`） | 配额中心「生效值 = 1」 |
| 网络 | VPC `172.16.0.0/12`，交换机 `172.25.128.0/20` | 三台 ECS 同 VPC、同交换机、同可用区 |
| 计算 | 3 × 2C4G（经济型 e，**不要 t6**） | 4G 内存余量 ≥ 3 倍 |
| 存储 | 系统盘 40G ESSD | 镜像 + 数据 + 备份 ≤ 30% |
| 安全组 | 22 限运维 IP；80 全开；3306/6379/26379/7001-7006 仅内网 | 公网 telnet 3306 不通 |
| 系统基线 | hostname、时区、chrony（内网 NTP）、hosts、sysctl、2G swap、docker | `chronyc sources` 有 `^*`；`docker version` 正常 |
| 快照 | 三台系统盘各一份 | 有可回滚点（抢占式实例必须做） |

### 3.2 地址规划（本项目的实际值）

| 角色 | 内网 IP | 公网 IP | 跑什么 |
|---|---|---|---|
| mall-node1 | `172.25.133.216` | 8.217.64.197 | app + nginx + MySQL 从 + Redis 主 |
| mall-node2 | `172.25.133.217` | 47.238.223.197 | app + nginx + MySQL 从 + Redis 从 |
| mall-node3 | `172.25.133.218` | 47.238.222.6 | MySQL 主 + Redis 从 |
| HaVip | `172.25.133.100` | EIP `47.242.20.6` | 对外唯一入口 |

---

## 阶段 4：中间件部署（运维）

### 4.1 MySQL 主从（GTID）

| 步骤 | 命令要点 | 验收 |
|---|---|---|
| 起主库 | `docker run -v /opt/jiayu/deploy/mysql/source.cnf:/etc/mysql/conf.d/zz-ha.cnf:ro` | `server_id=13`、`gtid_mode=ON` |
| 起从库 | 同上换 `replica.cnf`，node2 额外 `--server-id=12` | `server_id=11/12`、`read_only=ON` |
| 建账号 | `jiayu`（读写）/`jiayu_ro`（只读）/`repl`（复制，限 `172.25.133.%`） | `SELECT user,host FROM mysql.user` 三行 |
| 导数据 | 开发给 dump，运维 `docker exec -i mysql mysql < base.sql` | 商品 40 / 订单 55 / 用户 44 |
| 开复制 | `CHANGE REPLICATION SOURCE TO ... SOURCE_AUTO_POSITION=1, GET_SOURCE_PUBLIC_KEY=1` | `IO=Yes` `SQL=Yes` `Behind=0` `Last_Error 空` |
| 只读加固 | 初始化后 `SET PERSIST super_read_only=ON`（不能写进 cnf，否则初始化失败） | `super_read_only=ON` |

### 4.2 Redis 哨兵

| 步骤 | 命令要点 | 验收 |
|---|---|---|
| 数据节点 | `--network host` + `sentinel/redis.conf`，从库加 `--replicaof .216 6379` | `role:master` / `master_link_status:up` |
| 哨兵 | `redis-sentinel /etc/redis/sentinel.conf`（**不要用 `redis-server --sentinel`**，会降权导致配置不可写） | 三台 `uid=0` 一致、`sentinel.conf` 可写 |
| 互通 | 无需手配互相发现，靠主库 `__sentinel__:hello` 频道 | `num-slaves:2`、`num-other-sentinels:2` |
| 切换演练 | 停主库 → 观察选主 → 启回 | 15 秒内完成、原主变从 |

### 4.3 运维必须留下的记录

- 配置基线：`source.cnf`/`replica.cnf`/`redis.conf`/`sentinel.conf` 的版本（Git commit）
- 凭据清单：四个密码的存放位置（**不写进仓库**）
- 变更记录：谁在什么时候改了什么、为什么

---

## 阶段 5：应用发布（运维主，开发配合）

### 5.1 发布检查清单

```bash
# ① 代码就位
cd /opt/jiayu && git pull --ff-only && git log -1 --oneline

# ② 配置就位（两台只有一行不同）
grep -E 'MYSQL_HOST|MYSQL_READ_HOSTS|PRIVATE_IP' .env
#   node1: MYSQL_READ_HOSTS=172.25.133.216:3306 / PRIVATE_IP=172.25.133.216
#   node2: MYSQL_READ_HOSTS=172.25.133.217:3306 / PRIVATE_IP=172.25.133.217

# ③ 密钥一致（不一致会导致换机登录失效）
grep MALL_SECRET .env | md5sum      # 两台输出必须相同

# ④ 上传目录权限（容器内是 node 用户，uid 1000）
ls -ld /data/uploads                # 期望 1000 1000

# ⑤ 编排解析无误
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml config > /dev/null && echo "编排有效 ✓"
```

### 5.2 发布命令

```bash
# 构建（每台）
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml build app

# 启动（--no-deps 必加：跳过编排里自带的 mysql/redis，否则会多起两个空库实例并拖慢启动）
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml up -d --no-deps app
  # 入口层另起：cd deploy/nginx && docker compose up -d
```

### 5.3 发布后四项验证（缺一不可）

```bash
docker ps --format 'table {{.Names}}\t{{.Status}}'          # app 应为 (healthy)
curl -s http://127.0.0.1/api/health/ready                    # 经 nginx
curl -s http://<本机内网IP>:3000/api/health/ready            # 直连 app（不用 127.0.0.1）
grep -E 'topology|nodes' <<< "$(curl -s http://127.0.0.1/api/health/ready)"
```

| 字段 | 期望 | 不达标说明 |
|---|---|---|
| `db` | `ok` | 主库连不上 |
| `replicaUp` | `1/1` | 本机从库连不上 |
| `cache.topology` | `sentinel` | 哨兵没生效（可能在用单机） |
| `cache.nodes` | `3` | 有哨兵未连通 |

### 5.4 回滚

```bash
# 代码回滚
git reset --hard <上一个 tag> && docker compose ... up -d --no-deps app
# 入口层另起：cd deploy/nginx && docker compose up -d

# 全套回滚（保留数据）
docker compose -f ... down        # 只删容器，/data 与 volume 不动
```

---

## 阶段 6：入口与高可用（运维）

| 工作项 | 内容 | 验收 |
|---|---|---|
| HaVip | 手动指定 `172.25.133.100`，绑 **两台** ECS | 详情页显示 2/10 |
| EIP | 按流量计费，绑到 **HaVip**（不是 ECS） | `curl http://47.242.20.6/` = 200 |
| keepalived | 两台 `state BACKUP`，priority 110/100，`nopreempt`，**vrrp_script 不写 weight** | 只有一台持有 VIP |
| 健康检查 | `chk_mall.sh` 判 200/301/302/503 为健康 | 手动执行退出码 0 |
| DNS | `shop` A → `47.242.20.6`，TTL 600 | `nslookup` 返回该 IP |
| 切换演练 | 停 nginx / 停 keepalived 两种 | 见下表 |

### 实测数据（2026-11-21）

| 场景 | 机制 | 实测 |
|---|---|---|
| `systemctl stop keepalived` | 发 `priority 0` 通告 | 1~2 秒 |
| 后端不健康（停 nginx） | chk 失败 3 次 → FAULT | 约 8 秒 |
| 原主恢复 | `nopreempt` | 不回切（正确行为） |

⚠️ 运维必须知道的一条：**`vrrp_script` 里写非 0 的 `weight` 只调整优先级、永不进 FAULT**，配合备机的 `nopreempt` 会导致 VIP 卡在不健康的主机上。正确写法是不写 `weight`。

---

## 阶段 7：验收与交接（双方）

### 7.1 验收清单

| 类别 | 项目 | 通过标准 |
|---|---|---|
| 功能 | 三端登录 | 买家/商家/管理员各能进 |
| 功能 | 下单闭环 | 加购 → 下单 → 商家发货 → 用户确认 |
| 功能 | 缓存 | 首页二次访问明显更快，`keyspace_hits` 增长 |
| 可用性 | 单机故障 | 停一台 nginx，站点不中断（8 秒内恢复） |
| 数据 | 主从一致 | 主库写入，从库秒级可见 |
| 数据 | 备份可恢复 | `backup:verify` 11 项不变量通过 |
| 安全 | 端口暴露 | 公网 telnet 3306/6379/3000 全部不通 |
| 运维 | Runbook | 新人照文档能重建环境 |

### 7.2 交接文档三件套

1. **架构图 + 地址表**（谁在哪、连谁）
2. **Runbook**：常见故障的排查顺序（不是原理，是「先看哪、再看哪」）
3. **已知限制清单**：写清哪些是设计取舍、生产该怎么改

本项目已有：`README.md`、`docs/troubleshooting.md`（22 条）、`deploy/{ha,mysql,redis}/README.md`。

---

## 阶段 8：日常运维 SOP（运维的长期工作）

### 8.1 周期检查

| 频率 | 检查项 | 命令 |
|---|---|---|
| 每日 | 三台容器存活 | `docker ps --format '{{.Names}} {{.Status}}'` |
| 每日 | 主从延迟 | `SHOW REPLICA STATUS` 看 `Seconds_Behind_Source` |
| 每日 | 哨兵状态 | `sentinel master mall-master` 看 `num-slaves` / `flags` |
| 每周 | 磁盘水位 | `df -h`、`docker system df` |
| 每周 | 备份文件 | `ls -lh /opt/jiayu/backups` |
| 每月 | 备份恢复演练 | `npm run backup:verify` |
| 每月 | 切换演练 | 停一次 nginx，记录 RTO |

### 8.2 变更纪律

| 变更类型 | 流程 |
|---|---|
| 代码 | MR → CI → 合并 → 发布单 → 两台滚动重启 |
| 配置 | 改仓库 → MR → pull → **重启并核对 PID**（改了不重启等于没改） |
| 中间件参数 | 变更单 + 窗口 + 回滚方案；先在一台上验证 |
| 紧急修复 | 口头授权 → 立即执行 → 事后补单（24 小时内） |

### 8.3 故障处理流程

```
发现异常
  → 判级（P1 全站不可用 / P2 部分功能 / P3 性能下降）
  → P1：先止损（切流量/回滚），后定位
  → 定位顺序：入口(EIP→HaVip→VIP) → nginx → app → 中间件
  → 记录时间线（每一分钟做了什么）
  → 恢复后 24 小时内出复盘
```

排查顺序为什么是这个：**从外到内**。先确认"用户能不能到我们门口"，再确认"门口有没有人接"，最后才进屋里查。

---

## 阶段 9：事故复盘模板（以本项目真实案例示范）

```
事故标题：停 nginx 后 VIP 未漂移，站点持续不可用
影响时长：约 45 分钟（演练环境，无真实用户）
影响范围：公网入口全部 000

时间线：
  20:08  停 node1 nginx，期望 VIP 漂到 node2
  20:09  node1 仍有 VIP，公网 000
  20:15  日志显示 priority 110 → 70，但未进 FAULT
  20:19  确认根因：备机 nopreempt 不抢占，主机降权后仍持有 VIP
  20:30  改为「vrrp_script 不写 weight」→ 失败即 FAULT
  20:22  重做演练：FAULT → 备机接管，RTO 约 8 秒

根因：
  vrrp_script 的 weight 非 0 只调整优先级、永不进 FAULT；
  备机配了 nopreempt 后不会抢占 → VIP 卡在不健康的主机上。

次要原因：
  两次修改配置后未重启进程（PID 未变），导致误判"改法无效"，多花 30 分钟。

改进：
  1. 配置评审清单增加一条：vrrp_script 不得同时使用非 0 weight 与 nopreempt
  2. 变更后必须核对 MainPID 变化，写进 SOP
  3. 演练脚本增加"日志特征断言"（例如必须出现 Entering FAULT STATE）
```

---

## 附录 A：本项目运维常用命令

```bash
# 集群健康
curl -s http://127.0.0.1/api/health/ready
docker exec sentinel redis-cli -p 26379 -a '<pwd>' sentinel master mall-master
docker exec mysql mysql -uroot -p'<pwd>' -e "SHOW REPLICA STATUS\G" | grep -E 'Running|Behind'
ip -br a | grep 172.25.133.100

# 日志
docker logs jiayu-app-1 --tail 50
docker logs jiayu-nginx-1 --tail 20
journalctl -u keepalived --since '-10min' | grep -iE 'FAULT|MASTER'

# 变更前必查
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml config > /dev/null && echo OK
```

## 附录 B：交接检查表（可打印勾选）

```
[ ] 代码版本与 tag 已记录（git log -1）
[ ] 镜像构建方式与来源已确认
[ ] .env 已配置，两台密钥一致（md5 比对）
[ ] 上传目录存在且属主 1000:1000
[ ] MySQL 主从四项验证通过
[ ] Redis 哨兵 num-slaves=2 / num-other-sentinels=2
[ ] 应用四项健康检查通过（db / replica / sentinel / nodes=3）
[ ] HaVip 绑定两台 ECS，EIP 已绑 HaVip
[ ] VIP 只在一台，公网 200
[ ] DNS A 记录已生效
[ ] 备份任务可执行且验证通过
[ ] Runbook 已交接，新人可独立按文档操作
```
