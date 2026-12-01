# 单机 CI/CD 平台搭建清单

> 目标：从零搭出「GitLab（代码）+ Jenkins（流水线）+ 镜像仓库 + ECS（部署目标）」，跑通一次 **改代码 → push → 自动上线** 的完整闭环。
> 预计总耗时：**3.5–4 小时**（不含踩坑和排错）。
> 最终验收：改一行页面文案，`git push`，5 分钟内线上生效；失败能一键回滚。

---

## 一、总体架构

```
┌─────────────────────────── CI 机 4C8G / 100G ───────────────────────────┐
│                                                                          │
│   GitLab :8000      Jenkins :8080        镜像仓库 :8081                   │
│   （代码 + webhook） （构建 + 推送 + 部署）  （存 app 镜像）                │
│         │                  │                    ▲                        │
│         └── push 触发 ─────┘                    │ docker push             │
│                                                 │                        │
└─────────────────────────────────────────────────┼────────────────────────┘
                                                  │ docker pull
┌──────────────────────────── 业务机 2C4G / 40G ───┼───────────────────────┐
│                                                  │                       │
│   nginx :80 ──▶ app :3000 ──▶ MySQL :3306                                │
│                     └──────▶ Redis :6379                                 │
└──────────────────────────────────────────────────────────────────────────┘
```

关键点：**构建在 CI 机做，业务机只 pull**。业务机不装构建工具，也不会因为 `docker build` 吃满内存。

---

## 二、资源准备

| 项 | CI 机 | 业务机 |
|---|---|---|
| 规格 | 4 核 8 G | 2 核 4 G |
| 系统盘 | **100 G**（GitLab/Harbor/Jenkins 都吃盘） | 40 G |
| 系统 | Ubuntu 22.04 / Alibaba Cloud Linux 3 | 同左 |
| 安全组入方向 | 8000、8080、8081（**只放你自己的 IP**，别开 0.0.0.0/0） | 80、443（可对公网） |
| 内网互通 | 两台放同一 VPC、同一安全组或互加规则 | 同左 |

### 端口规划（同机三个服务必须错开）

| 服务 | 端口 | 访问地址 |
|---|---|---|
| GitLab | 8000 → 容器 80 | `http://CI_IP:8000` |
| GitLab SSH | 2222 → 容器 22 | `ssh://git@CI_IP:2222` |
| Jenkins | 8080 | `http://CI_IP:8080` |
| 镜像仓库 | 8081 | `CI_IP:8081` |

> 全用 HTTP 就好，学习阶段不要折腾 HTTPS —— 会多耗 1 小时在证书上，而且镜像仓库走 HTTP 只需配 `insecure-registries`，不影响学 CI/CD。

---

## 三、阶段 0：开工前检查（10 min）

两台机器都执行：

```bash
# 1. 系统与内存
cat /etc/os-release | head -2; free -h; df -h /

# 2. 装 Docker 和 compose 插件
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker version && docker compose version
```

验收：`docker compose version` 有输出（v2.x 插件形式），不是 `docker-compose` 老命令。

**CI 机额外加 swap（8G 是刚好卡住，需要兜底）：**

```bash
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo "/swapfile none swap sw 0 0" >> /etc/fstab
free -h
```

**业务机加 2G swap：**

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo "/swapfile none swap sw 0 0" >> /etc/fstab
```

---

## 四、阶段 1：业务机跑起来（60 min）

> 这一阶段的目标只有一个：**浏览器能打开首页并看到商品**。它是后面 CD 的部署目标，必须先有。

### 1.1 拉代码

```bash
mkdir -p /opt && cd /opt
git clone https://github.com/xuanjiu1/jiayu-mall.git jiayu
cd jiayu
git checkout main
```

> 仓库是 Private，会要求输账号密码。密码位置用 **GitHub Personal Access Token**（Settings → Developer settings → Tokens (classic)，勾 `repo`），不是登录密码。

### 1.2 写 `.env`

先解出备份里的参考配置：

```bash
mkdir -p /tmp/envref && tar -xzf /path/to/env-node1.tar.gz -C /tmp/envref
cat /tmp/envref/.env
```

然后 `cp .env.example .env` 并按下表改（**单机版要删掉双机专用键**）：

| 键 | 单机版取值 | 说明 |
|---|---|---|
| `APP_IMAGE` | `CI_IP:8081/jiayu/jiayu-mall:latest` | 先占位，CD 阶段会被替换成真实 tag |
| `HTTP_PORT` | `80` | |
| `MYSQL_HOST` | `mysql` | 容器名，不要写 IP |
| `MYSQL_DATABASE` | `jiayu` | |
| `MYSQL_USER` / `MYSQL_PASSWORD` | 自定 | |
| `MYSQL_ROOT_PASSWORD` | 自定 | |
| `MALL_SECRET` | 沿用备份里的值 | 换了会导致已登录用户 token 失效 |
| `REDIS_PASSWORD` | 自定 | |
| `SMTP_*` | 沿用备份 | 邮件验证码通道，不填则注册收不到码 |
| ~~`PRIVATE_IP`~~ | **删除** | 双机专用 |
| ~~`MYSQL_READ_HOSTS`~~ | **删除** | 双机读写分离专用 |
| ~~`UPLOADS_PEER`~~ | **删除** | 跨机取图专用 |
| ~~`UPSTREAM_FILE`~~ | **删除** | nginx upstream 动态生成，双机专用 |

```bash
chmod 600 .env
```

### 1.3 起 MySQL，先导数据

```bash
docker compose up -d mysql redis
sleep 20 && docker compose ps
```

确认 `mysql` 是 healthy 后导入 dump：

```bash
gzip -dc /path/to/jiayu-2026-11-28.sql.gz | docker compose exec -T mysql mysql -uroot -p'你的ROOT密码'
```

> `-T` 很关键（禁用 TTY 分配），否则管道数据会被吞。
> dump 自带 `CREATE DATABASE jiayu`，容器初始化时已建过同名库，导入会覆盖 —— 这是预期行为，此时库里还没有业务数据。

验证：

```bash
docker compose exec mysql mysql -uroot -p'你的ROOT密码' -N -e \
  "SELECT (SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM products),(SELECT COUNT(*) FROM orders),(SELECT COUNT(*) FROM reviews)" jiayu
```

必须回 `16	40	3	160`。**这一步对不上就别往下走**，说明 dump 或库名有问题。

### 1.4 起应用

```bash
docker compose up -d
docker compose ps
curl -I http://127.0.0.1/
```

验收：`curl` 返回 `200`，浏览器打开 `http://业务机公网IP` 能看到商品列表。

> 如果 `app` 起不来，先看 `docker compose logs app --tail=50`。最常见是 `.env` 里 `MYSQL_HOST` 写成了 `127.0.0.1`（容器内连不到宿主）。

---

## 五、阶段 2：GitLab（40 min）

> 拉镜像约 2.5G，网速慢的话这 40 分钟大半花在下载上。

### 2.1 启动

```bash
mkdir -p /srv/gitlab/{config,logs,data}

docker run -d --name gitlab \
  --hostname gitlab.local \
  -p 8000:80 -p 2222:22 \
  --restart always \
  --shm-size 256m \
  -v /srv/gitlab/config:/etc/gitlab \
  -v /srv/gitlab/logs:/var/log/gitlab \
  -v /srv/gitlab/data:/var/opt/gitlab \
  gitlab/gitlab-ce:latest
```

> `--shm-size 256m` 不能省。默认 64m 时 GitLab 会随机 502，而且日志里看不出原因 —— 这是最坑的一个默认值。

### 2.2 等它就绪（约 3–5 分钟）

```bash
docker exec gitlab gitlab-ctl status
curl -I http://127.0.0.1:8000
```

反复执行直到返回 `302`（跳登录页）。

### 2.3 取初始密码

```bash
docker exec gitlab grep 'Password:' /etc/gitlab/initial_root_password
```

> 这个文件 **24 小时后自动删除**，立刻复制出来存好。用户名是 `root`。

### 2.4 建项目并推代码

网页登录 → New project → Create blank project → 名称 `jiayu-mall` → **不要勾** Initialize with README。

然后在**本地**仓库执行：

```bash
cd /c/Users/wjl/WorkBuddy/佳屿商城
git remote add gitlab http://CI_IP:8000/root/jiayu-mall.git
git push gitlab public-release:main
```

验收：GitLab 网页里能看到代码和执行记录。

> 用 HTTP 推会要求输账号密码，密码填 GitLab 的 **Personal Access Token**（User Settings → Access Tokens，勾 `api`、`read_repository`、`write_repository`）。

---

## 六、阶段 3：镜像仓库（10 min 或 30 min）

有两条路，**建议先走 A 把链路打通，再决定要不要换 B**。

### 方案 A：registry:2（推荐先用，10 分钟）

```bash
docker run -d --name registry \
  -p 8081:5000 \
  --restart always \
  -v /srv/registry:/var/lib/registry \
  registry:2
```

内存占用约 100 M，5 分钟就能用。缺点是没有网页 UI、没有权限管理 —— 但学习 CI/CD 完全够。

### 方案 B：Harbor（完整，30 分钟）

```bash
cd /opt
wget https://github.com/goharbor/harbor/releases/download/v2.11.0/harbor-offline-installer-v2.11.0.tgz
tar -xzf harbor-offline-installer-*.tgz && cd harbor
cp harbor.yml.tmpl harbor.yml
```

改 `harbor.yml` 三处：

```yaml
hostname: CI_IP          # 不要写 localhost，客户端会连不上
http:
  port: 8081             # https 段整段注释掉
harbor_admin_password: CHANGE_ME
database:
  password: CHANGE_ME
data_volume: /srv/harbor
```

```bash
./install.sh
```

内存约 1.5–2 G。如果 CI 机内存吃紧（`free -h` 里 available 不到 1G），就退回方案 A。

### 6.1 两台机器都要配 insecure-registries

因为仓库是 HTTP，Docker 默认不信任。**CI 机和业务机都要改**：

```bash
cat > /etc/docker/daemon.json <<'EOF'
{ "insecure-registries": ["CI_IP:8081"] }
EOF
systemctl restart docker
```

### 6.2 验证仓库可用

```bash
docker login CI_IP:8081 -u admin -p '你的密码'    # Harbor 用户是 admin；registry:2 无认证，随便填
docker pull hello-world
docker tag hello-world CI_IP:8081/jiayu/hello:test
docker push CI_IP:8081/jiayu/hello:test
```

验收：`docker push` 成功，且 `curl http://CI_IP:8081/v2/_catalog` 能看到 `jiayu/hello`。

> Harbor 需要先在网页里建一个叫 `jiayu` 的项目（公开或私有），否则 push 会报 `project not found`。registry:2 不需要，push 时自动创建路径。

---

## 七、阶段 4：Jenkins（40 min）

### 7.1 启动

```bash
mkdir -p /srv/jenkins
chown 1000:1000 /srv/jenkins

docker run -d --name jenkins \
  -p 8080:8080 -p 50000:50000 \
  --restart always \
  -v /srv/jenkins:/var/jenkins_home \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v $(which docker):/usr/bin/docker \
  jenkins/jenkins:lts-jdk17
```

两个关键点：

- **挂 `docker.sock`**：让 Jenkins 容器能用宿主机的 Docker 引擎来 build/push（学习环境这样最省事，生产会换 DinD 或独立构建机）
- **`chown 1000:1000`**：Jenkins 容器内用户 uid 是 1000，宿主机目录属主不对会启动失败

### 7.2 初始化

```bash
docker exec jenkins cat /var/jenkins_home/secrets/initialAdminPassword
```

网页 `http://CI_IP:8080` → 粘贴密码 → 安装推荐插件 → 建管理员账号。

### 7.3 补装插件

Manage Jenkins → Plugins → Available，装这三个：

| 插件 | 用途 |
|---|---|
| GitLab | webhook 触发、状态回写 |
| Docker Pipeline | 提供 `docker.build()` 等语法（可选，用 shell 也行） |
| SSH Agent | 部署阶段用 SSH 连业务机 |

### 7.4 配三个凭证

Manage Jenkins → Credentials → System → Global credentials：

| ID | 类型 | 内容 |
|---|---|---|
| `gitlab-token` | Username with password | 用户名 `root`，密码填 GitLab PAT |
| `harbor-cred` | Username with password | 仓库账号密码 |
| `mall-deploy-key` | SSH Username with private key | 用户名 `root`，私钥 —— **业务机的部署私钥** |

生成部署密钥（在**业务机**上）：

```bash
ssh-keygen -t ed25519 -f ~/.ssh/jenkins_deploy -N ""
cat ~/.ssh/jenkins_deploy.pub >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
cat ~/.ssh/jenkins_deploy      # 整段复制到 Jenkins 凭证里
```

### 7.5 建流水线

New Item → Pipeline → Pipeline script from SCM → Git → 填仓库地址 → 选 `gitlab-token` → Script Path 填 `Jenkinsfile`。

先只写 Build + Push 两个 stage，手动点 Build 验证：

```groovy
pipeline {
  agent any
  environment {
    REGISTRY = 'CI_IP:8081'
    IMAGE    = "${REGISTRY}/jiayu/jiayu-mall:${env.GIT_COMMIT.take(7)}"
  }
  stages {
    stage('Build') {
      steps { sh 'docker build -t $IMAGE .' }
    }
    stage('Push') {
      steps {
        withCredentials([usernamePassword(credentialsId: 'harbor-cred',
                          usernameVariable: 'RU', passwordVariable: 'RP')]) {
          sh 'echo $RP | docker login $REGISTRY -u $RU --password-stdin'
          sh 'docker push $IMAGE'
        }
      }
    }
  }
}
```

验收：Harbor 网页（或 `_catalog`）里出现 `jiayu/jiayu-mall:<7位提交号>`。

> **tag 用提交号，别用 latest**。latest 一推，回滚就失去参照物了。
> 密码用 `--password-stdin`，不要 `-p`，否则会出现在进程列表里。

---

## 八、阶段 5：CD 闭环（60 min，最费时的一段）

### 8.1 业务机准备部署脚本

业务机上建 `/opt/jiayu/deploy.sh`：

```bash
#!/usr/bin/env bash
set -euo pipefail
IMAGE="$1"
cd /opt/jiayu
sed -i "s#^APP_IMAGE=.*#APP_IMAGE=${IMAGE}#" .env
docker compose pull app
docker compose up -d --no-deps app
sleep 5
code=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1/ || true)
if [ "$code" != "200" ]; then
  echo "健康检查失败：$code" >&2
  exit 1
fi
echo "部署成功：$IMAGE"
```

```bash
chmod +x /opt/jiayu/deploy.sh
```

### 8.2 Jenkinsfile 加 Deploy 阶段

```groovy
    stage('Deploy') {
      steps {
        sshagent(['mall-deploy-key']) {
          sh """
            ssh -o StrictHostKeyChecking=no root@BUSINESS_IP \
              '/opt/jiayu/deploy.sh ${IMAGE}'
          """
        }
      }
    }
```

### 8.3 配 webhook 自动触发

GitLab 项目 → Settings → Webhooks：

- URL：`http://CI_IP:8080/project/jiayu-mall`
- Trigger：Push events
- 勾 SSL verification 关闭

Jenkins Job → Configure → Build Triggers → 勾 `Build when a change is pushed to GitLab`，记下页面显示的 Secret token，填回 GitLab webhook 的 Secret token 栏。

### 8.4 终极验收

```bash
# 本地改一行文案
cd /c/Users/wjl/WorkBuddy/佳屿商城
git commit -am "test: 触发一次自动部署"
git push gitlab public-release:main
```

然后什么都不做，盯着 Jenkins。**5 分钟内**应该看到：Build → Push → Deploy 三绿，刷新页面文案已变。

这一步跑通，你才有完整故事可讲。

---

## 九、回滚演练（10 min，必须做一次）

```bash
# 业务机上手动回滚到上一个 tag
cd /opt/jiayu
sed -i 's#^APP_IMAGE=.*#APP_IMAGE=CI_IP:8081/jiayu/jiayu-mall:上一个tag#' .env
docker compose up -d --no-deps app
```

**没演练过回滚的流水线，等于没有回滚能力。**

---

## 十、预判踩坑清单

| 现象 | 原因 | 解法 |
|---|---|---|
| GitLab 随机 502 | 容器默认 shm 只有 64m | 启动加 `--shm-size 256m` |
| `gitlab-ctl status` 一直 starting | 8G 内存不够，被 swap 拖慢 | 等 5–8 分钟；仍不行就只跑 GitLab，Jenkins 挪到业务机 |
| Jenkins 启动即退出 | `/srv/jenkins` 属主不是 1000 | `chown 1000:1000 /srv/jenkins` |
| `docker push` 报 `server gave HTTP response to HTTPS client` | 没配 insecure-registries | 两台都改 `/etc/docker/daemon.json` 并重启 docker |
| `docker push` 报 `project not found` | Harbor 里没建 `jiayu` 项目 | 网页建项目，或改用 registry:2 |
| 业务机 `docker pull` 拉不到 | 两台不在同一 VPC / 安全组没放行 8081 | 安全组互相放行 8081 |
| `app` 起不来，日志 `ENOTFOUND mysql` | `.env` 里 `MYSQL_HOST` 写成 IP 或别的名字 | 改成容器名 `mysql` |
| 导入 dump 后表是空的 | 少了 `-T`，管道数据被 TTY 吞掉 | `docker compose exec -T mysql mysql ...` |
| Jenkins 里 `docker: command not found` | 忘了挂 `/usr/bin/docker` | 重新 `docker run`，加 `-v $(which docker):/usr/bin/docker` |
| webhook 触发了但没构建 | Jenkins 里 Secret token 没填 | GitLab webhook 的 Secret token 与 Jenkins 页面显示的一致 |

---

## 十一、时间预算

| 阶段 | 内容 | 预计 |
|---|---|---|
| 0 | 装 Docker + swap | 10 min |
| 1 | 业务机跑起来（含导数据） | 60 min |
| 2 | GitLab 安装 + 推代码 | 40 min |
| 3 | 镜像仓库 | 10 min（registry）/ 30 min（Harbor） |
| 4 | Jenkins + 构建推送 | 40 min |
| 5 | CD 闭环 + webhook | 60 min |
| 9 | 回滚演练 | 10 min |
| — | **合计** | **约 3.5–4 小时** |

如果时间不够，**优先完成 1 → 2 → 4（Build+Push）**，这一步已经能讲「我有持续集成」；CD 留到第二天，因为调试 webhook 和 ssh 最容易卡住。

---

## 十二、明天的成果怎么讲（面试口径）

> 「我用 GitLab 管代码、Jenkins 跑流水线、Harbor 存镜像，实现了从提交到上线的自动化：push 触发 webhook，Jenkins 构建镜像并按提交号打 tag 推到私有仓库，再通过 SSH 部署到目标机并做健康检查，失败可以按 tag 回滚。
>
> 我特意把构建放在 CI 机、业务机只 pull，这样业务机不会因为构建吃满内存；镜像 tag 用提交号而不用 latest，就是为了让回滚有据可依。
>
> 这套也在本地 Harbor 和云托管仓库之间权衡过：小团队用云托管零运维，但有合规或多云需求时自建 Harbor 更可控。」
