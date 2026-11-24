# 佳屿商城 · HTTPS 上线 Runbook

> **纯操作手册**：每步给命令 + 期望输出，照着走即可。
> 原理与决策理由见 `docs/https.md`；本文只回答"现在敲什么、看到什么算过"。
>
> 适用：集群已在 HTTP 下正常服务，要把入口切成 HTTPS。
> 全程约 40 分钟。标 **⏸** 的位置可以安全中断，不会留下半成品状态。

---

## 0. 前置检查

**0.1 当前状态确认**（node1 上）

```bash
docker compose -f /path/to/deploy/nginx/docker-compose.yml ps
ip -4 a | grep 172.25.133.100          # VIP 在某台上
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1/   # 200 = 现在是 HTTP 在服务
```

三条都要正常再往下。如果 VIP 不在任何一台，先修 keepalived，别叠加变更。

**0.2 变量约定**（后面命令都基于这两个变量，先设好）

```bash
REPO=$(git rev-parse --show-toplevel)   # 在仓库任意子目录执行都行
cd "$REPO" && echo "$REPO"
```

| 变量 | 用途 |
|---|---|
| `$REPO` | 仓库根，下文所有 `deploy/...` 路径相对它 |
| `/data/certs/jiayu` | 证书落盘位置（两台一致） |

---

## 1. 申请证书（阿里云控制台，约 10 分钟）

| 步骤 | 操作 |
|---|---|
| 1 | 数字证书管理服务 → **SSL 证书** → 免费证书 → 创建证书 |
| 2 | 选「个人测试证书（免费版）」，数量 1 |
| 3 | 点 **证书申请**，域名填 `jiayu.xiaojia.online` |
| 4 | 域名验证方式选 **手动 DNS 验证**（比文件验证省事，不用改 nginx） |
| 5 | 按提示到 DNS 控制台加一条 `TXT` 记录，等 1~10 分钟生效 |
| 6 | 回来点 **验证**，状态变 **已签发** |
| 7 | 点 **下载** → 服务器类型选 **Nginx** → 得到 zip |

下载的 zip 里通常有两个文件：

```
xxxxx_jiayu.xiaojia.online.pem    ← 证书（含中间证书）
xxxxx_jiayu.xiaojia.online.key    ← 私钥
```

> ⚠️ **私钥泄露等于证书作废**。这个 zip 不要放网盘、不要进 Git、不要发群里。
> 项目 `.gitignore` 已挡 `*.pem` / `*.key`，但别依赖它——靠习惯。

---

## 2. 本地整理与校验（3 分钟）

**2.1 解压 + 改名为 nginx 期望的名字**

```bash
mkdir -p ~/WorkBuddy/.tmp-cert && cd ~/WorkBuddy/.tmp-cert
unzip -o ~/Downloads/xxxxxx_jiayu.xiaojia.online_nginx.zip

# 统一改名（nginx.conf 里写死的是这两个名字）
mv *_jiayu.xiaojia.online.pem fullchain.pem
mv *_jiayu.xiaojia.online.key privkey.pem
ls -l
```

**2.2 五项本地校验——不合格就别传上去**

```bash
# ① 域名对不对
openssl x509 -in fullchain.pem -noout -subject

# ② 有效期
openssl x509 -in fullchain.pem -noout -dates

# ③ SAN 是否含 www（阿里云免费证书默认带）
openssl x509 -in fullchain.pem -noout -ext subjectAltName

# ④ 链里有几张证书（必须 ≥2：叶证书 + 中间证书）
grep -c "BEGIN CERTIFICATE" fullchain.pem

# ⑤ 私钥与证书是否配对（两个 md5 必须完全相同）
openssl x509 -in fullchain.pem -noout -pubkey | openssl md5
openssl rsa -in privkey.pem -pubout 2>/dev/null | openssl md5
```

| 检查 | 期望 |
|---|---|
| ① | `subject=CN = jiayu.xiaojia.online` |
| ② | `notAfter` 在未来 3 个月内（免费证书 90 天） |
| ③ | 含 `DNS:jiayu.xiaojia.online`，可能还有 `DNS:www.jiayu.xiaojia.online` |
| ④ | `2`（是 `1` 说明只有叶证书，客户端会报链错误） |
| ⑤ | 两行 md5 一致 |

---

## 3. 上传到两台

```bash
cd ~/WorkBuddy/.tmp-cert

scp fullchain.pem privkey.pem root@8.217.64.197:/tmp/      # node1
scp fullchain.pem privkey.pem root@47.238.223.197:/tmp/    # node2
```

> 证书不进中转、不进 Git、不打包——直接 scp 到目标机，减少中间落盘。

---

## 4. 放置与权限（两台各做一遍）

**逐条粘贴，不要一次贴多行**（粘多行时终端吞字符，曾把 `mkdir` 变成 `rmdir`/`rmkdir`，导致后面 `mv` 全部失败）。

```bash
mkdir -p /data/certs/jiayu
```

```bash
ls -ld /data/certs/jiayu
```

```bash
ls -l /tmp/*.pem
```

上面三条都正常后：

```bash
mv /tmp/fullchain.pem /tmp/privkey.pem /data/certs/jiayu/
```

```bash
chown root:root /data/certs/jiayu/fullchain.pem /data/certs/jiayu/privkey.pem
chmod 644 /data/certs/jiayu/fullchain.pem
chmod 600 /data/certs/jiayu/privkey.pem
```

```bash
ls -l /data/certs/jiayu/
```

期望：

```
-rw-r--r-- 1 root root 3854 ... fullchain.pem
-rw------- 1 root root 1675 ... privkey.pem
```

**为什么私钥 600 不影响 nginx**：nginx master 以 root 身份读私钥，再把已打开的 fd 传给 worker，所以 worker 是 `nginx` 用户也能用。

**4.1 服务器上再验一次（防止 scp 截断）**

```bash
grep -c "BEGIN CERTIFICATE" /data/certs/jiayu/fullchain.pem    # 2
openssl x509 -in /data/certs/jiayu/fullchain.pem -noout -subject -dates
```

---

## 5. 校对配置（node1 先做，确认无误再上 node2）

```bash
cd "$REPO"
git pull --ff-only
git log --oneline -1        # 确认已含 HTTPS 那笔提交
```

```bash
cd "$REPO/deploy/nginx"
cat .env | grep -E 'HTTPS_PORT|HEALTH_PORT'
```

期望 `HTTPS_PORT=443`、`HEALTH_PORT=8081`。缺了就从 `.env.example` 补。

```bash
docker compose config | grep -E 'published|host_ip'
```

期望能看到 80 / 443 / 8081 三个 `published`，且 8081 附近有 `host_ip: 127.0.0.1`。

> `docker compose config` 是"变量替换后、真正交给 Docker 的最终配置"。变量没读到会在这里暴露，比等容器起来再猜快得多。

---

## 6. 语法检查（不动线上容器）

```bash
docker compose run --rm --no-deps nginx nginx -t
```

期望：

```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

这一步起一个一次性容器，用**新配置 + 真实证书**跑一遍语法检查，跑完自动删。线上老容器全程继续服务。

> `--no-deps` 不是为了避免端口冲突（compose 里 mysql/redis 用 `expose` 不占宿主端口），
> 而是为了不把 app/mysql/redis 一起拉起来白等 30~60 秒。

**⏸ 到这里都可以安全停。** 线上还是 HTTP，没有任何影响。

---

## 7. 重建入口层

```bash
docker compose up -d
```

```bash
docker compose ps
```

期望 PORTS 三项齐全：

```
0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp, 127.0.0.1:8081->8081/tcp
```

STATUS 先 `health: starting`，20~30 秒后变 `healthy`。

> 改了端口和挂载**必须重建**，`restart` 只会沿用旧的端口映射和旧挂载。

**7.1 起不来就看日志**

```bash
docker compose logs --tail=30 nginx
```

---

## 8. 本机验证（六条，全过再碰 keepalived）

```bash
docker compose ps
docker exec nginx ls -l /etc/nginx/certs
curl -s -o /dev/null -w 'healthz=%{http_code}\n' http://127.0.0.1:8081/healthz
curl -s -o /dev/null -w 'readyz=%{http_code}\n'  http://127.0.0.1:8081/readyz
curl -sI http://127.0.0.1/ | head -3
```

| 检查 | 期望 | 不达标说明 |
|---|---|---|
| `ps` | `healthy` | 一直 starting → 看 logs；多半是 8081 没起来 |
| `ls certs` | 两文件 + 644/600 | 空目录 → 挂载路径不对（Docker 会静默建空目录） |
| `healthz` | `200` | 404 → 8081 的 server 块没生效 |
| `readyz` | `200` | 502/503 → 后端 app 不通，**别往下走** |
| `curl -I /` | `301` + `Location: https://...` | 200 → 80 段还是旧配置 |

**8.1 TLS 与证书链**

```bash
# 不加 -k：能过校验才说明 fullchain 里带了中间证书
curl -sI --resolve jiayu.xiaojia.online:443:127.0.0.1 https://jiayu.xiaojia.online/ | head -5
```

```bash
echo | openssl s_client -connect 127.0.0.1:443 -servername jiayu.xiaojia.online 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

期望 `HTTP/2 200`，证书 `subject=CN=jiayu.xiaojia.online`、issuer 为 DigiCert 体系。
若报 `SSL certificate problem`，说明中间证书没打进去，回第 2 步查链张数。

**8.2 确认 8081 出不了本机**（在 node2 上执行）

```bash
curl -s -m 2 -o /dev/null -w 'remote-8081=%{http_code}\n' http://172.25.133.216:8081/healthz
```

期望 `000`（连接失败）。返 `200` 说明 `host_ip` 没生效，回 compose 查。

**⚠️ node1 全部通过后，node2 重复第 3~8 步。两台都到这一步再继续。**

---

## 9. keepalived 切换探针（**先备后主，reload 不 restart**）

探针口从 80 挪到 8081，检查脚本必须跟着换。

**9.1 先做 node2（backup，VIP 不在它身上，出错不影响用户）**

```bash
cd "$REPO"
install -m 755 deploy/ha/chk_mall.sh /etc/keepalived/chk_mall.sh
```

```bash
bash /etc/keepalived/chk_mall.sh; echo "exit=$?"
```

**必须 `exit=0` 才能继续。** 非 0 就停下看诊断输出。

```bash
systemctl reload keepalived
```

```bash
sleep 5 && journalctl -u keepalived -n 15 --no-pager
```

日志要看到：

```
VRRP_Script(chk_mall) considered successful on reload
(VI_MALL) removing VIPs.        ← backup 正常让出
Reload complete
```

**9.2 再做 node1（master），同样四条**

node1 的日志差别是 `(VI_MALL) setting VIPs.`（装回），而不是 `removing`。

**9.3 校验 VIP 落位**

```bash
ip -4 a | grep 172.25.133.100
curl -skI https://172.25.133.100/ -H 'Host: jiayu.xiaojia.online' | head -2
```

| 检查 | 期望 |
|---|---|
| node1 `ip a` | 有 `172.25.133.100` |
| node2 `ip a` | **没有**（两边都有 = 脑裂，立即停手） |
| VIP curl | `HTTP/2 200` |

**为什么用 `reload` 不用 `restart`**：`restart` 让 keepalived 进程退出，master 一退出立刻释放 VIP，流量闪断 1~3 秒。
`reload`（SIGHUP）原地重读配置、重拉脚本子进程，vrrp 子进程 PID 不变，VIP 全程不摘。

**⏸ 到这里，VIP 路径已经是 HTTPS 了。剩下的只是放行公网。**

---

## 10. 安全组开 443

阿里云控制台 → ECS → 安全组 → 入方向 → 手动添加：

| 协议 | 端口 | 源 | 说明 |
|---|---|---|---|
| 自定义 TCP | `443/443` | `0.0.0.0/0` | HTTPS 对外 |

**node1 和 node2 的安全组都要加**（VIP 会漂移，两台都可能承接流量）。

**不要开 8081。** 它设计上只绑 `127.0.0.1`，第 8.2 步已经证明外部访问不到。
安全组再加一条只会让人误以为它该对外开放。

---

## 11. 公网验收（在你本地电脑跑，不要在 ECS 上跑）

```bash
# ① 80 只做跳转
curl -sI http://jiayu.xiaojia.online/ | head -3

# ② 443 业务可用
curl -sI https://jiayu.xiaojia.online/ | head -2

# ③ 健康端点对外必须 403
curl -s -o /dev/null -w 'api-health=%{http_code}\n' https://jiayu.xiaojia.online/api/health
curl -s -o /dev/null -w 'api-ready=%{http_code}\n'  https://jiayu.xiaojia.online/api/health/ready

# ④ 确认首页确实是 HTML（防止把 SPA 兜底误当接口）
curl -s -o /dev/null -w 'home-ct=%{content_type}\n' https://jiayu.xiaojia.online/
```

| # | 期望 |
|---|---|
| ① | `301 Moved Permanently` + `Location: https://...` |
| ② | `HTTP/2 200` |
| ③ | 两个都是 `403` |
| ④ | `text/html; charset=UTF-8` |

最后浏览器开 `https://jiayu.xiaojia.online/`：地址栏有锁、点开证书 issuer 为 DigiCert、有效期正确、商品能加载。

---

## 12. 回滚（三级，按故障范围选）

| 级别 | 场景 | 操作 |
|---|---|---|
| **一级**<br>换证书 | 证书过期/换了新证 | 覆盖 `/data/certs/jiayu/` 两文件 → `docker compose restart nginx` → 重跑第 8.1 步 |
| **二级**<br>配置有问题 | nginx 起不来 / 大量 502 | `git checkout HEAD~1 -- deploy/nginx.conf deploy/nginx/` → `docker compose up -d` → 重跑第 8 步 |
| **三级**<br>彻底回 HTTP | TLS 短期无法修好 | 两台 `systemctl stop keepalived` → 改 `nginx.conf` 为纯 HTTP 反代 → `up -d` → 手动在 master 上 `ip addr add 172.25.133.100/24 dev eth0` 保业务 |

> 三级回滚只在前两级都失败时用，代价是丢 TLS 和自动故障转移，必须同时通知业务方。

---

## 附录 A · 常见故障对照

| 现象 | 原因 | 处理 |
|---|---|---|
| 容器起不来，日志报 `cannot load certificate` | 证书路径不对 / 文件不在 | `docker exec` 前先 `ls /data/certs/jiayu`；挂载不存在的文件时 Docker 会**静默建空目录** |
| `nginx -t` 通过但访问 443 报错 | 端口没映射 | `docker compose ps` 看 PORTS 是否有 443；改端口必须 `up -d` 重建 |
| 一直 `health: starting` | healthcheck 打 8081 不通 | `curl 127.0.0.1:8081/healthz`；容器内必须 `listen 8081` 而非 `127.0.0.1:8081` |
| 宿主 `curl 127.0.0.1:8081` 连接被拒 | 容器内绑了回环 | 改成 `listen 8081`（0.0.0.0），暴露面靠宿主发布地址控制 |
| 浏览器能开，Java/curl 报证书链错误 | 只放了叶证书 | `grep -c "BEGIN CERTIFICATE"` 必须 ≥2 |
| keepalived 日志 `Script exited with status 1` | 脚本打不通 readyz | 先手动 `bash chk_mall.sh` 看输出；确认后端 app 健康 |
| 两台都有 VIP | keepalived 脑裂 | 立即 `systemctl stop keepalived` 其中一台，查 `virtual_router_id` / 组播/单播配置 |
| 公网 `/api/health` 返 200 | 从 ECS 内网测试，源 IP 被 SNAT 成内网地址 | 换真公网（本地电脑/手机 4G）复测 |
| 公网 `/health` 返 200 | SPA 兜底返回首页，该端点不存在 | 看 `content_type` 是否为 `text/html`；真实端点是 `/api/health` |

---

## 附录 B · 配置骨架（三段各管什么）

```nginx
# ① 80：只做跳转，不放业务、不放探针
server {
    listen 80;
    location / { return 301 https://$host$request_uri; }
}

# ② 8081：本机探针（容器内 0.0.0.0，宿主只发布到 127.0.0.1）
server {
    listen 8081;                       # ⚠️ 不能写 127.0.0.1:8081
    location = /healthz { return 200 'ok'; }            # 容器 healthcheck 用
    location = /readyz  { proxy_pass http://mall_app/api/health/ready; }  # keepalived 用
    location / { return 404; }
}

# ③ 443：业务入口
server {
    listen 443 ssl;
    http2 on;
    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;
    # ... 安全头、限流、反代 ...
}
```

两个探针语义必须分开：

| 端点 | 语义 | 谁在用 | 后端挂了会怎样 |
|---|---|---|---|
| `/healthz` | liveness：nginx 自己活着 | 容器 healthcheck | 仍 200（不重启容器，正确） |
| `/readyz` | readiness：后端真的可用 | keepalived | 非 200 → 让出 VIP（正确） |

如果用 `/healthz` 给 keepalived 用，后端全挂时它仍报健康，VIP 会死死留在这台，所有用户拿到 502。

---

## 附录 C · 命令速查（贴一起，按需取用）

```bash
# === 证书（本地）===
openssl x509 -in fullchain.pem -noout -subject -dates -ext subjectAltName
grep -c "BEGIN CERTIFICATE" fullchain.pem

# === 上传 ===
scp fullchain.pem privkey.pem root@8.217.64.197:/tmp/
scp fullchain.pem privkey.pem root@47.238.223.197:/tmp/

# === 落盘（服务器）===
mkdir -p /data/certs/jiayu && mv /tmp/*.pem /data/certs/jiayu/
chmod 644 /data/certs/jiayu/fullchain.pem && chmod 600 /data/certs/jiayu/privkey.pem
ls -l /data/certs/jiayu/

# === 部署 ===
cd "$(git rev-parse --show-toplevel)/deploy/nginx"
docker compose config | grep -E 'published|host_ip'
docker compose run --rm --no-deps nginx nginx -t
docker compose up -d && docker compose ps

# === 本机验证 ===
curl -s -o /dev/null -w 'healthz=%{http_code}\n' http://127.0.0.1:8081/healthz
curl -s -o /dev/null -w 'readyz=%{http_code}\n'  http://127.0.0.1:8081/readyz
curl -sI --resolve jiayu.xiaojia.online:443:127.0.0.1 https://jiayu.xiaojia.online/ | head -5

# === keepalived（先备后主）===
install -m 755 deploy/ha/chk_mall.sh /etc/keepalived/chk_mall.sh
bash /etc/keepalived/chk_mall.sh; echo "exit=$?"
systemctl reload keepalived
ip -4 a | grep 172.25.133.100

# === 公网（本地电脑）===
curl -sI http://jiayu.xiaojia.online/ | head -3
curl -sI https://jiayu.xiaojia.online/ | head -2
curl -s -o /dev/null -w '%{http_code}\n' https://jiayu.xiaojia.online/api/health
```
