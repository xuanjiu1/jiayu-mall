# 部署踩坑手册

> 按**现象**查，不用按顺序读。每条都是「报错原文 → 根本原因 → 怎么修 → 以后怎么避免」。
>
> 标记说明：〔已踩〕= 本项目实际遇到过；〔预判〕= 条件已具备、还没触发。

---

## 一、Docker 与挂载

### 1. `Is a directory`：配置文件挂成了目录〔已踩〕

```
cat: /etc/mysql/conf.d/zz-ha.cnf: Is a directory
```

**原因**：`-v 宿主机文件:容器内文件` 时，如果宿主机上的文件**不存在**，Docker 不会报错，
而是**建一个同名空目录**挂进去。容器照常启动，但配置一条都没读到。

**表现**（很隐蔽，全程零报错）：
- MySQL：`server_id=1`、`gtid_mode=OFF`
- Redis：`redis_mode:standalone`、`AUTH failed: ... without any password configured`

**修**：

```bash
rm -rf <那个被建出来的目录>
git pull                                   # 确认文件真的存在
test -f <文件> && echo "是文件 ✓" || echo "❌ 停"
```

**避免**：起容器前先 `test -f`；或者用 `--mount type=bind,source=...,target=...`
——`--mount` 在源不存在时**会直接报错**，`-v` 会静默建目录。

### 2. `Permission denied`：哨兵配置不可写〔已踩〕

```
# Sentinel config file /etc/redis/sentinel.conf is not writable: Permission denied. Exiting...
```

然后容器进入 `Restarting (1)` 死循环（因为 `--restart=always`）。

**原因**：官方 redis 镜像的 entrypoint 只有**第一个参数是 `redis-server`** 时，才会把工作目录
chown 给 `redis` 用户（uid 999）并降权运行：

```sh
if [ "$1" = 'redis-server' ] && [ "$(id -u)" = '0' ]; then
    find . \! -user redis -exec chown redis '{}' +
    exec setpriv --reuid=redis --regid=redis --clear-groups "$0" "$@"
fi
exec "$@"
```

所以：

| 启动方式 | 运行身份 | 能否写 root 的配置文件 |
|---|---|---|
| `redis-server x.conf --sentinel` | `redis`(999) | ❌ 报 Permission denied |
| `redis-sentinel x.conf` | **root** | ✅ 能写 |

**为什么数据节点没这个问题**：数据节点挂的是 `/data`，正好是镜像的 WORKDIR，
entrypoint 的 `find .` 自动把它 chown 了；哨兵挂的是 `/etc/redis`，不在这个范围内。

**修**（二选一，**三台必须一致**）：

```bash
# 方案 A（本项目采用）：用 redis-sentinel，不降权
docker run -d --name sentinel --restart=always --network host \
  -v /data/redis/sentinel:/etc/redis \
  redis:7-alpine redis-sentinel /etc/redis/sentinel.conf

# 方案 B：保持 redis-server，但先把目录交给 redis 用户
chown -R 999:999 /data/redis/sentinel
```

**记**：同类组件三台的启动方式必须统一。混用时会出现"同样一条命令，一台报错一台正常"的假象，
让人去怀疑配置/网络/密码，方向全错。

### 3. 容器 Up 着，但配置完全没生效〔已踩〕

**判定三连**：

```bash
docker exec <容器> ls -la <容器内配置路径>          # 是文件还是目录
docker exec <容器> cat <容器内配置路径> | head -3   # 有没有内容
docker exec <容器> <查询实际参数的客户命令>          # 参数是不是默认值
```

配置没生效时，参数会呈现**编译默认值**（MySQL 的 `server_id=1`、Redis 的 `maxmemory:0`、
`maxmemory-policy:noeviction`），而不是报错——这就是它难查的原因。

---

## 二、网络与安全组

### 4. `Connection timed out` 和 `Connection refused` 完全不是一回事〔已踩〕

| 现象 | 含义 | 该查什么 |
|---|---|---|
| `Connection refused` | 包**到了主机**，只是没有进程监听（TCP 回了 RST） | 服务没起、端口写错 → **网络是通的** |
| `Connection timed out` | 包**被丢弃**，没有任何回应 | 安全组 / 防火墙在 drop，或**目标地址根本不存在** |

**对照测试法**（判断安全组到底有没有在拦）：

```bash
# 测目标端口
timeout 2 bash -c "cat < /dev/null > /dev/tcp/172.25.133.217/3306" && echo 通 || echo 不通
# 测一个肯定没服务的端口
timeout 2 bash -c "cat < /dev/null > /dev/tcp/172.25.133.217/9999" && echo 通 || echo 不通
```

- 前者通、后者 `refused` → **整段内网是全通的**（安全组没逐端口限制）
- 后者 `timeout` → 规则是逐端口的

**为什么全通**：阿里云的**默认安全组**自带一条「同一安全组内的实例互相访问」规则，全端口放行。
这意味着内网测试"碰巧能通"并不代表放行配置是对的——换自定义安全组、或加一台新机器，问题才暴露。

**本项目的真实教训**：主从一直 `Connecting`，查了半天安全组，最后是**地址写错了**：

```
配置里写的：172.253.133.218
实际地址是：172.25 .133.218      ← 多了一个 3（看截图看错了）
```

地址不存在 → 包发出去没人应 → 也是 `timeout`，和"被安全组拦"表现一样。
**所以超时先 ping / telnet 确认地址本身对不对，再怀疑规则。**

### 5. 从库 `Replica_IO_Running: Connecting` 一直不变〔已踩〕

三个原因，按这个顺序查（一条命令能同时验证前两个）：

```bash
docker exec mysql mysql -h<主库IP> -urepl -p'<密码>' -e "SELECT 'ok'"
```

| 结果 | 原因 | 修 |
|---|---|---|
| 卡住 / `Can't connect` | 网络不通（安全组、地址错） | 见第 4 条 |
| `Access denied for user 'repl'@'172.25.133.217'` | 复制账号的来源网段不对 | `RENAME USER 'repl'@'旧' TO 'repl'@'新'` |
| `Authentication requires secure connection` | 8.4 默认 `caching_sha2_password`，非 SSL 要公钥 | 连接参数加 `GET_SOURCE_PUBLIC_KEY=1` |
| `ok` | 网络和账号都对，问题在复制通道 | 改通道，见下 |

**改复制地址不用重建**（复制通道的参数是"记"着的，不是从配置文件读的）：

```sql
STOP REPLICA;
CHANGE REPLICATION SOURCE TO SOURCE_HOST='<正确IP>', SOURCE_PORT=3306,
  SOURCE_USER='repl', SOURCE_PASSWORD='...',
  SOURCE_AUTO_POSITION=1, GET_SOURCE_PUBLIC_KEY=1;
START REPLICA;
```

### 6. 集群总线端口 17001-17006〔已澄清〕

`CLUSTER MEET` 是发到**客户端端口 7001** 的普通命令，所以：

> **集群能建成 ≠ 总线通。**

| 现象 | bus 通 | bus 不通 |
|---|---|---|
| `cluster info` | ok | **也是 ok** |
| `cluster nodes` 每行最后一列 | `connected` | `disconnected` |
| 主库宕机后自动切换 | 5~15 秒 | **永远不触发** |

**验收标准**：`cluster nodes` 里全部 `connected`；最终验证只能靠"停主库看是否自动切换"。
bus 端口 = 数据端口 + 10000，且不做认证 —— 只对内网放行，绝不对公网开。

---

## 三、MySQL

### 7. `mysqldump: ... PROCESS privilege(s) ... when trying to dump tablespaces`〔已踩〕

```
mysqldump: Error: 'Access denied; you need (at least one of) the PROCESS privilege(s)
for this operation' when trying to dump tablespaces
```

业务账号没有 `PROCESS` 权限，导出**表空间元数据**时中断，dump 文件不完整。

**修**：加 `--no-tablespaces`（表空间是物理层信息，逻辑恢复用不到）。

**怎么判断 dump 完整**（大小不可靠，看这两条）：

```bash
grep -c 'CREATE TABLE' jiayu-init.sql     # 应等于表数量
tail -1 jiayu-init.sql                    # 必须是 -- Dump completed on ...
```

最后一行不是 `-- Dump completed` 就说明被中断了，别拿去导。

### 8. 从库首次初始化被 `super_read_only` 挡住〔预判，已规避〕

如果把 `super_read_only=ON` 写进配置文件，容器**第一次启动**会失败：

```
ERROR 1290 (HY000): The MySQL server is running with the --super-read-only option
```

因为初始化要用 root 建库建账号，而 `super_read_only` 连 root 都禁写。

**正确顺序**：启动时只开 `read_only`，初始化完成后：

```sql
SET PERSIST super_read_only = ON;   -- PERSIST 会写进 datadir，重启不丢
```

**记**：「初始化阶段可写、运行阶段只读」，两个阶段要求不同，所以别把只读写死在启动配置里。

#### 补充：为什么只读要分两级，为什么必须 PERSIST

| 开关 | 挡住谁 | 挡不住谁 |
|---|---|---|
| `read_only = ON` | 普通账号（`jiayu` / `jiayu_ro`） | **root、带 SUPER 的账号照写** |
| `super_read_only = ON` | **所有人，包括 root** | — |

从库的价值在于「照主库重放」，任何手写都是脏数据且不回传主库，所以真防线是 `super_read_only`——
它主要防运维自己手滑。

| 命令 | 立即生效 | 重启后 |
|---|---|---|
| `SET GLOBAL super_read_only = ON` | ✅ | ❌ 丢失 |
| **`SET PERSIST super_read_only = ON`** | ✅ | ✅ 保留（`datadir/mysqld-auto.cnf`） |

验证持久化结果：

```bash
docker exec mysql mysql -uroot -p'<密码>' -e "SELECT * FROM performance_schema.persisted_variables;"
```

⚠️ **提主时的连带坑**：既然 `super_read_only` 是 PERSIST 打开的，提主也必须用 PERSIST 关：

```sql
SET PERSIST read_only = OFF;
SET PERSIST super_read_only = OFF;
```

只写 `SET GLOBAL` 的话，当下能写，但容器/机器一重启又变回只读，表现为「应用突然全站写失败」，
而且很难联想到这里。`deploy/mysql/README.md` 第九节（人工提主）已按 PERSIST 修正。

### 9. `Access denied for user 'repl'@'172.25.133.217'`〔已踩〕

账号的 host 限定写成了错的网段（`172.253.133.%`，对上真实来源 `172.25.133.217` 匹配不上）。

```sql
RENAME USER 'repl'@'172.253.133.%' TO 'repl'@'172.25.133.%';
-- 权限跟着走，不用重新 GRANT
```

### 10. `1054 Unknown column 'age' in 'field list'`（DataGrip）〔已踩〕

不是 SELECT 找不到列，而是 **INSERT 的列名清单里有这一列、表里没有**。

**根因**：`create table` 没真正执行——表已经存在（之前建过一版），MySQL 报
`Table 'xiaoyu' already exists`，但很容易被忽略，于是库里的表和屏幕上看到的建表语句对不上。

**修**：

```sql
desc xiaoyu;                 -- 先看真实结构
drop table if exists xiaoyu; -- 练习时养成这个习惯
create table xiaoyu (...);
```

### 11. `1136 Column count doesn't match value count`（DataGrip 自动补全）〔已踩〕

现象：`values(id 1, username '小佳', ...)` —— **在 VALUES 里出现了列名**。

DataGrip 的补全把列名插进了值列表。注意区分两种显示：

| 显示 | 是什么 | 影响 |
|---|---|---|
| **灰色斜体** | 参数提示（Parameter Hints） | 只是屏幕提示，**不在 SQL 里** |
| **蓝色实字** | 真被插入代码 | 会导致语法错误 |

**修**：列名写在 `values` **前面**，补全就不会往里塞：

```sql
insert into xiaoyu (username, code, age, score, sex)
values ('小佳', '431081200404151714', 18, 100, '男');
```

顺带两条：`char(18)` 之类的字段值必须加引号（否则前导零丢失）；`tinyint` 上限 127，
练习插 200 条会 `Out of range`。

---

## 四、Redis

### 12. `Could not connect to Redis at 127.0.0.1:6379`（在容器内执行时）〔已踩〕

`redis-cli` 默认连 6379，而实例在 7001。**容器内执行一定要带 `-p`**：

```bash
docker exec redis-7001 redis-cli -p 7001 -a '密码' ping
# 想消掉密码警告：用环境变量
docker exec -e REDISCLI_AUTH='密码' redis-7001 redis-cli -p 7001 ping
```

### 13. 哨兵 `num-other-sentinels: 0`〔已踩〕

哨兵**不是靠配置写对方地址**来互相发现的，而是：

```
每个哨兵连上主库 → 在主库的 __sentinel__:hello 频道广播"我是谁"
→ 其他哨兵订阅同一频道 → 自动认识
```

所以任何一台哨兵**连不上主库、或根本没起、或运行身份导致配置写不了**，都会表现为 0。

**排查顺序**：

```bash
# ① 三台都在跑且不是 Restarting
docker ps -a --filter name=sentinel --format '{{.Names}} {{.Status}}'
# ② 三台身份一致（都 999 或都 root，别混）
docker exec sentinel id
# ③ 26379 互通
timeout 2 bash -c "cat < /dev/null > /dev/tcp/<对端IP>/26379" && echo 通
# ④ 密码三个一致
docker exec sentinel redis-cli -p 26379 -a '密码' config get requirepass
```

### 14. 「混合持久化」的误解〔答疑〕

`aof-use-rdb-preamble` **从 Redis 4.0 起默认就是 yes**，所以"只写了 AOF"其实已经带混合格式。

它和"同时开 RDB + AOF"是两件事：

| 做法 | 磁盘上有几套文件 | 重启加载 | 代价 |
|---|---|---|---|
| 同时开 RDB + AOF | 两套 | 以 AOF 为准，RDB 白写 | 两次 fork、两份磁盘 |
| 混合持久化 | **一套**（AOF 文件，头是 RDB 格式） | 快（先加载快照再重放增量） | 只一套 |

本项目：`appendonly yes` + `everysec` + `aof-use-rdb-preamble yes` + `save ""`（关 RDB）。
关 RDB 的原因是 4G 机器上 fork 是内存尖峰的主要来源，而这是纯缓存、丢了能回源。

---

## 五、Git 与终端

### 15. 提交信息显示乱码，但仓库里其实是好的〔已踩〕

```
[ha-and-ops e2e1e97] chore(assets): 鍟嗗搧瀹炴媿鍥句笌杞挱鍥撅紙40 浠?脳 3 瑙掑害...
```

**先别重写提交**。判据是**字节**，不是眼睛：

```bash
git log -1 --format=%s | xxd | head -3      # 看到 e5 95 86（UTF-8 的「商」）就是对的
```

复现方式：把正确文字按 `UTF-8 字节当 GBK 读`，就会得到上面那一串（`iconv -f GBK -t UTF-8`）。
根因是**终端/控制台的输出编码是 GBK(936)**，而 git 输出的是 UTF-8。

```bash
chcp.com 65001                    # 临时切 UTF-8（Windows）
echo 'chcp.com 65001 >/dev/null' >> ~/.bashrc   # 永久
```

### 16. `fatal: unknown write failure on standard output`〔已踩〕

发生在 `git commit` **打印 --stat 时**，提交对象其实已经落盘成功。属于输出侧失败，与仓库内容无关。

规避：`git commit -q`（不打印统计）或 `git commit ... 2>&1 | cat`。

### 17. `fatal: pathspec 'deploy/ha' did not match any files`〔已踩〕

`git` 的路径参数是**相对于当前目录**的。人在 `deploy/mysql` 里执行 `git add deploy/ha`，
git 去找 `deploy/mysql/deploy/ha`，自然不存在。

```bash
pwd
git rev-parse --show-toplevel     # 应输出仓库根
```

### 18. 怎么确认文件真的进了库（而不是只在本地）〔已踩〕

```bash
git ls-tree -r --name-only HEAD -- deploy/mysql
```

无输出 = 服务器永远拿不到。这类"我本地明明有"的问题，先跑这一条。

### 19. 数据 dump 为什么不进 Git〔决策〕

| 理由 | 说明 |
|---|---|
| 体积 | 每次提交都存一份快照，几个月后仓库膨胀几十倍 |
| 过期 | dump 是某一刻的照片，代码加字段后就和快照对不上了 |
| 冲突 | 两个人各导一份，pull 必冲突，且大文本没法手改 |
| 删不掉 | 进了历史就只能 `filter-repo` 重写 + force push |

正确做法：**结构与种子用可重放脚本**（本项目 `server/db/schema.js` + `seed-data.js` + `init.js`），
数据迁移走 mysqldump + scp。

---

## 六、构建与镜像

### 20. `docker build` 报 `Cannot find module '/app/scripts/install-hooks.js'`〔已踩〕

```
> jiayu-mall@1.1.0 prepare
> node scripts/install-hooks.js
Error: Cannot find module '/app/scripts/install-hooks.js'
ERROR [5/9] RUN npm ci --omit=dev && npm cache clean --force
```

**根因**：`package.json` 里有 `"prepare": "node scripts/install-hooks.js"`，`npm ci` 结束后会自动执行它。
而 Dockerfile 的拷贝顺序是：

```
[4/9] COPY package*.json ./     ← 只有两个 json
[5/9] RUN npm ci --omit=dev     ← 这里触发 prepare，但 scripts/ 还没进来
[8/9] COPY scripts ./scripts    ← 排在后面
```

**为什么本地和 CI 都复现不了**：它们是在**完整仓库**里执行 `npm ci`，`scripts/` 天然存在。
只有 Docker 的分层拷贝会造成"文件尚未进入镜像"的窗口。

**修**：构建时不执行生命周期脚本（镜像里跑服务，不需要 git 提交钩子）：

```dockerfile
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
```

**记**：npm 的 `prepare` / `postinstall` 等钩子会在 `npm ci` 后自动运行，
一旦它们依赖仓库里的其他文件，就要么调整 `COPY` 顺序（会破坏依赖层缓存），
要么在镜像构建时用 `--ignore-scripts` 明示跳过。**不要为了让它跑通而把 `COPY . .` 提前**——
那会让每次改代码都重装依赖，构建时间从 20 秒变成几分钟。

---

## 七、Keepalived 与高可用

### 21. 停掉 nginx 后 VIP 不漂移，优先级明明降了〔已踩〕

**现象**：持有 VIP 的那台停了 nginx，keepalived 日志明确报健康检查失败：

```
VRRP_Script(chk_mall) failed (exited with status 1)
(VI_MALL) Changing effective priority from 110 to 70
```

备机 `systemctl is-active keepalived` 是 `active`、优先级 100 > 70，
但 VIP 就是不动，公网持续 `000`。

**根因**：备机配置里也有 `nopreempt`。它禁止**抢占**——即使自己优先级更高，
只要对方还在正常发通告，就不去抢。而「降权让位」恰恰依赖抢占：

```
主机 110 → 70（不健康，但 70 > 0，自己不释放 VIP）
备机 100（更高，但 nopreempt → 不抢）
结果：VIP 卡在 nginx 已停掉的主机上
```

**为什么 `systemctl stop keepalived` 能秒切、这个不能**——两条路径不同：

| 场景 | 接管依据 | `nopreempt` 是否拦 |
|---|---|---|
| 对端进程消失 | 发 `priority 0` / 收不到通告 → 超时 | ❌ 不拦 |
| 对端仍在通告、只是不健康 | 我的优先级更高 → **抢占** | ✅ 拦住 |

**修法**：**把 `weight` 整行删掉**（默认 0），让脚本失败直接把实例打进 `FAULT`：

```ini
vrrp_script chk_mall {
    script "/etc/keepalived/chk_mall.sh"
    interval 2
    timeout 2
    fall 3
    rise 2
    # 不写 weight
}
```

**为什么不是把 weight 调更负**（我一开始按这个思路改过，`-120`，仍然失败）：

| 写法 | 脚本连续失败后 | 配 `nopreempt` 的结果 |
|---|---|---|
| 不写 weight（默认 0） | **进入 FAULT**，释放 VIP、发 `priority 0` | ✅ 备机接管 |
| `weight -40` | 110 → 70，**不进 FAULT** | ❌ 卡住（实测 40s+ 无切换） |
| `weight -120` | 按手册只调优先级，**本次改完没重启，配置从未加载，未验证** | 推断同样失败，不要靠它 |

官方 man 页原文：*"The default weight equals 0, which means that any VRRP instance
monitoring the script will transition to the fault state after consecutive failures.
A negative weight will be subtracted from the initial priority in case of failures."*

即 **weight 非 0 时只调优先级、永不进 FAULT**；「优先级降到 ≤0 就自动 FAULT」是我当时的臆测，不存在这个规则。

`FAULT` 会释放 VIP 并发 `priority 0`，备机按「对端下线」接管，不受 `nopreempt` 影响。

**看日志时的一个坑**：`journalctl -u keepalived -n 20 | grep -iE 'FAULT|MASTER'` 常常是空的，
因为健康检查每 2 秒刷一行，20 行里全是 `chk_mall`，状态转移被挤掉了。
用 `journalctl -u keepalived --since '-2min' --no-pager | grep -iE 'FAULT|MASTER'`。


**验证**：

```bash
docker stop jiayu-nginx-1            # 在持有 VIP 的那台
journalctl -u keepalived -n 20 --no-pager | grep -iE 'FAULT|MASTER'
#   本机：Entering FAULT STATE   备机：Entering MASTER STATE（6~10 秒内）
ip -br a | grep 172.25.133.100         # 备机上出现
```

**记**：`nopreempt`（不回切）和「靠降权让位」不能同时用。要么允许抢占（删 `nopreempt`，
代价是主机恢复后 VIP 会跳回来），要么用 `weight` 压到 ≤0 触发 FAULT。**二选一，不要混。**

**实测结果（2026-11-21，删掉 weight 之后）**：

```
20:22:19  VRRP_Script(chk_mall) failed (exited with status 1)
20:22:19  Entering FAULT STATE
20:22:19  sent 0 priority
20:22:20  （node2）Entering MASTER STATE
20:22:22  探测窗口恢复 200        ← 中断约 8 秒
20:22:39  Entering BACKUP STATE   ← nginx 恢复后不抢回（nopreempt 生效）
```

**顺带一个认知**：VIP 漂移是**两台协商**的结果，不是「自己让出」。
对端没在跑时，一台不健康的主机会一直占着 VIP —— 所以演练前务必确认两台 `keepalived` 都是 `active`。

### 22. 配置改了、也「重启」了，但行为没变〔已踩〕

**现象**：把 `keepalived.conf` 改好、执行 `systemctl restart keepalived`，
再测还是老行为。日志里的算术能直接暴露旧配置：

```
(VI_MALL) Changing effective priority from 110 to 70    ← 70 = 110-40，还是旧的 weight -40
```

**根因**：进程根本没重启过。用 PID 一比就清楚——两次日志里的 PID 完全相同：

```
19:44  Keepalived_vrrp[454171] ...
20:15  Keepalived_vrrp[454171] ...   ← 一个半小时没换过
```

**判断方法（唯一可信）**：比对重启前后的 `MainPID`，不看 `systemctl` 的返回码：

```bash
B=$(systemctl show -p MainPID --value keepalived)
systemctl restart keepalived && sleep 3
A=$(systemctl show -p MainPID --value keepalived)
echo "before=$B after=$A"
[ "$B" != "$A" ] && echo "✓ 已重启" || echo "❌ 没重启"
```

**记**：
- 「改了配置文件」≠「运行中的进程用了新配置」。keepalived / nginx / mysqld 都是启动时读一次，**必须重启**才生效
- 判断是否真生效，看 **PID 变化** 或 **日志里的新行为**，不要相信命令没报错
- 排查「改了没效果」时，第一件事是找一条**只有新配置才会出现**的日志特征（本例是 `110 to 70` 这个算术），比反复猜配置语法快得多


---

## 八、概念速查（答辩常问）

| 问题 | 一句话答案 | 详见 |
|---|---|---|
| 为什么中间件不自己 build 镜像 | 镜像是不可变的，而三台 server-id 不同；配置应外置（挂载/参数），只有自己的代码才 build | `deploy/mysql/README.md` |
| 为什么不改 `/etc/my.cnf` | 那是官方基础配置，升级会被替换；`/etc/mysql/conf.d/*.cnf` 才是官方预留的扩展点 | 同上 |
| 为什么 `replicaof` 用启动参数不用配置文件 | 「谁是主」在哨兵模式下是动态的；写死会在切换后重启导致回滚甚至自我降级 | `deploy/redis/README.md` 十二节 |
| 一主两从算高可用吗 | 不算。它解决**读扩展**；主库挂了写全停，需要人工提主。资金类更该关注幂等/条件更新/事务/对账 | `deploy/mysql/README.md` 九节 |
| 哨兵还是集群 | 数据 < 几十 GB、QPS 未打满单机 → 哨兵；单实例接近 25GB 或写打满 → 集群 | `deploy/redis/README.md` 十二节 |
| 为什么选 HaVip 而不是自建 VIP | VPC 里 ARP 在源头被终结，ECS 宣告不了 IP；HaVip 由平台维护 IP→实例映射 | `deploy/ha/README.md` |
| 从库为什么还要 `super_read_only` | `read_only` 挡不住有 SUPER 权限的账号，`super_read_only` 才挡得住（复制线程不受限） | `deploy/mysql/replica.cnf` |
| 集群为什么没有 `scanIterator` | 客户端顶层不提供，只能逐 master 扫；按前缀失效必须每个主都扫，否则漏删且不报错 | `server/lib/redis-conn.js` |

---

## 附：命令速查

| 场景 | 文档 |
|---|---|
| Git 从 0 到 1 | `docs/git-from-zero.md` |
| MySQL 主从搭建/提主/备份 | `deploy/mysql/README.md` |
| Redis 集群搭建与故障演练 | `deploy/redis/README.md` 一~十一节 |
| Redis 哨兵搭建与切换演练 | `deploy/redis/README.md` 十二节 |
| 双机 HaVip + keepalived | `deploy/ha/README.md` |
| 三台机器基线初始化 | `deploy/ha/bootstrap-node.sh` |
