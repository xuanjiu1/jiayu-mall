# 佳屿商城 · 多商家电商平台

![Node.js](https://img.shields.io/badge/Node.js-22-3C873A?logo=node.js&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8.0-4479A1?logo=mysql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7.x-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![tests](https://img.shields.io/badge/tests-149%20passed-success)
![license](https://img.shields.io/badge/license-MIT-blue)

一个可直接运行的 **B2C 多商家**电商平台：客户端商城、商家工作台、平台管理端三套前端各自独立，覆盖「浏览 → 搜索筛选 → 商品详情 → 购物车 → 结算下单 → 支付 → 订单/售后 → 评价」完整交易闭环，以及「商家入驻 → 上新 → 发货 → 售后处理」的商家经营闭环。

| 端 | 入口 | 谁在用 | 能做什么 |
|---|---|---|---|
| 客户端商城 | `/` | 买家 | 逛、搜、买、评价、售后 |
| 商家工作台 | `/merchant/` | 商家（`merchant` 角色） | 本店商品/订单/售后/经营数据 |
| 平台管理端 | `/admin/` | 平台运营（`admin` 角色） | 全站数据、商家审核、全站商品/订单/售后/券 |

- 前端：原生 HTML / CSS / ES Module（无构建步骤），三端各有自己的目录与资源
- 后端：Node.js + Express，`routes → lib → repo` 三层，SQL 集中在仓储层；三端共用一套 API，按 `/api`、`/api/merchant`、`/api/admin` 分流
- 数据库：**MySQL 8**（连接池，真事务与行锁）
- 缓存：**Redis**（可降级为内存，连不上不影响可用性）
- 商品图：**40 件商品 × 3 个角度实拍图 + 列表缩略图**，本地托管无外网依赖；商家上新时由服务端动态生成占位图

---

## 界面预览

| 客户端商城 `/` | 商家工作台 `/merchant/` | 平台管理端 `/admin/` |
|:--:|:--:|:--:|
| <img src="docs/screenshots/home.svg" width="260" alt="客户端商城首页"> | <img src="docs/screenshots/merchant.svg" width="260" alt="商家工作台"> | <img src="docs/screenshots/admin.svg" width="260" alt="平台管理端"> |
| 逛、搜、筛、购、评价、售后 | 本店商品 / 订单 / 售后 / 经营数据 | 全站数据、商家审核、全站商品与订单 |

> 三张是**页面结构示意（黑白线稿）**，不是像素级截图 —— 实际界面由原生 HTML/CSS 实现，`npm start` 后即可看到。
> 想换成真实截图：把图片放进 `docs/screenshots/`，再把上面 `<img>` 的 `src` 指过去即可。

## 三分钟跑起来

```bash
# 1. 建库（只需一次，需本机有 MySQL 8）
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS jiayu DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"

# 2. 装依赖 + 初始化：建表 + 40 件商品 / 180 个 SKU / 160 条评价
npm install && npm run reset

# 3. 启动，一个进程同时提供三端
npm start        # http://localhost:3000/
```

| 端 | 地址 |
|---|---|
| 客户端商城 | http://localhost:3000/ |
| 商家工作台 | http://localhost:3000/merchant/ |
| 平台管理端 | http://localhost:3000/admin/ |

没有 Redis 也能跑（`CACHE_DRIVER=memory`）；完整环境变量、Docker、双机高可用见
[四、快速开始](#四快速开始) 与 [八、部署](#八部署)。

> **工程侧**（流水线、失败回滚、12 个踩坑记录、生产级差距清单）单独放在
> [**cicd-playbook**](https://github.com/xuanjiu1/cicd-playbook) —— 那个仓库讲的是「怎么把它持续交付出去」。

---

## 一、技术选型

参考淘宝、京东的生产架构（微服务 + MySQL 分库分表 + Redis + ES + MQ）后，按「单机可跑、链路完整」做了取舍：

| 能力 | 生产方案（淘宝/京东） | 本项目 | 取舍理由 |
|---|---|---|---|
| 应用架构 | Spring Cloud 微服务、单元化 | Express + `lib` 领域层 + `routes` 路由层 | 单进程可运行，商品/购物车/订单/用户边界清晰，可平移为独立服务 |
| 数据库 | MySQL 分库分表 | **MySQL 8 + 连接池**（`mysql2/promise`） | 真事务、行级锁、可多实例；SQL 集中在 `server/repo/` 一层 |
| 缓存 | Redis 集群 | **Redis**（单机/主从/三主三从集群，可切内存驱动） | 多实例共享；集群下失效逐 master 扫；连不上自动降级为直连数据库 |
| 搜索 | Elasticsearch | **自建 2-gram 倒排索引** + 同义词扩展 + 相关度打分 | 无外部依赖也能做相关性排序，索引结构与 ES 思路一致，可平滑替换 |
| 鉴权 | JWT + 网关鉴权 | HMAC-SHA256 签名 Token（无三方库）+ 角色 | 无状态令牌，等长比较防时序侧信道 |
| 前端 | Vue/React + 原生混合 | 原生 ES Module + 自研设计系统 | 无打包步骤，DOM 结构清晰 |
| 库存模型 | SKU 级库存 + Redis 预扣 | **SKU 表 + 条件扣减**（`WHERE stock >= ?`） | 规格独立库存，商品总库存为其汇总；条件更新保证原子性 |
| 多商家 | 商家中心 + 订单按商家拆分 + 结算分账 | **merchant 角色 + 商品/订单行项归属 + 整单归属才可操作** | 不做订单拆单与分账（成本翻倍），但数据隔离是真的：商家越权一律查不到 |

> 数据库与缓存都通过环境变量切换：`MYSQL_HOST` / `CACHE_DRIVER=memory|redis`。
> 业务代码只依赖 `server/repo/` 与 `server/lib/cache`，不感知底层实现。

---

## 二、功能清单

**商城前台**
- 首页：分类导航、轮播、促销位、限时秒杀（实时倒计时）、分类精选、猜你喜欢
- 搜索：**2-gram 倒排索引 + 同义词扩展 + 相关度排序**（「降噪」可直接命中「主动降噪蓝牙耳机」）、搜索历史与热门词联想、无结果兜底
- 列表：分类 / 价格区间 / 服务标签筛选，6 种排序，分页
- 详情：多图切换、划线价与立省、秒杀倒计时、**多规格 SKU 联动**（选规格实时切换价格/库存/售罄态，无货选项划线置灰）、收藏、加购、评价分布、规格参数
- 购物车：单选全选、数量增减、删除、**移入收藏**、满减进度提示、金额实时计算
- 领券中心：券面额/门槛/适用范围/剩余量，一键领取，每人限领
- 结算：地址增删改选、**优惠券选择**（自动选最优、不可用券标注原因）、支付方式、备注、金额明细、**幂等提交**（重复点击只生成一笔订单）
- 收银台：模拟支付、支付成功页
- 订单：状态筛选、**待付款倒计时**、取消、确认收货、**物流轨迹时间线**、**发表评价**（限已完成订单、每单每商品一次，支持**上传最多 3 张晒图**）
- 店铺主页：`#/shop/<店铺名>` 店招（模糊商品图打底）+ 评分/在售/累计销量/价格区间 + 本店热销 4 件 + 全部商品（按类目筛选）
- 评价晒图：约 2/3 的评价带图（细节图 + 全景图），点击看大图（ESC 或点空白关闭）
- 售后：**按商品部分退款**（勾选行与数量、优惠按比例分摊、实时试算）、仅退款 / 退货退款、撤销申请、订单状态实时变为「退款中 / 已退款」
- 登录与安全：密码登录、**短信验证码登录（未注册自动开户）**、连续失败 3 次后自动升级为「密码 + 图形验证码」、验证码一次性且输错限次、重发 60 秒倒计时
- 个人中心：消费概览、最近订单、地址管理、收藏、**我的优惠券**（未使用/已使用/已过期）、资料修改

**商家工作台**（`/merchant/`，需 `merchant` 角色且店铺已通过审核）
- 登录与入驻：商家账号登录；普通买家可在页内提交入驻申请，提交后进入「审核中」等待平台处理
- 经营概况：本月销售额、今日订单、待发货、在售商品、近 7 日成交柱状图、待办提醒、低库存预警、最近订单
- 商品管理：本店商品列表与搜索、按状态筛选、**改价（同步全部规格）**、改库存（按规格均分）、上下架、**发布新商品**（规格自动展开 SKU、自动生成占位图、同步搜索索引，上架即可被搜到）
- 订单发货：只列出含本店商品的订单，跨店订单标注「含其他店铺商品」并禁止自行发货；单店订单选快递公司一键发货
- 售后处理：只列出与**本店行项**相关的退款单，可同意/拒绝；跨店退款单交由平台处理
- 店铺设置：店铺名、图标、简介、联系电话

**平台管理端**（`/admin/`，需 `admin` 角色）
- 数据看板：今日销售额/订单、待发货、累计 GMV、近 7 日成交趋势、热销 Top5、类目占比、商家数与待审提醒
- **商家管理**：按待审核/营业中/停用/驳回筛选，审核通过或驳回（填写原因），停用与恢复营业
- 商品管理：全站商品搜索、按商家筛选、显示所属商家、**按 SKU 逐个改价与改库存**、上下架
- 订单管理：全状态筛选、订单号/手机号搜索、订单详情、一键发货（含跨店订单的平台兜底发货）
- 售后管理：待审核/已退款/已拒绝/已撤销筛选、同意退款（回滚库存与券）、拒绝并填写理由、售后详情
- 物流：发货选择快递公司自动生成运单，按节点推进（揽收→运输→派送→签收），签收自动完成订单
- 优惠券运营：新建券（满减/折扣、全场/类目）、启停发放、查看领取量与核销率

**服务端保障**
- 密码 scrypt 加盐哈希；管理接口按角色鉴权
- **SKU 级库存**：规格笛卡尔积生成 SKU，下单按 SKU 原子扣减，商品总库存自动同步
- 下单事务：扣 SKU 库存 + 扣秒杀名额 + 写订单 + 清购物车，失败整体回滚
- 秒杀名额独立原子扣减，取消/超时同时回滚总库存与秒杀名额
- 待付款订单 30 分钟未支付自动关闭并释放库存（启动时 + 每分钟巡检）
- 登录/注册/下单接口限流（Redis 共享计数，可退回内存）；请求体大小限制；基础安全响应头
- 金额规则：满 299 减 30 / 满 599 减 80 / 满 1299 减 200，满 99 免运费（否则 8 元）
- **优惠券**：满减/折扣两类，支持全场、指定类目、指定商品三种范围；门槛与抵扣只算适用商品金额；与平台满减可叠加，总优惠不超过商品金额；取消/超时自动退券
- **结算预览接口**：金额与可用券由服务端统一计算，前端不再重复实现优惠规则
- **售后状态机**：`paid/shipped/done → refunding → refunded`，拒绝或撤销回到原状态；退款在事务内回滚 SKU 库存、销量与优惠券
- 售后期限：已完成订单 7 天内可申请；未支付订单不可申请；同一订单同时只能有一笔进行中的售后
- **部分退款分摊**：行优惠 = 整单优惠 × 行金额 / 商品总额；退款额 = 行实付 × 退款数量 / 该行数量；退完全部剩余商品时以订单实付为准（含运费与尾差），累计退款不超过实付；部分退款不返还优惠券
- **搜索**：商品标题/副标题/店铺/类目建 2-gram 倒排索引，命中词数优先、标题权重最高；后台改商品会重建该商品索引

---

### 商品图与页面还原度

商品图不是彩色方块占位，而是 **40 件商品 × 3 个角度的实拍风格图**，另有 3 张轮播大图，全部本地托管（不依赖外网图床，离线也能演示）。

| 文件 | 尺寸 | 用在哪 |
|---|---|---|
| `p{id}-1.jpg` | 900×900 | 详情页主图 |
| `p{id}-2.jpg` | 900×900 | 详情页「细节」——中心放大裁切，看材质做工 |
| `p{id}-3.jpg` | 900×900 | 详情页「场景」——偏移裁切 + 轻微提亮，像另一角度 |
| `p{id}-t.jpg` | 420×420 | 列表、搜索、购物车、订单等一切卡片小图 |

**为什么每件只生成 1 张原图**：40 件商品若要 3 张独立原图就是 120 次生成，成本与时间都不可控。改为「一张原图 + 三种裁切」，视觉上是同一商品的不同视角，成本降到 1/3。缩略图则保证首屏只加载 420px 小图——首页 24 张卡从 2.4MB 降到约 200KB。

**图上不能有 AI 水印**：生成模型会在右下角打标，`scripts/prepare-product-images.py` 用「左侧同高度背景镜像覆盖 + 左边缘 60px 羽化」抹掉；商品图背景多为纯色或平滑渐变，肉眼看不出拼缝。

**布局参考**（不追像素级复刻，取的是信息架构）：

| 位置 | 做法 | 来源 |
|---|---|---|
| 首屏 | 左「全部商品分类」竖栏 + 中间大轮播（图上叠标题/副标题/CTA）+ 右侧限时秒杀与新人礼包卡 | 京东首屏 |
| 轮播下方 | 10 个圆形入口（8 个类目 + 秒杀 + 领券），点击直达 | 淘宝金刚区 |
| 商品卡 | 价格（含划线价）→ 付款人数 → 两行标题 → 包邮/七天无理由/次日达 → 店铺名 + 评分 | 京东 + 淘宝混合 |
| 列表页 | 分类 / 价格区间 / 服务标签三段筛选 + 排序条 + 结果数 | 京东搜索结果页 |
| 详情页 | 主图 + 三缩略图、价格区（立省/库存/销量/好评率）、促销与 shipping 标签、规格联动、店铺卡片 | 通用 |

**店铺页**：详情页「进入店铺」不再是跳分类，而是 `#/list?shop=<店铺名>`；后端 `searchProducts` 加了 `shop` 精确过滤（`p.shop = ?`）。用关键词搜「星耀官方旗舰店」会因 2-gram 拆词命中别家商品（20 件），精确过滤才是 5 件。

---

### 评价晒图上传

买家可以给自己的评价附最多 3 张图。为了不引入 multer，走的是「前端压缩 → data URL → 服务端解码落盘」：

```
选择文件 → canvas 缩到最长边 1200px / JPEG q0.82 → base64（约 150~300KB）
        → POST /api/reviews（images: [...]）→ 解码 → 五道校验 → 写 public/uploads/reviews/
```

**为什么在客户端压**：手机原图 3~8MB，压完 200KB 左右，上传快、服务端不用装 sharp/libvips 这类带原生依赖的库，容器镜像也不会变大。

**服务端五道校验**（少一道就是洞）：

| 校验 | 挡什么 |
|---|---|
| 数量 ≤ 3 | 一次塞几百张把磁盘写满 |
| MIME 白名单（jpeg/png/webp） | SVG（可内嵌 `<script>`）、任意二进制 |
| 解码后 ≤ 1.5MB | base64 会膨胀 33%，只看字符串长度会被绕过 |
| **文件头魔数** | 声称是 JPEG、实际是别的东西——MIME 是客户端说的，魔数才是事实 |
| 文件名自己生成 | 路径穿越、覆盖已有文件 |

**只有这条路由放宽了 body 上限**（`/api/reviews` → 6MB，其余仍 128KB）。为一个功能把整个应用的请求体上限抬高，是常见但没必要的做法。

**失败不留半套**：多张图写盘中途失败时，会先把已写的文件删掉再抛错——否则每次失败都在磁盘上留孤儿文件。

## 三、目录结构

```
电商/
├── server/
│   ├── index.js            # 服务装配：中间件 → 路由挂载 → 兜底 → 定时任务
│   ├── db/                 # 数据层
│   │   ├── index.js        # 连接池 + 执行器适配器（mysql2 → SQLite 形状）
│   │   ├── schema.js       # MySQL 建表 DDL
│   │   ├── init.js         # 建表 → 迁移补列 → 种子 → 回填归属
│   │   ├── seed.js         # 种子数据（含 SKU 生成与评分重算）
│   │   └── seed-merchants.js # 8 个店铺账号 + 1 个待审核申请 + 商品归属
│   ├── cache/              # 缓存层
│   │   ├── index.js        # 按 CACHE_DRIVER 选驱动
│   │   ├── memory.js       # 单进程内存
│   │   └── redis.js        # Redis（降级 + 自愈）
│   ├── limit/              # 限流层
│   │   ├── index.js        # 中间件 + 按 CACHE_DRIVER 选驱动
│   │   ├── memory.js       # 进程内计数
│   │   └── redis.js        # Lua 原子计数（降级到内存）
│   ├── seed-data.js        # 8 大分类 / 40 件商品 / 轮播 / 评价模板
│   ├── reset.js            # 重置数据库
│   ├── lib/
│   │   ├── constants.js    # 订单状态机、满减阶梯、超时时长
│   │   ├── http.js         # 响应封装、金额计算、校验与转义
│   │   ├── auth.js         # 令牌签发/校验、登录态与后台鉴权
│   │   ├── cache.js        # TTL 缓存 + 按前缀失效
│   │   ├── product.js      # 商品序列化（秒杀价/库存/售罄）
│   │   ├── orders.js       # 下单（SKU 扣减 + 用券）、预览、取消、超时关单
│   │   ├── coupon.js       # 券适用范围、抵扣计算、锁定与退回
│   │   ├── refund.js       # 售后申请、部分退款分摊、审核回滚
│   │   ├── logistics.js    # 运单生成、节点推进、轨迹查询
│   │   ├── search.js       # 2-gram 分词、同义词、倒排索引
│   │   ├── tx.js           # 事务封装 + 执行器 ex（换库只改这里）
│   │   ├── shutdown.js     # 优雅退出（停监听 → 关库 → 退出）
│   │   ├── merchant.js     # 商家准入、整单归属判定、动态占位图
│   │   ├── verify-code.js  # 图形码 / 短信码（答案存缓存层，含频控与失败上限）
│   │   ├── redis-conn.js   # Redis 连接工厂：单机/集群、逐 master 扫描、slot 感知删除
│   │   ├── upload.js       # 晒图上传：data URL 解码 + 五道校验 + 落盘
│   │   └── rate-limit.js   # 限流门面（转发到 server/limit/）
│   ├── repo/               # 数据访问层：唯一的 SQL 落点
│   │   ├── product.js      # 商品 / SKU / 库存扣减
│   │   ├── order.js        # 订单与明细
│   │   ├── cart.js         # 购物车
│   │   ├── coupon.js       # 券模板与用户券
│   │   ├── refund.js       # 售后单
│   │   ├── user.js         # 地址 / 收藏
│   │   ├── auth.js         # 账号
│   │   ├── logistics.js    # 物流节点
│   │   ├── review.js       # 评价
│   │   ├── catalog.js      # 首页聚合 / 列表搜索 / 详情
│   │   ├── merchant.js     # 商家视角：店铺 / 商品 / 订单 / 售后（每条 SQL 都带 merchant_id）
│   │   └── admin.js        # 后台报表查询
│   ├── routes/             # auth / catalog / cart / addresses / orders / reviews / user / merchant / admin
├── public/
│   ├── index.html          # 客户端商城（/）
│   ├── css/style.css       # 商城设计系统
│   ├── js/                 # app.js（路由/头部）· api.js · ui.js · views/（9 个页面）
│   ├── img/                # 商品实拍图（原图/细节/场景/缩略图）+ 轮播图
│   │                        # p{id}-1/2/3.jpg 三角度 900×900，p{id}-t.jpg 列表用 420×420
│   ├── admin/              # 平台管理端（/admin/）—— 独立目录，样式与逻辑不与商城共用
│   │   ├── index.html
│   │   ├── admin.js
│   │   └── admin.css
│   └── merchant/           # 商家工作台（/merchant/）—— 独立目录，青绿主题
│       ├── index.html
│       ├── merchant.js
│       └── merchant.css
├── scripts/
│   ├── gen-images.js       # 兜底：无实拍图时生成 SVG 占位图
│   ├── prepare-product-images.py # 商品图后处理：去水印 / 裁切 / 三角度变体 / 缩略图
│   ├── demo-data.js        # 生成演示订单/购物车/收藏（幂等）
│   ├── e2e.js              # 浏览器端到端自检（三端渲染 + 商城交易链路）
│   ├── api-test.js         # 接口级资损与安全校验
│   ├── merchant-test.js    # 多商家越权与数据隔离验证
│   ├── load-test.js        # 压测（QPS / P50 / P99 / 拐点）
│   ├── multi-instance-test.js # 多实例一致性（会话/缓存/限流共享）
│   ├── check-deploy.js     # 部署配置 + 三端入口一致性自检
│   ├── captcha-test.js     # 验证码接口级：挑战、一次性、短信频控、存储位置
│   ├── redis-cluster-test.js # 集群验证：分片、跨 master 扫描、失效、Lua
│   ├── upload-test.js      # 上传接口级：SVG/伪造/超量/超大 + 落盘可访问
│   ├── check-arch.js       # 架构约束检查（分层 / 事务 / 错误处理）
│   ├── commit-rules.js     # 提交信息规范（hook 与 CI 共用同一套规则）
│   ├── check-commit.js     # CI 侧批量校验分支上的提交
│   └── install-hooks.js    # npm prepare：把 core.hooksPath 指到 .githooks
├── test/
│   ├── unit.test.js        # 金额 / 分摊 / 分词 / SKU
│   ├── verify-code.test.js # 验证码：字符集 / SVG 转义 / 一次性 / 频控
│   ├── upload.test.js      # 上传：魔数 / 伪造 MIME / 体积 / 文案
│   ├── shutdown.test.js    # 优雅退出
│   └── merchant.test.js    # 整单归属、退款归属、占位图转义
├── .githooks/
│   └── commit-msg          # 本地提交信息校验（不合规直接拒绝提交）
├── deploy/
│   ├── nginx.conf          # 反向代理、gzip、缓存、限流
│   ├── upstream.conf       # 应用上游（单机版；双机换成 ha/upstream.conf）
│   ├── ha/                 # 双机高可用：keepalived、健康检查、切换日志
│   │   ├── keepalived-master.conf / keepalived-backup.conf
│   │   ├── chk_mall.sh     # 健康检查（502 判死、503 判活）
│   │   ├── notify.sh       # 切换日志：RTO 的证据
│   │   ├── upstream.conf   # 双机 upstream（两台 app 互为备份）
│   │   └── docker-compose.ha.yml
│   ├── nginx/              # 入口层独立编排（nginx 不再写在应用编排里）
│   │   ├── docker-compose.yml
│   │   └── .env.example    # HTTP_PORT / UPSTREAM_FILE
│   ├── mysql/              # MySQL 独立编排 + 角色配置
│   ├── redis/              # Redis 独立编排（数据节点 / 从节点 / 哨兵）
│   └── jiayu.service       # systemd 单元（裸机部署）
├── .github/workflows/ci.yml # GitHub CI：提交规范 + 六层验证 + 多实例
├── .gitlab-ci.yml          # GitLab CI：同上（e2e 独立 job）
├── CONTRIBUTING.md         # 分支模型、提交规范、MR 流程、发版与回滚
├── CHANGELOG.md            # 版本变更记录
├── Dockerfile
└── docker-compose.yml
```

---

## 四、快速开始

需要本机有 **MySQL 8** 与 **Redis**（没有就先看第八节的 Docker 方式）。

```bash
# 1. 建库建账号（只需一次）
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS jiayu DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -u root -p -e "CREATE USER IF NOT EXISTS 'jiayu'@'%' IDENTIFIED BY 'jiayu_dev_pwd'; GRANT ALL ON jiayu.* TO 'jiayu'@'%';"

# 2. 装依赖并初始化（建表 + 40 件商品 / 180 个 SKU / 160 条评价）
npm install
npm run reset

# 3. 启动（一个进程同时提供三端）
npm start
#   客户端商城  http://localhost:3000/
#   商家工作台  http://localhost:3000/merchant/
#   平台管理端  http://localhost:3000/admin/
```

默认连 `127.0.0.1:3306` 的 `jiayu` 库，用环境变量覆盖：

```bash
MYSQL_HOST=127.0.0.1 MYSQL_USER=jiayu MYSQL_PASSWORD=xxx npm start
CACHE_DRIVER=redis REDIS_URL=redis://127.0.0.1:6379 npm start   # 缓存走 Redis
CACHE_DRIVER=memory npm start                                   # 不装 Redis 也能跑
```

> `CACHE_DRIVER` 默认是 `memory`。Redis 连不上时会自动降级为直连数据库，
> 商城照常可用（只是少了一层缓存），Redis 恢复后 30 秒内自动切回。

可选：

```bash
npm run demo             # 生成演示订单/购物车/收藏（覆盖各订单状态）
npm run verify           # 一条命令跑完下列全部校验（需先启动服务）
npm run test:unit        # 单元测试（纯函数，300ms）
npm run test:api         # 接口级资损与安全校验（需先启动服务）
npm run e2e              # 浏览器端到端自检（需先启动服务与 Chrome）
npm run test:concurrency # 并发超卖与库存守恒验证（需先启动服务）
npm run test:merchant    # 多商家越权与数据隔离验证（需先启动服务）
npm run test:captcha     # 验证码：图形码挑战 / 一次性 / 短信频控（需先启动服务）
npm run test:upload      # 评价晒图上传：类型/体积/数量校验、落盘可访问（需先启动服务）
npm run test:cluster     # Redis 集群适配：分片、逐 master 扫描、按前缀失效（需真实集群）
npm run test:multi       # 多实例一致性：自己拉起两个实例，验证会话/缓存/限流共享
npm run check:arch       # 架构约束检查（不需要服务）
npm run check:deploy     # 部署配置一致性自检（不需要服务）
npm run load             # 读链路压测：QPS / P50 / P95 / P99
npm run load:order       # 写链路压测：下单 QPS / 行锁 / 死锁（含单热点与多 SKU 对比）
npm run check:sql        # 索引体检：对关键 SQL 跑 EXPLAIN（需 MySQL 可连）
npm run backup           # 备份：数据库 + 用户上传文件（保留 7 天）
npm run backup:verify    # 恢复演练：把最新备份恢复到临时库，逐表比对（需 MySQL 管理账号）
```

压测常用姿势：

```bash
npm run load -- --spawn --concurrency=50 --duration=10   # 自带专用实例，跑全部场景
npm run load -- --spawn --sweep=10,50,100,200            # 扫并发，找 QPS 拐点
npm run load -- --json > baseline.json                   # 存机器可读基线，用于版本间对比
```

**演示账号**

| 角色 | 账号 | 密码 | 入口 |
|---|---|---|---|
| 商城买家 | 13800138000 | 123456 | `/`（登录页一键填入） |
| 商家（星耀官方旗舰店） | 13900000001 | merchant888 | `/merchant/` |
| 商家（素界服饰） | 13900000002 | merchant888 | `/merchant/` |
| 商家（云岭生鲜，有售后单） | 13900000004 | merchant888 | `/merchant/` |
| 待审核商家（演示审核流程） | 13900000009 | merchant888 | `/merchant/`（看到「审核中」） |
| 平台管理员 | 18800000000 | admin888 | `/admin/` |

> 8 个种子店铺的账号是 `13900000001` ~ `13900000008`，每家 5 件商品，密码相同。
> 想体验入驻：用任一买家账号登录 `/merchant/` → 「申请入驻」→ 用管理员账号在 `/admin/#/merchants` 审核。
>
> **体验验证码**：登录页切到「短信验证码登录」，填任意合法手机号点「获取验证码」——
> 演示环境会把 6 位码直接显示在输入框下方（服务端同时打一行脱敏日志），用它即可登录；未注册的号会自动开户。
> 想看图形验证码：故意输错 3 次密码，第 4 次会出现「图形码 + 密码」，点图可换一张。

### 开发协作

分支模型、提交规范、MR 流程、发版与回滚的完整说明见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。
第一次用 Git 的人先看 **[docs/git-from-zero.md](docs/git-from-zero.md)**（从检查环境到推送上线，逐步带预期输出与报错对照）。
部署时遇到报错先查 **[docs/troubleshooting.md](docs/troubleshooting.md)**（按现象索引：报错原文 → 根因 → 修法，
含 Docker 挂载、安全组、主从、哨兵、Git 编码等本项目实际踩过的 22 个坑）。
三机部署的验收记录（环境、三端功能、高可用实测、性能数字、已知限制）见 **[docs/acceptance.md](docs/acceptance.md)**。
开发与运维的对接流程（交付物、评审、发布、日常 SOP、复盘模板）见 **[docs/devops-handover.md](docs/devops-handover.md)**。
本版由「星购商城」更名而来，改名范围与运维接手差异见 **[docs/rename-jiayu.md](docs/rename-jiayu.md)**。
三机部署的施工进度、剩余步骤与决策记录见 **[docs/deploy-tasks.md](docs/deploy-tasks.md)**。

几条关键约定：

| 约定 | 做法 |
|---|---|
| 主干保护 | `main` 只能通过 MR 合并，禁止直接 push 和 force push |
| 分支命名 | `feature/merchant-batch-ship`、`fix/refund-amount`，1~3 天内合掉 |
| 提交信息 | `<type>(scope): 描述`，如 `feat(merchant): 支持批量上下架`；本地 hook 校验，`npm install` 时自动装好 |
| 合并前置 | CI 全绿 + 至少 1 人 review + 单个 MR 的 diff ≤ 400 行 |
| 发版 | `npm version minor -m "chore(release): v%s"` → 补 CHANGELOG → 推 tag |

```bash
npm run commitlint       # 校验分支上所有提交信息（CI 用的是同一个脚本）
npm run hooks            # 重新安装提交 hook（npm install 已自动执行过，一般不用）
```

> `npm run reset` 会 DROP 全部表，服务在跑也不用停；但重置后要**重启服务**——
> 建表与种子数据的 init 只在启动时跑一次，不重启的话接口会报表不存在。

---

## 五、测试分层

每个层次覆盖不同的失效模式，改代码时按影响面选择跑哪层：

| 层 | 命令 | 数量 | 耗时 | 能抓到什么 |
|---|---|---|---|---|
| 单元 | `npm run test:unit` | 130 | ~1.2s | 金额四舍五入、优惠分摊、分词、SKU 库存分配、退出顺序、整单归属判定、验证码状态机、图片校验 |
| 接口 | `npm run test:api` | 45 | ~20s | 并发扣库存、幂等、权限、状态机、事务回滚 |
| 验证码 | `npm run test:captcha` | 28~30 | ~12s | 图形码一次性、失败上限、挑战优先级、短信频控、验证码是否真在 Redis |
| 端到端 | `npm run e2e` | 28 | ~80s | 商城交易链路 + **三端渲染各自独立**、登录门禁、验证码 UI、JS 运行时错误 |
| 部署配置 | `npm run check:deploy` | 179 | ~0.1s | 配置文件一致性 + 三端入口对齐 + 多从库/验证码/上传/集群的静默失效点 |
| Redis 集群 | `npm run test:cluster` | 14 | ~3s | 数据是否真分片、逐 master 扫描、按前缀失效、Lua 计数（需真实集群） |
| 晒图上传 | `npm run test:upload` | 12 | ~6s | SVG 注入、伪造 MIME、超量、超大、文件名随机、落盘可访问 |
| 并发一致性 | `npm run test:concurrency` | 9 | ~15s | 30 个买家抢 5 件库存是否恰好成 5 单、库存守恒不为负 |
| 商家端隔离 | `npm run test:merchant` | 49 | ~18s | 商家 A 能否改到商家 B 的商品、跨店订单/退款是否被拦、平台审核是否生效 |
| 架构约束 | `npm run check:arch` | 7 | ~0.1s | 业务层是否偷写 SQL、SQL 调用是否漏 await、async 路由是否漏包 wrap |
| 多实例一致性 | `npm run test:multi` | 15 | ~12s | 起两个真进程：会话是否共享、缓存失效是否跨实例、限流计数是否共用一个桶 |
| 容量基线（读） | `npm run load` | — | 按需 | QPS / P50 / P95 / P99 / 拐点，以及瓶颈在框架还是数据库 |
| 容量基线（写） | `npm run load:order` | — | 按需 | 下单 QPS / P99 / 行锁等待 / 死锁，单热点 SKU 与多 SKU 对比 |
| 索引体检 | `npm run check:sql` | 10 条查询 | ~1s | 关键查询是否走索引、是否有临时表与文件排序（含数据量判断） |

**为什么要单独有单元测试**：接口测试跑一次 20 秒，改一行金额公式就等 20 秒不现实；而且接口测试测不到「1.005 元四舍五入到 1.00」这种边界——它需要构造真实订单才能触发。单元测试直接喂边界值，300 毫秒给答案。

**为什么要单独有部署检查**：Dockerfile / compose / nginx / .env 四份配置里的端口、路径、密钥互相引用，改一处忘另一处 `docker build` 照样通过，要等运行才炸。这类问题用静态对齐检查能在 0.1 秒内发现。

**为什么要单独有并发测试**：换 MySQL 后最怕的不是 SQL 报错（报错好查），而是「事务静默失效」——事务内某条语句漏传 tx，跑到连接池另一条连接上执行，回滚时它不回滚。这种问题在串行测试里几乎发现不了，必须用真并发 + 不变量断言（30 个买家抢 5 件，成功数必须恰好是 5，库存守恒且不为负）。

**为什么要单独有多实例测试**：单机跑一万次，缓存命中率、限流计数、登录态都「看起来正常」——因为它们全活在一个进程里。一旦挂到 nginx 后面起两个实例，没有共享存储的状态会立刻暴露：刷新几次被踢下线、限流形同虚设、后台改了价格前台一直看到旧数据。这个脚本自动拉起两个真进程（3101 / 3102）共用同一套 MySQL + Redis，逐条验证会话、缓存失效、限流计数是否真的跨实例生效，跑完自动还原改动的数据。

**为什么要单独有压测**：并发正确性（不超卖）和吞吐是两件事。前者已经用不变量断言证明，后者只能实测。压测脚本零依赖、走 keep-alive 连接池，能回答「单实例能扛多少 QPS」「加到多少并发 QPS 不再涨、延迟开始爆炸」。

## 六、三端分离与多商家数据边界

### 为什么把三端拆成三个目录

三套前端 = 三个独立目录，各有自己的样式与脚本：

| 端 | 目录 | 入口 | API 前缀 | 准入 |
|---|---|---|---|---|
| 客户端商城 | `public/` | `/` | `/api/*` | 登录态（部分接口免登录） |
| 商家工作台 | `public/merchant/` | `/merchant/` | `/api/merchant/*` | `merchant` 角色 + 店铺 `active` |
| 平台管理端 | `public/admin/` | `/admin/` | `/api/admin/*` | `admin` 角色 |

混在一个目录里迟早互相覆盖（三端都有 `app.js` 怎么办），也没法给某一端单独设缓存策略。
拆开之后，部署仍然只有**一个 Express 进程**：三个 `express.static` 挂三个目录，SPA 兜底按路径回各自的 `index.html`。
nginx 一行都不用改（`location /` 本来就全代理），旧书签 `/admin.html` 301 到 `/admin/`。

### 权限是三层，第三层最容易漏

1. **登录**（`auth`）—— 你是谁
2. **角色**（`requireAdmin` / `requireMerchant`）—— 你能进哪个端
3. **归属**（`merchant_id`）—— 你只能动自己的数据

角色对了不代表数据对了。商家 A 拿着合法的商家令牌去改商家 B 的商品，
只校验角色就会放行。所以归属判断**写在 SQL 条件里**，不写在 `if` 里：

```js
// ✅ 越权直接查不到，路由层把 null 转成 404
findProduct(ex, id, merchantId)   →  WHERE p.id=? AND p.merchant_id=?

// ❌ 先查出来再 if 判断：多此一举，还容易漏分支
const p = await findById(ex, id);
if (p.merchant_id !== merchantId) return bad(res, '无权限');
```

顺带一个细节：越权返回 **404 而不是 403**。403 等于告诉对方「这个 id 存在，只是不给你看」，
而商家本来就不该知道别家有哪些商品。

### 数据模型

```
users(role='merchant')  ←→  merchants(id, user_id UNIQUE, name, intro, status)
                                   ↑
                        products.merchant_id
                                   ↑ 下单时快照
                        order_items.merchant_id
```

`order_items.merchant_id` 在**下单那一刻**写死，而不是查询时 JOIN 商品表：
商品以后换商家，历史订单的归属不该跟着变，否则退款会退到新东家账上。

### 不拆子单的取舍

一个订单可能同时包含多家店铺的商品（本项目里真实存在：订单 `XG…120574` 同时有商家 1 和 5 的货）。
真要拆子单，得做：子订单表、分别发货、分别退款、状态聚合、分账结算 —— 工作量翻倍以上。

本项目选择的规则是「**整单归属才可操作**」：

| 场景 | 规则 | 越界时 |
|---|---|---|
| 发货 | 订单全部行项都属于本店才能发 | 403「含其他店铺商品，需由平台统一发货」 |
| 售后 | 退款行项全部属于本店才能处理 | 403「需由平台处理」 |
| 订单列表 | 只要含本店商品就可见，并附本店小计 | — |
| 售后列表 | 只有**退款行项涉及本店**才可见 | 只退别家商品的单不出现在本店后台 |
| 看板金额 | 一律按本店行项小计（`SUM(oi.price*oi.qty)`） | 跨店订单不会把别家营业额算进来 |

平台端始终保留兜底能力：跨店订单由平台统一发货，跨店退款由平台处理。

### 老库迁移

加表加列只改 `schema.js` 是不够的 —— `CREATE TABLE IF NOT EXISTS` 对已存在的表什么都不做，
本机因为重置过库能跑，线上老库会在 `SELECT` 时直接报「未知列」。
所以 `server/db/init.js` 里有一层幂等迁移：

```
information_schema 检查 → 缺列则 ALTER TABLE ADD COLUMN → 缺索引则 ADD INDEX
→ 按 shop 文本回填 products.merchant_id → 按商品归属回填 order_items.merchant_id
```

整个过程可以反复启动，不会重复插入，也不会覆盖已有归属。

---

## 七、数据访问层与缓存

### 分层

```
routes/        路由：参数校验、调领域逻辑、组装响应
  ↓
lib/           领域逻辑：业务规则、事务边界（orders / refund / coupon …）
  ↓
repo/          数据访问：唯一的 SQL 落点（11 个模块）
  ↓
db/            连接池 + 执行器适配器（mysql2/promise）
```

**执行器（ex）约定**：每个仓储函数第一个参数都是执行器。

```js
// repo/product.js
async function deductSkuStock(ex, skuId, qty) {
  const info = await ex.prepare('UPDATE product_skus SET stock = stock - ? WHERE id = ? AND stock >= ?')
    .run(qty, skuId, qty);
  return Number(info.changes);      // 0 = 库存不足，调用方据此回滚
}
```

`server/db/index.js` 里有一个适配器，把 mysql2 的返回值包装成 SQLite 的形状：

| 调用 | 返回 |
|---|---|
| `ex.prepare(sql).get(...)` | 一行 |
| `ex.prepare(sql).all(...)` | 多行数组 |
| `ex.prepare(sql).run(...)` | `{ changes, lastInsertRowid }` |

所以仓储层的 SQL 与调用方式保持原样，**换库的差异被收敛到一个文件**。

### 读写分离（可选，不配就是单库）

配了 `MYSQL_READ_HOST` 之后，`SELECT` 走从库、写走主库；不配则读写同库，行为与之前完全一致——同一份代码既能本地跑也能上生产。

**判定不靠 repo 标注，靠 SQL 类型自动路由**。原因：repo 里有 100 多条语句，逐个标 `read`/`write` 要改 12 个文件，且错标很难发现——写被标成读会报错（从库 readonly），读被标成写却完全正常，只是从库永远闲着。规则收敛在一个纯函数 `isReadOnly(sql)` 里，有 11 项单测钉边界。

| SQL | 路由 | 为什么 |
|---|---|---|
| `SELECT` / `SHOW` / `DESCRIBE` / `EXPLAIN` | 从库 | 只读 |
| `SELECT ... FOR UPDATE` / `FOR SHARE` / `LOCK IN SHARE MODE` | **主库** | 锁必须加在主库那行，否则事务保护静默失效 |
| `SELECT ... INTO OUTFILE` | 主库 | 写文件 |
| `INSERT` / `UPDATE` / `DELETE` / `REPLACE` / 所有 DDL | 主库 | — |
| `WITH ...`（CTE） | 主库 | CTE 内部可能是写，静态判断不可靠，保守处理 |

**三个必须显式走主库的场景**（代码里用 `ex.primary.prepare(...)`）：

1. **写后立即读**——下单后前端跳订单页，读从库会看到"刚下的单不见了"（复制延迟窗口内）
2. **动作前的状态校验**——`pay` / `cancel` 前查订单状态，读到旧状态会重复支付
3. **售后列表**——刚提交的申请要能立刻看到

其余（首页、列表、详情、搜索）全部走从库，这些天然容忍几百毫秒延迟。

### 一主多从：轮询 + 故障冷却

```bash
# 多个从库，逗号分隔
MYSQL_READ_HOSTS=10.0.0.11:3306,10.0.0.12:3306 npm start

# 单个从库（兼容写法，等价于只写一个地址的 MYSQL_READ_HOSTS）
MYSQL_READ_HOST=127.0.0.1 npm start
```

读请求**按轮询分发**，不是永远打第一个从库——否则第二个从库白建，压测时还会误判「从库没分担压力」。三个必须处理的细节：

| 细节 | 做法 | 不这么做的后果 |
|---|---|---|
| 从库报连接类错误 | 标记 `downUntil = now + MYSQL_READ_COOLDOWN_MS`（默认 5s），冷却期内不再分配 | 每次读都要等一遍 TCP 超时，P99 比直接降级还差 |
| 冷却到期 | 自动重新参与轮询；探活成功也会立刻解除冷却 | 要么必须人工重启，要么线上永久少一个节点 |
| 全部从库不可用 | 直接跳过、`fallback +1`，不发试探请求 | 故障期间每次读都先超时再降级，雪上加霜 |
| 业务错误（语法/约束） | 原样抛出，**不**降级 | 一条写错的 SQL 会伪装成「主库也能跑」，错误被永久掩盖 |

`/api/health/ready` 逐个节点上报，运维不需要登机器：

```json
{
  "status": "ready",
  "replica": "ok",
  "replicaUp": "1/2",
  "replicas": [
    { "host": "10.0.0.11", "port": 3306, "ok": true,  "latencyMs": 1, "queries": 5210, "errors": 0 },
    { "host": "10.0.0.12", "port": 3306, "ok": false, "error": "ECONNREFUSED", "queries": 0, "errors": 3 }
  ],
  "routing": { "primary": 18, "replica": 5210, "fallback": 3, "split": true }
}
```

实测（本机跑两个地址，其中一个故意指向 3399 端口）：

```
读 4 次 → 坏的节点被轮到 1 次 → ECONNREFUSED → 冷却 0.8s → 本次降级主库
        → 其余 3 次全部打到健康节点（queries 3 : 0）
冷却到期 → 坏节点自动重新参与 → 再失败 → 再冷却
```

**就绪探针不把从库算进去**：从库挂了读会自动降级，服务仍可用，此时把自己从 LB 摘掉只会扩大故障面。`replica` 只上报状态，不参与 ready 判定。

**已知局限**：轮询不带权重（从库配置不一致时需要改成加权）；复制延迟敏感的读只能显式 `ex.primary`；从库账号必须只授予 `SELECT`，漏写的语句会在从库直接报错——这其实是好事，等于天然兜底。

### 事务必须显式传 tx

```js
// ✅ 正确：事务内每一步都用 tx
await withTransaction(async tx => {
  await repoProduct.deductSkuStock(tx, skuId, qty);
  await repoOrder.insert(tx, { ... });
  await coupon.markUsed(tx, userCouponId, orderId);   // 跨模块也要传
});

// ❌ 错误：漏传一层，那条语句会跑到连接池里另一条连接上
await withTransaction(async tx => {
  await repoProduct.deductSkuStock(tx, skuId, qty);
  await coupon.markUsed(userCouponId, orderId);       // 用了 ex → 在事务外执行
});
```

后者的后果是**静默的数据不一致**：库存扣了但订单没写。而且连接池空闲连接够多时，
`ex` 常常「碰巧」拿到同一条连接，本地测试全绿，一上并发才暴露。

本项目的跨模块事务链有三层（`refund.approve` → `restoreOrderItems` → `syncStock`），
每一层都必须透传 `tx`。

### 迁移时踩到的 5 类方言差异

这些都是「SQLite 能跑、MySQL 报错或语义不同」的地方，靠跑测试才发现：

| SQLite | MySQL | 后果 |
|---|---|---|
| `MAX(0, x)` / `MIN(a,b)` | `GREATEST(0,x)` / `LEAST(a,b)` | MySQL 的 MAX/MIN 是聚合函数，标量用法直接报错 |
| `LIKE ? ESCAPE '\'` | 去掉 ESCAPE 子句 | `'\'` 在 MySQL 里转义了引号，语句解析失败 |
| `INTEGER PRIMARY KEY AUTOINCREMENT` | `INT PRIMARY KEY AUTO_INCREMENT` | 建表语法 |
| `INSERT OR REPLACE` | `REPLACE INTO` | 搜索索引重建 |
| `date(x,'localtime')` | `DATE(x)` / `CURDATE()` / `DATE_SUB(...)` | 后台日报与趋势 |

另外 `ESCAPE` 那条有个额外收益：MySQL 的 LIKE **默认**就把反斜杠当转义符，
所以 `escapeLike()` 生成的 `\%` 直接生效，不需要再声明 ESCAPE。

### 异步化踩到的 3 类坑（都固化成了检查）

从同步驱动换到 `mysql2`，最容易犯的不是 SQL 错，而是「少写 await」——它不报错，只是结果不对：

```js
// ① 先赋值再取属性
const info = ex.prepare(sql).run(...);   // info 是 Promise
info.lastInsertRowid                     // undefined → Number() 得到 NaN → SQL 里出现 'NaN'

// ② 强制布尔转换
return !!ex.prepare(sql).get(...);       // !!Promise 恒为 true
// → 「手机号是否已注册」永远返回已注册，注册功能直接不可用

// ③ 链式调用
return ex.prepare(sql).all().map(...)    // .map is not a function
```

`npm run check:arch` 里有一条 `仓储 SQL 调用都已 await` 专门拦这三种写法。
允许 `return ex.prepare(...).get()`（async 函数会自动展开 Promise），
但先赋值、`!!` 转换、链式 `.map()` 都必须 await 过。

### 缓存层

```
server/cache/index.js    按 CACHE_DRIVER 选驱动
  ├── memory.js          单进程内存（默认）
  └── redis.js           多实例共享（单机 / 主从 / 集群）
server/lib/redis-conn.js 连接工厂：REDIS_URL 走单机，REDIS_CLUSTER_NODES 走集群
```

接口只有 5 个：`get / set / del / cachedAsync / invalidate`。

**Redis 的三个可靠性设计**：

1. **连不上就降级**——缓存是加速层不是关键路径，Redis 挂了商城照常可用，只是慢一点
2. **自动恢复**——降级期间每 30 秒重试一次，Redis 重启后自动切回缓存（否则会一直降级）
3. **`invalidate` 用 SCAN 不用 KEYS**——`KEYS *` 会阻塞整个 Redis 实例

两个实际踩到的坑：

- node-redis v4+ 默认走 **RESP3**（`HELLO` 命令），Redis 5.x 不支持，表现为「连不上」。显式锁 `RESP: 2` 可兼容 Redis 5/6/7。
- `scanIterator` 每次 yield 的是**一批 key 的数组**，不是单个 key。按单个处理会让 `del` 收到嵌套数组，**删除静默失败**——缓存永远不失效，而且不报错。

### Redis 集群（三主三从）

配了 `REDIS_CLUSTER_NODES` 就切集群，不配则行为与之前完全一致。搭建步骤见
**[deploy/redis/README.md](deploy/redis/README.md)**（手工命令，含 6 实例配置、建集群、故障演练）。

集群不是"改个连接串"，有两个地方必须动代码，而且**错了都不报错**：

| 问题 | 表现 | 处理 |
|---|---|---|
| 客户端顶层**没有** `scanIterator` | 只扫一个节点 → 另两片的 key 永远删不掉，用户看旧价格 | `scanKeys` 拿 `client.masters` 逐个扫 |
| 多 key 命令跨 slot | 老版本客户端直接抛 `CROSSSLOT`，异常被 catch 掉后只剩一行 warn | `delKeys` 先批量（新版客户端会按 slot 拆分），报 CROSSSLOT 再退化为逐个删 |

**实测澄清了一个想当然**：原本以为必须手写"逐个删"，实测 node-redis 6.3 的集群客户端
会**自动按 slot 拆分** `DEL` / `MGET`，一次传 12 个跨 slot 的 key 返回 12 且全部删除。
所以现在是"批量优先 + 退化兜底"，而不是无脑循环 —— 500 个 key 只产生「分片数」次往返。

另外三处**天然安全**（单 key 操作，不需要改）：

- 限流 Lua：`KEYS[1]` 只有一个 key，脚本会按它的 slot 路由
- 验证码：`setNx` / `pTTL` / `del` 都是单 key
- 缓存读写：`get` / `set` 都是单 key

代价也要说清：**按前缀失效与分片天然冲突**。即使扫全了所有 master，一次失效也要发 N 条命令；
如果缓存规模大，正确做法是改成"版本号"方案（key 里带 version，失效时只 INCR 一个 key）。
本项目只有一个缓存实体（首页聚合），所以维持 SCAN 方案。

### 验证码：为什么不存 MySQL

`server/lib/verify-code.js` 提供图形码与短信码，答案存在**缓存层**（由 `CACHE_DRIVER` 决定 memory / redis），不落 MySQL。

三个理由：

1. **TTL 天然过期**——存 MySQL 要额外写清理任务，还得处理「清理任务挂了就永远不清理」
2. **多实例必须共享**——部署两个 app 副本时，A 发的码 B 要能验；存进程内直接失效
3. **不压主库**——验证码是高频短生命周期数据，写进订单库没有任何查询价值

| 用途 | Key | TTL | 附加约束 |
|---|---|---|---|
| 图形码 | `jy:vc:captcha:<id>` | 5 分钟 | 一次性；错 3 次作废；输错**不续期** |
| 短信码 | `jy:vc:sms:<phone>` | 5 分钟 | 一次性；错 5 次作废 |
| 重发锁 | `jy:vc:sms:lock:<phone>` | 60 秒 | `SET NX` 原子，防并发重复发送 |
| 日/时额度 | `jy:vc:sms:day:<date>:<phone>`、`jy:vc:sms:ip:<hour>:<ip>` | 24h / 1h | 每天 10 条、单 IP 每小时 20 条 |
| 登录失败 | `jy:vc:login:fail:<ip>\|<phone>` | 15 分钟 | 累计 3 次后要求图形码 |

**为什么需要原子原语**：`get` 再 `set` 之间进程崩了，锁和计数会永远不过期（短信日限变成永久封禁）。所以缓存层补了 `setNx` / `incr` / `ttl` 三个方法，Redis 侧用 Lua 把 `INCR + PEXPIRE` 包成一次执行——和限流层同一套思路。

**自适应挑战，而不是一律要验证码**

`CAPTCHA_MODE=adaptive`（默认）：正常用户登录零成本，连续失败 3 次才升级成「密码 + 图形码」。`always` 用于高风险期，`off` 用于内部环境。

失败计数按 **IP + 手机号** 两个维度：只按 IP 会误伤同一出口下的其他用户（公司网、校园网）；只按手机号，攻击者换个号就绕过了。

**降级策略分两种，因为风险不同**

| 场景 | Redis 不可用时 | 理由 |
|---|---|---|
| 签发图形码 | 返回 503 | 发一张「永远校验不过」的图，只会让用户反复重试 |
| 发短信码 | 返回 503（且不发） | 没地方存码，发了也验不了，还白烧短信费 |
| 登录挑战校验 | **放行 + 告警日志** | 登录是核心链路，不能因为缓存挂了全员登不进；兜底还有 12 次/分钟接口限流 |

**短信是模拟发送**：`deliver()` 只打一行日志（手机号已脱敏），演示环境把验证码回传给前端方便试用，生产必须 `SMS_ECHO=0`。接真实服务商只改这一个函数，但要注意「发送失败要回滚额度」，否则服务商一挂就把当天额度白烧光。

**图形码的诚实边界**：答案就画在 SVG 里，脚本能正则提取（本项目测试就是这么做的）。它拦得住脚本小子，拦不住打码平台。真要做强防护得上行为验证码（极验 / 腾讯验证码）或风控，不是继续往图上堆噪点。

### 限流层

```
server/limit/index.js    生成中间件 + 按 CACHE_DRIVER 选驱动
  ├── memory.js          进程内计数（默认）
  └── redis.js           Lua 原子计数，失败退回内存
```

**为什么用 Lua 而不是 INCR + PEXPIRE 两条命令**：

```lua
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
```

分两条命令时，如果 `INCR` 成功但进程在 `PEXPIRE` 前崩了（或网络断），
这个 key 就**永远没有过期时间**——那个 IP 会被永久封禁。脚本执行期间 Redis 不插入其他命令，两个动作等价于一次原子操作。

**降级为什么是「退回内存」而不是「放行」**：

| 策略 | Redis 挂掉时的行为 | 结果 |
|---|---|---|
| fail-open（放行） | 不限流 | 登录接口可被爆破，账号有风险 |
| fail-closed（拒绝） | 全部 429 | 全站不可用 |
| **退回内存（本项目）** | 单实例内仍限流 | 多实例下不精确，但没有任何一刻完全无保护 |

**维度设计**：`IP + 账号 + 路径`。只用 IP 的话，公司/校园网共用出口会把整栋楼一起限掉；
加上账号后，同 IP 的不同用户互不影响（实测：换 IP 或换账号都能拿到新的计数桶）。

---

## 八、部署

### 方式一：Docker Compose（推荐）

```bash
cp .env.example .env
# 三个必填项：MALL_SECRET / MYSQL_ROOT_PASSWORD / MYSQL_PASSWORD
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # 生成 MALL_SECRET

docker compose up -d --build
docker compose logs -f app
```

访问 `http://<服务器IP>`。

**拓扑**

```
客户端 ──▶ nginx:80 ──▶ app:3000 ──┬──▶ mysql:3306（卷 mysql-data）
             │                     └──▶ redis:6379（卷 redis-data）
             │
             └─ gzip / 静态资源缓存 / 接口限流 50r/s
```

四个服务，**只有 nginx 对宿主机暴露端口**：

| 服务 | 端口暴露 | 说明 |
|---|---|---|
| nginx | `80:80` | 唯一入口 |
| app | 仅 `expose: 3000` | 绕过反代可伪造 `X-Forwarded-For` 绕限流，所以不映射 |
| mysql | 仅 `expose: 3306` | 数据库只允许应用内网访问 |
| redis | 仅 `expose: 6379` | 同上 |

`app` 依赖 `mysql` 与 `redis` 的 **healthy** 状态才启动，避免应用先起来连不上库。

**常用命令**

```bash
docker compose ps                          # 查看健康状态
docker compose logs -f app                 # 应用日志（含缓存降级告警）
docker compose exec app node server/reset.js    # 重置数据
docker compose exec mysql mysql -u root -p -e "SELECT COUNT(*) FROM jiayu.orders"
docker compose down                        # 停止，数据保留在卷里
docker compose down -v                     # 连数据一起删除（谨慎）
```

### 方式二：已有 MySQL / Redis，只跑应用

```bash
cp .env.example .env    # 填 MALL_SECRET / MYSQL_* / REDIS_URL
npm ci --omit=dev
node server/reset.js
CACHE_DRIVER=redis node server/index.js
```

或用 systemd 托管（见下）。

### 方式三：裸机 + systemd

```bash
sudo useradd -r -s /usr/sbin/nologin www-data 2>/dev/null || true
sudo mkdir -p /opt/jiayu /var/lib/jiayu
sudo cp -r server public scripts package*.json /opt/jiayu/
cd /opt/jiayu && sudo npm ci --omit=dev

sudo install -m 600 -o root -g root /dev/null /etc/jiayu.env
echo 'MALL_SECRET=替换成随机长串' | sudo tee /etc/jiayu.env

sudo cp deploy/jiayu.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now jiayu
```

Nginx 侧把 `deploy/upstream.conf` 里的 `server app:3000;` 改成 `server 127.0.0.1:3000;` 即可
（upstream 已单独成文件，就是为了换部署形态时不用动 nginx.conf 主体）。

### 方式四：双机高可用（阿里云 HaVip + keepalived）

两台机器各跑 nginx + 应用。对外只有一个地址：**HaVip**（私网，平台托管），
要公网就再给 HaVip 绑 EIP。主挂掉约 3~7 秒，平台把 HaVip 的映射切到备机。

```bash
# 控制台先做（否则后面全白搭）：
#   配额中心申请 HaVip 权限 → VPC 控制台创建 HaVip（同 VPC 同交换机）
#   → HaVip 绑定两台 ECS → 需要公网再绑 EIP → 安全组放通 80

# 每台机器（只是 PRIVATE_IP 不同）
yum install -y keepalived curl
cp deploy/ha/keepalived-master.conf /etc/keepalived/keepalived.conf   # 台 2 用 backup.conf
export PRIVATE_IP=192.168.1.11

# 应用（连外部 MySQL/Redis；--no-deps 跳过编排内置的两个空实例）
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml up -d --no-deps app

# 入口层（独立编排，80 端口接 HaVip 流量）
cd deploy/nginx && docker compose up -d && cd -

systemctl enable --now keepalived
```

**和自建 VIP 最大的区别**：VPC 里 ARP 在源头被终结，ECS 无法宣告 IP；
HaVip 由平台维护"IP → 实例"的映射，keepalived 只负责选主。

完整步骤、验证、切换演练、阿里云限制与排查顺序见
**[deploy/ha/README.md](deploy/ha/README.md)**。

数据库层（台 3 主库 + 台 1/2 从库，含 8.4 的复制语法与提主步骤）见
**[deploy/mysql/README.md](deploy/mysql/README.md)**；缓存层（三主三从）见
**[deploy/redis/README.md](deploy/redis/README.md)**。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `MALL_SECRET` | 开发默认值 | 令牌签名密钥，**生产必须覆盖**，否则任何人都能伪造登录态 |
| `MYSQL_HOST` | `127.0.0.1` | 数据库地址（compose 里是 `mysql`） |
| `MYSQL_PORT` | `3306` | |
| `MYSQL_USER` / `MYSQL_PASSWORD` | `jiayu` / 开发密码 | **生产必须覆盖密码** |
| `MYSQL_DATABASE` | `jiayu` | |
| `MYSQL_POOL` | `10` | 主库连接池大小（**实例数 × 池大小 ≤ `max_connections`**） |
| `MYSQL_READ_HOSTS` | 空 | 从库列表 `host:port,host:port`；空 = 读写同库。单个可用 `MYSQL_READ_HOST` |
| `MYSQL_READ_USER` / `MYSQL_READ_PASSWORD` | 同主库 | 从库账号，**必须只授予 SELECT** |
| `MYSQL_READ_POOL` | `10` | **每个**从库的池大小 |
| `MYSQL_READ_COOLDOWN_MS` | `5000` | 从库故障冷却时间，冷却期内不再分配读 |
| `CACHE_DRIVER` | `memory` | `memory` 或 `redis`（多实例必须 `redis`） |
| `REDIS_URL` | `redis://127.0.0.1:6379` | `CACHE_DRIVER=redis` 时使用（单机/主从） |
| `REDIS_CLUSTER_NODES` | 空 | 集群节点 `host:port,host:port`；**配了它就忽略 `REDIS_URL`**，建议写 2~3 个 |
| `REDIS_PREFIX` | `jy:` | 键前缀，多环境共用一个 Redis 时用来隔离 |
| `CAPTCHA_MODE` | `adaptive` | `adaptive`（失败 3 次后才要求）\| `always` \| `off` |
| `CAPTCHA_THRESHOLD` | `3` | 触发挑战的失败次数 |
| `CAPTCHA_TTL_MS` / `CAPTCHA_MAX_FAILS` | `300000` / `3` | 图形码有效期 / 允许输错次数 |
| `SMS_INTERVAL_MS` / `SMS_DAILY_MAX` | `60000` / `10` | 短信重发间隔 / 每日上限 |
| `SMS_IP_HOURLY_MAX` | `20` | 单 IP 每小时短信上限 |
| `SMS_ECHO` | 非生产为 `1` | 是否把验证码回传前端（**生产必须 `0`**） |
| `SMS_AUTO_REGISTER` | `1` | 短信登录时未注册是否自动开户 |
| `PORT` | 3000 | 应用端口 |
| `HTTP_PORT` | 80 | Nginx 对外端口（仅 compose） |

### 健康检查

| 探针 | 路径 | 语义 |
|---|---|---|
| 存活 | `/api/health` | 进程活着即 200 |
| 就绪 | `/api/health/ready` | 还要能读数据库，否则 503 |

就绪探针会校验数据库可读，容器编排据此决定是否放流量——数据库损坏时不会把请求分到坏实例上。

从库状态**只上报不参与判定**：从库挂了读会降级主库，此时把自己摘掉只会扩大故障面。

```json
{ "status": "ready", "replica": "ok", "replicaUp": "2/2",
  "replicas": [ { "host": "10.0.0.11", "ok": true, "latencyMs": 1 } ],
  "routing": { "primary": 18, "replica": 5210, "fallback": 0, "split": true } }
```

### 优雅退出

容器 `stop` / systemd `stop` 时收到 `SIGTERM`：先停止接受新连接，等在途请求跑完（最长 10 秒），再关数据库，最后退出。直接 kill 会打断正在提交的事务——MySQL 会回滚未提交的部分，但连接池里的连接来不及优雅释放，只能等 `wait_timeout` 回收。

> Windows 上没有真正的 POSIX 信号，`process.kill` 会直接终止进程，所以优雅退出只在 Linux / 容器环境生效；本地开发用 Ctrl+C 关闭即可。

### CI（GitHub Actions 与 GitLab CI 都配好了）

两套配置，行为一致，按托管平台选一个用：

| 平台 | 配置文件 | job |
|---|---|---|
| GitHub | `.github/workflows/ci.yml` | `verify`（MySQL + Redis 服务容器 → 起服务 → `npm run verify` 六层全跑）、`multi-instance`（独立一套库，避免 3000 端口打架） |
| GitLab | `.gitlab-ci.yml` | `verify`（六层，不含 e2e）、`e2e`（单独装 chromium）、`multi_instance`（**手动触发**） |

**为什么 GitLab 把 e2e 拆成单独 job**：官方 `node` 镜像里没有浏览器，得 `apt-get install chromium`，一百多兆；
没理由让纯逻辑校验陪着等它装完。e2e 脚本已改成跨平台（读 `CHROME_PATH`，Linux 自动加 `--no-sandbox`）。

**GitLab 的三个注意点**

1. Runner 必须是 **docker executor** —— `services:` 靠它起 MySQL/Redis 容器。共享 Runner 默认满足。
2. 服务容器「启动」不等于「可连接」，两个 job 都写了轮询探活（`mysqladmin ping` / Redis `PING`），
   否则 `npm run verify` 会在建连阶段偶发失败，看起来像是"代码有问题"。
3. `multi_instance` 设为手动触发（Pipelines 页面点 ▶）：它要额外拉两个 Node 进程（3101/3102），
   不必每次 push 都占一份资源。

CI 里不需要配任何 Secret：`MALL_SECRET`、数据库密码都是临时值，只在该 job 的生命周期内有效。
失败时两个平台都能下载 `server.log` / `server-log` artifact 直接看服务端日志。

### 首次推送到 GitLab

**第一步：在 GitLab 建空仓库**

新建项目 → 选「Create blank project」→ **不要勾选** "Initialize repository with a README"
（勾了远端会先有一个 commit，首次 push 会被拒，得先 `git pull --rebase`）。

**第二步：本地关联并推送**

```bash
git init -b main                      # 本项目目录还不是 git 仓库
git add .
git commit -m "佳屿商城：多客户端/商家端/平台端电商平台"
git remote add origin <仓库地址>       # 从项目首页 Clone 下拉里复制
git push -u origin main
```

**第三步：认证（HTTPS 或 SSH 二选一）**

| 方式 | 做法 | 适用 |
|---|---|---|
| HTTPS + 访问令牌 | GitLab → Settings → Access Tokens → 勾 `write_repository` → 复制 token，push 时密码填 token | 最省事，适合偶尔推 |
| SSH | `ssh-keygen -t ed25519 -C "你的邮箱"` → 把 `~/.ssh/id_ed25519.pub` 贴进 GitLab → SSH Keys → `git remote set-url origin git@<host>:<用户>/<项目>.git` | 长期开发推荐，免输密码 |

> GitLab 早已不支持用账号密码走 HTTPS，`remote` 用 https 时必须用 Personal Access Token。
> 自建 GitLab 若是自签证书，临时可用 `git -c http.sslVerify=false push`，但别把它写进全局配置。

**已存在仓库时的冲突处理**：如果远端已经有 commit（比如勾了 README），先
`git pull --rebase origin main` 再 push，不要用 `--force`（会覆盖别人的提交）。

**推送前自查**（本项目已配好 `.gitignore`，但确认一遍不吃亏）：

```bash
git status --short          # 应该看不到 node_modules/、.env、.workbuddy/
git ls-files | grep -E '^\.env$'   # 有输出就说明密钥要被提交了，立刻 git rm --cached .env
```

### 上生产前还要处理的

1. **HTTPS**——当前只监听 80，需要加证书（certbot 或云负载均衡）
2. **数据备份**——用 `mysqldump --single-transaction --routines` 做热备（InnoDB 一致性快照），
   不要直接拷数据目录里的文件（拷到的是写了一半的页）；有条件再开 binlog 做时间点恢复
3. **横向扩容**——应用本身无状态，加实例即可；但 **`CACHE_DRIVER` 必须设为 `redis`**，
   否则缓存与限流各算各的（商城能跑，但后台改价前台不刷新、限流形同虚设）
4. **连接池与数据库上限**——`MYSQL_POOL` 默认 10，`实例数 × 10` 不能超过 MySQL 的 `max_connections`
5. **慢查询**——开 `slow_query_log` + `long_query_time=0.2`，上线一周后按日志补索引

<!-- SECTION-DEPLOY -->

---

## 九、接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/register` `/login` | 注册 / 密码登录（限流；连续失败后要求图形码） |
| GET | `/api/auth/captcha` | 签发图形验证码（返回 `id` + 内联 SVG） |
| POST | `/api/auth/sms-code` | 发送短信验证码（60 秒 1 条 / 每天 10 条 / IP 每小时 20 条） |
| POST | `/api/auth/login-sms` | 短信验证码登录（未注册自动开户，可关） |
| GET/PATCH | `/api/auth/me` | 当前用户 / 修改资料 |
| GET | `/api/home` | 首页聚合（轮播/分类/秒杀/推荐） |
| GET | `/api/products` | 列表：`category/q/sort/min/max/tag/page/size` |
| GET | `/api/products/:id` | 详情（评价含晒图、相关推荐、是否收藏） |
| GET | `/api/shops/:name` | 店铺主页：评分/在售/销量/类目分布/热销 Top4 |
| GET/POST | `/api/cart` | 购物车 / 加入 |
| PATCH/DELETE | `/api/cart/:id` | 改数量或勾选 / 删除 |
| POST | `/api/cart/:id/favorite` | 移入收藏 |
| GET/POST/PATCH/DELETE | `/api/addresses` | 收货地址 CRUD |
| POST | `/api/orders/preview` | 结算预览（金额明细 + 可用券，不落单） |
| POST | `/api/orders` | 下单（幂等 `clientToken`，事务扣 SKU 库存 + 用券） |
| GET | `/api/orders?status=` | 订单列表 |
| POST | `/api/orders/:id/:action` | `pay` / `cancel` / `confirm` |
| POST | `/api/reviews` | 发表评价（限已完成订单，body 可带 `images: [dataURL]`，最多 3 张） |
| GET/POST | `/api/favorites` | 收藏列表 / 切换 |
| GET | `/api/coupons` | 券中心（含是否已领、剩余量） |
| GET | `/api/coupons/mine` | 我的券包（未使用/已使用/已过期） |
| POST | `/api/coupons/:id/claim` | 领券（条件更新防超发） |
| GET | `/api/refunds/options` | 售后类型与原因选项 |
| POST | `/api/refunds/preview` | 退款试算（按勾选商品算金额） |
| GET | `/api/refunds/order/:id/items` | 订单可退明细（含已退数量） |
| GET/POST | `/api/refunds` | 我的售后列表 / 申请退款 |
| POST | `/api/refunds/:id/cancel` | 撤销退款申请 |

**商家端**（`/api/merchant/*`，需 `merchant` 角色且店铺 `active`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/merchant/apply` | 入驻申请（登录即可，不需要已是商家） |
| GET/PATCH | `/api/merchant/profile` | 店铺资料 |
| GET | `/api/merchant/dashboard` | 经营概况（指标 + 7 日趋势 + 待办 + 低库存 + 最近订单） |
| GET | `/api/merchant/products` | 本店商品（`status=on/off/low`、`q`、分页） |
| GET/POST/PATCH | `/api/merchant/products/:id` | 详情 / 发布新商品 / 改价改库存上下架 |
| GET | `/api/merchant/orders` | 含本店商品的订单（附本店小计、跨店标记） |
| POST | `/api/merchant/orders/:id/ship` | 发货（仅整单属于本店） |
| GET | `/api/merchant/refunds` | 与本店行项相关的退款单 |
| POST | `/api/merchant/refunds/:id/approve` `/reject` | 同意 / 拒绝（仅整单属于本店） |
| GET | `/api/merchant/carriers` | 快递公司选项 |

**平台端**（`/api/admin/*`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/merchants` | 商家列表（`status` 筛选 + 各状态计数） |
| POST | `/api/admin/merchants/:id/review` | 审核入驻（`action=approve/reject`） |
| POST | `/api/admin/merchants/:id/suspend` `/resume` | 停用 / 恢复营业 |
| GET | `/api/admin/refunds` | 后台售后列表 |
| POST | `/api/admin/refunds/:id/approve` | 同意退款（回滚库存与券） |
| POST | `/api/admin/refunds/:id/reject` | 拒绝退款（恢复订单状态） |
| GET | `/api/admin/coupons` | 后台券列表（领取量/核销数） |
| POST/PATCH | `/api/admin/coupons` `/coupons/:id` | 新建券 / 启停、加量、延期 |
| GET | `/api/admin/carriers` | 快递公司选项 |
| POST | `/api/admin/orders/:id/logistics/advance` | 推进物流节点（签收自动完成） |
| GET | `/api/orders/:id/logistics` | 用户端物流轨迹 |
| GET | `/api/admin/stats` | 后台看板数据 |
| GET/PATCH | `/api/admin/products` | 后台商品列表 / 改价改库存上下架 |
| GET | `/api/admin/orders` | 后台订单列表 |
| POST | `/api/admin/orders/:id/ship` | 后台发货 |

鉴权：请求头 `Authorization: Bearer <token>`。
`/api/admin/*` 需 `role = admin`；`/api/merchant/*` 需 `role = merchant` 且 `merchants.status = 'active'`（入驻申请接口除外）。
三端接口的鉴权中间件分别是 `requireAdmin` / `requireMerchant`，商家端所有查询都会带上 `req.merchant.id`，前端传什么 merchantId 都不认。

---

## 十、自检结果

**单元测试（`npm run test:unit`，114 项全通过，1.0 秒）**
- 金额：满减档位边界（298.99 / 299 / 598.99 / 1299）、券抵扣不超过商品余额、脏数据不产生 NaN
- 精度：`round(1.005) = 1.01`（浮点表示会把 1.005 存成 1.00499999，直接 `Math.round(n*100)` 会少一分钱）
- 分摊：行优惠按比例、部分数量按件均摊、退完以实付为准（含运费与尾差）、累计不超实付、已退完的行不可再退
- 分词：2-gram 切分、英文整词、单字只进索引不进查询（否则「机」会命中一大片）、同义词不引入单字
- SKU：笛卡尔积展开、库存均分且总数不变、库存小于组合数时不留负数
- 退出：停监听 → 关库 → 退出 0、幂等、关监听报错仍关库、超时强制退出 1
- 归属：整单都属于本店才可发货、混入一件别家商品即拒绝、空单不可发、字符串 id 与 null 脏数据也判对
- 验证码：字符集排除易混字符、SVG 转义防注入、种子可复现、图形码一次性、错 3 次作废、短信 60 秒锁、失败 5 次作废、按 IP+手机号隔离计数
- 上传：魔数识别三种格式、拒绝 SVG、拒绝「声称 JPEG 实为 PNG」、拒绝超 1.5MB、容忍 base64 折行
- 订单号：格式与日期前缀、2 万样本重复率、订单号冲突 / 死锁 / 锁等待超时都会重试、业务错误不重试

**并发一致性（`npm run test:concurrency`，9 项全通过）**
- 30 个买家账号同时抢 5 件库存：**恰好成功 5 单**，其余 25 单被库存拦下
- 库存归零且**不为负**；本次售出 + 剩余 = 初始库存（守恒）
- 取消 2 单后库存正好回到 2，商品总库存 = 各 SKU 之和
- 这组断言是验证「事务在连接池下没有静默失效」的关键——串行测试发现不了

**商家端隔离（`npm run test:merchant`，49 项全通过）**
- 身份与边界：商家能读自己店铺；商品列表恰好 5 件；**读/改别家商品一律 404**（并校验价格未被篡改）；商家令牌打平台接口 403；买家进商家端 403；待审核商家 403 且带 `merchantStatus: pending`
- 订单：列表只含本店商品所在订单，别家订单按 id 直查也是 404；跨店订单可见但 `canShip=false`，发货返回 403
- 上新闭环：发布商品 → 2 个规格值自动生成 2 个 SKU → 库存合计等于提交值 → **立刻出现在商城且店铺名正确** → 别家商家改不动
- 发货：单店订单发货成功并生成运单 + 2 个物流节点；重复发货 400；跨店订单由平台统一发货
- 售后：只看到退款行项涉及本店的单，越权处理别家退款 404
- 平台：商家列表与状态计数正确、待审核可见、审核通过后立刻能进后台、停用后 403+`suspended`、驳回后 403+`rejected`
- 口径：看板销售额 = 本店行项小计，与库内 `SUM(oi.price*oi.qty)` 完全一致（跨店订单不会算进别家营业额）

**多实例一致性（`npm run test:multi`，15 项全通过）**
- 两个实例同时就绪、连同一个库（商品数 40 = 40），A 签发的令牌 B 直接认（uid=1），管理员权限跨实例一致
- A 加购后 B 立即可见；**A 改价后 B 的首页缓存立刻被击穿**（看到新价，而不是等 15 秒 TTL 自然过期）
- 13 次登录打散到两个实例：第 13 次被拦（阈值 12 次/分钟），全程**只拦 1 次** —— 证明两个实例打的是同一个计数器
- 计数键落在 `jy:rl:::ffff:127.0.0.1|13000000001|/api/auth/login`，TTL 59.9 秒，不会因进程崩在 INCR 与 PEXPIRE 之间而永久封禁

**容量基线（`npm run load -- --spawn`，单实例，本机同机压测，并发 50 / 每场景 10s）**

| 场景 | QPS | P50 | P95 | P99 | 错误 |
|---|---|---|---|---|---|
| 健康检查（纯框架） | 8087 | 6.0ms | 7.6ms | 8.5ms | 0 |
| 首页聚合（Redis 缓存） | 2375 | 20.6ms | 24.4ms | 30.8ms | 0 |
| 商品列表（分页查询） | 2132 | 23.4ms | 27.4ms | 29.3ms | 0 |
| 商品详情（联查 4 张表） | 1777 | 27.7ms | 32.2ms | 38.4ms | 0 |
| 关键词搜索（search_terms 倒排） | 2766 | 17.9ms | 20.5ms | 22.3ms | 0 |

并发扫描（首页聚合，每档 6 秒）找拐点：

| 并发 | 10 | 50 | 100 | 200 | 400 |
|---|---|---|---|---|---|
| QPS | 2331 | 2432 | 2450 | 2375 | 2277 |
| P99 | 5.8ms | 28.2ms | 51.7ms | 102.3ms | 191.2ms |

**结论**：单实例吞吐上限约 **2400 QPS**，并发 10 就已经接近饱和（`10 / 4.2ms ≈ 2380`，符合利特尔法则）；再往上加并发只涨延迟不涨吞吐，说明瓶颈在**单进程 CPU（JSON 序列化 + 路由层）**，不是数据库连接池——否则 P99 会更早爆炸且错误率上升。所以扩容的正确姿势是**加实例**（nginx upstream），而一旦多实例，`CACHE_DRIVER` 必须设成 `redis`。


**写链路压测（`npm run load:order`，单实例，本机同机，60 买家 / 并发 20 / 10s）**

读链路 2400 QPS 不代表下单也能扛住：下单要开事务、扣 SKU 库存、写订单 + 行项、核销优惠券。同一套压测脚本换个目标，结果差一个数量级：

| 场景 | QPS | P50 | P99 | 行锁等待 | 死锁 |
|---|---|---|---|---|---|
| 单热点 SKU（所有请求抢同一件） | 138.6 | 144ms | 157ms | 479 次 / 平均 62ms | 0 |
| 12 个 SKU 打散 | **521.2** | 36ms | 56ms | 350 次 / 平均 6ms | 0 |

**结论**：写链路比读链路慢 4~17 倍，而且**瓶颈不是事务本身，是同一 SKU 的行锁串行化**——把请求打散到 12 个 SKU，QPS 直接涨 3.8 倍、P99 从 157ms 降到 56ms。这直接决定了秒杀和爆款的容量设计：单个 SKU 的写入上限就是「1 / 单次持锁时间」，扛不住只能拆库存（分桶 / 队列削峰），堆机器没用。

**这一轮压测真的抓到了两个缺陷**（不是纸面推演）：

| 现象 | 根因 | 修法 |
|---|---|---|
| 1030 单里 2 次 500 | 订单号只随机 6 位（90 万空间），按生日悖论同量级必然碰撞 | 随机位加到 9 位 + 捕获唯一索引冲突后重试（退避 25ms×n） |
| 1210 单里 806 次 500 | `syncStock` 是 `UPDATE ... SET stock=(SELECT SUM(...))`，子查询对 SKU 行加共享锁，两个 SKU 的事务互相等对方 | 下单路径改用增量 `stock = stock - qty`（只锁 products 一行）；同时把死锁/锁等待超时纳入事务重试 |

压测脚本自己也有一个坑：worker 无脑轮询会把同一买家几秒内打到 60 单/分钟的限流阈值，后面全是 429——压出来的是限流器的性能。改成「每个买家 8 单的预生成队列」后失败率才归零。

**索引体检（`npm run check:sql`，10 条关键查询）**

不依赖 `slow_query_log`（要 SUPER 权限，且得先跑出慢查询才有数据），直接对业务 SQL 跑 `EXPLAIN`：

```
商品列表·分类+销量   products      type=ref    key=idx_products_cat      → 走索引，但 Using filesort
商品列表·价格区间     products      type=ALL    key=-                       → 小表全扫（40 行，可接受）
商品搜索·倒排         search_terms  type=range  key=idx_search_term        → 走索引
订单列表·按用户       orders        type=index  key=PRIMARY                → Backward index scan
商家看板·待发货计数   orders        type=ref    key=idx_orders_status      → Using index（覆盖索引）
评价列表·按商品       reviews       type=ref    key=idx_reviews_product    → 走索引
```

结论：**5 条完全走索引，5 条有提示，0 条需要优化**。唯一的全表扫描是「价格区间筛选」（`price` 没索引），但表只有 40 行——这个规模下全表扫比走二级索引更快，优化器选 ALL 是对的。报告里专门区分了「小表全扫（可接受）」和「大表全扫（必须优化）」，避免机械地见 ALL 就加索引。

**备份（`npm run backup`）**

```
manifest.json     备份那一刻的行数/金额清单 + dump 的 sha256（恢复演练的比对基准）
database.sql.gz   mysqldump --single-transaction（一致性快照，不锁表）
uploads/          用户晒图（数据库里只存路径，只备库会导致恢复后全是 404）
```

默认保留 7 天（`--keep=14` 可调），备份目录已进 `.gitignore`。

**恢复演练（`npm run backup:verify`）**

「备份文件存在」和「备份能恢复」是两件事，中间隔着：gz 截断、漏表、部分行导入失败、数据关系断裂、库恢复了但 uploads 没备。这些只有真恢复一次才会暴露。

**比对基准是 `manifest.json`，不是「现在的线上库」**——这是设计上最容易做错的地方。拿恢复结果去和当前库比，备份之后的每一笔新订单都会变成差异，天天误报，最后没人看这个校验。所以 `backup.js` 在 **dump 之前**先采集一份清单：

```json
{
  "createdAt": "2026-11-14T12:20:34.078Z",
  "tables": { "orders": 374, "order_items": 400, "..." : "..." },
  "sums": { "gmv": 602652.2, "itemAmount": 631902.2, "refundAmount": 63501.4, "skuStock": 46227 },
  "dump": { "bytes": 59730, "sha256": "f193af15207d…" },
  "uploads": { "count": 2, "bytes": 90000 }
}
```

采集在 dump **之前**，mysqldump 的快照在**之后**开始 —— 于是快照只会包含更多写入，判定就是单边的：

| 情况 | 判定 |
|---|---|
| 恢复后行数 **少于** 清单 | ✗ 数据丢了，硬失败 |
| 恢复后行数 **多于** 清单 | · 备份期间有新写入，正常（打印出来但不失败） |
| 累计 GMV / 行项金额 / 退款金额 少于清单 | ✗ 行被丢或金额被截断，硬失败 |
| 库存合计有差异 | · 下单减、退款加，方向不固定，只报告 |

反过来（dump 之后再采集）就分不清「少了行」是正常回退还是数据丢失——这就是把清单采集放在 dump 之前的唯一理由。

五步校验：

```
[1/5] sha256 与清单一致          → 文件被截断/替换、复制不完整，在导入前就能拦下
[2/5] 建临时库 jiayu_verify     → 每次 DROP 重建，跑多少遍都不堆垃圾
[3/5] 流式改写 CREATE/USE 后导入   → 边解压边导，内存占用与 dump 大小无关
[4/5] 17 张表行数 + 金额汇总 + 10 条数据不变量
[5/5] uploads 数目 + 「库里引用的图是否都在备份里」
```

**10 条数据不变量**是这一步真正的价值——行数对得上不代表数据是对的：

```
✓ 库存守恒：商品总库存 = 各 SKU 库存之和
✓ SKU 库存无负值
✓ 订单行项都有主（无孤儿）
✓ 售后行项都指向存在的订单行项
✓ 退款金额不超过订单实付
✓ 领券记录都指向存在的券模板
✓ 评价都指向存在的商品
✓ 物流节点都挂在存在的订单上
✓ 订单行项都有商家归属（多租户隔离的前提）
✓ 商品都有商家归属
```

外键顺序错、部分行被截断、字段默认值填错，都可能让行数一致但关系断裂。恢复演练要比的就是这个。

**三处防呆**，都是为了不让「演练变事故」：

| 防呆 | 做法 |
|---|---|
| 不碰生产库 | 临时库名写成 `${MYSQL_DATABASE}_verify`；启动前断言它 **不等于** 源库，相等直接退出 |
| 不误改数据内容 | 只改写 `CREATE DATABASE` / `USE` 这两类行，**不做全局字符串替换**——否则商品标题里出现同名字样也会被改掉 |
| 不留垃圾 | 校验完 `DROP DATABASE`，再查一次 `information_schema` 确认真的没了 |

**权限**：建库/删库是实例级权限，业务账号通常只有自己那个库（这是对的，不该为了跑校验给应用账号加权限）。所以支持单独指定管理账号：

```bash
MYSQL_ADMIN_USER=root MYSQL_ADMIN_PASSWORD=*** npm run backup:verify
```

不配就沿用业务账号；权限不足时会打印需要执行的 `GRANT` 语句并退出（不是丢一个 `Access denied` 让人猜）。

**校验器本身也做了负向验证**（不做这一步等于没测校验器）：

| 构造 | 结果 |
|---|---|
| 把 dump 截断一半 | ✗ sha256 不一致 + ✗ 导入 `unexpected end of file`，退出码 1 |
| 清单里把 reviews 改大 7 行 | ✗ `183 行 · 少于备份时的 190 行（丢了 7 行）`，退出码 1 |
| 备份里删掉整个 `uploads/` | ✗ `清单 2 个 / 实际 0 个 — 差 -2 个`，退出码 1 |
| 清单里把 reviews 改小 3 行 | · `183 行 · 比备份时多 3 行（备份期间的新写入，正常）`，✅ 通过 |
| 备份后往线上插一条购物车 | ✅ 通过（不误报，这正是改用清单基准的目的） |

**部署配置（`npm run check:deploy`，170 项全通过）**
- Dockerfile 的 COPY 路径与 CMD 入口真实存在、`npm ci` 可用、非 root 运行、信号可达
- compose 与 Dockerfile 的 `MALL_DB` / 端口一致，数据库落在挂载卷内
- nginx upstream 指向 compose 服务名、端口一致、配置文件已挂载
- 应用端口未映射到宿主机、限流返回 JSON、keepalive 与 Connection 头匹配
- `.env` 未进镜像层、未设置密钥时启动告警
- **三端入口各自存在、资源与入口同目录、旧 `admin.html` 已移除、Express 三处静态挂载与 SPA 分流都对上**
- **多从库**：地址解析失败会明确报错、轮询、故障冷却、冷却到期自恢复、逐节点探活、关闭时每个池都 end
- **验证码**：存缓存不落库、一次性与失败上限、SETNX 防并发、日限与 IP 限、日志脱敏、生产不下发、Lua 保证 INCR+PEXPIRE 原子
- **上传**：3 张上限、MIME 白名单不含 svg、魔数校验、体积按解码后算、文件名随机、写盘失败清理、只有评价路由放宽 body

**浏览器端到端（`npm run e2e`，28 项全通过）**：商城侧 16 项（首页渲染、搜索命中、排序分页、详情划线价与规格、未登录加购跳登录、购物车合计与接口一致、结算下单支付、订单状态流转、个人中心、收藏、移动端 2 列无溢出）；**登录与验证码 3 项**——登录页有短信入口、切到短信登录后隐藏密码框并出现「获取验证码」、连续失败 3 次后弹出图形验证码（SVG 里 4 个字符）；**三端侧 9 项**——平台端登录门禁、进入看板、商家管理列表；商家端用管理员令牌打不开、商家账号登录后进入经营概况（4 个指标 + 7 天趋势）、商品列表只显示本店 5 件、订单/售后/店铺页可开。全程无 JS 运行时错误。

**Redis 集群适配（`npm run test:cluster`，14 项全通过，本机三主实测）**
- 集群就绪：3 个 master、16384 slot 全覆盖
- 300 个同前缀 key 分布到三个主（94 / 108 / 98），确认**真的分片**而不是连到某一个节点
- 逐 master 扫描后 `invalidate` 删除 300/300，再扫一遍剩余 0（只扫一个节点会漏删且不报错）
- 多 key DEL 跨 slot：node-redis 6.3 自动按 slot 拆分，一次删 12 个成功（老版本会 CROSSSLOT，代码有退化路径）
- 缓存层 `set/get/setNx/pTTL`、Lua `INCR+PEXPIRE`（限流）在集群下全部正常
- 同一套 HTTP 测试在集群模式下全绿：captcha 30 / api 45 / upload 12 / merchant 49 / concurrency 9
- 端到端验证过「后台改价 → `invalidate('home')` → 首页立刻读到新价」（3ms 命中缓存）

**备份恢复演练（`npm run backup:verify`，11 项全通过，1.5 秒）**
- sha256 与清单一致；17 张表结构完整；每张表行数**不少于**备份时（多出来算正常新写入）
- 累计成交额 / 行项金额 / 退款金额均不少于清单（金额不会被静默截断）
- 10 条数据不变量全部为 0：库存守恒、无孤儿行项、退款不超订单额、多租户归属完整
- uploads 文件数与清单一致；「库里引用的图是否都在备份里」逐条核对（本机演示数据没有走上传的晒图，所以是 0 张，逻辑仍然执行）
- 临时库用完即删，`information_schema` 复查确认没有残留
- 校验器自身的 4 种破坏场景（截断 dump / 清单改大 / 缺 uploads / 清单改小）都按预期失败或放行

**索引体检（`npm run check:sql`，10 条查询 / 4 通过 · 6 提示 · 0 需优化）**
- 商品列表·分类（`idx_products_cat`）、搜索（`idx_search_term`）、订单列表（`PRIMARY` 反向扫描）、商家看板（`idx_orders_status` 覆盖索引）、评价（`idx_reviews_product`）全部走索引
- 价格区间筛选是全表扫描，但表仅 40 行，报告判定「小表全扫，当前可接受」而不是报警
- 通过/提示的分布会随数据量上下浮动（优化器选择变），关键指标是**「需优化 = 0」**
- 会打印全部索引现状（18 张表的索引清单），改索引前先看清有什么

**晒图上传（`npm run test:upload`，12 项全通过）**
- 拒绝 SVG（内嵌脚本）、拒绝「PNG 内容声称 JPEG」、拒绝超过 3 张、拒绝超过 1.5MB、拒绝非 data URL
- 合法图片评价成功，返回 `/uploads/reviews/<随机名>.jpg`（不含原始文件名）
- 落盘后 HTTP 200 且 `content-type: image/jpeg`，详情页该评价能读到这张图，`withImage` 统计同步 +1
- 跑完自动清理：删评价、把订单行项 `reviewed` 改回 0、重算商品评分、删文件（可重复执行）

**验证码（`npm run test:captcha`，28~30 项全通过；集群模式下脚本未带 `REDIS_CLUSTER_NODES` 时会跳过 2 项 key 检查）**
- 图形码：签发返回 24 位随机 id 与 4 字符 SVG、有效期 300 秒、两次签发 id 不同
- 挑战：前 2 次密码错误不要求验证码，**第 3 次起要求**；不带码 428、码错 428、码对则继续走密码校验（返回 400 而不是 428）
- 一次性：同一张图用第二次返回「已过期」；输错 2 次后提示剩余次数，第 3 次作废且**输对也不能再用**
- 清零：连续失败后带正确码登录成功，紧接着不带码也能登录（证明失败计数已归零）
- 短信：返回 6 位码、60 秒内重发 429 且带 `Retry-After`、错 5 次作废、作废后正确码也无效
- 短信登录：未注册手机号同样能发码（不泄露注册状态）、登录即开户（`isNew=true`）、新用户落库、令牌可用、同一码不能重放
- 存储：key 落在 `jy:vc:` 命名空间；短信码用后 `exists=0 / pttl=-2`（确实在 Redis，且确实被删除）

**接口级（`npm run test:api`，45 项全通过）**：后台越权 403、用户不能自行发货、幂等下单只生成一笔、**SKU 库存为 1 时第二单被拦截**、SKU 库存不为负、**商品总库存 = 各 SKU 之和**、取消订单释放 SKU 库存、**同一商品不同 SKU 库存互不影响**、超时订单自动关闭并回滚、评价唯一、未完成订单不可评价、按 SKU 加购、移入收藏、**领券不可重复**、**用券后金额与落库一致**、**取消订单退券**、**未达门槛的券不可用**、`%` 搜索不再匹配全表、登录触发限流；售后链路：**申请后转退款中**、**重复申请被拒**、**拒绝后恢复原状态**、**撤销后关闭**、**同意后转已退款并回滚 SKU 库存**、**退款返还优惠券**、**未支付订单不可申请**、**普通用户看不到售后列表**；**搜索命中并置顶相关商品**、**多词搜索以耳机为首**、**发货生成运单与首节点**、**推进到签收自动完成订单**、**后台新建券/停发/恢复**、**部分退款按行实付分摊**、**部分退款只退该行数量**、**退完剩余后金额等于实付**。

---

## 十一、已知限制与后续方向

**架构层面**
- 限流默认内存驱动，**多实例部署必须设 `CACHE_DRIVER=redis`**，否则每个实例各算各的（配置项容易漏）
- 缓存已可走 Redis，但**搜索索引还在 MySQL 的 `search_terms` 表**，没有走 ES
- **订单不拆子单**：跨店订单由平台统一发货，商家无法只发自己那一半；要做拆单得引入子订单表、分别退款与分账
- 单库单表，未做分库分表；订单量上千万前不需要，但要知道这是下一步
- 前端为多页 + 哈希路由，未做 SSR/SEO，首屏依赖 JS 渲染

**功能层面**
- 支付与退款均为模拟实现（即时到账），未接入真实支付渠道与资金流水
- **没有分账与佣金结算**：商家看板只有营业额口径，没有平台抽佣、结算周期、提现
- 商家入驻只做「店铺名 + 简介 + 联系方式」，未做营业执照、品牌授权等资质材料上传与人工核验
- 退货物流单号（用户寄回）暂未回填，退货退款默认由商家在后台确认
- 物流节点靠后台手动推进，未对接快递公司接口
- 搜索用自建倒排索引，未做拼音纠错、热度统计与个性化排序
- **短信验证码是模拟发送**：只写服务端日志并在演示环境下发，未接短信服务商（接真实服务商需改 `deliver()`，并补「发送失败回滚额度」）
- **图形码是自绘 SVG**：答案在 SVG 文本里，脚本可正则提取（本项目测试即如此），只能拦脚本小子；要防打码平台需上行为验证码或风控
- **上传图片落本地磁盘**（`public/uploads/reviews/`）：没有接对象存储与 CDN，多实例部署时要挂共享卷；也没有清理策略，文件只增不减
- 上传只做了「类型 + 大小 + 数量」校验，没有内容审核（黄图/暴恐识别需接第三方审核服务）
- 店铺没有独立 storefront 表：店招信息由「商品 shop 文本 + merchant 表」聚合而来，没有店铺装修、关注/粉丝、优惠券打包这些能力
- 无 IP 黑名单与设备指纹：同一 IP 换号仍可继续尝试，只有「IP + 手机号」维度的失败计数与接口限流
- 未实现：积分体系、发票、多仓库存、消息通知、商家端消息中心
- SKU 规格目前是「颜色/存储」这类简单维度，未支持规格图片、SKU 级秒杀与 SKU 级活动价；商家上新也暂不支持自定义规格图

**工程层面**
- 压测都是**单机同机**（压测进程和应用抢同一台 CPU），真实容量会比这个数字高；也没做长时间稳定性测试（内存增长、连接泄漏需要跑几小时才看得出来）
- `EXPLAIN` 给的是**优化器估算**（rows 是预估值），不是实际执行耗时；要拿真实耗时得开 `slow_query_log` 或 performance_schema
- 备份与恢复演练都靠手工触发：没有定时任务（cron / systemd timer），也没有「每天自动备份 + 每周自动演练 + 失败告警」的闭环；备份只落在本机磁盘，没传到对象存储或异地，机器整机损坏时备份一起没了
- 恢复演练校验的是「行数与金额汇总」，不是逐行校验和：极少数行内容不同但汇总相同的偏差抓不到
- 未配置 HTTPS，证书需在 Nginx 或云负载均衡层补
- CI 配置已就绪（GitHub Actions 与 GitLab CI 各一套），推上远端后才会真正触发；跑在本机之外的环境前需确认 Runner 是 docker executor

**下一步建议**
1. **可观测性**：Prometheus + Grafana 面板、`/metrics` 埋点、5 条告警（磁盘、5xx 比例、连接数、P99、容器重启）——这是目前最大的缺口，没有它上面那些数字只能靠手动跑
2. **应用多副本 + 入口高可用**：两个实例 + nginx upstream + 健康检查摘除，再谈 keepalived / 云 LB
3. **备份闭环**：cron 定时备份 → 每周自动 `backup:verify` → 失败告警；备份传到对象存储（异地）
4. **拆子单 + 分账**：真要做多商家经营，这是绕不过去的一步（子订单、按店发货、按店退款、佣金结算）
5. 接真实支付与物流（需要商户资质与密钥）
6. 商品量到十万级后：搜索换 ES，前端上 SSR 解决首屏 SEO
7. 验证码接真实短信通道 + 行为验证码（含发送失败回滚额度、按天对账）
