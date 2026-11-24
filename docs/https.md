# HTTPS 落地（阿里云免费证书 + 双机 nginx 终结）

> 目标：`https://jiayu.xiaojia.online` 可访问，80 自动跳 443，证书在两台机器上一致，
> 续期有明确 SOP 和提醒，不靠"记得去换"。
>
> **只想照着敲命令** → 看 `docs/https-runbook.md`（纯操作手册，含每步期望输出与回滚方案）。
> 本文讲原理与决策理由，两者配合阅读。

## 一、证书来源：阿里云个人测试证书（免费）

| 项 | 口径（2026 年） |
|---|---|
| 类型 | DigiCert **DV 单域名**（不含通配、不含多域名） |
| 有效期 | **3 个月** |
| 额度 | 每实名主体 **每年 20 张**，用掉不恢复 |
| 续期 | **不支持自动续期**，到期前重新签一张新证书替换 |
| 自动托管 | 不支持（只能下载 nginx 格式手工部署） |

**这意味着：一年要做 4 次换证。** 所以本方案的重点不是"怎么装"，而是
**把换证做成一次 3 分钟的固定动作 + 到期提醒**（见第六节）。

> 想要一年一次：买正式证书（1 年）或改用 ACME（90 天但全自动）。
> 两条路的对比见第七节。

## 二、申请（控制台，约 10 分钟）

1. 控制台搜 **数字证书管理服务（SSL 证书）**
2. 左侧 **证书管理 → 个人测试证书（原免费证书）**
3. **立即购买** → 选 `个人测试证书（免费版）` → 数量 `20` → 0 元下单，领取额度
4. 回到列表点 **创建证书** → 输入域名 `jiayu.xiaojia.online` → 确定
5. 点 **证书申请** → 域名验证方式选 **手动 DNS 验证** → 提交审核
6. 按页面给出的 TXT 记录，到 **云解析 DNS** 添加：
   - 记录类型 `TXT`、主机记录 `_dnsauth.jiayu`（以控制台显示为准）、记录值照抄
7. 回到证书控制台点 **验证** → 状态变 **已签发**（通常几分钟）
8. 点 **下载** → 选 **Nginx** → 得到一个 zip，里面两个文件：
   - `xxx.pem`（**完整链**，含服务器证书 + 中间证书）
   - `xxx.key`（私钥）

## 三、部署到两台（两条 nginx）

证书要在 **node1 和 node2 都放一份** —— VIP 可能漂到任意一台。

### 3.1 统一命名为 nginx 期望的名字

```bash
# 两台各执行
mkdir -p /data/certs/jiayu
chmod 700 /data/certs/jiayu
```

把下载的两个文件拷到两台（你本机执行，按实际文件名替换）：

```bash
scp 下载目录/jiayu.xiaojia.online.pem root@8.217.64.197:/data/certs/jiayu/fullchain.pem
scp 下载目录/jiayu.xiaojia.online.key root@8.217.64.197:/data/certs/jiayu/privkey.pem

scp 下载目录/jiayu.xiaojia.online.pem root@47.238.223.197:/data/certs/jiayu/fullchain.pem
scp 下载目录/jiayu.xiaojia.online.key root@47.238.223.197:/data/certs/jiayu/privkey.pem
```

### 3.2 权限（两台）

```bash
chmod 600 /data/certs/jiayu/privkey.pem
chmod 644 /data/certs/jiayu/fullchain.pem
ls -l /data/certs/jiayu/
```

私钥必须 600。nginx 容器以 root 启动、降权到 nginx 用户读证书，600 足够。

### 3.3 验证证书本身（两台）

```bash
openssl x509 -in /data/certs/jiayu/fullchain.pem -noout -subject -issuer -dates
```

要能看到：
- `subject=CN = jiayu.xiaojia.online`
- `notAfter` 是 3 个月后

**链完整性检查**（这条最容易漏，缺中间证书时浏览器能开、App 会报错）：

```bash
grep -c "BEGIN CERTIFICATE" /data/certs/jiayu/fullchain.pem
```

阿里云下载的 nginx 版 pem 通常是 **2**（叶证书 + 中间证书）。**如果是 1，说明只有叶证书，要找阿里云的"证书链"文件拼上。**

## 四、启用 443

### 4.1 两台拉最新配置

```bash
cd /opt/jiayu && git pull
cat deploy/nginx/.env.example    # 确认有 HTTPS_PORT=443
```

入口层的 `.env` 在 `deploy/nginx/` 下，两台各写一次：

```bash
cd /opt/jiayu/deploy/nginx
cat > .env <<'EOF'
HTTP_PORT=80
HTTPS_PORT=443
UPSTREAM_FILE=ha/upstream.conf
EOF
```

### 4.2 先语法检查（用 compose 起一次性容器，不动线上）

```bash
cd /opt/jiayu/deploy/nginx
docker compose run --rm --no-deps nginx nginx -t
```

期望 `syntax is ok` / `test is successful`。**这一步失败就别重建线上容器**，否则会直接停站。

三个要点：

| 点 | 说明 |
|---|---|
| 为什么用 `compose run` 而不是 `docker run` | 它复用**同一个服务定义**（镜像、三个挂载、环境变量），测的就是待上线的那套配置，不会漏挂载 |
| 为什么会话是"一次性"的 | `run` 创建临时容器执行完命令即删除（`--rm`），不发布端口、不接管流量 |
| 为什么不 `docker exec nginx nginx -t` | 运行中的容器挂的是**旧配置、旧证书目录**，测它没有意义；而且新配置若语法错误，`up -d` 会直接起不来 |

### 4.3 重建入口层容器（新端口 + 新挂载必须重建，restart 不生效）

```bash
cd /opt/jiayu/deploy/nginx
docker compose up -d
docker compose ps
```

期望 `nginx Up (healthy)`，端口显示 `0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp`。

> 为什么必须 `up -d` 而不是 `restart`：`ports` 和 `volumes` 是容器创建时的属性，
> 改配置只能重建。`restart` 只会用旧的端口映射和旧的挂载。

### 4.4 安全组开 443

ECS 控制台 → 安全组 → 入方向 → 手动添加：

| 协议 | 端口 | 源 | 说明 |
|---|---|---|---|
| 自定义 TCP | `443/443` | `0.0.0.0/0` | HTTPS 对外 |

（80 那条之前已经开了。）

### 4.5 keepalived 探针切换（先备后主，reload 代替 restart）

入口层探针口从 `80` 挪到 `8081` 后，keepalived 的检查脚本必须跟着换，否则它还在打一个已经不做健康检查的端口。

```bash
# 两台都要做，但顺序是「先备后主」
install -m 755 deploy/ha/chk_mall.sh /etc/keepalived/chk_mall.sh
bash /etc/keepalived/chk_mall.sh; echo "exit=$?"   # 必须先看到 exit=0
systemctl reload keepalived
sleep 5 && journalctl -u keepalived -n 15 --no-pager
```

三条硬要求：

1. **先备后主**：先动 backup（VIP 不在它身上，出错不影响用户），日志干净后再动 master。
2. **`reload` 不是 `restart`**：`restart` 会让 keepalived 进程退出，master 一退出立刻释放 VIP，流量闪断 1~3 秒。
   `reload`（SIGHUP）原地重读配置、重拉脚本子进程，VIP 全程不摘。
3. **`exit=0` 是前置门槛**：脚本单独跑不通就不要 reload。否则重启瞬间被判定不健康，
   该节点权重被降，VIP 可能莫名漂走。

日志判定：

| 日志行 | 含义 |
|---|---|
| `VRRP_Script(chk_mall) considered successful on reload` | 脚本被认作健康，通过 |
| `(VI_MALL) setting VIPs.` | 本机是 master，VIP 装回 |
| `(VI_MALL) removing VIPs.` | 本机是 backup，正常让出（**只删不加**才是问题） |
| `Script ... exited with status 1` | 脚本失败，立刻回滚脚本 |

`reload` 前后 vrrp 子进程 PID 不变，是判断"原地重载、未闪断"的直接证据。

## 五、验证（七条）

```bash
# ① 本机 443 通（跳过 DNS 与 VIP）
curl -sk -o /dev/null -w 'local443=%{http_code}\n' https://127.0.0.1/ -H 'Host: jiayu.xiaojia.online'

# ② 80 只做跳转
curl -s -o /dev/null -w 'redirect=%{http_code} -> %{redirect_url}\n' http://jiayu.xiaojia.online/

# ③ 证书信息（issuer / 有效期 / SAN）
echo | openssl s_client -connect jiayu.xiaojia.online:443 -servername jiayu.xiaojia.online 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates

# ④ 链完整性（缺中间证书时这里会报 unable to verify）
echo | openssl s_client -connect jiayu.xiaojia.online:443 -servername jiayu.xiaojia.online 2>/dev/null \
  | grep -E 'Verify return code'

# ⑤ 业务链路
curl -s -o /dev/null -w 'home=%{http_code}\n' https://jiayu.xiaojia.online/
curl -s 'https://jiayu.xiaojia.online/api/products?limit=1' | head -c 120; echo

# ⑥ 探针（本机回环端口，keepalived 用的就是它）
curl -s -o /dev/null -w 'liveness=%{http_code}\n'  http://127.0.0.1:8081/healthz
curl -s http://127.0.0.1:8081/readyz | head -c 200; echo

# ⑦ 暴露面检查：外网不该看到探针与健康详情
curl -s -o /dev/null -w 'public-health=%{http_code}\n' https://jiayu.xiaojia.online/api/health/ready
timeout 2 bash -c "cat < /dev/null > /dev/tcp/47.242.20.6/8081" && echo "❌ 8081 暴露了" || echo "8081 未暴露 ✓"
```

**判定标准**：

| 检查 | 期望 | 说明 |
|---|---|---|
| ① | `200` | nginx + 证书 + upstream 全通 |
| ② | `301` → `https://...` | 80 纯跳转 |
| ③ | `issuer=... DigiCert ...`，`notAfter` 约 3 个月后 | 证书正确 |
| ④ | `Verify return code: 0 (ok)` | 链完整（缺中间证书会非 0） |
| ⑤ | 首页 `200`、商品接口 JSON | 业务可用 |
| ⑥ | `liveness=200`，`readyz` 返回 `"db":"ok"` | 探针可用 |
| ⑦ | `public-health=403`，`8081 未暴露` | **安全设计生效** |

浏览器再开一次 `https://jiayu.xiaojia.online/`，地址栏要有锁。

### 5.1 探针为什么单独占 8081（而不是留在 80 上）

| 端口 | 语义 | 谁能访问 | 谁在用 |
|---|---|---|---|
| 80 | 纯 301 跳转 | 全网 | 浏览器 |
| 443 | 业务入口 | 全网 | 用户 |
| **8081** | **探针** | **仅宿主 127.0.0.1**（容器内监听 0.0.0.0，靠宿主发布约束暴露面） | 容器 healthcheck、keepalived |

两个端点语义分开，是生产标准做法：

| 端点 | 类型 | 判什么 | 用途 |
|---|---|---|---|
| `/healthz` | liveness | nginx 自己活着（不碰后端） | 容器 healthcheck：挂了就重启容器 |
| `/readyz` | readiness | 代理到 app 的 `/api/health/ready`（db/replica/cache） | keepalived：后端全挂就让出 VIP |

**为什么 keepalived 必须用 readiness**：nginx 活着但后端全挂时，用户拿到 502。这种机器占着 VIP
只会把所有人带进错误页，应该让给对端。

> ⚠️ 一个容易写错的点：容器内的 `listen` 必须写 `8081`（=0.0.0.0），
> **不能写 `127.0.0.1:8081`**。docker 端口映射是把流量送到容器的 eth0 地址，
> 绑容器 loopback 会导致宿主 `curl 127.0.0.1:8081` 直接 connection refused。
> 对外不暴露是靠宿主机侧 `127.0.0.1:8081:8081` 的绑定实现的。

**为什么探针不走 443**：443 要校验证书，用 `127.0.0.1` 访问必然域名不符，只能 `-k` 跳过校验——
那样证书坏了探针还说健康。走回环明文端口最干净。

### 5.2 健康端点在 443 上对外返回 403

443 的业务 server 里保留了 `/api/health*`（仅供内网排查），但有来源限制：

```nginx
location = /api/health {
    allow 127.0.0.1;
    allow 172.16.0.0/12;   # VPC 网段 + docker 网桥
    deny all;
    proxy_pass http://mall_app;
}
```

原因是它返回 `db / replica / cache` 状态，等于免费给攻击者一个"服务拓扑探测接口"。
外部 Uptime 监控要探活就探 `/`（返回 200 首页），不要探健康端点。

### 5.3 三条实测误判（2026-11-23 首上线记录）

三种情况都是"命令敲对了，但路径或来源判断错了"，留档避免重复踩：

| 现象 | 真实原因 | 正确做法 |
|---|---|---|
| `https://域名/health` 返 `200` | 应用有三端 SPA 兜底路由，未知路径返回首页 HTML。`/health` 这个端点根本不存在 | 健康端点只有 `/api/health` 和 `/api/health/ready`，两者都应 `403` |
| 在 ECS 上 curl 公网域名，`/api/health` 返 `200` 而非 `403` | 阿里云 EIP 内网回环把源 IP SNAT 成 VPC 内网地址，命中 `allow 172.16.0.0/12` | 暴露面检查必须从**真公网**发起（本地电脑、手机 4G），不要在集群内测 |
| 看到 `200` 就以为接口泄漏 | 只看了状态码，没看返回什么 | 加 `-w '%{content_type}'` 确认真是 JSON 还是 HTML |

这三条的共同教训：**验证命令的路径要逐字对照 nginx.conf 的 location 段**，不能凭印象写；
"状态码对不对"和"返回的是不是那个接口"是两件事。

## 六、续期 SOP（3 个月一次，必做）

### 6.1 到期提醒（照着设一次）

| 提醒方式 | 怎么做 |
|---|---|
| 阿里云证书提醒 | 控制台默认会发到期通知，确认账号邮箱/手机可用 |
| 日历 | 签发日在日历上设 `到期前 21 天` 重复提醒（每 3 个月） |
| 监控 | 用 Uptime 类服务探 `https://...`，证书剩余天数 < 14 天告警 |

### 6.2 换证流程（每 3 个月重复第四节 + 第三节 3.1~3.3）

```bash
# 1. 控制台申请新证书（第二节）
# 2. 两台放新文件（覆盖）
scp 新.pem root@<ip>:/data/certs/jiayu/fullchain.pem
scp 新.key root@<ip>:/data/certs/jiayu/privkey.pem
# 3. 两台校验 + 热加载（不要 restart）
docker run --rm -v /opt/jiayu/deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro \
  -v /opt/jiayu/deploy/ha/upstream.conf:/etc/nginx/conf.d/00-upstream.conf:ro \
  -v /data/certs/jiayu:/etc/nginx/certs:ro \
  172.25.128.1/dockerhub/library/nginx:1.27-alpine nginx -t \
  && docker exec nginx nginx -s reload
```

`nginx -s reload` 是**热加载**：不断开现有连接，新连接用新证书。比 `restart` 安全得多。

### 6.3 两台都要换

**这是本方案最容易出的事故**：只换了持有 VIP 的那台，之后 VIP 漂移到另一台，
用户立刻看到"证书是旧的/已过期"。所以换证动作必须**两台都做**，并核对两边指纹一致：

```bash
# 两台各跑，输出必须相同
openssl x509 -in /data/certs/jiayu/fullchain.pem -noout -fingerprint -sha256
```

## 七、生产化路径（这套配置的下一步）

| 阶段 | 做法 | 解决什么 |
|---|---|---|
| 当前 | 阿里云免费 DV + 手工换证 + 提醒 | 零成本、能自动跳转、能热加载 |
| 第一步 | 换 **1 年期正式证书**或 Pro（6 个月，34 元/张） | 换证频次从 4 次/年降到 1~2 次 |
| 第二步 | 改 **ACME + DNS-01**（acme.sh），两台各自自动续 | 彻底免人工，90 天自动轮换 |
| 第三步 | 前面加 **SLB/CDN 终结 TLS**，nginx 只做七层路由 | 证书托管、可抗量、可灰度 |
| 第四步 | 内网也上 TLS：app→MySQL（`--ssl-mode=VERIFY_CA`）、app→Redis（`tls-port`） | 内网防嗅探、合规 |

> 为什么当前不直接上 ACME：DNS-01 需要在 RAM 建带 DNS 权限的 AccessKey，
> 属于"把云账号权限交给自动化"，需要有权限治理的环境才合适。
> 学习阶段用免费证书 + 手工流程，能完整走一遍"申请 → 部署 → 校验 → 换证"。

## 八、常见故障对照

| 现象 | 原因 | 处理 |
|---|---|---|
| 容器起不来，`nginx: [emerg] cannot load certificate` | 证书路径不对/文件缺失 | 先 `ls -l /data/certs/jiayu/`，再 `nginx -t` |
| 浏览器正常，App/Java 报证书链错误 | 只放了叶证书，缺中间证书 | `grep -c BEGIN CERTIFICATE` 应为 2 |
| 80 打开还是 http，不跳转 | 改完配置没重建容器 | `docker compose up -d`（不是 restart） |
| VIP 漂移后提示证书过期 | 只更新了一台 | 两台都要换，并用指纹核对 |
| `ERR_CERT_COMMON_NAME_INVALID` | 证书域名与访问域名不一致 | 确认访问的是 `jiayu.xiaojia.online` |
| 443 连不上 | 安全组没放 443 | 控制台加入方向 `443/443` |
| healthcheck 变 unhealthy | 80 全量 301 导致探针失败 | 本配置已保留 `/api/health` 直通 |
