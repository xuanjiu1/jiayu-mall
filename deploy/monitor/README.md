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
                     ┌─────────────┴────────────┐    https://example.com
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
CREATE USER IF NOT EXISTS 'exporter'@'10.0.0.%' IDENTIFIED BY '换成强密码';
GRANT PROCESS, REPLICATION CLIENT, SELECT ON *.* TO 'exporter'@'10.0.0.%';
FLUSH PRIVILEGES;
SQL
```

> 只给三个只读权限：`PROCESS`（看进程/连接数）、`REPLICATION CLIENT`（看主从状态）、`SELECT`（看 performance_schema）。
> 用户建在主库，会随复制同步到两台从库，不用在 node1/node2 重复创建。

### ② node3：起监控栈（分步执行）

```bash
# 1) 数据目录：属主必须对，否则容器写不进去
mkdir -p /data/monitor/{prometheus,alertmanager,grafana}
chown -R 65534:65534 /data/monitor/prometheus /data/monitor/alertmanager
chown -R 472:472 /data/monitor/grafana
ls -ld /data/monitor/*

# 2) 环境变量：只被 compose 以 root 读，600 就够
cd /opt/jiayu/deploy/monitor
cp .env.example .env && vi .env
chmod 600 .env

# 3) 两个含密码的配置，从模板复制后编辑
cp alertmanager.example.yml alertmanager.yml
cp dingtalk.example.yml dingtalk.yml

# 4) 关键一步：属主给 nobody、权限 640
chown 65534:65534 alertmanager.yml dingtalk.yml
chmod 640 alertmanager.yml dingtalk.yml
ls -l alertmanager.yml dingtalk.yml

# 5) 先校验，别等容器起一半才发现写错
#    注意 --entrypoint promtool：prometheus 镜像默认入口是 /bin/prometheus，
#    不覆盖入口的话 "promtool" 会被当成 prometheus 的参数，报 unexpected promtool
docker run --rm --entrypoint promtool \
  -v "$PWD/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$PWD/alerts.yml:/etc/prometheus/alerts.yml:ro" \
  docker.io/prom/prometheus:v2.54.0 \
  check config /etc/prometheus/prometheus.yml

docker run --rm --entrypoint amtool \
  -v "$PWD/alertmanager.yml:/etc/alertmanager/alertmanager.yml:ro" \
  docker.io/prom/alertmanager:v0.27.0 \
  check-config /etc/alertmanager/alertmanager.yml

# 6) 启动
docker compose up -d
docker compose ps
```

#### 权限为什么这样设

这套栈的容器**不是以 root 运行的**，这是权限问题的唯一根源：

| 文件 / 目录 | 属主 | 权限 | 漏了会怎样 |
|---|---|---|---|
| `/data/monitor/prometheus`、`/data/monitor/alertmanager` | `65534` | 755 | 写不进 TSDB，`permission denied` 后无限重启 |
| `/data/monitor/grafana` | `472` | 755 | Grafana 起不来 |
| `alertmanager.yml`、`dingtalk.yml` | `65534` | **640** | 宿主机 `cat` 正常，容器里 `permission denied` —— 最容易被误判成"配置写错" |
| `.env` | `root` | 600 | 正常：它只被 compose 读取，不进容器 |
| `prometheus.yml`、`alerts.yml`、`blackbox.yml` | `root` | 644 | 正常：镜像内是 65534，644 可读 |

> **教训**：这里曾写成对三个文件统一 `chmod 600`，结果 Alertmanager 和 dingtalk 适配器同时重启循环。
> 判断依据是「文件由谁读」——进容器的配置文件不能用 600，除非把属主也改成容器用户。

#### 想清空重来

```bash
cd /opt/jiayu/deploy/monitor
docker compose down                       # 必须先于删 .env，否则 compose 缺变量报错
rm -f .env alertmanager.yml dingtalk.yml
rm -rf /data/monitor/prometheus /data/monitor/alertmanager /data/monitor/grafana
# 然后从第 1 步重新来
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
ssh -L 3001:127.0.0.1:3001 root@<node1-eip>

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
curl -s http://10.0.0.13:9100/metrics | head -3
curl -s http://10.0.0.13:9104/metrics | grep -c mysql_up
curl -s http://10.0.0.12:9121/metrics | grep -c redis_up

# ② Prometheus 里所有 target 是否 UP（SSH 隧道后用浏览器看更直观）
ssh -L 9090:127.0.0.1:9090 root@<node1-eip>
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

### 告警规则单测（改了 `alerts.yml` 必跑）

`rules.test.yml` 用 `promtool` 的规则测试，喂模拟序列断言「该触发」和「不该触发」，
覆盖全部 13 条规则。纯离线执行，不连线上 Prometheus。

```bash
docker run --rm --entrypoint promtool \
  -v "$PWD/alerts.yml:/etc/prometheus/alerts.yml:ro" \
  -v "$PWD/rules.test.yml:/etc/prometheus/rules.test.yml:ro" \
  docker.io/prom/prometheus:v2.54.0 \
  test rules /etc/prometheus/rules.test.yml
#   → SUCCESS
```

失败时会打印「期望 vs 实际」。最常见的三类差异：标注文本差一个标点、
`exp_labels` 多/少一个标签（表达式里的 `by (...)` 会聚合掉标签）、
`eval_time` 卡在 `for` 的边界上（往后挪一分钟）。

> 为什么值得做：规则写错的典型表现是「该响的时候不响」，这种错误在运行时几乎无法察觉。
> 有了这个文件，改阈值、改表达式后能立刻知道有没有写坏，也可以挂进 CI。

## 五、几个必须知道的坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `prometheus` 拉镜像失败 | Harbor 代理里没有 `prom/*` 命名空间 | 把 `.env` 的 `REGISTRY` 改成 `docker.io`，或让代理回源一次 |
| 钉钉返回 400 / 收不到 | 机器人开了「加签」但没填 `secret` | 编辑 `dingtalk.yml` 补 `secret: SEC...` |
| `alertmanager` / `dingtalk-webhook` 无限重启，日志 `permission denied` | 配置被 `chmod 600` 成 root 独占，而容器以 `nobody(65534)` 运行 | `chown 65534:65534 alertmanager.yml dingtalk.yml && chmod 640 ...` |
| `prometheus` 重启，日志 `field alert not found in type rulefmt.RuleGroup` | `alerts.yml` 里某组规则的缩进比同级少，掉到了 `groups` 层级；或该组缺 `- name:` / `rules:` | 规则统一 6 空格、规则内键 8 空格；每组都要显式写 `- name` + `rules:` |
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
| **邮件告警通道**（`critical` 同时发 163 邮箱） | 运维 | **当前未接**。原因：Alertmanager 只支持 587 STARTTLS，不支持 465 隐式 TLS。加之前先验证 `curl -s -v --max-time 6 telnet://smtp.163.com:587` 能出 `220` 横幅；不通就放弃邮件（或用 QQ 邮箱的 587）。配置见 `alertmanager.example.yml` 的 `email_configs`，注意改完要 `chown 65534 + chmod 640` 再 `--force-recreate` |
| 监控面板对外访问（子域名 + Basic Auth） | 运维 | 现在只能 SSH 隧道。生产做法是入口 nginx 加 `monitor` 子域名 + `auth_basic`，`proxy_pass` 直连 node3 的 3001（不能走 `mall_app` upstream） |
| 规则单测挂进 CI | 运维 | `rules.test.yml` 已就绪，在 `scripts/check-deploy.js` 里调一次 `promtool test rules` 即可拦住写坏的规则 |
