#!/bin/bash
# 佳屿商城 · 三台机器的统一基线初始化
#
# 为什么第一步是"主机基线"而不是装数据库：
#   IP、时区、时钟、内核参数、Docker 这些是所有后续步骤的前提。
#   等 MySQL 主从配好了再发现两台时钟差 3 分钟，排查成本会翻好几倍。
#
# 幂等：重复执行不会出问题（每一步都先判断再做）。
#
# 用法（三台分别跑，参数是各自主机名）：
#   sudo bash bootstrap-node.sh mall-node1
#   sudo bash bootstrap-node.sh mall-node2
#   sudo bash bootstrap-node.sh mall-node3
#
# 前置（阿里云控制台已确认）：
#   - 三台在同一个 VPC、同一个交换机（HaVip 要求同交换机）
#   - 安全组只放通 22（限你的办公 IP）+ 80/443，不要开 3000/3306/6379
#   - 下面 NODE_IPS 换成你实际的私网 IP

set -uo pipefail

NODE_NAME="${1:?用法: bash bootstrap-node.sh <hostname>，例如 mall-node1}"

# ← 改这里：三台的私网 IP（与阿里云控制台一致）
NODE_IPS="172.25.133.216 mall-node1
172.25.133.217 mall-node2
172.25.133.218 mall-node3"

log() { printf '\n\033[36m==> %s\033[0m\n' "$*"; }
ok()  { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn(){ printf '  \033[33m!\033[0m %s\n' "$*"; }

[ "$(id -u)" = "0" ] || { echo "请用 sudo 执行"; exit 1; }

# ---------------------------------------------------------------- 1. 主机名
log "主机名 → ${NODE_NAME}"
hostnamectl set-hostname "$NODE_NAME" && ok "$(hostname)"

# ---------------------------------------------------------------- 2. 时区与时钟
# 主从复制、日志排查、备份时间戳全依赖时钟一致；偏差大了 MySQL 还会报错
log "时区与 NTP"
timedatectl set-timezone Asia/Shanghai >/dev/null 2>&1 && ok "时区 $(timedatectl show -p Timezone --value)"

if command -v chronyd >/dev/null 2>&1; then
    systemctl enable --now chronyd >/dev/null 2>&1 && ok "chronyd 已启动"

    # NTP 源改用阿里云内网 NTP：不走公网、延迟 1ms 内，香港地域同样可用。
    # 只追加一行到 chrony.conf，不改系统原有源（改源容易和发行版默认值打架）。
    if grep -q 'ntp.cloud.aliyuncs.com' /etc/chrony.conf 2>/dev/null; then
        ok "内网 NTP 源已存在"
    else
        printf '\n# jiayu-ntp\nserver ntp.cloud.aliyuncs.com iburst\n' >> /etc/chrony.conf
        systemctl restart chronyd >/dev/null 2>&1
        ok "已添加阿里云内网 NTP"
    fi

    # 刚重启时通常还是 ^?（未同步），最多等 60 秒再看
    for _ in $(seq 1 12); do
        if chronyc sources 2>/dev/null | grep -q '^\^\*'; then
            ok "时钟已同步：$(chronyc sources 2>/dev/null | grep '^\^\*' | awk '{print $2}')"
            break
        fi
        sleep 5
    done
    chronyc sources 2>/dev/null | tail -3
elif command -v ntpd >/dev/null 2>&1; then
    systemctl enable --now ntpd >/dev/null 2>&1 && ok "ntpd 已启动"
else
    warn "没找到 chrony/ntpd，装一个：dnf install -y chrony"
fi

# ---------------------------------------------------------------- 3. hosts
log "写入 /etc/hosts（三台互相用主机名解析）"
if grep -q '^# jiayu-nodes' /etc/hosts 2>/dev/null; then
    ok "已存在，跳过"
else
    { echo ""; echo "# jiayu-nodes"; echo "$NODE_IPS"; } >> /etc/hosts
    ok "已写入 3 条"
fi

# ---------------------------------------------------------------- 4. 内核参数
# 这套是"小内存 + 高并发 Web"的常用值，不是抄来的：
#   somaxconn/backlog 太小，压测时会出现莫名的连接超时
#   swappiness 调低，避免 MySQL 被换出到磁盘导致 RT 抖动
log "内核参数"
cat > /etc/sysctl.d/99-jiayu.conf <<'EOF'
net.core.somaxconn = 1024
net.core.netdev_max_backlog = 5000
net.ipv4.tcp_max_syn_backlog = 1024
net.ipv4.tcp_tw_reuse = 1
net.ipv4.ip_local_port_range = 10000 65000
net.ipv4.tcp_fin_timeout = 15
fs.file-max = 65535
vm.swappiness = 1
vm.overcommit_memory = 1
EOF
sysctl --system >/dev/null 2>&1 && ok "已应用 /etc/sysctl.d/99-jiayu.conf"

# ulimit：容器里跑 MySQL/Redis 时，句柄数不够会报 "Too many open files"
if ! grep -q 'jiayu-limits' /etc/security/limits.conf 2>/dev/null; then
    cat >> /etc/security/limits.conf <<'EOF'
# jiayu-limits
* soft nofile 65535
* hard nofile 65535
EOF
    ok "已提高 nofile 上限（重新登录后生效）"
fi

# ---------------------------------------------------------------- 5. Docker
log "Docker"
if command -v docker >/dev/null 2>&1; then
    ok "已安装 $(docker --version)"
else
    # 阿里云 Linux 3 / CentOS 8 系用 dnf；老系统用 yum
    PM=dnf; command -v dnf >/dev/null 2>&1 || PM=yum
    if $PM install -y docker >/dev/null 2>&1; then
        ok "已从系统源安装 docker"
    else
        warn "系统源没有 docker，改用阿里云 docker-ce 镜像仓库"
        $PM install -y dnf-utils device-mapper-persistent-data lvm2 >/dev/null 2>&1 || true
        $PM config-manager --add-repo https://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo >/dev/null 2>&1
        $PM install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin || {
            echo "Docker 安装失败，请手工装（或改用 get.docker.com 脚本）"; exit 1; }
        ok "已安装 docker-ce"
    fi
fi

# daemon.json：日志轮转 + 镜像加速。不配日志轮转，几天后 /var/lib/docker 能吃掉几十 G
if [ ! -f /etc/docker/daemon.json ]; then
    mkdir -p /etc/docker
    cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "exec-opts": ["native.cgroupdriver=systemd"],
  "registry-mirrors": ["https://<你的加速器ID>.mirror.aliyuncs.com"]
}
EOF
    warn "已写 /etc/docker/daemon.json，请把 registry-mirrors 换成你自己的加速器地址"
fi

systemctl enable --now docker >/dev/null 2>&1 && ok "docker 已启动"
systemctl is-active --quiet docker && ok "docker 运行中"

if docker compose version >/dev/null 2>&1; then
    ok "$(docker compose version --short 2>/dev/null || docker compose version)"
else
    warn "缺少 compose 插件：dnf install -y docker-compose-plugin"
fi

# ---------------------------------------------------------------- 6. 防火墙
# 云上用安全组统一管控；主机上再开一层 firewalld 只会让"为什么不通"变成三选一
log "主机防火墙"
if systemctl is-active --quiet firewalld 2>/dev/null; then
    systemctl disable --now firewalld >/dev/null 2>&1 && ok "已关闭 firewalld（改用安全组）"
else
    ok "firewalld 未运行"
fi

# ---------------------------------------------------------------- 7. 目录
log "应用目录"
mkdir -p /opt/jiayu /data/backup
ok "/opt/jiayu（代码） /data/backup（备份，独立磁盘目录便于挂云盘）"

# ---------------------------------------------------------------- 8. 自检
log "基线自检"
printf '  主机名      %s\n' "$(hostname)"
printf '  时区        %s\n' "$(timedatectl show -p Timezone --value 2>/dev/null)"
printf '  内网地址    %s\n' "$(hostname -I | awk '{print $1}')"
printf '  Docker      %s\n' "$(docker --version 2>/dev/null | cut -d, -f1)"
printf '  swappiness  %s\n' "$(cat /proc/sys/vm/swappiness)"
printf '  nofile      %s\n' "$(ulimit -n)"
echo
ok "完成。下一步：确认三台能互相 ping 通主机名，再开始装 MySQL / Redis"
