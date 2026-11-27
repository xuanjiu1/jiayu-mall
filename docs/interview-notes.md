# 运维工程师面试笔记（基于本项目）

> 这份文档有两个用途：面试准备，以及答辩提纲。
>
> **使用原则：只讲自己真做过的。** 每道题后面标了「本项目实际」或「生产标准做法」——
> 前者可以理直气壮讲，后者要说明是"我知道该这么做，但这版没做到"。
> 面试官最反感的是把没做过的说成做过，一旦追问细节就崩。

---

## 1. 三分钟讲清这个项目

### 1.1 架构图（能白纸手画）

```
                 用户
                  │ HTTPS 443
            ┌─────▼─────┐
            │    EIP    │
            └─────┬─────┘
            ┌─────▼─────┐
            │  HaVip    │  keepalived 主备，VRRP 单播
            └─────┬─────┘
        ┌─────────┴─────────┐
   ┌────▼────┐         ┌────▼────┐
   │ node1   │         │ node2   │   app + nginx + keepalived
   │ nginx   │         │ nginx   │   upstream: 两台 app 轮询
   │ app:3000│         │ app:3000│
   │ MySQL从 │         │ MySQL从 │   Redis 哨兵（host 网络）
   └────┬────┘         └────┬────┘
        │      写           │ 读
        └────────┬──────────┘
            ┌────▼────┐
            │  node3  │  MySQL 主库 + Prometheus/Grafana/Alertmanager
            └─────────┘
```

### 1.2 三句话版本

> 三台 ECS 上搭了一套电商系统。入口用 keepalived + HaVip 做双机热备，两台 nginx 反代两台
> 应用节点；数据层是 MySQL 一主两从做读写分离、Redis 三节点哨兵；全部用 Docker Compose 编排，
> 镜像走私有 Harbor。另外自建了一套 Prometheus + Alertmanager 监控，13 条告警规则推钉钉，
> 规则本身有单元测试。

### 1.3 关键数字（说出来显得真实）

| 项 | 值 |
|---|---|
| 机器 | 3 台 ECS，同 VPC 内网 `172.25.133.216/217/218` |
| 监控 target | 11 个（3 node + 3 mysqld + 2 redis + 1 prometheus + 2 blackbox） |
| 告警规则 | 4 组 13 条，`promtool test rules` 14 个用例 |
| 抓取间隔 | 业务 15s，资源类 30s |
| nginx 健康检查 | `max_fails=2 fail_timeout=5s` |
| 告警判定 | 主机类 10 分钟，故障类 1~3 分钟 |
| 镜像 tag | commit sha（不可变），不用 latest |

---

## 2. 九个模块：一句话 + 高频追问

| 模块 | 一句话说明 | 追问方向 |
|---|---|---|
| 流量路径 | EIP → HaVip → nginx(443) → app(3000 内网) → MySQL/Redis | 每层挂了分别什么表现 |
| keepalived | VRRP 单播，master/backup，`nopreempt` 防抢占 | 脑裂、切换时长、gratuitous ARP |
| nginx | 反代 + 被动健康检查 + 静态资源 | 主动 vs 被动检查、upstream 参数 |
| MySQL 主从 | 一主两从，异步复制，server-id 11/12/13 | 复制线程、延迟、切主 |
| 读写分离 | 按 SQL 类型路由，`FOR UPDATE` 走主，写后读走主 | 延迟导致读到旧数据 |
| Redis 哨兵 | 3 哨兵 + 主从，host 网络 | 为什么不 cluster、哨兵自身挂了 |
| Docker/Compose | 三套独立编排，app 用三个文件叠加 | 为什么叠加、数据持久化 |
| 监控告警 | Prometheus 抓取 + 规则评估 + 分级路由 | 告警风暴、规则验证 |
| 备份 | `mysqldump` + 校验 + 离线导入验证 | RTO/RPO |

---

## 3. 题库与参考答案

### 第一档：基础

**Q1. keepalived 的 VRRP 报文怎么走？为什么你们用单播？**

VRRP 不走 TCP/UDP，用的是 **IP 协议号 112**，组播地址 `224.0.0.18`（IPv6 是 `ff02::12`）。
master 按 `advert_int`（默认 1 秒）周期发通告；backup 在 `master_down_interval`
（约 3 × advert_int + 偏移）内收不到，就认为 master 挂了，接管 VIP 并发 **gratuitous ARP**
让交换机/网关更新 MAC 表，否则流量还会打到旧机器。

云上 VPC 一般**不支持组播和广播**（阿里云明确不支持 VRRP 组播），所以必须配 `unicast_peer`
单播指向对端内网 IP。这是"云上跑 keepalived 的第一个坑"。

**Q2. `proxy_pass` 后面带 `/` 和不带有什么区别？**

```nginx
location /api/ { proxy_pass http://backend;  }   # 保留完整 URI：/api/user → /api/user
location /api/ { proxy_pass http://backend/; }   # 替换匹配部分：/api/user → /user
```

我们监控面板那段故意不带斜杠：

```nginx
location /monitor/ { proxy_pass http://172.25.133.218:3001; }
```

因为 Grafana 开了 `serve_from_sub_path`，需要看到完整路径 `/monitor/...` 才能正确渲染。

**Q3. MySQL 主从复制的三个线程分别干什么？**

| 线程 | 在哪 | 干什么 |
|---|---|---|
| dump thread | 主库 | 读 binlog，按从库请求的位点推过去 |
| IO thread | 从库 | 连主库、拉 binlog、写进 relay log |
| SQL thread | 从库 | 读 relay log 重放，改数据 |

MySQL 5.7+ 支持并行复制，SQL 线程可以变成多个 worker（按库或按组提交并行）。

**Q4. `mysqldump --single-transaction` 为什么不会锁表？**

InnoDB 下它会先 `START TRANSACTION WITH CONSISTENT SNAPSHOT`，基于 MVCC 拿到一个
一致性快照，之后所有 SELECT 都在这个快照上读，**不阻塞业务写入**。

两个前提：所有表是 InnoDB（MyISAM 无效，得用 `--lock-tables`）；
导出期间不能有 DDL（会破坏快照一致性）。

**Q5. Docker 三种网络你们各用在哪、为什么？**

| 类型 | 用在哪 | 原因 |
|---|---|---|
| `bridge` | 应用容器、MySQL | 默认网络，容器有独立 IP，出网走 NAT |
| `host` | **Redis + 哨兵** | 哨兵模式必须让客户端拿到"真实可达的地址"。桥接网络里哨兵返回的是容器内网 IP，客户端拿到也连不上 |
| `none` | 未使用 | — |

MySQL 虽然用 bridge，但端口只绑内网 IP（`172.25.133.218:3306`），不对公网开放。

**Q6. 容器里进程是 PID 1 会有什么问题？**

Linux 对 PID 1 有特殊待遇：**没有注册 handler 的信号会被忽略**。如果 Node 进程是容器的
PID 1 且没监听 SIGTERM，`docker stop` 发的 SIGTERM 会被直接丢掉，只能等 10 秒超时后 SIGKILL，
优雅退出彻底失效（在途请求被硬断）。

两个解法：容器加 `--init`（用 tini 做 1 号进程），或应用自己注册 SIGTERM/SIGINT 做优雅关闭。
我们的应用有 shutdown 处理，并且有专门的单测。

---

### 第二档：架构

**Q7. 为什么用 keepalived + VIP，不直接用云 SLB？**

**本项目实际**：目标是练 HA 原理，SLB 会把这层完全隐掉。

**技术对比**：

| | keepalived + VIP | 云 SLB |
|---|---|---|
| 脑裂 | 有风险（要靠 `nopreempt`、`weight` 调） | 无（托管） |
| 健康检查 | 被动（`max_fails`）或自定义脚本 | 主动，四层/七层都支持 |
| 扩缩容 | 手工改配置 | 自动 |
| 成本 | 免费 | 按量/包月 |
| 可控性 | 完全可控，能学原理 | 黑盒 |

**面试答法**："生产我会选 SLB，它没有脑裂风险、健康检查更准、还能接 WAF 和证书托管。
我自建这套的价值是知道 VIP 漂移的全过程——包括 `weight` 写错导致永远不切、
`nopreempt` 导致切不回来这些坑。"

**Q8. 两台应用节点，怎么做到发布不中断？**

**本项目实际**：靠 nginx 被动健康检查。一台重启时，nginx 要连续失败 2 次才摘除，
所以会有约 2 个请求 502，之后流量全走另一台。这是已知取舍。

**生产标准做法（drain → deploy → bake → undrain）**：

1. 把目标节点从 upstream 摘除（`server ... down`）或 SLB 权重置 0
2. 确认没有流量（日志静止）
3. 部署
4. 本机探针自检
5. 观察 5~15 分钟（bake time）
6. 放回流量
7. 另一台重复

全程零 502。前提是应用支持优雅退出，且 nginx 有主动健康检查（或用托管 LB）。

**Q9. 数据库为什么不做双主？**

双主写入必然冲突：自增 ID 撞车、同一条记录两边改产生覆盖。要解决就得引入分段自增、
冲突检测/合并，复杂度陡增而收益有限。

业界常规是「一主一备 + 自动切换」（MHA / orchestrator / 云 RDS 高可用版），
双主只在单元化、双活这类特殊架构里出现。

**Q10. Redis 为什么用哨兵不用集群？**

1. 数据量小（缓存 + 限流计数），单机内存够
2. 集群至少 3 主 3 从，运维复杂度高
3. 集群下多 key 命令受 slot 限制，跨 slot 直接报 `CROSSSLOT`
4. 哨兵已经能自动故障转移，够用

什么时候该上集群：单机内存不够、QPS 超单机上限、需要水平扩展。

**Q11. 单可用区部署有什么风险？**

机房级故障（电力、网络设备、空调）会让该 AZ 内所有实例同时不可用。生产要求：
应用至少 2 个 AZ，数据库用多 AZ 高可用版（跨 AZ 同步/半同步复制）。

**Q12. 静态资源和上传文件为什么不放本地盘？**

1. 多机不一致——用户传到 node1，请求被分到 node2 就 404
2. 扩容要同步历史文件
3. 备份容易漏（我们的 `uploads` 就不在 Git 里）
4. 占应用磁盘和带宽

我们用一个"向对端取一次"的兜底（`UPLOADS_PEER`），本质是补丁，正解是 OSS + CDN。

---

### 第三档：故障排查（最能拉开差距）

**Q13. 用户说"注册报错但账号建成了"，你怎么查？**

排查顺序：

1. **看日志**：`docker logs` 找 500 和堆栈，确认异常点
2. **看代码**：注册流程是 `INSERT` → 立刻 `findById` 回读那行 → 用它签 token
3. **找出环境差异**：本地单库复现不了，线上是写主库、读从库
4. **验证假设**：`SHOW REPLICA STATUS` 看 `Seconds_Behind_Source`；或在从库上直接查这条记录，确认还没同步
5. **结论**：写完后立刻去从库读自己刚写的行，binlog 还没应用 → 返回 `undefined` → 取 `.id` 抛异常 → 500，但 INSERT 已提交

修复分两层：

- **数据层**：请求级"已写过"标记（`AsyncLocalStorage`），写过之后同请求内的 SELECT 一律走主库
- **跨请求场景**：显式 `ex.primary`（例如保存地址后前端另发一个 GET 拉列表，那是新请求，带不上标记）

补 4 个单测覆盖作用域隔离和并发不串味。

**Q14. 网站 502，怎么定位是哪一层？**

502 的定义：网关从上游拿到了无效响应。看 nginx `error.log` 里的具体原因：

| 日志 | 含义 |
|---|---|
| `connect() failed (111: Connection refused)` | 上游没监听——进程挂了或端口不对 |
| `upstream prematurely closed connection` | 上游接受连接后立刻断开——进程崩了 |
| `upstream timed out (110)` | 上游处理太慢，超过 `proxy_read_timeout` |

然后**逐层收敛**：

```bash
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/api/health/ready   # app 本机
curl -s -o /dev/null -w "%{http_code}" http://172.25.133.216:3000/...          # 内网
curl -s -o /dev/null -w "%{http_code}" https://域名/...                        # 公网
```

哪一层开始返回非 200，问题就在那一层和上一层之间。同时看 `docker ps`（是否 Restarting）、
keepalived 状态（VIP 在哪台）。

**Q15. MySQL 从库延迟突然涨到 300 秒，怎么处理？**

先分清是 IO 卡还是 SQL 卡：

```sql
SHOW REPLICA STATUS\G
-- Replica_IO_Running / Replica_SQL_Running / Seconds_Behind_Source / Last_Error / Relay_Log_Pos
```

| 现象 | 原因 |
|---|---|
| IO 线程 No | 网络断、主库 binlog 被 purge、账号权限 |
| SQL 线程 Yes 但延迟涨 | 从库回放慢：大事务、从库有长查询阻塞、磁盘 IO 打满、单线程回放 |
| `Last_Error` 有内容 | 数据冲突（比如从库被直写过） |

**处理**：

1. 止血——业务侧把这类读切回主库（我们有 `ex.primary`，或临时清空 `MYSQL_READ_HOSTS`）
2. 找大事务：主库 `SHOW PROCESSLIST`、慢查询日志
3. 从库侧：`SHOW PROCESSLIST` 看有没有长查询占着锁
4. 长期：开并行复制（`replica_parallel_workers`）、控制大事务、给延迟加告警（我们配的是 > 60s 持续 5 分钟）

**Q16. 磁盘满了，服务会有什么表现？先删什么？**

表现：

| 组件 | 表现 |
|---|---|
| MySQL | `No space left on device`，写入失败；binlog 写不了 → 主从断 |
| Redis | `MISCONF ... RDB snapshots`，写命令被拒 |
| 应用 | 日志写不了、上传失败 |
| nginx | access log 写不了 |

处理顺序：

1. `df -h` 看哪个分区，`du -sh /*` 定位大目录
2. **应急先腾空间**：`> /var/log/xxx.log`（truncate 大日志，别 rm——进程还开着句柄，rm 了空间不释放）
3. 可以清：`docker system prune`（悬空镜像/停止的容器）、旧备份、`/tmp`
4. **不能乱删**：`/data/mysql`；binlog 要用 `PURGE BINARY LOGS` 而不是 `rm`
5. 之后查根因：日志没轮转？备份文件堆积？

我们的监控里有两条相关规则：剩余 < 15%（critical）和"按 6 小时趋势 4 小时内会写满"（warning，用 `predict_linear`）。

**Q17. `docker logs` 一直 `permission denied`，但宿主机 `cat` 正常，为什么？**

因为容器不是以 root 运行的。宿主机你是 root，`cat` 当然能读；容器里进程是 `nobody(65534)`，
读不了 root 独占（`600`）的文件。

排查：`ls -l` 看属主权限，`docker inspect <容器> --format '{{.Config.User}}'` 看运行用户。

修：`chown 65534:65534 file && chmod 640 file`。
**进容器的配置文件不能用 600**，除非把属主也改成容器用户。

（另一种是 SELinux 标签问题，`ls -Z` 看 context，挂载要加 `:z`。）

**Q18. 改了 nginx 配置、`reload` 了但没生效，可能是什么原因？**

按可能性排：

1. **单文件 bind mount + `git pull`**：git 用"写临时文件 + rename"替换，**inode 变了**，
   容器挂载还指着旧 inode → reload 读到的是旧内容。必须 `docker restart` / `--force-recreate`。
   判断方法：宿主机 `grep` 是新内容，`docker exec` 进去 `grep` 是旧内容，**连行号都不一样**。
2. **配置语法错**：`nginx -t` 不通过，reload 失败但旧配置继续跑，看起来"没生效"
3. **改的文件没被 include**：改了 `sites-available`，但 `nginx.conf` 没 include
4. **多台机器只改了一台**：VIP 切过去就"失效"了
5. **缓存层**：CDN 或浏览器缓存，`curl -I` 看响应头

---

### 第四档：工程化

**Q19. 你们的发布流程是什么？回滚要多久？**

**本项目实际**（手工 4 步）：

1. 本地 `git push`
2. node1 `git pull` → `docker build` → `docker push` Harbor（tag = commit sha）
3. node2 `git pull` → 改 `.env` 的 `APP_IMAGE` → `up -d --no-deps app`
4. node1 同样一套（这一步有约 60 秒零星 502）

回滚：`.env` 的 `APP_IMAGE` 指回上一个 tag → `up -d --no-deps app`，约 1 分钟。

**问题**：全靠人记命令。真实踩过的坑——漏了 `-f` 导致只加载根 compose，`MYSQL_HOST`
回落到容器名 `mysql`，报 `ENOTFOUND` 无限重启。

**改进方向**：把命令收进 `scripts/deploy-app.sh`（三文件叠加 + 健康检查 + 失败自动回滚），
CI 和人调同一个脚本。

**Q20. 怎么保证"测试没过不会上线"？**

**本项目实际**：GitLab CI 在 MR 阶段跑 lint + 六层验证 + e2e，`main` 分支保护要求流水线通过。
但**上线是手工的**，所以"测试通过"和"能不能上线"之间没有强制绑定——这是短板。

**生产做法**：流水线里加 build / deploy 阶段，部署 job 只能由 `main` 触发且需要人工确认，
镜像 tag 不可变，回滚也是流水线里的一个 job。

**Q21. 告警太多没人看，怎么治理？**

1. **按症状告警，不按原因告警**：报"入口不可用 / 5xx 超 1%"，不报"CPU 85%"。CPU 高但用户无感就不该吵人
2. **分级**：critical 走即时通道，warning 只在群里
3. **抑制**：主机抓不到时，抑制它上面的 MySQL/Redis/磁盘告警，避免一次故障刷十几条
4. **分组 + 节流**：`group_by` + `repeat_interval`（我们 critical 1h、warning 4h）
5. **可度量**：统计告警量/人/天、误报率；**从没被处理过的告警定期删掉**
6. **每条配 runbook**

**Q22. 怎么验证备份真的能恢复？**

`backup:verify` 只是校验文件完整性（能不能解压、SQL 能不能解析），**不等于能恢复**。

真演练：起一个临时 MySQL（不同端口），把 dump 导进去，然后和线上对 `COUNT(*)`：

```
users / products / orders / order_items / reviews / merchants
```

数字一致才算通过，同时记下"从起容器到能查询"的耗时，那就是 RTO。

**Q23. 有没有 SLO / 错误预算？**

**本项目实际**：没有正式 SLO，告警基于阈值和经验（主从延迟 > 60s、入口探测失败 3 分钟）。

要有 SLO，得先定义 SLI（可用性、延迟、错误率）→ 定目标（比如 99.9%）→ 算错误预算 →
告警改成"燃尽率"而不是单点阈值。这套项目规模不值得上，但概念要清楚。

**Q24. 配置和密钥怎么管理？**

**本项目实际**：`.env` 在服务器上手工维护，`.gitignore` 排除；密码分散在多处。

**问题**：容易漂移。真实踩过——两台 `.env` 少了一个 `UPLOADS_PEER`，导致跨机取图失效；
另一次把 node1 的 IP 写进了 node2 的 `.env`，端口绑不上直接启动失败。

**改进**：配置模板 + 启动时校验必需变量；再进一步是配置中心 / KMS，
密钥定期轮换、有审计。

---

## 4. 五道送命题

| 问题 | 不要这样答 | 应该这样答 |
|---|---|---|
| 为什么不用云 SLB？ | "因为免费" | "当时目标是练 HA 原理。生产我会选 SLB——没有脑裂风险、健康检查更准、能接 WAF。自建的价值是我知道 VIP 漂移的全过程。" |
| 有 CI/CD 吗？ | "有 CI" | "CI 有：GitLab 六层验证 + e2e。CD 没有，发布手工。这是我这个项目最明显的短板，下一步是抽统一部署脚本再接流水线。" |
| 为什么自建数据库不用 RDS？ | "RDS 太贵" | "成本和可控性。但它带来真实风险：数据节点是单点，主库挂了要人工切。RDS 能给自动切换和按时间点恢复，是我最想换的一环。" |
| 有 SLO 吗？ | 编一个数 | "没有正式 SLO，现在是阈值告警。要做正规得先有 SLI 和错误预算，这个规模不值得，但我知道路径。" |
| 出过什么故障？ | "没出过" | 讲下面两个故事 |

---

## 5. 两个必背的故障故事

### 故事一：注册报错但账号建成（读写分离）

**S** 上线后用户反馈「注册提示服务器开小差，但账号其实建成了」，本地怎么都复现不了。

**T** 定位为什么只在线上出现。

**A** 判断是环境差异：线上写主库、读从库。看代码发现注册流程 `INSERT` 后立刻 `findById`
回读自己那行去签 token，而从库 binlog 还没应用，返回 `undefined`，取 `user.id` 抛异常 → 500，
但事务已提交。修两层：数据层加请求级「已写过」标记（`AsyncLocalStorage`），写过之后同请求内
的读强制走主库；跨请求场景（保存地址后前端另发请求拉列表）用显式 `ex.primary`。

**R** 注册和地址保存都正常，另补 4 个单测覆盖作用域隔离与并发。

**这段能体现**：懂读写分离原理、会看代码、能从"本地复现不了"推断环境差异、修完补测试。

### 故事二：改了配置 reload 不生效（单文件挂载的 inode 陷阱）

**S** 把 CSS/JS 的缓存策略从 `expires 1h` 改成协商缓存，`nginx -t` 通过、`reload` 成功，
但 `curl -I` 返回的还是 `max-age=3600`。

**T** 找出为什么配置改了没生效。

**A** 对比宿主机和容器内的文件：宿主机第 218 行是 `expires -1`，容器内第 215 行还是 `expires 1h`，
**连行号都不同**——说明容器读的是更早的版本。原因是 compose 把单个文件挂进容器，
而 `git pull` 用"写临时文件 + rename"替换，inode 变了，容器挂载还指着旧 inode。
`nginx -s reload` 只是让 nginx 重读那个路径，读到的是旧 inode 的内容。

**R** `docker restart nginx` 重新解析挂载路径后生效。沉淀成规则：**凡是 git 改过的挂载文件，
一律 restart/recreate，别只 reload**；长期解法是改成目录挂载。

**这段能体现**：会分辨"宿主机正常、容器异常"、懂 inode 与 bind mount 机制、能把个案沉淀成规则。

---

## 6. 五个薄弱点（主动说出来，比被问出来好）

| 薄弱点 | 标准答话 |
|---|---|
| 没有 CD | "发布是手工 4 步。已知短板，改进路径是先抽 `deploy-app.sh` 统一入口（三文件叠加 + 健康检查 + 失败回滚），再接流水线做 node2 自动、node1 手动门禁。" |
| 单可用区 | "三台同区，AZ 故障全挂。生产要跨 AZ：应用至少 2 AZ，数据库用多 AZ 高可用版。" |
| 上传文件在本地盘 | "现在靠'向对端取一次'兜底，是补丁。正解是 OSS + CDN，能同时解决多机一致、扩容、备份三个问题。" |
| 数据库单点 | "自建主从，切主靠人工。应该上 RDS 高可用版。" |
| 应用层无指标 | "只有系统层，看不到接口 5xx 和 P95。要加 `/metrics`，但那是开发侧的事——运维不该为监控去改业务代码，应该提供统一的接入中间件。" |

最后这条很加分：它体现你懂**职责边界**，而不是"能改代码就顺手改"。

---

## 7. 面试前 checklist

- [ ] 白纸 3 分钟画出架构图和数据流向
- [ ] 两个故障故事能脱稿讲（各 90 秒）
- [ ] 五个薄弱点的"改进方案"能说清第一步做什么
- [ ] 关键参数能报出来：`max_fails=2 fail_timeout=5s`、13 条规则、11 个 target、抓取 15s/30s
- [ ] 被问到不会的，回答"这块我没做过，我的理解是……，不确定的地方是……"，**不要编**

---

## 8. 常用命令速查（现场可能让你敲）

```bash
# 看服务状态
docker compose -f docker-compose.yml -f deploy/ha/docker-compose.ha.yml \
               -f deploy/ha/docker-compose.app.yml ps
curl -s http://127.0.0.1:3000/api/health/ready | head -c 200

# 主从状态
docker exec -i mysql mysql -uroot -p"$PW" -e "SHOW REPLICA STATUS\G" | \
  grep -E "Running|Seconds_Behind|Last_Error"

# VIP 在哪台
ip -br a | grep 172.25.133.100
systemctl status keepalived

# 告警规则校验 / 规则单测
docker exec prometheus promtool check rules /etc/prometheus/alerts.yml
docker run --rm --entrypoint promtool \
  -v "$PWD/alerts.yml:/etc/prometheus/alerts.yml:ro" \
  -v "$PWD/rules.test.yml:/etc/prometheus/rules.test.yml:ro" \
  prom/prometheus:v2.54.0 test rules /etc/prometheus/rules.test.yml

# 抓取目标健康
curl -s http://127.0.0.1:9090/api/v1/targets | grep -o '"health":"[a-z]*"' | sort | uniq -c

# 磁盘
df -h; du -sh /var/log/* | sort -h | tail
```
