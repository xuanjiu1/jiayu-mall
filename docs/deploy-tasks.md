# 佳屿商城 · 部署任务清单

> 运维视角的施工进度表。每完成一步勾掉，卡住时先看该步的「验证点」。
> 未完成的事项不要跳到下一步——依赖链是「库 → 缓存 → 应用 → 入口」。
>
> 开始时间：2026-11-22 ｜ 记录人：___

---

## 0. 环境

| 角色 | 内网 IP | 公网 IP | 部署内容 |
|---|---|---|---|
| mall-node1 | `172.25.133.216` | 8.217.64.197 | app + nginx + MySQL 从 + Redis + 哨兵 |
| mall-node2 | `172.25.133.217` | 47.238.223.197 | app + nginx + MySQL 从 + Redis + 哨兵 |
| mall-node3 | `172.25.133.218` | 47.238.222.6 | MySQL 主 + Redis 从 + 哨兵 |
| harbor | `172.25.128.1` | 47.238.103.188 | 镜像仓库（2C4G） |
| HaVip | `172.25.133.100` | EIP `47.242.20.6` | 对外唯一入口 |

关键参数：MySQL server-id `13/11/12`；库 `jiayu`；账号 `jiayu` / `jiayu_ro`；Redis 前缀 `jy:`。

---

## 1. 已完成

- [x] 代码从「星购商城」更名为「佳屿商城」（`f588f40`），320 文件，自检 7/139/186 全过
- [x] nginx 拆为独立入口层 `deploy/nginx/`
- [x] 清理旧环境：删除全部旧容器 + `/data/mysql`、`/data/redis`、`/data/uploads`
- [x] 三台机器系统基线（hostname、时区、chrony、docker、swap）
- [x] Harbor 主机规格确认（2C4G / 中国香港 D / 与三台同网段）

## 2. 进行中

- [ ] **第 3 步：node3 起 MySQL 主库**（`deploy/mysql/` 编排，`SERVER_ID=13`）

---

## 3. 剩余步骤

| # | 步骤 | 在哪 | 命令要点 | 验证点 |
|---|---|---|---|---|
| 4 | 建库与账号 | node3 | `CREATE DATABASE jiayu` + `jiayu`/`jiayu_ro` | `SELECT user,host FROM mysql.user` |
| 5 | MySQL 从库 ×2 | node1、node2 | `ROLE=replica`、`SERVER_ID=11/12`、`PRIVATE_IP` 改本机 | `server_id` 分别为 11/12 |
| 6 | 开复制 | node1、node2 | `CHANGE REPLICATION SOURCE TO ... SOURCE_AUTO_POSITION=1` | `IO=Yes` `SQL=Yes` `Behind=0` |
| 7 | Redis 主 | node1 | `deploy/redis/docker-compose.yml` | `role:master` |
| 8 | Redis 从 ×2 | node2、node3 | 叠加 `docker-compose.replica.yml`，`PRIMARY_IP=172.25.133.216` | `master_link_status:up` |
| 9 | 哨兵 ×3 | 三台 | `docker-compose.sentinel.yml` | `num-slaves:2`、`num-other-sentinels:2` |
| 10 | 应用 | node1、node2 | `up -d --no-deps app`（先写 `.env`） | `/api/health/ready` 返回 `db:ok` `topology:sentinel` |
| 11 | 入口层 | node1、node2 | `cd deploy/nginx && docker compose up -d` | 80 返回 200，keepalived 恢复 MASTER |
| 12 | 入口验证 | 任意 | `curl http://172.25.133.100/` 与 EIP | 双 200 |
| 13 | 域名 | DNS 控制台 | `jiayu.xiaojia.online` → `47.242.20.6` | `nslookup` + 浏览器 |
| 14 | 三端验收 | 浏览器 | 买家/商家/管理员 | 三端功能正常 |
| 15 | 镜像仓库接入 | harbor + node1/2 | 见第 4 节 | `docker pull` 成功 |

---

## 4. 镜像仓库（Harbor）

| 项 | 当前决定 |
|---|---|
| 主机 | `172.25.128.1`（2C4G，40G 系统盘） |
| 访问方式 | **内网 IP + HTTP:80** |
| `hostname` | `172.25.128.1`（决定镜像名前缀） |
| 客户端 | node1 / node2 配 `insecure-registries` |
| 镜像命名 | `172.25.128.1/jiayu/jiayu-mall:<git-sha>` |

### 4.1 后续：换域名 + HTTPS（刻意保留为练习项）

现在用 IP 是为了少一层变量。等业务跑通后，**故意做一次「仓库地址迁移」**，完整走一遍真实运维会遇到的事：

| 阶段 | 要做的事 | 练习点 |
|---|---|---|
| ① 准备 | DNS 加 `harbor.xiaojia.online` → 内网 IP；四台写 `/etc/hosts` 兜底 | 内外网 DNS 差异 |
| ② 证书 | 申请证书（内网可用自签），配置 `https.port: 443` + `certificate`/`private_key` | 自签证书与 CA 信任 |
| ③ 重装 | `./prepare` → `./install.sh`（Harbor 不允许热改 hostname/https） | 有状态服务重装的顺序与回滚 |
| ④ 迁移镜像 | 旧地址 `docker pull` → 新地址 `docker tag` → `docker push` | 镜像命名与仓库地址强绑定 |
| ⑤ 客户端切换 | 改 `insecure-registries` 或信任 CA → `systemctl restart docker` | 重启 docker 会重启所有容器 |
| ⑥ 验证 | 两台 `docker pull harbor.xiaojia.online/jiayu/...` | 证书链、SNI、DNS |

⚠️ 为什么必须「重装」而不是改配置：Harbor 的 `hostname` 会写进生成的 `common/config/registry/config.yml`、
`core` 的环境变量和镜像名，`prepare` 只重新生成配置，已在运行的容器与已推送的镜像名不会自动跟着变。

⚠️ 迁移会影响线上：两台部署机在切换窗口内拉不到镜像。正确做法是**先推新地址、再切客户端**，
中间保留旧地址可用，切换完成后观察一次发布再删旧仓库。

---

## 5. 交接前检查清单

```
[ ] 四台都能互相 ping 通，安全组无遗漏
[ ] MySQL：server_id 13/11/12、GTID ON、从库 IO/SQL=Yes
[ ] Redis：1 主 2 从 + 3 哨兵，num-slaves=2 / num-other-sentinels=2
[ ] 应用：两台 healthy，topology=sentinel、nodes=3、db=ok
[ ] 入口：VIP 只在一台，内网 VIP 与公网 EIP 均 200
[ ] 切换演练：停 nginx → 8 秒内漂移 → 恢复不回切
[ ] 镜像仓库：两台能 pull，镜像 tag 用 git sha
[ ] 备份：能导出并可恢复（backup:verify）
[ ] .env 四台权限 600，且不在 Git 里
[ ] Runbook 已交接：新人照文档能重建
```

---

## 6. 决策记录

| 决策 | 选择 | 理由 | 何时重评 |
|---|---|---|---|
| 品牌更名范围 | 标识全改，保留商家名 | 商家是平台租户，不是平台本身 | — |
| 库名 | 新建 `jiayu`，旧 `xinggou` 不删 | 同一实例不能同名；保留回滚点 | 新站稳定后清理 |
| 与旧站共存 | 不共存，直接替换 | 三台资源有限；演示只需一套 | 需要 A/B 对比时 |
| nginx | 独立编排 `deploy/nginx` | 入口发布节奏与应用不同 | — |
| 中间件 | 每组件独立 compose | 一处定义、可评审、可交接 | 节点 > 5 台时考虑 Ansible |
| 镜像仓库 | 自建 Harbor（2C4G），先用 IP | 零依赖先跑通 | 上 HTTPS 时（见 4.1） |
| HTTPS 证书 | 阿里云个人测试证书（免费 DV，3 个月） | 零成本、DV 够用 | 换 1 年期或 ACME（见 docs/https.md 第七节） |
| TLS 终结位置 | nginx（两台各持一份证书） | 无 SLB，HaVip 只能到主机 | 接入 SLB/CDN 后前移 |
| 镜像来源 | **模式 B：全部走 Harbor 代理缓存** | 单出口、可审计、免 Docker Hub 限流、离线可用 | 后续加不可变 tag + 扫描门禁 + 签名准入 |
| 基础镜像注入 | `ARG BASE_IMAGE`，生产由 `.env` 传入 Harbor 路径 | 本地开发仍可用 Docker Hub，不被内网依赖绑死 | — |
| 回切策略 | `nopreempt` 不回切 | 避免 VIP 反复抖动 | 需要固定主时人工 failover |
