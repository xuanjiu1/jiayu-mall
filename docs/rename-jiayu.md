# 佳屿商城 · 改名交付说明

> 开发交付 → 运维接手时的交接单。本文回答三个问题：**改了什么、没改什么、为什么**。
> 对照版本：星购商城 `5fd7677`（存档包 `xinggou-5fd7677.zip`）。

---

## 一、交付摘要

| 项 | 值 |
|---|---|
| 产品名 | 佳屿商城（英文标识 `JIAYU MALL`） |
| 包名 | `jiayu-mall` |
| 来源版本 | 星购商城 `5fd7677` |
| 功能变更 | **无**。纯改名，业务逻辑与接口契约完全一致 |
| 自检结果 | `check:arch` 7/7、`test:unit` 139/139、`check:deploy` 182/182 |

**一句话**：这是同一个系统换了品牌与标识，不是新功能版本。

## 二、改了什么

| 层 | 改动 | 影响面 |
|---|---|---|
| 品牌文案 | 星购 → 佳屿；`STAR MALL` → `JIAYU MALL` | 页面标题、导航、页脚、首页轮播文案、README、文档 |
| 包名 | `xinggou-mall` → `jiayu-mall` | `package.json`、`package-lock.json`、镜像名 |
| 部署目录 | `/opt/xinggou` → `/opt/jiayu` | 所有部署命令与 systemd 单元 |
| 容器名前缀 | `xinggou-app-1` → `jiayu-app-1` | `docker-compose.yml` 增加 `name: jiayu` |
| 服务单元 | `deploy/xinggou.service` → `deploy/jiayu.service` | systemd 部署方式 |
| 数据库名 | `xinggou` → **`jiayu`** | `.env`、账号、主从 |
| 数据库账号 | `xinggou` / `xinggou_ro` → `jiayu` / `jiayu_ro` | 应用连接串 |
| Redis 前缀 | `xg:` → `jy:` | 所有缓存 key、验证码 key、限流 key |
| 前端存储键 | `xg_token` / `xg_user` / `xg_checkout` / `xg_client_token` → `jy_*` | 浏览器 localStorage |
| 哨兵名测试夹具 | `xg-master` → `jy-master` | 单测 |

共改写 64 个文本文件，163 个二进制（图片）未动。

## 三、没改什么（有意保留）

| 保留项 | 原因 |
|---|---|
| 商家名「星耀官方旗舰店」 | 它是**平台上的一个商家**，不是平台本身。改平台名不该连带改商家品牌 |
| 上游名 `mall_app`、哨兵名 `mall-master` | 通用名，与品牌无关；改了要同步动哨兵与 nginx，收益为零 |
| 表结构、接口路径、字段名 | 纯改名，不动契约，前端后端都不需要改代码 |
| 演示账号与密码 | 便于对照原文档（`13800138000/123456` 等） |
| 商品数据与图片 | 166 张商品图沿用，属于演示素材 |

## 四、不兼容变更（运维务必知道）

这四项**无法平滑迁移**，必须按新值配置：

| # | 项 | 后果 | 处理 |
|---|---|---|---|
| 1 | **数据库名变了** | 旧库叫 `xinggou`，新代码连 `jiayu` | 新建 `jiayu` 库 + 新账号，或导入时改 dump 里的库名 |
| 2 | **Redis 前缀变了** | 旧 `xg:*` 缓存不会被命中 | 天然冷启动，无需清理；确认旧 key 可以留着自然过期 |
| 3 | **前端存储键变了** | 已登录用户会变成未登录 | 正常现象，重新登录即可 |
| 4 | **部署目录/容器名变了** | 旧命令 `docker exec xinggou-app-1` 失效 | 统一改用 `jiayu-*` |

> 旧库 `xinggou` **不删除、不改动**，保留作回滚点。确认新站稳定后再人工清理。

## 五、运维接手要做的差异（相对星购那套流程）

```bash
# ① 代码
mkdir -p /opt && cd /opt
git clone <仓库地址> jiayu          # 目录必须是 jiayu，docker compose 项目名取它

# ② 数据库（新建库与新账号，不动旧库）
docker exec -i mysql mysql -uroot -p'***' <<'SQL'
CREATE DATABASE IF NOT EXISTS jiayu DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'jiayu'@'%'    IDENTIFIED BY 'CHANGE_ME_APP';
GRANT ALL PRIVILEGES ON jiayu.* TO 'jiayu'@'%';
CREATE USER IF NOT EXISTS 'jiayu_ro'@'%' IDENTIFIED BY 'CHANGE_ME_RO';
GRANT SELECT ON jiayu.* TO 'jiayu_ro'@'%';
FLUSH PRIVILEGES;
SQL

# ③ 应用配置
cd /opt/jiayu
cp deploy/ha/env.ha.example .env
#   把 MYSQL_DATABASE / MYSQL_USER / MYSQL_READ_USER 改成 jiayu / jiayu_ro
#   REDIS_PREFIX 默认已是 jy:

# ④ 建表 + 种子（首次启动自动完成，无需手工导数据）
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
  -f deploy/ha/docker-compose.app.yml up -d --no-deps app
  # 入口层另起：cd deploy/nginx && docker compose up -d

# ⑤ 验证
curl -s http://<内网IP>:3000/api/health/ready
#   期望 products:40、db:ok、replica:ok、topology:sentinel、nodes:3
```

> 种子数据由 `server/db/init.js` 在空库时自动写入：40 件商品、9 个商家、券模板。
> **不要**再导星购的 dump，那会把旧品牌名和旧订单带进来。

## 六、验收要点（改名后必须确认）

| 检查 | 期望 |
|---|---|
| 页面标题与页脚 | 显示「佳屿商城」/ `JIAYU MALL` |
| 三端登录 | 买家/商家/管理员均可登录（账号密码不变） |
| 商品与商家 | 40 件商品、9 个商家（种子数据） |
| 缓存 key 前缀 | `redis-cli --scan --pattern 'jy:*'` 有输出，`xg:*` 无新增 |
| 健康检查 | `topology:sentinel`、`nodes:3`、`products:40` |
| 无残留旧标识 | 页面源码里搜不到「星购」 |

## 七、回滚方案

| 场景 | 做法 |
|---|---|
| 新站有问题 | 停 `jiayu` 容器，回到星购环境（旧代码与旧库都未改动） |
| 代码层回滚 | 存档包 `xinggou-5fd7677.zip` 解压即可运行 |
| 数据回滚 | 旧库 `xinggou` 数据完整，未执行任何 DDL/DML |
