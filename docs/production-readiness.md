# 生产级差距清单（Production Readiness Gaps）

> **定位**：本项目是一个「单人可演示、可回滚、可持续部署」的完整工程实践，**不是生产系统**。
> 本文记录它距离生产还差什么、什么条件下必须补、补的时候怎么做 —— 供以后有空时按图施工。
>
> 记录时间：2026-12-01（云服务器即将释放，现场重建以此文为准）

---

## 一、已经做到的（作为一条「交付链路」它是完整的）

| 能力 | 状态 | 证据 |
|---|---|---|
| 代码托管 + 分支保护 + MR 门禁 | ✅ | GitLab，`main` 不允许直推 |
| 自动化测试 | ✅ | 149 个单测，在流水线内跑 |
| 产物不可变 | ✅ | tag = commit sha，禁止 `latest` |
| 自动部署 | ✅ | push 后约 4 分钟上线，无人干预 |
| 失败自动回滚 | ✅ | 实测：坏镜像 → 12 次 502 → 10 秒退回上一版 |
| 部署通知 | ✅ | 钉钉，成功/失败都推，带构建链接 |
| 每日数据库备份 | ✅ | cron 03:00，保留 7 天，`gzip -t` 校验 |
| 流水线即代码 | ✅ | `Jenkinsfile` 在仓库，不依赖 Jenkins 实例状态 |

**结论**：链路上没有断点。缺的都不是「流程」，是「生产环境才需要的那层」。

---

## 二、差距清单

### P0 —— 不补就不能叫生产

#### 1. 没有运行时告警

| | |
|---|---|
| **现状** | `deploy.sh` 的健康检查只在**部署那一刻**跑一次。部署完，系统就没人盯了。 |
| **风险** | 站点 502、容器被 OOM 杀掉、磁盘写满 —— 都要等用户投诉才知道。凌晨出故障等于失联到天亮。 |
| **判断依据** | 自动化的成熟度 = **能自动发现异常**，不只是自动执行。现在只有「部署结果通知」，没有「运行状态告警」。 |

**补法（约 20 分钟）**

1. 业务机加 cron，每 5 分钟打一次 `https://127.0.0.1/api/health/ready`（`curl -sk`，因为走 IP 访问证书域名不匹配）
2. 失败计数写到 `/tmp/`，连续 3 次非 200 才告警 —— 避免瞬时抖动刷屏
3. 告警走现成的 `scripts/notify.sh` + `dingtalk-webhook`，不用新增组件
4. 恢复后再推一条「已恢复（中断 N 分钟）」
5. 硬要求：**告警内容必须带「连续失败了几次、从什么时候开始」**，否则收到消息也不知道严重程度

同一套巡检里顺手加上：`df -h /` 超过 85%、容器 `Exited` 检测。

> 巡检脚本必须自己不会成为故障源 —— 任何异常都静默退出，不能因为告警发不出去就把 cron 刷爆。

#### 2. 备份与数据库同盘

| | |
|---|---|
| **现状** | `/opt/jiayu/backups/` 和 MySQL 数据文件在同一块系统盘上。 |
| **风险** | 硬盘故障 / 误删 / 机器被释放 —— 数据和备份一起没。**2026-11-28 已经真实发生过一次**，当时靠本地留了一份 dump 才救回来。 |
| **补法** | 二选一（都约 10 分钟）：<br>① 每周日手动 `scp -r` 到本地（零成本，靠人记得）<br>② `ossutil` 传 OSS，cron 自动（几元/月，可靠） |

**配套要求**：备份的成败必须有人能看到。现在 cron 只写 `/var/log/jiayu-backup.log`，失败了没人知道 —— 和 P0-1 一起做，巡检里加一条「今天有没有生成备份文件」。

---

### P1 —— 有真实用户后一个月内必须补

| # | 差距 | 现状与风险 | 补法 |
|---|---|---|---|
| 3 | **全线单点** | 业务机挂了全站不可用；CI 机挂了不影响线上，但没法发布。两台都是单实例，没有任何冗余。 | 业务机加到 2 台 + SLB（云负载均衡）；或 keepalived + HaVip。**代价是成本翻倍**，个人项目没必要，真上生产必须做。 |
| 4 | **数据库变更未纳管** | 建表/改字段全靠手工进容器执行，没有迁移脚本、没有版本记录。改了表结构后「回滚代码」是**假回滚** —— 老代码读不了新表。 | 引入迁移目录（`migrations/NNN_xxx.sql`）+ 流水线里执行。**关键约束：必须 expand-contract**（先加新字段双写 → 切读 → 确认无需回滚再删旧字段），不能一步 `DROP COLUMN`。 |
| 5 | **无日志聚合** | 日志在 `docker logs` 里，容器重建就丢。排查问题只能 `docker compose logs app --tail=100` 现场看。 | 轻量方案：Loki + Promtail（单容器）。或最简：`docker compose` 加 `logging` driver 写文件 + 按天切割。**检索能力**是排障效率的分水岭。 |
| 6 | **凭据管理粗糙** | `.env` 明文躺在 `/opt/jiayu/.env`（权限 600）；SSH 私钥存在 Jenkins 凭据里；MySQL 口令是 10 位、含符号的短口令，可被字典攻击。 | 短期：确认 `.env` 权限 600、MySQL 口令换成 20 位随机串、`.gitignore` 覆盖所有 env。长期：用云 KMS / Vault。**当前风险可接受**，因为这些凭据只在内网用，且端口不对公网暴露。 |

---

### P2 —— 多人协作 / 有合规要求时才需要

| # | 差距 | 说明 |
|---|---|---|
| 7 | registry 无认证 | 见「三、故意不做的」 |
| 8 | 无多环境（测试/预发） | 只有一套生产。改动直接上线，没有缓冲。单人有回滚能力时可接受。 |
| 9 | 无蓝绿 / 金丝雀 | 部署期间站点中断 10–20 秒（app 容器重建 + nginx 重启）。要零中断需要双份资源。 |
| 10 | 无镜像扫描 / SBOM | 镜像里有什么漏洞不知道。`trivy image <镜像>` 一条命令能补上基础能力。 |

---

## 三、故意不做的（以及翻案条件）

这些不是遗漏，是**权衡后的决定**。写下来是为了将来能判断「该翻案了」。

| 不做的事 | 理由 | 什么时候必须翻案 |
|---|---|---|
| **registry 加 htpasswd 认证** | 要能推镜像，前提是已经进了 VPC。到那一步攻击者能做的事远超推镜像（直连数据库、抓内网流量）。守一个已经开了的门没意义。而且会给业务机引入「凭据过期/丢失 → 部署失败」这个原本不存在的故障点。 | ① 同一 VPC 里出现第三台机器（哪怕是临时开的）<br>② 有第二个人要推镜像 → 这时候要的是 **RBAC**（Harbor），不是 htpasswd<br>③ 要过合规/等保 |
| **上 K8s** | 三台机器用不上。K8s 解决的是「几十个实例的编排」，这个规模上 K8s 是给自己找事，而且运维 K8s 本身比运维三台 ECS 复杂。 | 实例数超过 10 台，或者需要自动扩缩容 |
| **蓝绿部署** | 需要双份资源，成本翻倍。当前中断 10–20 秒，对一个作品项目完全可接受。 | 有付费用户且 SLA 要求 99.9% |
| **完整监控栈（Prometheus + Grafana）** | 曾经在 5 台机器时代跑通过（配置还在 `deploy/monitor/`：`prometheus.yml`、`alerts.yml`、`blackbox.yml`、`grafana` 看板、钉钉 webhook 全都在），但一台 4C8 同时跑 GitLab + Jenkins + 监控，内存和 IOPS 都扛不住。 | 有独立的一台监控机，或业务量需要看趋势/容量规划 |

---

## 四、现场重建路径（服务器释放后照这个走）

### 4.1 需要从备份恢复的东西

| 资产 | 来源 | 备注 |
|---|---|---|
| 代码 | GitHub `jiayu-mall` / GitLab | 完整，含 163 张商品图 |
| 数据库 | 本地 `D:/jiayu-backup/*.sql.gz` 或最新一次业务机备份 | 导入前确认尾部 `-- Dump completed` |
| 配置 | `env-node1.tar.gz`（历史参考） | 有 4 个双机专用键要删：`UPLOADS_PEER`、`MYSQL_READ_HOSTS`、`PRIVATE_IP`、`UPSTREAM_FILE` |
| 证书 | `certs-node1.tar.gz` | 阿里云 DV 证书，到期 2027-02-19，**不会自动续期** |
| 镜像 | 从代码重建，不需要保留 | tag = commit sha，可复现 |

### 4.2 业务机（单机全栈）

```bash
# 1. 基础
curl -fsSL https://get.docker.com | sh && systemctl enable --now docker
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo "/swapfile none swap sw 0 0" >> /etc/fstab

# 2. 代码
mkdir -p /opt && git clone <gitlab-url> /opt/jiayu && cd /opt/jiayu

# 3. 配置（参考 env-node1.tar.gz，删掉双机键）
cat > .env <<'EOF'
MALL_SECRET=<openssl rand -hex 32>
MYSQL_ROOT_PASSWORD=<强口令>
MYSQL_PASSWORD=<强口令>
MYSQL_USER=jiayu
MYSQL_DATABASE=jiayu
HTTP_PORT=80
APP_IMAGE=jiayu-mall:latest
EOF
chmod 600 .env

# 4. 数据
docker compose up -d mysql redis && sleep 30
gzip -dc <dump>.sql.gz | docker compose exec -T mysql mysql -uroot -p'<口令>'   # -T 不能少
docker compose exec mysql mysql -uroot -p'<口令>' -N -e \
  "SELECT (SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM products),(SELECT COUNT(*) FROM orders),(SELECT COUNT(*) FROM reviews)" jiayu
# 期望 16  40  3  160

# 5. 证书 + 应用
mkdir -p /data/certs/jiayu && cp fullchain.pem privkey.pem /data/certs/jiayu/
docker compose build app && docker compose up -d app
echo "UPSTREAM_FILE=upstream.conf" > deploy/nginx/.env   # 单机必须改，默认指向双机 IP
cd deploy/nginx && docker compose up -d

# 6. 验收
curl -sk https://127.0.0.1/api/health/ready
```

### 4.3 CI 机

GitLab / Jenkins / registry 三个容器，启动命令见 `docs/cicd-from-zero.md`（`cicd-playbook` 仓库）。
**注意管好内存**：GitLab 3.5G + Jenkins 1G + 构建峰值 2G，8G 机器余量只有 1G 左右。

### 4.4 重建后必须改的两处「写死值」

| 文件 | 变量 | 说明 |
|---|---|---|
| `Jenkinsfile` | `REGISTRY` | registry 的地址（内网 IP:端口） |
| `Jenkinsfile` | `BUSINESS_HOST` | 业务机内网 IP |
| `Jenkinsfile` | `HOST_WORKSPACE` | Jenkins workspace 在宿主机上的路径，**Job 改名要同步改** |

外加 GitLab 里的 webhook URL（指向 Jenkins 的 `/project/<job名>`）。

### 4.5 Jenkins 的三个凭据（重建后必建）

| ID | 类型 | 用途 |
|---|---|---|
| `gitlab-token` | 用户名密码 | 拉代码 |
| `deploy-ssh-key` | SSH 私钥 | 部署到业务机 |
| `dingtalk-webhook` | Secret text | 通知 |

---

## 五、怎么算「到了生产级」

不要用「功能有没有」来验收，用这四个数（DORA）：

| 指标 | 目标 | 当前实测 |
|---|---|---|
| 部署频率 | ≥ 每天 1 次 | 按需，一晚可多次 |
| 变更前置时间（commit → 上线） | < 1 小时 | **约 4 分钟** |
| 变更失败率 | < 15% | 人为 1 次 / 真实 0 次（样本太小） |
| 恢复时间 MTTR | < 1 小时 | **约 10 秒**（自动回滚） |

前两项和第四项都达标了。**卡住「生产级」的从来不是这四个数，是 P0 那两条**：出事了没人知道、备份和数据库一起没。

补完 P0 两条，这个项目就可以说「准生产」；再补 P1 的四条，才算「生产」。
