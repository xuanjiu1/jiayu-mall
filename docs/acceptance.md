# 部署验收记录

> 记录一次完整的三机部署与验收结果，作为「系统确实跑起来过」的凭证。
> 复现同样的环境时，可与本文逐项对照。

---

## 一、验收概况

| 项 | 值 |
|---|---|
| 验收日期 | 2026-11-21 ~ 11-22 |
| 代码版本 | `ac2438d`（部署时）/ `52203fd`（文档补充） |
| 对外入口 | `http://shop.xiaojia.online/`（EIP `47.242.20.6`） |
| 验收结论 | **通过**（功能、可用性、数据、安全、运维五类） |

## 二、环境

| 项 | 配置 |
|---|---|
| 地域 | 中国香港（免 ICP 备案） |
| 规格 | 3 × 2C4G，经济型 e（非突发性能型） |
| 系统 | Alibaba Cloud Linux 3 |
| 网络 | VPC `172.16.0.0/12`，交换机 `172.25.128.0/20` |
| 运行时 | Docker + Compose v2 |
| 应用 | Node 22（`jiayu-mall:latest`） |
| 数据库 | MySQL 8.4（GTID 主从） |
| 缓存 | Redis 7.4（1 主 2 从 + 3 哨兵） |

| 角色 | 内网 IP | 公网 IP | 部署内容 |
|---|---|---|---|
| mall-node1 | `172.25.133.216` | 8.217.64.197 | app + nginx + MySQL 从 + Redis |
| mall-node2 | `172.25.133.217` | 47.238.223.197 | app + nginx + MySQL 从 + Redis |
| mall-node3 | `172.25.133.218` | 47.238.222.6 | MySQL 主 + Redis |
| HaVip | `172.25.133.100` | EIP `47.242.20.6` | 对外唯一入口 |

## 三、功能验收（三端）

| 端 | 账号 | 验收内容 | 结果 |
|---|---|---|---|
| 买家 | `13800138000` / `123456` | 首页、商品详情、加购、下单、我的订单 | ✅ |
| 商家 | `13900000001` / `merchant888` | 工作台、商品列表、订单发货 | ✅ |
| 管理员 | `18800000000` / `admin888` | 全站统计、商家审核（`13900000009` 待审） | ✅ |

接口层同步验证（curl）：

```
GET  /api/health/ready   → ready, products:40, db:ok, replica:ok, replicaUp:1/1
GET  /api/products       → 返回真实商品数据
POST /api/auth/login     → 三个角色均返回 token 与正确 role
GET  / /merchant/ /admin/ → 200 200 200
```

补充验证：

| 项 | 结果 |
|---|---|
| 连续输错密码 3 次后出现图形验证码 | ✅ |
| 短信验证码生成并写入缓存（`SMS_ECHO=0`，不回传前端） | ✅ 日志可见 `[sms] → 138****8000：…` |
| 首页二次访问走缓存 | ✅ 响应时间稳定在 70~100ms |
| 读写分离 | ✅ `routing: {primary, replica}` 计数均增长 |

## 四、可用性验收（实测数据）

### 4.1 应用层双机

```bash
curl -s http://127.0.0.1/api/health/ready
# {"db":"ok","replica":"ok","replicaUp":"1/1",
#  "cache":{"driver":"redis","healthy":true,"topology":"sentinel","nodes":3}}
```

两台 app 均 `(healthy)`，3000 端口只绑内网 IP，公网不可直连。

### 4.2 VIP 漂移（三种场景，均为实测）

| 场景 | 触发机制 | 实测中断 |
|---|---|---|
| `systemctl stop keepalived` | 退出前发 `priority 0`，对端不等超时 | **1~2 秒**（75 次探测仅 1 次失败） |
| 后端不健康（停 nginx） | `chk_mall` 连续 3 次失败 → **FAULT** → 发 priority 0 | **约 8 秒** |
| 原主恢复 | `nopreempt` | **不回切**（VIP 留在新主，避免来回抖动） |

后端不健康的完整日志链：

```
20:22:14  docker stop jiayu-nginx-1
20:22:19  VRRP_Script(chk_mall) failed → Entering FAULT STATE → sent 0 priority
20:22:20  （node2）Entering MASTER STATE
20:22:22  探测窗口恢复 200
20:22:39  （node1）Entering BACKUP STATE   ← 恢复后不抢回
```

**关键配置**：`vrrp_script` 里不写 `weight`。写非 0 值只调整优先级、永不进 FAULT，
与备机的 `nopreempt` 组合会导致 VIP 卡在坏机器上（本项目实际踩过，见 troubleshooting 第 21 条）。

### 4.3 中间件

| 项 | 状态 |
|---|---|
| MySQL 主从 | `IO=Yes` `SQL=Yes` `Behind=0` `Last_Error 空` |
| 主从数据一致 | 主库写入，从库秒级可见 |
| Redis 哨兵 | `num-slaves:2`、`num-other-sentinels:2`、`flags:master` |
| 哨兵切换演练 | 停主库 → 自动选新主 → 原主恢复变从库 |

## 五、性能实测

从中国大陆经公网访问（含跨地域 RTT 约 30~50ms）：

| 接口 | 5 次平均 |
|---|---|
| 首页 `/` | **85 ms** |
| 商品列表 `/api/products?limit=20` | **88 ms** |
| 健康检查 `/api/health/ready`（真读库） | **82 ms** |

服务端处理在毫秒级，主要耗时是网络往返。缓存命中后首页稳定在 70~100ms。

## 六、已知限制

| 限制 | 原因 | 生产做法 |
|---|---|---|
| 评价晒图两台不同步 | 双机 + 无共享存储，文件只落在接收上传那台 | 对象存储（OSS/MinIO）或 NFS |
| MySQL 主库单点，需人工提主 | 一主两从只解决读扩展，不做自动选主 | MGR / MHA / 云 RDS |
| 抢占式实例可能被回收 | 成本取舍 | 包年包月或普通按量 |
| 3306 绑在 `0.0.0.0` | 建容器时未指定绑定地址，靠安全组兜底 | `-p 172.25.133.x:3306:3306` |
| 短信验证码不回显 | 安全默认（`SMS_ECHO=0`），回显等于任何人可登录他人账号 | 演示时临时开启，演示后关闭 |
| 两台各自 `docker compose build` | 无镜像仓库 | CI 单点构建 + 推送 registry + 各节点 pull 同 digest |

## 七、遗留待办

| # | 事项 | 优先级 |
|---|---|---|
| 1 | 基础镜像 `node:22-alpine` 固定到具体版本 | 中 |
| 2 | MySQL 端口改绑内网 IP | 中 |
| 3 | 中间件迁移到独立 compose（文件已就绪，未启用） | 低 |
| 4 | HTTPS + 证书自动续期（需先拆出入口层） | 低 |
| 5 | 登录/下单接口加 `limit_req` 限流 | 低 |

## 八、一句话结论

> 三台机器上跑通了「双机应用 + MySQL 主从 + Redis 哨兵 + HaVip 高可用」，
> 应用层故障切换实测 8 秒内完成、进程下线 1~2 秒完成，且切换后不回切；
> 三端功能与读写分离全部验证通过。已知限制均有明确的生产替代方案。
