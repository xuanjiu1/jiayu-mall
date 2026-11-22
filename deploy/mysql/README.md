# MySQL 8.4 主从（台 3 主库 + 台 1/2 从库）

配合 `deploy/ha/` 的双机入口与 `deploy/redis/` 的集群使用。**本文补的是原来缺的那一块：数据库层怎么摆。**

```
         ┌──────────── 台 1 (192.168.1.11) ────────────┐
  写 ────┼──► 台 3 主库                                  │
         │    192.168.1.13:3306                         │
  读 ────┼──► 台 1 从库 192.168.1.11:3306（本机，延迟小）│
         └──────────────────────────────────────────────┘
         └──────────── 台 2 (192.168.1.12) ────────────┘
  写 ────┼──► 台 3 主库
  读 ────┼──► 台 2 从库 192.168.1.12:3306
```

## 一、为什么主库放台 3

台 1/2 跑 nginx + app + keepalived，是**入口层**；主库放第三台，避免"入口机器挂了顺带把库带走"。

代价要说清楚：**台 3 的 MySQL 是写单点**，没有做 MHA / orchestrator 自动切换。
真要主库高可用，得上云数据库 RDS（自带主备切换）或 MGR，两者都超出本项目范围。
当前策略是"主库挂了，人工把一台从库提主"——所以本文最后有提主步骤，别只做备份不做演练。

## 二、三台的容器化方式（都用 docker，不装裸库）

官方镜像 + 各挂一份 cnf，配置跟着仓库走，不手改 `/etc/my.cnf`：

| 机器 | `deploy/mysql/` 里的 cnf | server-id |
|---|---|---|
| 台 1（从） | `replica.cnf`（改 `server-id=11`） | 11 |
| 台 2（从） | `replica.cnf`（改 `server-id=12`） | 12 |
| 台 3（主） | `source.cnf`（`server-id=13`） | 13 |

**server-id 三台必须不同**，重了会静默拒绝复制（错误码 1236 / 1593 都不直观）。

```bash
# 台 3（主）
docker run -d --name mysql --restart=always \
  -p 3306:3306 \
  -v /data/mysql:/var/lib/mysql \
  -v /root/jiayu/deploy/mysql/source.cnf:/etc/mysql/conf.d/zz-ha.cnf:ro \
  -e MYSQL_ROOT_PASSWORD='换成强密码' \
  -e MYSQL_DATABASE=jiayu \
  mysql:8.4

# 台 1 / 台 2（从）：同一个命令，把 source.cnf 换成 replica.cnf
```

`zz-` 前缀是为了排在镜像自带的 `my.cnf` 之后加载，后者会覆盖前者。

安全组：**3306 只放通 VPC 内网网段**（192.168.1.0/24），绝不对 0.0.0.0/0 开。

## 三、主库侧：建账号（只在台 3 做一次）

```sql
-- 业务账号（读写）
CREATE USER 'jiayu'@'%' IDENTIFIED BY '业务密码';
GRANT ALL PRIVILEGES ON jiayu.* TO 'jiayu'@'%';

-- 只读账号：读路由会把 SELECT 发到从库，这个账号给写权限就等于把写漏到从库
CREATE USER 'jiayu_ro'@'%' IDENTIFIED BY '只读密码';
GRANT SELECT ON jiayu.* TO 'jiayu_ro'@'%';

-- 复制账号（只允许内网来源）
CREATE USER 'repl'@'192.168.1.%' IDENTIFIED BY '复制密码';
GRANT REPLICATION SLAVE ON *.* TO 'repl'@'192.168.1.%';
```

两个业务账号**都建在主库**，靠复制自动同步到从库——不要分别去从库手工建，
否则主从切换后账号密码会不一致，接入方莫名其妙连不上。

## 四、先让主库有表和数据

表结构与种子由 `server/db/init.js` 在应用启动时幂等创建（`CREATE TABLE IF NOT EXISTS` + `ensureColumn`），
所以**不需要手工执行 SQL 文件**。在台 3 上把应用起一次即可：

```bash
cd /root/jiayu
MYSQL_HOST=127.0.0.1 CACHE_DRIVER=memory node server/index.js
# 看到 "服务已就绪" 或访问 /api/health/ready 返回 200 后 Ctrl-C
```

顺序很重要：**先有数据再做全量同步**，否则从库同步过来的是一致但空白的库，
后面还要手工补种子。

## 五、全量同步（台 3 → 台 1/2）

```bash
# ① 台 3 导出（--set-gtid-purged=ON 让 GTID 位点一起带过去，后面才能 AUTO_POSITION）
mysqldump -uroot -p'root密码' --single-transaction --set-gtid-purged=ON \
  --routines --events --triggers jiayu | gzip > /root/jiayu.sql.gz

# ② 传到台 1（台 2 同样）
scp /root/jiayu.sql.gz root@192.168.1.11:/root/

# ③ 台 1 导入
gunzip -c /root/jiayu.sql.gz | mysql -uroot -p'root密码'

# ④ 导完立刻把 dump 删掉：里面有业务数据，别在机器上留着
shred -u /root/jiayu.sql.gz
```

## 六、开复制（MySQL 8.4 语法）

⚠️ **`CHANGE MASTER TO` 在 8.4 已被移除**，网上抄来的老命令会直接语法错误：

```sql
-- 台 1 / 台 2 各执行一次
CHANGE REPLICATION SOURCE TO
  SOURCE_HOST='192.168.1.13',
  SOURCE_PORT=3306,
  SOURCE_USER='repl',
  SOURCE_PASSWORD='复制密码',
  SOURCE_AUTO_POSITION=1,          -- GTID 自动定位，不用记 binlog 文件名和位点
  GET_SOURCE_PUBLIC_KEY=1;         -- 8.4 必备，理由见第七节第一条

START REPLICA;
```

## 七、验证（四项都要过）

```sql
SHOW REPLICA STATUS\G
```

| 字段 | 期望 |
|---|---|
| `Replica_IO_Running` | `Yes` |
| `Replica_SQL_Running` | `Yes` |
| `Seconds_Behind_Source` | `0`（追平后） |
| `Last_Error` / `Last_SQL_Error` | 空 |

```sql
SELECT @@read_only, @@super_read_only;   -- 从库都应为 1
```

应用侧（台 1/台 2 的 `.env`）：

```bash
MYSQL_HOST=192.168.1.13          # 写：台 3 主库
MYSQL_READ_HOSTS=192.168.1.11:3306   # 读：本机从库（台 2 写 .12）
MYSQL_READ_USER=jiayu_ro
MYSQL_READ_PASSWORD=只读密码
MYSQL_READ_COOLDOWN_MS=5000
```

**别写 `127.0.0.1:3306`**：app 跑在容器里，`127.0.0.1` 是容器自己，不是宿主机。
要么写本机内网 IP（`-p 3306:3306` 已经发布到宿主机所有地址），要么用 docker 桥关地址。
这个坑的表现是"从库连接被拒"，但 `telnet` 宿主机又能通，很容易查错方向。

最后确认读写真的分开了：

```bash
curl -s http://127.0.0.1:3000/api/health/ready | grep -o '"db":{[^}]*}'
# 期望能看到主库与从库的状态；从库挂掉时读会降级主库，功能不断
```

### 从库的两级只读与 `SET PERSIST`

`replica.cnf` 里**只写了 `read_only = ON`**，`super_read_only` 是在容器初始化完成之后单独打开的：

```bash
docker exec mysql mysql -uroot -p'<root 密码>' -e "SET PERSIST super_read_only = ON;"
```

#### 为什么光有 read_only 不够

| 开关 | 挡住谁 | 挡不住谁 |
|---|---|---|
| `read_only = ON` | 普通账号（`jiayu` / `jiayu_ro`） | **root、带 SUPER 权限的账号照写** |
| `super_read_only = ON` | **所有人，包括 root** | — |

从库的职责是"照着主库重放"，任何人手动写一条都是脏数据，而且不会回传主库，主从就此不一致。
所以真实防线是 `super_read_only`——**它主要防的是运维自己手滑**：半夜排查时在从库上 `UPDATE` 一下，
会被直接拒绝：

```
ERROR 1290 (HY000): The MySQL server is running with the --super-read-only option
```

#### 为什么不直接写进 replica.cnf

容器**首次启动**时要用 root 建库、建账号、建系统表：

```
初始化需要 root 可写  →  但 super_read_only 连 root 也挡  →  容器 Exited (1)
```

实际报错就是 `ERROR 1290`。所以顺序只能是「先启动（仅 read_only）→ 初始化完成 → 再打开 super_read_only」。
**初始化阶段与运行阶段的要求是相反的**，这是不能写死在启动配置里的原因。

#### 为什么用 SET PERSIST 而不是 SET GLOBAL

| 命令 | 立即生效 | 重启后 |
|---|---|---|
| `SET GLOBAL super_read_only = ON` | ✅ | ❌ 丢失，回到配置文件的值 |
| **`SET PERSIST super_read_only = ON`** | ✅ | ✅ 保留（写进 `datadir/mysqld-auto.cnf`） |

`SET PERSIST` = 改运行时值 + 顺手持久化，效果等价于改配置文件，但发生在初始化之后。

验证是否真的存下来了：

```bash
docker exec mysql mysql -uroot -p'<root 密码>' \
  -e "SELECT * FROM performance_schema.persisted_variables;"
# 期望看到 super_read_only  ON
```

#### 不影响复制

复制线程（IO thread / SQL thread）**不受这两个开关限制**，所以 `super_read_only=ON` 的从库照样能追主库。
这也是它可以一直开着的原因。

#### ⚠️ 提主时必须一起 PERSIST 关掉

见下一节：`SET GLOBAL` 关掉只是当下有效，容器一重启又变回只读，表现为"应用全站写失败"。

## 八、坑（按踩到的概率排）

| 现象 | 原因 | 处理 |
|---|---|---|
| `Authentication requires secure connection` | 8.4 默认 `caching_sha2_password`，非 SSL 复制首次要公钥 | 连接里带 `GET_SOURCE_PUBLIC_KEY=1` |
| `Seconds_Behind_Source` 一直涨 | 主库 binlog 保留期太短被 purge，或有大事务 | `binlog_expire_logs_seconds=604800`；大事务拆批 |
| 从库能看到写操作 | 只读账号给了写权限，或应用把写路由到了从库 | 只读账号只授 `SELECT`；`super_read_only=ON` 兜底 |
| 主从切换后应用连不上 | 账号只在某台建过 | 账号统一在主库建，靠复制同步 |
| 刚下的单在列表里看不到 | 读走从库，主从有毫秒级延迟 | 回归"下单→立刻看订单列表""评价→立刻刷新"两条路径；必要时该接口在读路由里强制主库 |

## 九、主库挂了怎么办（人工提主，必须演练过再上线）

```bash
# ① 在从库上确认已经追平（Seconds_Behind_Source=0 且 IO/SQL 都 Yes）
# ② 停掉复制并提主
STOP REPLICA;
RESET REPLICA ALL;
-- 必须用 PERSIST：从库的 super_read_only 是用 SET PERSIST 打开的，
-- 这里若只写 SET GLOBAL，当下能写，但容器一重启又回到只读（应用全站写失败）
SET PERSIST read_only = OFF;
SET PERSIST super_read_only = OFF;
```

然后把台 1/2 的 `MYSQL_HOST` 指向新的主库，重启应用；剩下那台从库改指向新主库重新接复制。

**注意**：`RESET REPLICA ALL` 之后原主库回来不能直接接回集群，要重建为从库。
所以提主之前先确认原主确实回不来，别在"只是网络抖了 30 秒"的时候做这个操作。

## 十、备份

主库上跑现成脚本即可（`npm run backup` 导 dump，`npm run backup:verify` 验能否恢复）：

```bash
cd /root/jiayu && npm run backup
# 产物落在 backups/，已加入 .gitignore，不会误提交
```

mysqldump 是只读操作，把备份放到**从库**上跑能减轻主库 IO：把 `MYSQL_HOST` 临时指向本机从库即可
（`--single-transaction` 不会阻塞读写）。

---

## 十二、用 compose 起（推荐，替代手写 docker run）

本节前面讲的是「手工逐条 run」的路径，适合第一次理解每个参数在干什么。
日常运维建议用编排文件，同一份文件三台共用，差异只在 `.env`：

```bash
cd deploy/mysql
cp .env.example .env && vi .env      # ROLE / SERVER_ID / PRIVATE_IP / 密码
docker compose up -d
```

| 机器 | ROLE | SERVER_ID | PRIVATE_IP |
|---|---|---|---|
| node3 | `source` | 13 | 172.25.133.218 |
| node1 | `replica` | 11 | 172.25.133.216 |
| node2 | `replica` | 12 | 172.25.133.217 |

从手工 run 迁移过来：先 `docker rm -f mysql`（**数据在 `/data/mysql`，不会丢**），再 `up -d`，
否则 `container_name: mysql` 会冲突。

原理与更多细节见 [docs/compose-per-service.md](../../docs/compose-per-service.md)。
