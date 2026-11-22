# Redis 三主三从（Cluster）

应用侧已经适配好，**只需要在这里把集群搭起来**。全部手工执行，命令可直接复制。

## 一、先明确两件事

1. **三主三从 = 3 个分片，每片 1 主 1 从**，共 6 个实例。不是"3 副本"。
   它的收益是容量与写吞吐（数据分散到 3 片），高可用只是顺带的结果。
2. **集群只有 db 0**，`SELECT 1` 会直接报错。本项目所有 key 都带 `jy:` 前缀，
   不同环境靠 `REDIS_PREFIX` 区分（不要用 db 号）。

## 二、端口与机器规划（3 台机器，每台 2 个实例）

| 机器 | 实例 | 端口 | 角色（创建后自动分配） |
|---|---|---|---|
| mall-node1 | redis-1 / redis-2 | 7001 / 7002 | 主 / 从 |
| mall-node2 | redis-3 / redis-4 | 7003 / 7004 | 主 / 从 |
| mall-node3 | redis-5 / redis-6 | 7005 / 7006 | 主 / 从 |

> 6 个实例放几台机器都行，但**同一个分片的主从必须在不同机器上**，否则机器挂了主从一起没。
> `--cluster-replicas 1` 会自动把从节点分散到不同主机（同一主机只允许一个副本）。

## 三、每个实例的配置（以 7001 为例）

```bash
mkdir -p /data/redis/7001 && cd /data/redis/7001

cat > redis.conf <<'EOF'
port 7001
bind 0.0.0.0
protected-mode yes
daemonize yes

# ---- 集群三件套 ----
cluster-enabled yes
cluster-config-file nodes-7001.conf     # 每实例不同，由 Redis 自己维护，不要手改
cluster-node-timeout 5000               # 主挂多久被判定下线（毫秒）

# ---- 数据 ----
dir /data/redis/7001
appendonly yes                          # 缓存可以丢，但重启后不用全部回源

# ⚠️ 每台机器跑 2 个实例，单实例上限不能超过「机器内存 ÷ 4」。
#    2C4G 的机器上写 maxmemory 2gb，两个实例就是 4G，加上 MySQL 直接 OOM，
#    被杀的往往是 mysqld（RSS 最大）。本项目缓存只有几十 MB，512mb 足够。
maxmemory 512mb
maxmemory-policy allkeys-lru

# ---- 安全（集群内所有节点必须一致）----
requirepass 'Jy_Redis_2026'
masterauth  'Jy_Redis_2026'
EOF

redis-server redis.conf
redis-cli -p 7001 -a 'Jy_Redis_2026' ping     # 期望 PONG
```

其余 5 个实例照抄，把 `7001` 换成对应端口、`nodes-7001.conf` 换成对应文件名。
**`cluster-config-file` 每个实例必须不同**，写重了会把别的节点的集群状态覆盖坏。

## 四、建集群（只在其中一台执行一次）

```bash
redis-cli -a 'Jy_Redis_2026' --cluster create \
  192.168.1.11:7001 192.168.1.11:7002 \
  192.168.1.12:7003 192.168.1.12:7004 \
  192.168.1.13:7005 192.168.1.13:7006 \
  --cluster-replicas 1
```

输出里会问 `Can I set the above configuration? (type 'yes' to accept)` —— 输入 `yes`。
最后出现 `[OK] All 16384 slots covered.` 才算成功。

## 五、验证（四条都要过）

```bash
# ① 集群状态与节点数
redis-cli -c -p 7001 -a '***' cluster info | head -3    # cluster_state:ok
redis-cli -c -p 7001 -a '***' cluster nodes             # 3 master / 3 slave

# ② 写入能否跨 slot 分散（-c 表示跟随重定向）
for i in 1 2 3; do redis-cli -c -p 7001 -a '***' set "jy:t:$i" $i; done

# ③ 三个主各有多少 key（分散成功的话都不为 0）
for p in 7001 7003 7005; do printf "%s " $p; redis-cli -p $p -a '***' dbsize; done

# ④ 应用侧：配好 REDIS_CLUSTER_NODES 后重启服务
curl -s http://127.0.0.1:3000/api/health/ready | grep -o '"cache":{[^}]*}'
#   期望：{"driver":"redis","healthy":true,"topology":"cluster","nodes":3}
```

## 六、应用侧只要一个变量

```bash
# 写 3 个主（或任意 2 个以上），客户端会自动发现其余节点
REDIS_CLUSTER_NODES=192.168.1.11:7001,192.168.1.12:7003,192.168.1.13:7005
CACHE_DRIVER=redis
```

配了 `REDIS_CLUSTER_NODES` 就忽略 `REDIS_URL`；不配则仍走单机/主从，**行为与之前完全一致**。

验证适配是否生效：

```bash
REDIS_CLUSTER_NODES=... CACHE_DRIVER=redis npm run test:cluster
# 期望 14 项全过：数据分布、逐 master 扫描、按前缀失效、Lua 计数
```

## 七、故障演练（面试最有用的部分）

```bash
# 找一个主节点，直接 kill
redis-cli -p 7003 -a '***' shutdown nosave

# 观察：约 cluster-node-timeout(5s) + 选举，从节点升主
watch -n1 "redis-cli -p 7001 -a '***' cluster nodes | grep master"
```

预期：**5~14 秒**内该分片恢复写入；这期间打到该分片的请求会返回 `CLUSTERDOWN`，
应用侧表现为缓存穿透到数据库（`cache.get` 返回 null，走 producer），**功能不中断**。

## 八、四个容易踩的坑

| 坑 | 现象 | 处理 |
|---|---|---|
| 安全组只放通了 7001-7006，**忘了集群总线端口 17001-17006** | 节点状态是 `connected` 但 slot 传播慢、故障转移不触发；或者用桥接网络时集群根本建不起来 | 总线端口 = 数据端口 + 10000，必须一并放行；`CLUSTER MEET` 走 7001 所以"能建成"不代表 bus 通 |
| 6 个实例用了同一个 `cluster-config-file` | 集群状态互相覆盖，`cluster nodes` 错乱 | 每个实例用 `nodes-<port>.conf` |
| 主从落在同一台机器 | 机器挂了，分片的主从一起没 | 建集群时确认 `cluster nodes` 里主从 host 不同 |
| 只写了 1 个 seed 节点且它挂了 | 客户端连不上集群 | `REDIS_CLUSTER_NODES` 至少写 2~3 个 |

> **怎么判断是"安全组挡了"还是"机器上没服务"**（排障第一步，别搞反）：
> - `Connection refused` = 包**到了主机**，只是没有进程监听这个端口 → 网络层是通的
> - `Connection timed out` = 包**被丢弃** → 安全组 / 防火墙在拦
>
> 还有个更隐蔽的情况：阿里云的**默认安全组**自带一条「同一安全组内的实例互相访问」规则（全端口）。
> 于是内网测试"碰巧能通"，并不代表你的放行配置是对的 —— 换自定义安全组、或加一台新机器，问题才暴露。
> 判断方法：拿一个**肯定没服务**的端口（如 9999）去测，如果返回 `refused` 而不是 `timeout`，说明整段内网其实是全通的。

另外：`requirepass` 与 `masterauth` **六个节点必须完全一致**，否则主从同步失败，
表现是"从节点一直 loading"，`cluster nodes` 里状态是 `slave` 但 offset 不前进。

## 九、什么时候该用 Cluster（写进复盘的判断）

- 单实例内存接近 25GB（要给 RDB/AOF fork 留余量）→ 该分片了
- 写入 QPS 打满单实例 → 该分片了
- 只是想高可用、数据只有几十 MB → **哨兵更省事**（6 个进程变 5 个，且不用改任何 key 设计）

本项目当前数据量远没到分片线，选 Cluster 是为了**把分片这件事真正跑通一遍**（面试项目的目的）。
生产上如果只是缓存，云托管版（阿里云 Redis 集群版）会把 slot 迁移、故障转移、监控都接掉，
自建 Cluster 的运维成本要算进去。

## 十、Docker 装法（本项目实际采用）

上面第二~三节是**裸装**写法（手写每个实例的 redis.conf、`redis-server redis.conf`），保留作原理参考。
实际部署用 Docker：**一份配置 `deploy/redis/cluster/redis.conf` + 启动参数区分端口**，和 MySQL 那边同一个思路。

### 10.1 每台机器准备两个数据目录

```bash
# 台 1 是 7001/7002，台 2 换 7003/7004，台 3 换 7005/7006
mkdir -p /data/redis/7001 /data/redis/7002
```

配置不用自己写，直接用仓库里的 `/opt/jiayu/deploy/redis/cluster/redis.conf`（`git pull` 就有）。

### 10.2 起两个实例（台 1 示例）

```bash
for p in 7001 7002; do
  docker run -d --name redis-$p --restart=always --network host \
    -v /opt/jiayu/deploy/redis/cluster/redis.conf:/usr/local/etc/redis/redis.conf:ro \
    -v /data/redis/$p:/data \
    redis:7-alpine redis-server /usr/local/etc/redis/redis.conf --port $p
done
```

**必须 `--network host`**：集群模式下节点要对外公布自己的 IP，桥接网络会公布 `172.17.x`，
同集群其他节点和应用都连不上。host 网络公布的直接是机器内网 IP。

### 10.3 建集群（只在任意一台执行一次）

```bash
docker run --rm --network host redis:7-alpine redis-cli \
  -a 'Jy_Redis_2026' --cluster create \
  172.25.133.216:7001 172.25.133.216:7002 \
  172.25.133.217:7003 172.25.133.217:7004 \
  172.25.133.218:7005 172.25.133.218:7006 \
  --cluster-replicas 1 --cluster-yes
```

`--cluster-yes` 省掉交互确认。出现 `[OK] All 16384 slots covered.` 才算成功。

建完必须检查**主从是否分散在不同机器**（主从落在同一台，机器一挂整个分片就没了）：

```bash
docker run --rm --network host redis:7-alpine redis-cli \
  -a 'Jy_Redis_2026' -c -p 7001 cluster nodes
```

如果某个分片的主从落在同一台机器上，用 `CLUSTER REPLICATE` 手工改绑，别放着不管。

## 十一、持久化：RDB、AOF、"混合"不是三选一

这三者经常被混为一谈，其实前两个是**独立的持久化方式**，第三个是 **AOF 的一种文件格式**：

| 方式 | 写到磁盘的是什么 | 重启加载 | 宕机丢多少 |
|---|---|---|---|
| **RDB** | 某一刻的全量快照（二进制） | 快 | 上次快照之后的全部写入 |
| **AOF** | 每条写命令追加成文本 | 慢（逐条重放） | `appendfsync everysec` 最多 1 秒 |
| **混合 AOF** | AOF 文件 = RDB 格式的文件头 + 之后追加的命令 | **快**（先加载 RDB 头，再重放少量增量） | 同 AOF，最多 1 秒 |

### 最常见的误解：混合持久化 ≠ 同时开 RDB 和 AOF

- **同时开 RDB + AOF**：两套机制各自 fork、各写一份文件。重启时以 AOF 为准，那份 RDB 基本白写，只是白白多消耗一次 fork 和一份磁盘
- **混合持久化**（`aof-use-rdb-preamble yes`）：只有 AOF 一套文件，只是**重写时**文件头用 RDB 格式承载全量，后面继续追加命令。目的是**加快重启加载**，不是多一层备份

所以生产上"用得最多"的组合其实是：**AOF(everysec) + 混合 preamble**，RDB 要么关掉，要么只保留低频快照做冷备——而不是"两套都开"。

### 本项目的选择

```ini
appendonly yes                 # 开 AOF
appendfsync everysec           # 每秒刷盘，最多丢 1 秒
aof-use-rdb-preamble yes       # 混合格式（4.0 起默认就是 yes，显式写出来表明意图）
save ""                        # 关 RDB 快照
```

关 RDB 的理由：每台机器跑 2 个实例、内存只有 4G，**RDB 的 fork 是内存尖峰的主要来源**（COW 会额外占用内存，容易触发 OOM killer 先杀 mysqld）；而且这是纯缓存，丢了可以回源。

如果是"Redis 当主存储"（比如做会话、队列、排行榜且丢了不可恢复），就应该：
- `save 900 1` 之类的低频 RDB 保留，方便整点快照复制到别处冷备
- `appendfsync always`（性能换安全，每条都刷盘）

### 验证命令

```bash
# 三个关键项
docker exec -e REDISCLI_AUTH='Jy_Redis_2026' redis-7001 \
  redis-cli -p 7001 config get appendonly aof-use-rdb-preamble save

# 看实际有没有在落盘
docker exec -e REDISCLI_AUTH='Jy_Redis_2026' redis-7001 \
  redis-cli -p 7001 info persistence | grep -E 'aof_enabled|aof_last_bgrewrite|rdb_last_save|loading'

# AOF 文件大小（每个实例在各自 /data 目录下）
ls -lh /data/redis/7001/appendonlydir/
```

`aof_enabled:1` 且 `rdb_last_save_time` 一直是同一个值（因为 `save ""` 关掉了 RDB），就说明配置生效。

## 十二、哨兵落地（本项目默认方案）

集群方案只解决"容量"问题，而本项目的缓存只有几十 MB —— 真正需要的是**主库挂了能自动切**。
哨兵用 3 个数据节点 + 3 个哨兵进程实现这一点，实例数比 6 实例集群少一半，也没有 CROSSSLOT 约束。

### 12.1 目录与角色

```
deploy/redis/
├── README.md
├── cluster/redis.conf      ← 集群节点配置（备选方案，横向扩容时才用）
└── sentinel/
    ├── redis.conf          ← 数据节点，主/从共用一份
    └── sentinel.conf       ← 哨兵，三台完全相同
```

| 机器 | 数据节点 | 哨兵 | 角色 |
|---|---|---|---|
| node1 `172.25.133.216` | 6379 | 26379 | **主** |
| node2 `172.25.133.217` | 6379 | 26379 | 从 |
| node3 `172.25.133.218` | 6379 | 26379 | 从 |

三个哨兵分布在三台，quorum = 2：任意一台机器宕机，剩下两个仍能投票选出新主。

### 12.2 起数据节点

**node1（主库）**

```bash
mkdir -p /data/redis/data
docker run -d --name redis --restart=always --network host \
  -v /opt/jiayu/deploy/redis/sentinel/redis.conf:/usr/local/etc/redis/redis.conf:ro \
  -v /data/redis/data:/data \
  redis:7-alpine redis-server /usr/local/etc/redis/redis.conf
```

**node2 / node3（从库）**：同一条命令，末尾多一个 `--replicaof`

```bash
docker run -d --name redis --restart=always --network host \
  -v /opt/jiayu/deploy/redis/sentinel/redis.conf:/usr/local/etc/redis/redis.conf:ro \
  -v /data/redis/data:/data \
  redis:7-alpine redis-server /usr/local/etc/redis/redis.conf --replicaof 172.25.133.216 6379
```

`--replicaof` 只是给第一次拉起一个方向，之后"跟谁"由哨兵接管。

### 12.3 起哨兵（三台各一个）

```bash
mkdir -p /data/redis/sentinel
cp /opt/jiayu/deploy/redis/sentinel/sentinel.conf /data/redis/sentinel/sentinel.conf

docker run -d --name sentinel --restart=always --network host \
  -v /data/redis/sentinel:/etc/redis \
  redis:7-alpine redis-sentinel /etc/redis/sentinel.conf
```

**为什么用 `redis-sentinel` 而不是 `redis-server ... --sentinel`**：

官方镜像的 entrypoint 里有一段逻辑——只有当第一个参数是 `redis-server` 时，才把工作目录 chown 给 `redis` 用户并降权。
用 `redis-server --sentinel` 启动时，哨兵进程因此以 `redis`(uid 999) 身份运行，而挂在 `/etc/redis` 的目录属于 root（644）→
改写配置失败，容器进入 `Restarting` 死循环，日志是 `Sentinel config file ... is not writable: Permission denied`。

用 `redis-sentinel` 启动则不触发降权（以 root 运行），可以直接写。

如果坚持用非 root 身份运行，就必须在执行前 `chown -R 999:999 /data/redis/sentinel`——
两种做法都行，但**三台必须一致**，否则会出现"同样的命令，一台报错一台正常"的假象（这个坑我们踩过）。

**为什么先 `cp` 到 `/data` 再挂目录**：哨兵运行时会改写 sentinel.conf（记录 myid、发现的哨兵与从库、切换后的新主）。
挂在仓库目录里会把工作区弄脏（`git status` 一直有改动），挂 `/data` 才是干净做法。

### 12.4 验证（四条）

```bash
# ① 哨兵认为的主库是谁（切换后这条会变）
docker exec sentinel redis-cli -p 26379 -a 'Jy_Redis_2026' \
  sentinel get-master-addr-by-name mall-master

# ② 主库下挂了几个从、哨兵互相是否发现
docker exec sentinel redis-cli -p 26379 -a 'Jy_Redis_2026' \
  sentinel master mall-master | grep -E 'num-slaves|num-other-sentinels|flags'

# ③ 数据节点视角的主从关系
docker exec redis redis-cli -a 'Jy_Redis_2026' info replication | head -5

# ④ 应用侧（配好 REDIS_SENTINELS 之后）
curl -s http://127.0.0.1:3000/api/health/ready | grep -o '"cache":{[^}]*}'
#   期望 topology:"sentinel"、nodes:3
```

`num-slaves` 应为 `2`，`num-other-sentinels` 应为 `2`，`flags` 里不应出现 `s_down` / `o_down`。

### 12.5 切换演练

```bash
# node1 上把主库停掉（模拟机器宕机）
docker stop redis
date +%H:%M:%S

# 约 5~15 秒后，在任意一台看哨兵选出的新主
docker exec -e REDISCLI_AUTH=Jy_Redis_2026 sentinel redis-cli -p 26379 \
  sentinel get-master-addr-by-name mall-master
#   期望：返回 .217 或 .218，不再是 .216

# 到新主那台确认它已升主
docker exec -e REDISCLI_AUTH=Jy_Redis_2026 redis redis-cli -p 6379 info replication | head -4
#   期望 role:master + connected_slaves:1

# 把 node1 启回来：它会自动变成新主的从库
docker start redis
sleep 15
docker exec -e REDISCLI_AUTH=Jy_Redis_2026 redis redis-cli -p 6379 info replication | head -3
#   期望 role:slave + master_host 指向新主
```

**实测时间线（2026-11-22 23:33~23:36）**：

```
23:33:55  docker stop redis（node1）
23:34:10  sentinel get-master-addr-by-name → 172.25.133.218（约 15 秒）
          node3: role:master, slave0=172.25.133.217（node2 已改跟新主）
23:35:xx  docker start redis（node1）
          5 秒后：role:master, connected_slaves:0   ← 见 12.6
          再查：  role:slave,  master_host=172.25.133.218
```

切换窗口内的表现：写请求报 `READONLY You can't write against a read only replica`（打到旧主时）或连接失败，
应用侧 `cache.get` 返回 null → 回源数据库 → **功能不中断，只是慢一点**。这正是缓存降级设计的意义。

### 12.6 切换后重启，为什么短暂显示 `master`〔已实测〕

演练里有一个容易误判的现象：**被切走的旧主启回来，头几秒 `info replication` 显示 `role:master`**，
十几秒后才变成 `role:slave`。这不是故障，是三层原因叠加的结果。

#### 原因一：Redis 不持久化"我跟谁"

`replicaof <ip> <port>` 是一条**运行时关系**，不在数据里：

| 存什么 | 存在哪 | 重启后 |
|---|---|---|
| 键值数据 | RDB / AOF | 恢复 |
| **我是主还是从、跟的是谁** | **只在内存里**（来自 conf 或 `REPLICAOF` 命令） | **不恢复** |

所以节点重启时，它只能从「配置文件 + 启动参数」重新判断自己的角色。

#### 原因二：本项目的容器用 base 编排启动，没有 `--replicaof`

```bash
# 从节点首次启动时（node2 / node3）
docker compose -f docker-compose.yml -f docker-compose.replica.yml up -d
#                                  └── 只有这一层带 --replicaof .216
```

而 `docker restart` / `--restart=always` 拉起容器时，用的是**当时创建容器的那条命令**。
node1 当初是 `docker compose up -d`（base，无 `--replicaof`）创建的，所以它重启后按
「standalone master」启动——这是它的“出厂默认角色”。

#### 原因三：哨兵随后纠正它

哨兵一直在监控 `mall-master`。它发现 node1 自称 master、但**不是当前公告的主**，于是发一条：

```
REPLICAOF 172.25.133.218 6379
```

日志里对应 `+convert-to-slave` 事件。之后 node1 才开始同步，`master_link_status` 变 `up`。

#### 完整链路

```
容器重启
  → 读 redis.conf + 启动参数（无 --replicaof）
  → 以 standalone master 起来（几秒）
  → 哨兵 PING 到它，发现 role=master 且非当前主
  → 发 REPLICAOF <当前主>
  → 它执行全量/增量同步，变 role:slave
```

#### 这几秒有风险吗

有，但可控：

| 场景 | 后果 |
|---|---|
| 应用通过**哨兵**取地址（本项目做法） | 永远拿到当前主 `.218`，不会写到 node1 → 无影响 |
| 某个客户端的**旧连接**还指着 node1 | 这几秒内的写入会被接受，随后被全量同步**覆盖丢弃** |
| 靠人记 IP 手工连 | 最容易踩，写进去的数据会静默消失 |

所以结论是：**应用配置里绝不能写死某个数据节点的 IP，只能写哨兵地址 + 主库名。**

#### 为什么不干脆把 `replicaof` 写进配置文件

因为反向风险更大：

```
某台被哨兵提升为主 → 写入新数据 → 重启 → 配置文件说"我是 .216 的从库"
→ 自我降级 → 全量同步 → 自己刚写的新数据被清空
```

这个损失远大于「旧主重启后短暂自称 master」。所以选定：**配置文件只写策略，角色交给哨兵**。

#### 哨兵日志关键词（排障时按这个顺序看）

| 日志 | 含义 |
|---|---|
| `+sdown` | 单个哨兵认为主库主观下线 |
| `+odown` | 达到 quorum，客观下线 |
| `+try-failover` / `+selected-slave` | 开始选举、选中候选 |
| `+promote-slave` / `+failover-end` | 提升完成 |
| `+switch-master` | **对外公告新主地址**（客户端从这里得知） |
| `+convert-to-slave` | 把旧主（或重启回来的节点）改回从库 ← 本节的收尾动作 |

### 12.7 与集群的取舍（写进文档的判断）

| 维度 | 哨兵（本项目用） | 集群（备选） |
|---|---|---|
| 实例数 | 3 数据 + 3 哨兵 | 6 数据 |
| 数据容量 | 单机上限 | 分片，理论上无上限 |
| 多 key 操作 | 随便用 | 必须同 slot，否则 CROSSSLOT |
| 扩容 | 垂直（加内存） | 水平（加分片，要搬 slot） |
| 故障转移 | 哨兵投票 + 提升从库 | 集群内部选举 |
| 什么时候该换 | —— | 单实例内存接近 25GB 或写 QPS 打满单机 |

**结论**：本项目的缓存量远低于单机上限，用哨兵；集群配置保留在 `cluster/` 下，
作为"容量真的不够时怎么办"的现成方案。

## 十三、用 compose 起（推荐，替代手写 docker run）

同一份配置三台共用，差异只在 `.env`（`REDIS_PASSWORD`、从节点的 `PRIMARY_IP`）：

```bash
cd deploy/redis
cp .env.example .env && vi .env

docker compose up -d                                                  # 主节点
docker compose -f docker-compose.yml -f docker-compose.replica.yml up -d   # 从节点
docker compose -f docker-compose.sentinel.yml up -d                   # 哨兵（三台）
```

三个设计细节：

- 数据节点与哨兵都用 `network_mode: host` —— 桥接网络下公布的会是容器内网 IP，哨兵与客户端都连不上
- 哨兵用 `redis-sentinel` 启动，不用 `redis-server ... --sentinel`（后者会降权到 redis 用户，配置目录不可写）
- 哨兵配置从 Git 只读挂到 `/cfg`，首次启动 copy 到 `/data/redis/sentinel`，之后由哨兵自己维护运行态

原理与更多细节见 [docs/compose-per-service.md](../../docs/compose-per-service.md)。
