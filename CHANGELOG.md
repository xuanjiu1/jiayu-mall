# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

只记录**对人有用**的变化：新增了什么能力、修了哪个用户能感知的问题、有哪些不兼容调整。
「修了个拼写」「调了缩进」这类不做记录。

## [Unreleased]

### 新增

- **Redis 三主三从集群**：新增 `server/lib/redis-conn.js` 统一连接工厂，缓存与限流共用；
  配 `REDIS_CLUSTER_NODES` 即切集群，不配则与之前完全一致（可平滑回退）
- 集群下按前缀失效逐 master 扫描（客户端顶层没有 `scanIterator`，只扫一个节点会漏删且不报错）
- 多 key 删除采用「批量优先 + CROSSSLOT 退化」：node-redis 6 会自动按 slot 拆分，
  老版本客户端报错时退化为逐个删（带一次性告警）
- `/api/health/ready` 的 `cache` 增加 `topology` 与 `nodes`，运维一眼区分单机/集群
- `npm run test:cluster`：14 项集群专项验证（是否真分片、跨 master 扫、失效、Lua 计数）
- `deploy/redis/README.md`：三主三从的手工搭建步骤（6 实例配置、建集群、故障演练、三个坑）

### 变更

- 缓存与限流不再各自 `createClient`，统一走 `conn.create()`
- `npm run test:captcha` 的 Redis key 检查改为通过连接工厂执行，集群模式下不再连错地址挂死

### 修复

- 集群下 `invalidate` 只扫一个节点会漏删（单机测试永远发现不了）
- 验证码测试在服务端为集群时，脚本按单机地址连接会一直重试直至卡死

## [3.0.0] - 2026-11-22

改名版本：产品从「星购商城」更名为「佳屿商城」。**无功能变更**，业务逻辑与接口契约完全一致。

### 不兼容变更

- **数据库名**：`xinggou` → `jiayu`；账号 `xinggou`/`xinggou_ro` → `jiayu`/`jiayu_ro`
- **Redis key 前缀**：`xg:` → `jy:`（旧缓存自然过期，无需清理）
- **前端 localStorage 键**：`xg_token`/`xg_user`/`xg_checkout`/`xg_client_token` → `jy_*`（已登录用户需重新登录）
- **部署目录与容器名**：`/opt/xinggou` → `/opt/jiayu`，容器前缀 `xinggou-*` → `jiayu-*`

### 变更

- 品牌文案：星购 → 佳屿；英文标识 `STAR MALL` → `JIAYU MALL`
- 包名 `xinggou-mall` → `jiayu-mall`
- `docker-compose.yml` 增加 `name: jiayu`，容器名不再依赖目录名
- systemd 单元 `deploy/xinggou.service` → `deploy/jiayu.service`
- 新增 `docs/rename-jiayu.md`（改名交付说明：改了什么、没改什么、运维接手差异、回滚方案）

### 保持

- 表结构、接口路径、字段名、演示账号密码
- 商家名「星耀官方旗舰店」、上游名 `mall_app`、哨兵名 `mall-master`

## [1.1.0] - 2026-11-12

### 新增

- **三端分离**：客户端商城 `/`、商家工作台 `/merchant/`、平台管理端 `/admin/` 各自独立目录与资源，
  共用一套 Express 进程；旧地址 `/admin.html` 301 跳转到 `/admin/`
- **真多商家**：`merchants` 表与商家角色，商品、订单行项都带商家归属；
  商家只能看/改自己的数据，平台保留审核入驻、停用店铺、全站兜底的能力
- **商家工作台**：经营概况、商品上新与改价改库存、订单发货、售后处理、店铺设置
- **入驻流程**：买家提交申请 → 平台审核（通过/驳回）→ 停用与恢复
- **提交规范**：本地 `commit-msg` hook + CI 校验、MR/PR 模板、`CONTRIBUTING.md` 研发流程
- **工程化**：多实例一致性验证（会话/缓存/限流跨实例）、压测基线脚本、
  GitHub Actions 与 GitLab CI 双流水线

### 变更

- 后台入口由 `/admin.html` 迁到 `/admin/`，样式与脚本随之独立
- `npm run reset` 现在会一并重建搜索索引，重置后不用重启服务
- e2e 支持 `CHROME_PATH` 环境变量与 Linux 无头模式，可在 CI 容器内运行

### 修复

- 跨店订单里「只退别家商品」的退款单会出现在无关商家的售后列表
- 商家上新使用内联 SVG 占位图导致下单时订单表 `image` 列超长
- 平台端商品列表不显示商品实际所属商家

## [1.0.0] - 2026-11-10

### 新增

- 商城完整交易闭环：浏览、搜索筛选、商品详情（多规格 SKU）、购物车、领券、结算、模拟支付、
  订单、物流轨迹、评价、部分退款售后
- 运营后台：数据看板、商品管理、订单发货、售后审核、优惠券运营
- 服务端保障：scrypt 密码、HMAC 令牌、SKU 条件扣减防超卖、下单事务、
  超时关单、Redis 缓存与限流（可降级内存）
- 六层验证：架构约束、单元测试、部署配置、接口测试、并发一致性、浏览器端到端
