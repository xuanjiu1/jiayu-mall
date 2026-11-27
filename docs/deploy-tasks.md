# 佳屿商城 · 部署任务清单

> 运维视角的施工进度表。每完成一步勾掉，卡住时先看该步的「验证点」。
> 未完成的事项不要跳到下一步——依赖链是「库 → 缓存 → 应用 → 入口」。
>
> 开始时间：2026-11-22 ｜ 记录人：___

---

## 0. 环境

| 角色 | 内网 IP | 公网 IP | 部署内容 |
|---|---|---|---|
| mall-node1 | `10.0.0.11` | <node1-eip> | app + nginx + MySQL 从 + Redis + 哨兵 |
| mall-node2 | `10.0.0.12` | <node2-eip> | app + nginx + MySQL 从 + Redis + 哨兵 |
| mall-node3 | `10.0.0.13` | 47.238.222.6 | MySQL 主 + Redis 从 + 哨兵 |
| harbor | `YOUR_REGISTRY_HOST` | <harbor-eip> | 镜像仓库（2C4G） |
| HaVip | `10.0.0.100` | EIP `<node1-eip>` | 对外唯一入口 |

关键参数：MySQL server-id `13/11/12`；库 `jiayu`；账号 `jiayu` / `jiayu_ro`；Redis 前缀 `jy:`。

---

### 初始账号（首次登录后请立即改密码）

| 角色 | 手机号 | 密码 | 入口 |
|---|---|---|---|
| 管理员 | 18800000000 | admin888 | `/admin/` |
| 商家 | 13900000001 | merchant888 | `/merchant/` |
| 买家 | 自行注册 | — | `/#/login` |

这些账号由 `server/seed-data.js` 写入。登录页上**不再提供「一键填充」按钮** ——
把管理员密码印在页面上，等于对任何能打开页面的人公开后台入口。

## 1. 已完成

- [x] 代码从「星购商城」更名为「佳屿商城」（`f588f40`），320 文件，自检 7/139/186 全过
- [x] nginx 拆为独立入口层 `deploy/nginx/`（编排名 `jiayu-nginx`，容器名 `nginx`）
- [x] 清理旧环境：删除全部旧容器 + `/data/mysql`、`/data/redis`、`/data/uploads`
- [x] 三台机器系统基线（hostname、时区、chrony、docker、swap）
- [x] Harbor 主机规格确认（2C4G / 中国香港 D / 与三台同网段）
- [x] Harbor 安装 + 代理项目 `dockerhub` + 业务项目 `jiayu`，三台配 insecure-registries 与日志轮转
- [x] MySQL：node3 主（server_id 13）、node1/2 从（11/12），GTID 复制四项全 Yes
- [x] Redis：node1 主、node2/3 从、三哨兵（`num-slaves:2`），主从切换演练通过
- [x] 应用：node1 构建推 Harbor（tag `9791c17`），两台 pull 同 digest，双机 healthy
- [x] 入口层：两台起 nginx，`peer=200` 双向，安全组补 3000（跨机 app 互访）
- [x] keepalived：HaVip + `chk_mall.sh`，VIP 单点持有、故障 8 秒内漂移、`nopreempt` 不回切
- [x] **HTTPS 上线（2026-11-23）**：阿里云 DV 证书部署两台，80 纯 301 / 443 TLS / 8081 探针独立，七条验证全过

## 2. 待上线：v3.1（扫码登录 / 首页改版 / 个人中心 / 后台功能）

**线上现状**：`example.com` 跑的是 tag `9791c17` 的镜像，只有基础商城 + HTTPS。
下面这些改动**只在本地工作区**（约 50 个文件），还没构建镜像、没推 Harbor、没部署。

### 2.1 本地已完成、线上没有的东西

| 模块 | 涉及文件 | 说明 |
|---|---|---|
| 扫码登录（后端） | `server/lib/qr-code.js`、`server/lib/qr-login.js`、`server/routes/qr.js`、`server/index.js` | 零依赖 QR 编码器（v1-10 / ECC M，用标准解码器验证 8/8 通过）+ Redis ticket 状态机（120s、一次性消费） |
| 扫码登录（前端） | `public/js/views/qr-confirm.js`、`public/js/views/login.js`、`public/js/api.js` | 登录页左扫码右表单；手机端确认页 `#/qr/:ticket` |
| 首页改版 | `public/index.html`、`public/css/shop.css`、`public/js/views/home.js`、`public/js/data/menu.js`、`public/js/app.js` | 淘宝式三段头部 + 四列首屏 + 圆形分类导航 + 分类弹层（77 组 / 528 词） |
| 移动端适配 | `public/css/shop.css` | 768 断点重写：分类 4 列短名、频道行左对齐、排序栏横滚、秒杀 2 列 |
| 秒杀商品 | `server/seed-data.js`、`server/routes/catalog.js` | 秒杀从 4 个补到 5 个（`seckillIds` 加 id=1） |
| 频道落地页 | `public/js/data/channels.js`、`public/js/views/channel.js`、`public/js/app.js`、`public/index.html` | 直播 / 国家补贴 / 企业采购 / 佳屿超市 / 次日达 各有真实页面（原来多数指向 `#/list` 或秒杀页） |
| 猜你喜欢整排 | `public/js/views/home.js`、`server/routes/catalog.js` | 推荐 20 个（5 列 ×4 排 / 2 列 ×10 排），并截到 10 的倍数保证最后一排不满的问题不再出现 |
| 运营标签 | `server/seed-data.js` | 按类目给商品补「次日达 / 以旧换新 / 冷链配送」等标签，否则频道页只有 1~2 个商品 |
| 帮助中心 | `public/js/data/help.js`、`public/js/views/help.js`、`public/js/app.js`、`public/index.html` | 页脚 11 个死链全部有了真实内容（购物流程 / 会员 / FAQ / 配送 / 售后 / 关于我们 / 联系我们） |
| 滚动吸顶 | `public/css/shop.css`、`public/js/app.js` | 滚过首屏后头部收成一条 76px 的搜索条，移动端只留 56px |
| 生产化清理 | `public/js/views/login.js`、`public/admin/*`、`public/merchant/*`、`public/index.html` | 删掉「技术演示」页脚说明、演示账号一键填充、验证码明文回显（改为仅本地调试可见） |
| 注册安全 | `server/routes/auth.js` | 注册补人机校验（原来完全不校验验证码）；默认昵称从「星友」（改名残留）改为「佳屿用户」 |
| 后台数据补齐 | `server/db/seed.js` | 种子商品补 `merchant_id`（原来全是 NULL，商家端什么都看不到）；新增 5 笔演示订单、2 张待处理售后、2 个额外商家（1 待审核 / 1 停用） |
| 后台分页兜底 | `public/merchant/merchant.js`、`public/admin/admin.js` | 数据入口统一 `normPager()`；看板深层字段用 `num()` 兜底，避免 `undefined / undefined 页` 与整页白屏 |
| 后台登录门 | `public/*/index.html`、`public/*/*.js` | 关闭浏览器自动填充（`autocomplete="off"` / `new-password`）并在显示登录门时清空输入；账号框支持用户名（`maxlength` 11→20） |
| 商品批量操作 | `public/merchant/merchant.js`、`server/routes/merchant.js`、`server/repo/merchant.js` | 多选 + 全选，批量上架 / 下架 / 改价；一律带 `merchant_id` 边界，改不到别家商品 |
| 库存中心 | 新增页 `#/stock`，`stock_logs` 表 | 概览（总数/低库存/缺货/库存总量）、按状态筛选、单个与批量补货、库存变动流水 |
| 店铺图标上传 | `server/lib/upload.js`、`server/db/{schema,init}.js` | `merchants.logo` 放宽到 255，新增 `/uploads/shops` 目录与 `POST /api/merchant/logo`；前端 canvas 压到 400×400 再提交 |
| 平台用户管理 | 新增页 `#/users`，`users.status` 字段 | 按角色/状态筛选、手机号脱敏、订单与消费统计、封禁/解封、重置随机密码；封禁后旧 token 立即失效 |
| 库存演示数据 | `server/seed-data.js` | 5 个商品改成低库存/缺货（4 低 1 缺），否则库存中心的预警筛选永远是空的 |
| 三端会话隔离 | `public/merchant/merchant.js`、`public/admin/admin.js` | 三端各用自己的 localStorage 键（`jy_token` / `jy_merchant_token` / `jy_admin_token`），管理端登录不再能免密打开商家工作台 |
| 登录标识 | `public/js/views/login.js` | 商城登录接受手机号或字母开头的内部账号；注册仍只收 11 位手机号 |
| 优惠券容错 | `public/admin/admin.js` | 券列表接口结构异常时兜底成数组，不再整页白屏 |
| 经营分析 A1 | `#/analytics`，`/api/merchant/analytics` | 7/30/90 天趋势、环比、客单价、退款率、热销 Top10；趋势图用 SVG 手绘，不引图表库 |
| 运费模板 A4 | `#/freight`，`freight_templates` 表 | 模板增删改、设默认、包邮门槛与适用地区；批量发货：订单多选 + 一次提交，逐单处理不回滚 |
| 评价回复 A5 | `#/reviews`，`reviews.merchant_reply` | 全部/待回复/已回复/差评筛选，回复公开显示在商品详情页 |
| 结算账单 A8 | `#/settlements`，`settlements` 表 | 按自然月归集成交/退款/应结，支持月度明细下钻 |
| 数据报表 B4 | `#/reports`，`/api/admin/reports` | 日期区间、GMV/订单/客单价/退款率、趋势、类目占比、商家排行、导出 CSV |
| 操作审计 B7 | `#/audit`，`audit_logs` 表，`lib/audit.js` | 记 20 类写操作（改价、发货、退款、审核、封禁、券、库存、评价、运费），按大类分组筛选 |
| 移动端底部导航 | `public/js/app.js`、`public/css/shop.css` | 渲染完成后再复位滚动（真机上会停在页脚）；触摸设备用 pointerup 主动导航，避免第一次点按被滚动惯性吞掉；点当前 tab 回顶 |
| 个人中心重构 | `public/js/views/user.js`、`public/css/shop.css`、`public/js/app.js` | 手机端内页顶栏（返回 + 标题）、头像网格布局、功能九宫格；收藏/优惠券/地址/资料拆成独立路由 `#/user/fav` 等，可刷新可分享 |
| 头像上传 | `server/lib/upload.js`、`server/routes/auth.js`、`server/db/{schema,init}.js` | 内置 12 款 emoji + 上传照片（压到 240×240）；`users.avatar` 放宽到 255 存图片路径，老库启动自动 ALTER |
| 趋势图统一 | `public/js/chart.js`、`merchant.js`、`admin.js` | 商家端与平台端共用一套：≤10 个点画柱状、长周期画折线，Y 轴整刻度 + 悬停浮层；不再两处各写一份 |
| 列表分页 | `public/js/views/list.js`、`public/css/shop.css` | 每页 20 件（2/4/5 列都能排满）、补页码与「第 x / y 页」、落单卡片跨两列 |
| 购物车与售后 | `public/js/views/cart.js`、`orders.js` | 数量控件重排、结算条分两行、评价与退款弹窗；后端接口本就有，这次只修前端布局与竞态 |
| 上传目录持久化 | `docker-compose.yml`、`deploy/ha/docker-compose.app.yml`、`.dockerignore` | 单机形态用命名卷 `uploads-data`；**双机形态下被 app.yml 的 bind mount `/data/uploads` 覆盖**（同一 target，后者胜）。两种形态都不会因重建容器丢图 |

### 2.2 上线步骤（下次接着做）

```bash
# 1) 本地：先提交并推送（工作区约 50 个文件）
git add -A && git commit -m "..." && git push

# 2) node1：拉代码、构建、推 Harbor（tag 用新 commit sha，别用 latest）
#    ⚠️ 部署目录是 /opt/jiayu（不是 /data/jiayu）
cd /opt/jiayu && git pull
SHA=$(git rev-parse --short HEAD)
docker build --build-arg BASE_IMAGE=docker.io/library/node:22-alpine \
  -t YOUR_REGISTRY/jiayu/jiayu-mall:$SHA .
docker push YOUR_REGISTRY/jiayu/jiayu-mall:$SHA

# 3) node2：拉同一 digest
docker pull YOUR_REGISTRY/jiayu/jiayu-mall:$SHA

# 4) 两台：改 .env 的 APP_IMAGE 为新 sha，重建 app
#    ⚠️ 必须叠加三个文件 + --no-deps。只用根 compose 会导致 app 去连
#       compose 内置的 mysql（MYSQL_HOST=mysql），而真实库在宿主机 IP 上，
#       现象是 "getaddrinfo ENOTFOUND mysql" 反复重启。
docker compose -f docker-compose.yml \
               -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml \
               up -d --no-deps app
#    不要用 docker restart：restart 不会应用新的镜像 tag 与环境变量。
#    双机形态还要在各自 .env 里配对端地址，否则图片会轮流 404：
#      node1 → UPLOADS_PEER=http://10.0.0.12:3000
#      node2 → UPLOADS_PEER=http://10.0.0.11:3000

# 5) 两台：让入口层重新加载配置
#    ⚠️ 必须 restart，不能用 nginx -s reload。
#    nginx.conf 是**单文件挂载**（../nginx.conf:/etc/nginx/conf.d/default.conf）。
#    git pull 用「rename 覆盖」更新文件 → inode 变了，容器里那条挂载还指着旧 inode，
#    reload 读到的仍是旧内容（而且 nginx -t 会正常通过，看起来"已生效"）。
#    restart 会在启动时重新解析挂载路径，才真正拿到新文件。
docker restart nginx

# 6) 验证
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml ps
curl -s https://example.com/api/health/ready          # 应 403（对外保护，正常）
docker exec jiayu-app-1 wget -qO- http://127.0.0.1:3000/api/health/ready | head -c 300
docker exec jiayu-app-1 ls -ld /app/public/uploads             # 应指向 /data/uploads，owner 1000
curl -sI https://example.com/css/shop.css | grep -i cache-control   # 应为 no-cache
```

上线后第一件事：登录后在「个人中心 → 账户资料」传一张头像，再用上面第 4 步的命令重建一次 app，
确认头像还在 —— 这是验证上传目录持久化生效最直接的办法。

### 2.3 三个必须注意的点

1. **种子数据要不要重灌**。这一版 `seed.js` / `seed-data.js` 一共改了 5 处：秒杀补到 5 个、按类目补运营标签、商品补 `merchant_id`、新增 5 笔演示订单 + 2 张待处理售后 + 2 个额外商家、5 个商品改低库存。这些只在 `npm run reset`（清库重建）时写库。

   - **线上现在是演示站、没有真实用户数据 → 直接 `npm run reset` 最省事**；
   - 若已有真实数据，只补秒杀和标签（注意表名是 `products`，不是 `product`；`tags` 是 LONGTEXT，用 JSON 函数前要 CAST）：

   ```sql
   UPDATE products SET seckill_price = 2999, seckill_stock = 120, seckill_sold = 0 WHERE id = 1;

   UPDATE products
      SET tags = JSON_ARRAY_APPEND(CAST(tags AS JSON), '$', '次日达')
    WHERE category_id IN (1, 3, 4, 5, 8)
      AND JSON_SEARCH(CAST(tags AS JSON), 'one', '次日达') IS NULL;
   ```

   但**商家端仍会是空的**：商品 `merchant_id` 为 NULL 时工作台看不到任何商品，这部分只能 reset 或手工 UPDATE 指定归属。

2. **新字段自动迁移，不用手工执行**。`users.avatar` 从 `VARCHAR(16)` 放宽到 255 由 `server/db/init.js` 在应用启动时完成，日志里会出现 `[db] users.avatar 已放宽到 255`。没看到这行说明迁移没跑到，要去查启动日志。

3. **二维码地址自动跟随域名**。`originOf()` 取 `req.protocol + host`，nginx 已配 `proxy_set_header Host $host` 和 `X-Forwarded-Proto`，所以线上生成的码是 `https://example.com/#/qr/xxx`，不需要手工指定。要强制固定再加 `PUBLIC_ORIGIN` 环境变量。

### 2.4 首次上线后发现并修复的两个问题（2026-11-25）

上线（`417b11f`）后验收时暴露了两个**只在双机 + 读写分离环境下才会出现**的问题，已在本版修复。

**① 注册报「服务器开小差了」，但账号其实建成了；地址保存后列表里没有**

根因是读写分离下的「写后立即读」：写走 node3 主库，紧接着的 SELECT 按默认规则走从库，
而从库的 binlog 还没应用那条新记录，于是：

```
register:  INSERT(主库) ✅ → findById(从库) 返回 undefined → user.id 抛 TypeError → 500
addresses: INSERT(主库) ✅ → getAddressById(从库) 返回 undefined → 前端拿不到新地址
```

修复分两层（`server/db/index.js` + `server/index.js` + `routes/auth.js` + `routes/addresses.js`）：

- **请求级「已写过」标记**（`AsyncLocalStorage`）：`app.use('/api', db.requestScope())` 给每个请求开作用域；
  `exec()` 遇到非只读语句就 `markWrote()`，`beginTransaction()` 同样标记；
  标记为真之后，同一请求内的 SELECT 一律走主库。这样以后新写的接口不会重踩这个坑，不用逐个标注。
- **`ex.primary` 显式兜底**：地址列表/单条（前端保存后会立刻重新拉一次，属于**新请求**，
  不带标记）和注册/改资料的两次回读，直接用 `ex.primary` 强制读主库。

验证方式（不连真库，桩掉连接池）：纯读请求 → 从库 1 次；写后读 → 两次都落主库；请求外（定时任务）→ 仍走从库。

**② `cache-control` 一直是 `max-age=3600`，改了 `expires -1` 没生效**

不是配置写错，也不是命令错，是**单文件 bind mount 遇上 `git pull`**：
git 用「写临时文件 + rename 覆盖」更新文件，inode 变了，容器里那条挂载还指着旧 inode。
`nginx -s reload` 让 nginx 重读文件，读到的仍是旧内容，且 `nginx -t` 会正常通过 —— 看起来"已生效"。

修法：`docker restart nginx`（启动时重新解析挂载路径）。同类风险的文件还有
`deploy/ha/upstream.conf`、`deploy/mysql/source.cnf` / `replica.cnf`。
规则：**凡是 git 改过的挂载文件，一律 restart 容器，不要只 reload。**
长期解法是改成目录挂载（`../nginx-conf:/etc/nginx/conf.d`），文件怎么换都能读到。

### 2.5 本地测不出来、只在线上出现的环境差异（本轮一并修复）

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| ① | 头像/店铺图标/晒图**随机破图**，刷新前后不一样 | 两台上传目录不共享，而 nginx 的 upstream 是两台轮询：文件写在 A，图片请求轮到 B | `server/lib/uploads-serve.js` 的 `withPeerFallback`：本机没有就向 `UPLOADS_PEER` 取一次（两台各填**对方**内网地址） |
| ② | 评价晒多张图时报错，浏览器看到 413 | `deploy/nginx.conf` 的 `client_max_body_size 2m` 小于 `/api/reviews` 的 6mb；两张 1MB 图转 base64 就超 | 上限改为 `8m` |
| ③ | `docker logs` 里时间差 8 小时 | nginx 容器没设时区，日志走 UTC | `deploy/nginx/docker-compose.yml` 增加 `TZ: Asia/Shanghai` |

同时核对过、**确认没有问题**的：时区（应用与 MySQL 都是 +08）、商品图（打进镜像，两台一致）、
上传目录权限（两台都是 `1000:1000`）、证书域名、二维码地址、CSS/JS 协商缓存。

**短信验证码是设计如此的，不是 bug**：`server/lib/verify-code.js` 里
`SMS_ECHO` 在 `NODE_ENV=production` 下默认关闭，避免任何人拿到他人手机号的验证码直接登录。
演示「短信登录」时临时在 `.env` 加 `SMS_ECHO=1` 重启 app，演示完**必须删掉**。

> 前端（`public/js/views/login.js`）已改为「服务端回传 `devCode` 就显示」，
> 不再按 `location.hostname` 判断——旧写法在正式域名下永远走 else 分支，等于短信登录不可用。
> 安全性不变：不开 `SMS_ECHO` 时服务端根本不回传这个字段。

> **公网环境打开 `SMS_ECHO` 必须同时配 `SMS_ECHO_PHONES` 白名单**：
> 否则任何人都能对任意手机号（包括管理员 `18800000000`）要验证码并拿到明文，
> 再走短信登录接口直接接管账号——整套鉴权形同虚设。
> `.env` 写法：`SMS_ECHO=1` + `SMS_ECHO_PHONES=13800138000,13900139000`。

### 2.6 安全自查结论（2026-11-25）

| 项 | 结论 |
|---|---|
| SQL 注入 | ✅ 全部参数化；动态部分只有 `?` 占位符、`ORDER BY` 走白名单（`ORDER_BY`）、`IN (?,?,?)` 由 `id` 数组生成 |
| 越权（IDOR） | ✅ 订单/地址/购物车/退款都按 `req.user.id` 过滤；商家接口用 `req.merchant.id`；后台 `router.use(requireAdmin)` |
| XSS | ✅ 用户可控文本（评价、店铺名、昵称）渲染前都过 `esc()` |
| 令牌伪造 | ✅ HMAC-SHA256 + `timingSafeEqual`；封禁状态每次请求校验；生产环境漏配 `MALL_SECRET` 时**拒绝启动** |
| 上传 | ✅ MIME 白名单 + 文件头魔数 + 体积上限 + 服务端生成文件名；读取侧有路径穿越校验 |
| 二维码 | ✅ ticket 为 `randomBytes(24)`（192 位），120 秒过期、一次性消费 |
| 调试接口 | ✅ 服务端无 `/_debug` 之类入口（只在本地 mock 中存在） |
| **验证码回传** | ⚠️ **唯一的高危项**，见下 |

**高危项：`SMS_ECHO=1` + 无白名单 = 任意账号接管。**
`POST /api/auth/sms-code` 会返回明文验证码，`POST /api/auth/login-sms` 可用它登录任意手机号。
已修复：新增 `SMS_ECHO_PHONES` 白名单，只有名单内号码回传（`server/lib/verify-code.js` 的
`echoAllowed()`），其余号码照常走"验证码已发送"。

**中低危 / 已知取舍（暂不处理）**

- 令牌存 `localStorage`、有效期 7 天、无吊销机制：XSS 一旦成功即可长期冒用。生产应改 httpOnly Cookie + 刷新令牌。
- 二维码地址由请求 `Host` 推导（`originOf()`），伪造 Host 可让二维码指向别的域名。需要攻击者先能控制 Host 头，属低危。
- 限流按 IP 计数，同一出口 IP 的用户会互相影响（NAT 环境）；反向也会被大流量稀释。
- 演示账号 `jiayu/123456`、`18800000000/admin888` 是弱口令且写在种子数据里，正式对外前必须删除或改密。

### 2.7 验证码投递改走邮件（替代短信）

国内短信通道需要企业实名 + 签名 + 模板报备，个人申请不到，所以验证码改成**邮件投递**：
`server/lib/mailer.js` 是一个零依赖的最小 SMTP 客户端（EHLO → STARTTLS → AUTH LOGIN → MAIL FROM → RCPT TO → DATA），
调用点在 `server/lib/verify-code.js` 的 `deliver()`，业务层（限额、校验、过期）完全没动。

不配置时行为和原来一致：只把验证码打进 `docker logs`。

**配置（两台 `.env` 都要）**，以 QQ 邮箱为例：

```bash
SMTP_HOST=smtp.qq.com
SMTP_PORT=465
SMTP_SECURE=1
SMTP_USER=12345678@qq.com
SMTP_PASS=xxxxxxxxxxxxxxxx      # QQ 邮箱的"授权码"，不是登录密码
SMTP_FROM=12345678@qq.com
SMS_MAIL_TO=12345678@qq.com     # 收件人，可逗号分隔多个
```

| 邮箱 | SMTP_HOST | 端口 | 密码用 |
|---|---|---|---|
| QQ | `smtp.qq.com` | 465 | 设置→账户→开启 SMTP 后得到的**授权码** |
| 163 | `smtp.163.com` | 465 | 同上，授权码 |
| 企业微信/腾讯企业邮 | `smtp.exmail.qq.com` | 465 | 邮箱密码或客户端专用密码 |
| Gmail | `smtp.gmail.com` | 465 | 应用专用密码（需开两步验证） |

**验证方式**：登录页点「获取验证码」→ 看 `docker logs jiayu-app-1 | grep sms`：

- `[sms] 邮件已发送 → xxx@qq.com`：投递成功，去邮箱收
- `[sms] 邮件发送失败（...）`：会同时打印失败原因，本次降级为写日志

**已知边界**

- 多收件人是**同一封信**群发（收件人互相可见），演示场景够用；正式产品应一人一封。
- 邮件里带手机号后四位，方便一个邮箱区分多个演示账号。
- 邮件通道和 `SMS_ECHO` 是两条独立路径：前者真发信，后者把码显示在页面上。
  **有了邮件就不需要再开 `SMS_ECHO`**。
- 邮件没有「送达回执」：SMTP 250 只代表对方服务器收下了，进不进收件箱无法保证（垃圾箱先看一眼）。

---

## 3. 进行中

- [x] **镜像上线**（第 2.2 节）—— 已上线 `63bcb99`，node1/node2 均 healthy，公网 200
- [x] **三端功能验收**（在真实库上走一遍）—— 已在 `63bcb99` 上验完
  - 买家：扫码登录 → 浏览 → 加购 → 下单 → 支付 → 确认收货 → 评价 → 申请退款
  - 商家：看板 → 发货 → 评价回复 → 运费模板 → 库存补货
  - 管理员：商家审核 → 用户封禁 → 数据报表 → 操作日志
- [ ] **备份演练**（node3：`npm run backup` + `npm run backup:verify`）
  —— 至今唯一没验证过的运维能力，出问题前必须先跑一次

---

## 4. 后续（不阻塞当前版本）

| # | 步骤 | 在哪 | 命令要点 | 验证点 |
|---|---|---|---|---|
| 1 | 证书续期提醒 | 日历 | 2027-01-19 起可续（到期 2027-02-19） | 见 `docs/https.md` 第六节 |
| 2 | Harbor 生产化 | harbor | 上 HTTPS + 不可变 tag + 扫描门禁 | 见本文第 5.1 节 |

> 上线与验收见第 3 节；基础设施施工段（库 → 缓存 → 应用 → 入口 → TLS）已全部打通，原表的第 3~15 步已勾掉。

---

## 5. 镜像仓库（Harbor）

| 项 | 当前决定 |
|---|---|
| 主机 | `YOUR_REGISTRY_HOST`（2C4G，40G 系统盘） |
| 访问方式 | **内网 IP + HTTP:80** |
| `hostname` | `YOUR_REGISTRY_HOST`（决定镜像名前缀） |
| 客户端 | node1 / node2 配 `insecure-registries` |
| 镜像命名 | `YOUR_REGISTRY/jiayu/jiayu-mall:<git-sha>` |

### 5.1 后续：换域名 + HTTPS（刻意保留为练习项）

现在用 IP 是为了少一层变量。等业务跑通后，**故意做一次「仓库地址迁移」**，完整走一遍真实运维会遇到的事：

| 阶段 | 要做的事 | 练习点 |
|---|---|---|
| ① 准备 | DNS 加 `harbor.example.com` → 内网 IP；四台写 `/etc/hosts` 兜底 | 内外网 DNS 差异 |
| ② 证书 | 申请证书（内网可用自签），配置 `https.port: 443` + `certificate`/`private_key` | 自签证书与 CA 信任 |
| ③ 重装 | `./prepare` → `./install.sh`（Harbor 不允许热改 hostname/https） | 有状态服务重装的顺序与回滚 |
| ④ 迁移镜像 | 旧地址 `docker pull` → 新地址 `docker tag` → `docker push` | 镜像命名与仓库地址强绑定 |
| ⑤ 客户端切换 | 改 `insecure-registries` 或信任 CA → `systemctl restart docker` | 重启 docker 会重启所有容器 |
| ⑥ 验证 | 两台 `docker pull harbor.example.com/jiayu/...` | 证书链、SNI、DNS |

⚠️ 为什么必须「重装」而不是改配置：Harbor 的 `hostname` 会写进生成的 `common/config/registry/config.yml`、
`core` 的环境变量和镜像名，`prepare` 只重新生成配置，已在运行的容器与已推送的镜像名不会自动跟着变。

⚠️ 迁移会影响线上：两台部署机在切换窗口内拉不到镜像。正确做法是**先推新地址、再切客户端**，
中间保留旧地址可用，切换完成后观察一次发布再删旧仓库。

---

## 6. 交接前检查清单

```
[ ] 四台都能互相 ping 通，安全组无遗漏
[ ] MySQL：server_id 13/11/12、GTID ON、从库 IO/SQL=Yes
[ ] Redis：1 主 2 从 + 3 哨兵，num-slaves=2 / num-other-sentinels=2
[ ] 应用：两台 healthy，topology=sentinel、nodes=3、db=ok
[ ] 入口：VIP 只在一台；80 返 301、443 返 200
[ ] TLS：Verify return code 0（链完整），有效期未过期
[ ] 暴露面：8081 外网不可达，/api/health* 公网返 403
[ ] keepalived：chk_mall 打 8081/readyz，reload 前后 VIP 未漂
[ ] 切换演练：停 nginx → 8 秒内漂移 → 恢复不回切
[ ] 镜像仓库：两台能 pull，镜像 tag 用 git sha
[ ] 备份：能导出并可恢复（backup:verify）
[ ] .env 四台权限 600，且不在 Git 里
[ ] Runbook 已交接：新人照文档能重建
```

---

## 7. 决策记录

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
| 入口变更方式 | 先 `compose run --rm --no-deps nginx nginx -t`，再 `up -d` | 一次性容器验证新配置，线上仍用旧容器服务，失败不影响用户 | — |
| keepalived 变更 | `reload` 而非 `restart` | restart 释放 VIP 闪断 1~3 秒；reload 原地重载不摘 VIP | — |
| 变更顺序 | 先备后主（backup → master） | 出错时 VIP 不动，用户无感 | — |
| 探针端口 | 8081 只发布到 `127.0.0.1` | 探针不在公网路径上，且不走 TLS 无需 `-k` 跳证书校验 | 接入 SLB 健康检查后重评 |
| 分页字段兜底 | 数据入口统一 `normPager()`，不在模板里写 `|| 1` | 一个接口漏字段就会打出 `undefined / undefined 页`，且 `page-1` 变 NaN 让翻页失效；入口收口一次，下游永远安全 | — |
| 后台登录表单 | `autocomplete="off"` + 显示登录门时清空 | 浏览器按 domain 记住凭据，同域登录过前台就会把账号密码填进后台登录门，观感像代码写死了密码 | 真接 SSO 后不再需要 |
| 演示数据 | 种子订单/售后随商品一起灌 | 只有商品没有订单时，发货、同意退款、商家审核这些动作全都没东西可点，验收走不完 | 生产环境关掉 seed |
| 库存改动方式 | 补货 = 把库存设成目标值，不走「加 N」 | 目标值幂等：网络重试或重复点击不会把库存叠上去；同时落一条 `stock_logs`，改库存永远有痕迹 | 接 WMS 后改为单据驱动 |
| 批量操作边界 | 每条 SQL 都带 `merchant_id`，字段走白名单分支 | 前端传的 ids 可能混进别家商品；拼字段名会直接变成注入面 | — |
| 店铺 logo 形态 | emoji 与图片路径共用一列（255），只接受 `/uploads/shops/` 前缀 | 只为两个字符的场景加一张表不划算；限定前缀避免外链注入 | 有多图需求时拆 `shop_assets` 表 |
| 封禁实现 | `users.status` + 鉴权中间件每次查库校验 | 令牌是无状态 7 天有效，只在登录接口拦不够——已被封的账号拿旧 token 仍能下单 | 上 Redis 后改令牌撤销列表 |
| 会话存储 | 三端各自独立的 localStorage 键 | 共用 `jy_token` 时，管理端登录后打开商家端会直接进工作台，等于跨端免密；三个角色边界本该各自独立 | 接统一 SSO 后改单点登录 + 角色路由 |
| 登录后跳转 | 商城登录后留在前台，不再自动跳后台 | 会话隔离后跳过去立刻撞上那边的登录门，用户刚看到「登录成功」又被要求登录，只会以为失败 | 做「一键切换端」时用显式入口 + 二次确认 |
| 登录标识 | 手机号或字母账号，注册只收手机号 | 种子里的运营账号是字母（jiayu），后端早就能认，前端写死手机号正则把它们挡在门外 | 正式环境可关闭字母账号 |
| 图表实现 | SVG 手绘 + viewBox 拉伸，不引图表库 | 项目依赖只有 express/mysql2/redis，为两张折线图引入 200KB 图表包不划算 | 图表类型变多时改 ECharts |
| 批量发货策略 | 逐单处理，不做大事务 | 单笔失败（快递接口抖动、状态不符）不该把其他单的成功回滚；失败原因逐条返回给商家 | 接电子面单后改为批量下单接口 |
| 补货/结算口径 | 补货设目标值；结算按自然月归集 | 目标值幂等；按月归集与财务对账口径一致，不用额外跑定时任务生成账单 | 接财务系统后改为单据驱动 |
| 审计写入 | 独立 try/catch，失败只打日志 | 审计不能把业务带崩；但也不能静默丢，日志里留 warn 便于告警 | 上 ELK 后改异步投递 |
