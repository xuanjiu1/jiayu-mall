# 双机高可用（阿里云 HAVIP + keepalived）

> **地址约定**：本文档里的 `192.168.1.x` 只是示意。当前实际环境（中国香港 D）为
> 台 1 `172.25.133.216`、台 2 `172.25.133.217`、台 3 `172.25.133.218`，HaVip 用 `172.25.133.100`。
> `keepalived-*.conf` 与 `bootstrap-node.sh` 已按实际地址填好，**照抄文档命令时要替换 IP**。

三台机器的角色分配见根目录 README，这里是**入口层**在阿里云上的落地方式。

```
 用户 ──► EIP（公网）──► HaVip 192.168.1.100（私网，平台托管）
                              │  映射到当前主实例
                    ┌─────────┴─────────┐
                 台 1 (MASTER)        台 2 (BACKUP)
                 192.168.1.11         192.168.1.12
                 nginx + app          nginx + app
                    └── VRRP 单播心跳 ──┘
```

## 一、HAVIP 和自建 VIP 的本质区别（先看这段）

传统机房里，keepalived 切主后靠**免费 ARP** 让交换机更新 ARP 表，流量才改向。
**阿里云 VPC 里 ARP 在源头就被终结**，ECS 无法宣告"这个 IP 在我这"——照搬机房方案会得到一个"VIP 加上了但没人访问"的假象。

阿里云的解法是 HAVIP：一个由平台托管的私网 IP。工作方式变成：

1. HaVip 同时绑定台 1 和台 2（**两台都要绑**，只绑主机切换后平台不知道往哪转）
2. 两台都装 keepalived，`virtual_ipaddress` 填 HaVip 的地址，靠 `priority` 选主
3. 选主结果出来后，**平台自动把 HaVip 的映射切到当前主实例**，流量随之改向
4. 公网访问不是直接连 HaVip（它是私网 IP），而是**给 HaVip 绑一个 EIP**

所以配置里那些 `garp_*` 参数在 HAVIP 场景基本用不上，保留只是"不同 keepalived 版本行为不一致，留着没副作用"。

## 二、阿里云侧前置（控制台，约 10 分钟）

| 步骤 | 在哪 | 要点 |
|---|---|---|
| ① 申请配额 | 配额中心 → 产品「专有网络 VPC」→ 配额类型 **权益配额** → 搜 `havip` | 这是**权益配额**不是通用配额，默认值 **0 = 完全不可用**；申请到 **1** 才能创建。详见下方 |
| ② 创建 HaVip | VPC 控制台 → 高可用虚拟IP | **必须选与 ECS 相同的 VPC 和交换机**；IP 可自动分配或指定 |
| ③ 绑定两台 ECS | HaVip 详情 → 绑定资源 | 绑 **ECS 实例**或**弹性网卡**，两种类型不能混绑 |
| ④ 绑 EIP（要公网才做） | HaVip → 绑定 EIP | 一个 HaVip 只能绑 1 个 EIP；EIP 需同地域、可用状态 |
| ⑤ 安全组 | ECS 安全组 | 入方向放通 80/443（公网来源）；**同 VPC 内的其他 ECS 访问 HaVip 也要放通**，否则验证时 curl 不通 |
| ⑥ 打开 VRRP 单播 | — | HaVip **不支持广播/组播**，配置里必须写 `unicast_src_ip` / `unicast_peer` |

### ① 配额申请具体怎么点（这一步最容易卡住）

三条路等价，任选一条：

1. 配额中心 `quotas.console.aliyun.com` → 选「专有网络 VPC」→ 左侧 **权益配额** 页签 → 关键词填 `havip`
   → 找到「**havip特权白名单**」→ 操作列点 **申请** → 期望值填 `1` → 填申请理由 → 提交
2. VPC 控制台 → 左侧 **配额管理** → 权益配额 → 同上
3. 提工单，说明要开通 HaVip 公测权限

要注意的三点：

- **必须用主账号**申请。RAM 子账号要先用主账号给它 `AliyunQuotasFullAccess` 权限，否则看不到申请入口。
- 填 `1` 就行（官方口径："配额为 1，代表可创建 HaVip"）。不是填 5，也不是填 0。
- 审批**没有承诺时长**，公测白名单一般几小时到 1~2 个工作日。所以**先申请、再租机器**，两件事并行，别等机器买好了干等。

申请理由可以直接用这段（写清场景的通过率更高）：

```
用途：搭建双机热备高可用架构，验证 keepalived 主备切换。
规划：同 VPC 同交换机下 2 台 ECS，1 个 HaVip 同时绑定这 2 台 ECS，
     并为 HaVip 绑定 1 个 EIP 提供公网访问；keepalived 使用单播（unicast）通信。
性质：内部测试/学习环境，非生产业务。
```

通过后确认方式：配额中心里该项「已生效值」显示 `1`，或直接去 VPC 控制台点「创建高可用虚拟IP」，
按钮可点、页面能进就说明开了。

**如果一直批不下来**：备选是 SLB（负载均衡，不依赖白名单，但要收费，且是"双活"而不是主备）；
自建 VIP 在 VPC 里走不通——ARP 在源头被终结，ECS 宣告不了 IP。实在不行就退回单机部署，
把 Redis 三主三从和 MySQL 主从当作项目亮点，HaVip 只在文档里讲清原理与取舍。

> HAVIP 目前是公测功能：免费，但**不承诺 SLA**。面试讲的时候说清这一点，
> 比假装它是生产级能力更可信。

## 三、两台机器上部署（每台 5 分钟）

```bash
# 0. 安装（阿里云文档推荐 keepalived ≥ 1.2.15）
yum install -y keepalived curl        # Debian/Ubuntu: apt-get install -y keepalived curl

# 1. 配置（台 1 用 master，台 2 用 backup）
#    必须改：网卡名、unicast_src_ip、unicast_peer、virtual_ipaddress（填 HaVip 地址）
cp deploy/ha/keepalived-master.conf /etc/keepalived/keepalived.conf
cp deploy/ha/chk_mall.sh deploy/ha/notify.sh /etc/keepalived/
chmod 755 /etc/keepalived/*.sh

# 2. 先单独验健康检查脚本（脚本自己错的话，keepalived 会一直切）
#    探针地址是 8081（入口层 nginx 的回环端口），不是 80/443：
#      80 只做 301，443 校验证书 —— 两者都不适合当探针
curl -s http://127.0.0.1:8081/readyz | head -c 120; echo
/etc/keepalived/chk_mall.sh; echo "退出码 $?"

# 3. 起 keepalived
systemctl enable --now keepalived
systemctl status keepalived --no-pager

# 4. 应用与入口
export PRIVATE_IP=192.168.1.11
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml up -d
```

## 四、验证（四条，缺一不可）

### 前置依赖：入口层必须暴露 8081 探针端口

`chk_mall.sh` 打的是 `http://127.0.0.1:8081/readyz`，这个端口由**入口层 nginx** 提供，
且只绑回环（`127.0.0.1:8081:8081`）。所以：

| 缺什么 | 现象 |
|---|---|
| nginx 没起 | 探针 000 → keepalived 一直 FAULT，VIP 无人持有 |
| 入口层没发布 8081 | 同上（`curl: (7) Failed to connect`） |
| 入口层是旧版编排 | 8081 不存在 → 同上 |

**部署顺序**：入口层先起，再起/重启 keepalived。否则 keepalived 会先判自己不健康。

```bash
# ① 本机看到 HaVip 地址（主上有，备上没有）
ip -br a show eth0 | grep 192.168.1.100

# ② 两台真的在发 VRRP 单播（协议号 112）
tcpdump -i eth0 -nn proto 112 -c 5

# ③ 状态机日志
journalctl -u keepalived -f      # "Entering MASTER STATE" / "Entering BACKUP STATE"

# ④ 从**第三台同 VPC 的 ECS**（或本机）访问 HaVip —— 这是官方推荐的验证方式
curl -s http://192.168.1.100/api/health/ready
#   注意：健康端点对公网 403，只允许本机/内网来源；从同 VPC 的 ECS 访问应得 200
#   拿到的应该是主实例的响应；停机后自动变成备实例的响应
```

若配了 EIP：

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://<EIP>/            # 200
```

> 只 ping 通不代表 80 通：HAVIP 通了但 nginx 没起、安全组没放行 80，ping 依然会通。

## 五、切换演练（面试就靠这个）

```bash
# 在 MASTER 上停掉入口
docker compose stop nginx

# 另一台盯住两处
watch -n0.5 'ip -br a show eth0 | grep 192.168.1.100'
tail -f /var/log/keepalived-state.log

# 恢复
docker compose start nginx
```

预期时间线：

```
T+0s    主机 stop nginx
T+2s    健康检查第 1 次失败
T+6s    连续 3 次失败 → 本机转 FAULT，释放 VIP
T+6~7s  备机升 MASTER，平台更新 HaVip 映射
T+7s    curl HaVip 恢复 200
```

留三样证据：`/var/log/keepalived-state.log`、切换前后的 `ip -br a`、
以及一个循环 curl 记录"从切换开始到恢复 200"的耗时。

### 5.1 实测数据与一个必须避开的配置冲突（2026-11-21 演练）

三种「故障」走的是**两条不同路径**，切换耗时差一个数量级，必须分开测、分开记录：

| 场景 | 触发路径 | 实测耗时 | 关键条件 |
|---|---|---|---|
| `systemctl stop keepalived`（有序下线） | 退出前发 **priority 0** 通告，对端不等超时 | **1~2 秒**（75 次探测仅 1 次失败） | 靠 `advert_int 1` + 平台映射 |
| 进程崩溃 / 断网（无通告） | 对端 3 次收不到通告（约 3 秒）后接管 | 3~8 秒（未实测，理论值） | `advert_int` × 3 |
| **后端不健康**（停 nginx） | `chk_mall` 连续 3 次失败 → **FAULT** → 发 priority 0 | **约 8 秒**（2026-11-21 实测） | 见下方 ⚠️ |

后端不健康那次的完整日志链（node1 停 nginx、node2 接管）：

```
20:22:14  docker stop jiayu-nginx-1
20:22:19  (VI_MALL) VRRP_Script(chk_mall) failed (exited with status 1)
20:22:19  (VI_MALL) Entering FAULT STATE
20:22:19  (VI_MALL) sent 0 priority
20:22:20  （node2）(VI_MALL) Entering MASTER STATE
20:22:22  探测窗口恢复 200          ← 用户感知中断约 8 秒
20:22:39  (VI_MALL) Entering BACKUP STATE   ← nginx 恢复后不抢回
```

`20:22:14 → 20:22:22` 约 8 秒 = `interval 2 × fall 3`（约 6 秒判定）+ 选举与平台映射（约 2 秒）。

⚠️ **`nopreempt` 与「只降优先级」的 weight 是互斥的，同时配会导致 VIP 卡在坏机器上。**

实测踩到的现象：`weight -40` 让主机优先级 110 → 70，备机 100 更高，
但备机也配了 `nopreempt`，**拒绝抢占**，于是 VIP 一直留在 nginx 已停掉的主机上，公网持续 `000`。日志只有这两行，看不出问题：

```
VRRP_Script(chk_mall) failed (exited with status 1)
(VI_MALL) Changing effective priority from 110 to 70
```

原因拆解：

| 场景 | 靠什么接管 | `nopreempt` 会不会拦 |
|---|---|---|
| 对端进程消失 | 收不到通告 → 超时接管 | ❌ 不拦（不属于抢占） |
| 对端仍在通告、只是更难健康 | 我的优先级更高 → **抢占** | ✅ **拦住了** |

所以「降权让位」这条路在配了 `nopreempt` 时是走不通的。**正确做法是把 `weight` 整行删掉**——默认 `weight 0` 的语义就是「脚本失败 → 实例进入 FAULT」：

```ini
vrrp_script chk_mall {
    script "/etc/keepalived/chk_mall.sh"
    interval 2
    timeout 2
    fall 3
    rise 2
    # 不写 weight：失败即 FAULT，主动释放 VIP
}
```

官方手册原文（这是判断依据，别凭感觉配）：

> The default weight equals 0, which means that any VRRP instance monitoring the script
> will transition to the **fault state** after consecutive failures of the script.
> A negative weight will be **subtracted** from the initial priority in case of failures.

| 写法 | 脚本连续失败后 | 配了 `nopreempt` 的结果 |
|---|---|---|
| 不写 weight（0） | **进入 FAULT**，释放 VIP + 发 `priority 0` | ✅ 备机接管 |
| `weight -40` | 优先级 110→70，**不进 FAULT** | ❌ 卡住（实测 40s+ 无切换） |
| `weight -120` | 按手册只调优先级、不进 FAULT；**本次改完没重启进程，配置从未加载，未验证** | 推断同样失败（不是解决方案） |

FAULT 属于「自己让出」，走的是「对端下线」路径，不受 `nopreempt` 影响；同时仍保留了「主机恢复后不抢回」的稳定性。

验证方法（改完配置后重做）：

```bash
# 在持有 VIP 的那台停入口
docker stop jiayu-nginx-1

# 约 6~10 秒后
ip -br a | grep 172.25.133.100      # 备机应该出现
journalctl -u keepalived --since '-2min' --no-pager | grep -iE 'FAULT|MASTER|priority'
#   期望：本机 Entering FAULT STATE → 备机 Entering MASTER STATE
```

> 排查提示：`journalctl -n 20 | grep ...` 会把状态转移日志挤掉——健康检查每 2 秒刷一行，
> 20 行里全是 `chk_mall`。用 `--since '-2min'` + `tail` 看，否则会误以为“没有任何转移”。

## 六、阿里云 HAVIP 的限制（官方口径）

| 项 | 限制 |
|---|---|
| 地域 | 含**中国香港**、华东/华北/华南各地域（金融云、政务云另有分区） |
| IP 版本 | **仅 IPv4** |
| 网络 | 只支持**单播**，不支持广播/组播 |
| 子网 | HAVIP 有子网属性，**只能绑定同一交换机**内的 ECS/ENI |
| 绑定数量 | 单个 HAVIP 最多绑 10 个 ECS **或** 10 个 ENI（不能混绑） |
| EIP | 单个 HAVIP 只能绑 **1 个** EIP |
| 跨可用区 | 受限于同一交换机，**不要指望跨可用区**；要跨可用区请用 SLB |
| 状态 | 公测中，免费，**不承诺 SLA** |

## 七、切不动 / 不通的排查顺序

按这个顺序查，90% 的问题在前三步：

1. **HaVip 绑了几台？** 只绑了主机 → 切换后备机拿不到流量，但日志显示一切正常。
2. **两台在同一个交换机吗？** 不同交换机 → 绑不上或行为异常。
3. **`virtual_router_id` 一致吗？`priority` 不同吗？** 不一致就永远不切；
   相同则"谁先起谁是主"，重启一次换个人。
4. **VRRP 是单播吗？** 没写 `unicast_*` → VPC 里收不到通告，两台都自称 MASTER。
5. **安全组放通了业务端口吗？** 注意"同 VPC 内访问 HaVip"也要放通，不只是公网。
6. **是公网不通还是私网不通？** 公网必须走 EIP；HaVip 本身是私网地址。
   另外：ECS 通过 HaVip 的 EIP 出公网时，**源 IP 是 HaVip 的私网 IP**，不是 ECS 的，
   所以对端做 IP 白名单时要写 HaVip 的地址。

## 八、和 SLB 怎么选

| | HAVIP + keepalived | SLB（传统型/应用型） |
|---|---|---|
| 形态 | 主备，同一时刻只有一台工作 | 主主，多台同时承载 |
| 成本 | HaVip 免费（EIP 按带宽计费） | 实例费 + 流量/带宽费 |
| 跨可用区 | 不支持（同交换机） | 天然多可用区 |
| SLA | 公测，无 SLA | 有 SLA |
| 面试价值 | 高：能讲 VRRP、选主、HAVIP 映射机制 | 中：能讲"为什么不自建" |

**建议**：演练用 HAVIP + keepalived（能讲清原理和取舍），面试时补一句
"生产会换成 SLB，因为 HAVIP 是公测、单活、不跨可用区"。两句话一起说才像做过。

## 九、已知限制

- **做不到双活**：同一时刻只有一台持有 HaVip 映射，备机容量闲置。要双活必须上 SLB。
- **脑裂没有仲裁**：两台之间网络断掉但都活着时，各自都会认为对方死了。
  VRRP 本身没有 quorum，需要第二条心跳线或平台层仲裁。
- **keepalived 不要放进容器**：需要 `NET_ADMIN` 与宿主网络命名空间。
  本项目是"宿主机跑 keepalived + 容器跑 nginx"，VIP 在宿主网卡上，
  靠 `0.0.0.0:80` 端口映射把流量接进容器。
- **公测功能**：HAVIP 免费但不承诺 SLA，且部分地域/账号需要单独申请配额。

## 十、文件清单

| 文件 | 作用 |
|---|---|
| `keepalived-master.conf` | 台 1（priority 110），含 HAVIP 场景说明 |
| `keepalived-backup.conf` | 台 2（priority 100），只有 router_id/priority/地址不同 |
| `chk_mall.sh` | 健康检查：502/连不上判死，503 判活（理由在脚本注释里） |
| `notify.sh` | 状态切换日志，`/var/log/keepalived-state.log` |
| `upstream.conf` | 双机版 upstream（两台 app 互为备份） |
| `docker-compose.ha.yml` | compose 覆盖层：app 端口绑内网 + 换 upstream |

## 十一、应用层部署（双机 + 外部 MySQL/Redis）

前面的章节只讲了「入口层」（HaVip + keepalived + nginx）。这一节补上应用容器怎么跑，
以及为什么不能直接 `docker compose up`。

### 11.1 为什么需要第三个 compose 文件

`docker-compose.yml` 里的 `app` 连的是 **compose 内置的** `mysql` / `redis` 容器，
而本项目的数据库和缓存跑在宿主机上（MySQL 主从 3306、Redis 哨兵 26379）。
直接 `up` 会把内置的 mysql/redis 也一起创建。它们只 `expose` 端口、**不占宿主机 3306/6379**，
所以不是端口冲突；真实代价是**多两个空库实例**（各约 1GB 内存 + 独立数据卷），
而且 `up` 会等它们 `healthy` 才启动 app，白等 30~60 秒。

所以叠加 `deploy/ha/docker-compose.app.yml`，并把启动命令加上 `--no-deps`：

```bash
docker compose -f docker-compose.yml \
               -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml \
               up -d --no-deps app
               # 入口层另起：cd deploy/nginx && docker compose up -d
```

三个文件的分工：

| 文件 | 负责 |
|---|---|
| `docker-compose.yml` | 服务定义、镜像构建、健康检查 |
| `deploy/ha/docker-compose.ha.yml` | app 端口绑本机私网 IP、nginx 换 HA 版 upstream |
| `deploy/ha/docker-compose.app.yml` | app 连外部 MySQL/哨兵、挂载上传目录 |

### 11.2 准备 .env（两台各一份）

```bash
cd /opt/jiayu
cp deploy/ha/env.ha.example .env
vi .env          # 填 MALL_SECRET / MYSQL_ROOT_PASSWORD / MYSQL_READ_PASSWORD 等
chmod 600 .env
```

两台**只有一行不同**：

| 机器 | `MYSQL_READ_HOSTS` |
|---|---|
| node1 | `172.25.133.216:3306` |
| node2 | `172.25.133.217:3306` |

**`MALL_SECRET` 两台必须一致**，否则用户在 A 机登录、请求被 nginx 分到 B 机会被判未登录。

### 11.3 传上传目录（一次性）

晒图不进 Git（含用户内容），首次部署手工传一次：

```bash
# 本机执行
scp -r public/uploads root@8.217.64.197:/data/
scp -r public/uploads root@47.238.223.197:/data/
```

`docker-compose.app.yml` 已经把 `/data/uploads` 挂到容器的 `/app/public/uploads`。

### 11.4 构建并启动

```bash
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml -f deploy/ha/docker-compose.app.yml \
  build app

docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml -f deploy/ha/docker-compose.app.yml \
  up -d --no-deps app
  # 入口层另起：cd deploy/nginx && docker compose up -d
```

### 11.5 验证

```bash
# ① 两个容器都在
docker ps --format 'table {{.Names}}\t{{.Status}}'

# ② 应用就绪（会真读一次数据库）
curl -s http://127.0.0.1:3000/api/health/ready | head -c 400

# ③ 缓存拓扑必须是 sentinel，节点数 3
curl -s http://127.0.0.1:3000/api/health/ready | grep -o '"cache":{[^}]*}'

# ④ nginx 转发
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/api/health/ready
```

### 11.6 上传目录不共享（已用「向对端取一次」兜底）

两台机器各有自己的 `/data/uploads`，**互不同步**：

```
用户在 node1 传图 → 文件只在 node1
下次请求被分到 node2 → 本机读不到
```

**当前处理**：`server/lib/uploads-serve.js` 里的 `withPeerFallback`。
本机没有这个文件时，向 `UPLOADS_PEER` 指定的对端要一次，拿到就回给浏览器。

```bash
# 两台各一行（填**另一台**的内网地址）
#   node1  .env:  UPLOADS_PEER=http://172.25.133.217:3000
#   node2  .env:  UPLOADS_PEER=http://172.25.133.216:3000
```

这样做的代价与边界：

- 只解决「读」，不解决「写」——上传仍然落在处理该请求的那台机器上；
- 对端不可用时，那部分图片会退化成 404（不影响其它请求，超时 2.5s 后放弃）；
- 文件名由服务端随机生成、写完不再修改，所以两边不会出现"同名不同内容"；
- 每一台仍会因为本机文件多而省掉回源，正常命中不产生跨机请求。

> 为什么不用 nginx 把 `/uploads` 固定反代到某一台：那会把上传变成单点，
> 那台挂了另一台的图全部 404，等于为了图片一致性牺牲掉双机的意义。

**生产做法**仍是对象存储（OSS/MinIO）或 NFS，答辩时说明"为什么这样、生产怎么改"即可。
