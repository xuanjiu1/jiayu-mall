# 佳屿商城 · 监控层（阶段一：系统层）

Prometheus + Alertmanager + Grafana + exporter，**不改一行业务代码**。

## 一、这套东西长什么样

```
                    ┌─────────────────────────── node3 ───────────────────────────┐
                    │  prometheus ──► alertmanager ──► dingtalk ──► 钉钉群        │
                    │      │              └───────► 邮件（163）                    │
                    │      └──► grafana（127.0.0.1:3001，SSH 隧道访问）            │
                    │                                                             │
                    │  node-exporter(9100) / mysqld-exporter(9104) / blackbox(9115)│
                    └──────────────┬──────────────────────────┬───────────────────┘
                                   │ 抓取                     │ 探测
                     ┌─────────────┴────────────┐    https://jiayu.xiaojia.online
                     │ node1 (.216)  node2 (.217)│
                     │ node-exporter  9100       │
                     │ mysqld-exporter（从库）9104│
                     │ redis-exporter 9121       │
                     └───────────────────────────┘
```

**分工**：本目录只做「采集 + 存储 + 展示 + 告警」，应用侧不需要任何改动。
应用级的按接口 QPS/延迟指标属于开发交付物，见文末「后续」。

## 二、部署顺序

### ① 准备监控账号（node3，主库）

```bash
cd /opt/jiayu/deploy/mysql
PW=$(grep -m1 '^MYSQL_ROOT_PASSWORD=' .env | cut -d= -f2-)

docker exec -i mysql mysql -uroot -p"$PW" jiayu <<'SQL'
CREATE USER IF NOT EXISTS 'exporter'@'172.25.133.%' IDENTIFIED BY '换成强密码';
GRANT PROCESS, REPLICATION CLIENT, SELECT ON *.* TO 'exporter'@'172.25.133.%';
FLUSH PRIVILEGES;
SQL
```

> 只给三个只读权限：`PROCESS`（看进程/连接数）、`REPLICATION CLIENT`（看主从状态）、`SELECT`（看 performance_schema）。
> 用户建在主库，会随复制同步到两台从库，不用在 node1/node2 重复创建。

### ② node3：起监控栈

```bash
mkdir -p /data/monitor/{prometheus,alertmanager,grafana}
cd /opt/jiayu/deploy/monitor

cp .env.example .env && vi .env          # 至少填 PRIVATE_IP / GRAFANA_PASSWORD / MYSQL_EXPORTER_PASSWORD
cp alertmanager.example.yml alertmanager.yml && vi alertmanager.yml   # 填 163 账号
cp dingtalk.example.yml dingtalk.yml && vi dingtalk.yml               # 填钉钉 access_token
chmod 600 .env alertmanager.yml dingtalk.yml

# 先校验配置，别等容器起了一半才发现写错
docker run --rm -v "$PWD/prometheus.yml:/p.yml:ro" -v "$PWD/alerts.yml:/a.yml:ro" \
  172.25.128.1:80/dockerhub/prom/prometheus:v2.54.0 \
  promtool check config /p.yml

docker compose up -d
docker compose ps
```

### ③ node1 / node2：各起一套采集端

```bash
mkdir -p /opt/jiayu/deploy/monitor
cd /opt/jiayu/deploy/monitor

cp .env.example .env && vi .env          # 填 PRIVATE_IP（各填自己的）、MYSQL_EXPORTER_PASSWORD、REDIS_PASSWORD

docker compose -f agent-compose.yml up -d
docker compose -f agent-compose.yml ps
```

### ④ 安全组

| 端口 | 来源 | 说明 |
|---|---|---|
| 9100 / 9104 / 9121 | **node3 的内网 IP** | 只让 Prometheus 抓，公网一律不通 |
| 9090 / 9093 / 3001 | 不开放 | 只绑 127.0.0.1，走 SSH 隧道 |

## 三、访问 Grafana

```bash
# 本地终端执行，保持窗口不关
ssh -L 3001:127.0.0.1:3001 root@8.217.64.197

# 然后浏览器打开
http://127.0.0.1:3001     # admin / .env 里的 GRAFANA_PASSWORD
```

导入看板（Dashboards → New → Import，填 ID）：

| 看板 | ID | 用途 |
|---|---|---|
| Node Exporter Full | `1860` | CPU/内存/磁盘/网络全套 |
| MySQL Overview | `7362` | 连接数、QPS、慢查询、主从 |
| Redis Dashboard | `763` | 内存、命中率、连接数 |

## 四、验收清单

```bash
# ① 各个 exporter 能否单独取到数据
curl -s http://172.25.133.218:9100/metrics | head -3
curl -s http://172.25.133.218:9104/metrics | grep -c mysql_up
curl -s http://172.25.133.217:9121/metrics | grep -c redis_up

# ② Prometheus 里所有 target 是否 UP（SSH 隧道后用浏览器看更直观）
ssh -L 9090:127.0.0.1:9090 root@8.217.64.197
#   http://127.0.0.1:9090/targets     全部应显示 UP

# ③ 告警规则是否加载
docker exec prometheus promtool check rules /etc/prometheus/alerts.yml

# ④ 手动造一条测试告警，验证「钉钉 / 邮件」真的能收到
docker exec alertmanager amtool alert add test severity=critical host=node1 \
  --alertmanager.url=http://127.0.0.1:9093
#   钉钉群应在 30 秒内收到；没收到就去 docker logs alertmanager 看发送结果
docker exec alertmanager amtool alert add test-warn severity=warning host=node1 \
  --alertmanager.url=http://127.0.0.1:9093
```

## 五、几个必须知道的坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `prometheus` 拉镜像失败 | Harbor 代理里没有 `prom/*` 命名空间 | 把 `.env` 的 `REGISTRY` 改成 `docker.io`，或让代理回源一次 |
| 钉钉返回 400 / 收不到 | 机器人开了「加签」但没填 `secret` | 编辑 `dingtalk.yml` 补 `secret: SEC...` |
| 邮件发不出去 | 用了 465（隐式 TLS），Alertmanager 不支持 | 必须 587 + `require_tls: true`；163 若拒绝 587 就放弃邮件，只留钉钉 |
| 磁盘告警乱报 | overlay/tmpfs 被当成真实分区 | 已在 node-exporter 的 `--collector.filesystem.mount-points-exclude` 里排除 |
| 证书告警不出现 | 探测目标是 `/api/health`（对外 403） | 已改成探测首页 `/` |

## 六、后续（不在本阶段）

| 项 | 归属 | 说明 |
|---|---|---|
| 应用 `/metrics`（按接口 QPS/延迟/5xx） | **开发** | 建议抽成统一中间件，而不是每个接口手写埋点 |
| nginx `stub_status` | 运维 | 能补上入口层的连接数/请求数，需改 `deploy/nginx.conf` 并重启入口 |
| 日志集中（Loki）、链路（Tempo） | 运维 | 阶段三 |
| 双 Prometheus + 远程写 | 运维 | 单站演示不需要，做了也讲不出收益 |
