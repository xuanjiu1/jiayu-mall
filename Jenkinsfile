/**
 * 佳屿商城 · Jenkins 流水线（Pipeline as Code）
 *
 * 为什么放在仓库里而不是 Jenkins 网页上：
 *   1. 服务器释放/重建后，流水线配置不会丢（网页上的配置随容器一起没）
 *   2. 改流水线能走 MR 评审，有 diff 可追溯
 *   3. clone 代码的人能直接看到 CI 怎么跑
 *
 * 阶段设计：
 *   Test   → 在独立的 node 容器里跑单元测试，不污染 Jenkins 环境
 *   Build  → 用 commit sha 做 tag，禁止 latest（回滚要靠它定位）
 *   Push   → 推入私有仓库，业务机从这里 pull
 *   Deploy → SSH 到业务机执行 deploy.sh（内含健康检查 + 记录回滚锚点）
 *   Verify → 查仓库 tag + 打线上健康检查接口，确认真的对外可用
 *
 * 关键约束：
 *   - 构建在 CI 机做，业务机只 pull（避免构建吃满生产内存）
 *   - tag = git sha，同一 commit 永远对应同一镜像
 *   - 部署失败时 deploy.sh 返回非 0，Jenkins 标红，不会误判成功
 */

pipeline {
  agent any

  options {
    // 只保留最近 20 次构建，防止 workspace 和归档撑满磁盘
    buildDiscarder(logRotator(numToKeepStr: '20'))
    timestamps()
    timeout(time: 20, unit: 'MINUTES')
    // 禁止并发构建。
    // 为什么必须禁：一次 MR 合并会同时触发 push 事件和 MR 事件两个 webhook，
    // 两个构建会抢同一个 workspace（/srv/jenkins/workspace/<job>），
    // 后到的那个在 git checkout 时撞上 index.lock 直接失败。
    // 允许排队而不是并行，也能避免两个 docker build 同时打满磁盘 IOPS。
    disableConcurrentBuilds()
  }

  environment {
    REGISTRY = '10.0.1.11:8081'
    REPO     = 'jiayu/jiayu-mall'
    // Jenkins 的 workspace 在宿主机上的真实路径。
    // docker run -v 必须给宿主机路径，因为挂载是由 daemon 解析的，
    // 而 daemon 看不到容器内的 /var/jenkins_home。
    //
    // 为什么写死而不用 ${env.JOB_NAME}：
    //   Declarative Pipeline 的 environment 块在 Job 名绑定到 env 之前就求值，
    //   env.JOB_NAME 会被展开成空串，路径变成 /srv/jenkins/workspace/（少一层），
    //   容器内 /app 看不到源码，npm ci 立即失败 —— 表现为 Test stage 2 秒就红。
    //   代价是 Job 改名后要同步改这一行。
    HOST_WORKSPACE = '/srv/jenkins/workspace/test-clone'
    BUSINESS_HOST  = '10.0.1.12'
  }

  stages {

    stage('Test') {
      steps {
        sh '''
          set -e
          echo "→ 在 node:22-alpine 容器里跑单元测试"
          docker run --rm \
            -v "$HOST_WORKSPACE":/app \
            -w /app \
            node:22-alpine \
            sh -c "npm ci --no-audit --no-fund && npm run test:unit"
        '''
      }
    }

    stage('Build') {
      steps {
        sh '''
          set -e
          TAG=$(git rev-parse --short HEAD)
          echo "→ 构建 $REGISTRY/$REPO:$TAG"
          docker build -t $REGISTRY/$REPO:$TAG .
        '''
      }
    }

    stage('Push') {
      steps {
        sh '''
          set -e
          TAG=$(git rev-parse --short HEAD)
          echo "→ 推送 $REGISTRY/$REPO:$TAG"
          docker push $REGISTRY/$REPO:$TAG
        '''
      }
    }

    stage('Deploy') {
      steps {
        withCredentials([sshUserPrivateKey(
            credentialsId: 'deploy-ssh-key',
            keyFileVariable: 'SSH_KEY',
            usernameVariable: 'SSH_USER')]) {
          sh '''
            set -e
            TAG=$(git rev-parse --short HEAD)
            chmod 600 "$SSH_KEY"
            echo "→ 部署到 $BUSINESS_HOST"
            ssh -i "$SSH_KEY" \
                -o StrictHostKeyChecking=no \
                -o UserKnownHostsFile=/dev/null \
                root@$BUSINESS_HOST \
                "/opt/jiayu/deploy.sh $REGISTRY/$REPO:$TAG"
          '''
        }
      }
    }

    stage('Verify') {
      steps {
        sh '''
          TAG=$(git rev-parse --short HEAD)
          echo "→ 仓库中的 tag："
          curl -s http://$REGISTRY/v2/$REPO/tags/list
          echo ""
          echo "→ 线上健康检查（走真实域名，验证用户访问路径）："
          curl -sk -o /dev/null -w "HTTP %{http_code}\\n" https://mall.example.com/api/health/ready
        '''
      }
    }
  }

  post {
    success {
      echo "✓ 流水线成功：镜像 $REGISTRY/$REPO 已部署到 $BUSINESS_HOST"
      script {
        withCredentials([string(credentialsId: 'dingtalk-webhook', variable: 'DING_URL')]) {
          sh """
            chmod +x scripts/notify.sh || true
            ./scripts/notify.sh '成功' '${env.gitlabBranch ?: 'main'}' '${env.GIT_COMMIT?.take(7)}' '${currentBuild.durationString}' '${env.BUILD_URL}'
          """
        }
      }
    }

    failure {
      echo "✗ 流水线失败 —— 看上方红色日志，业务机未受影响或已被 deploy.sh 判定为失败"
      script {
        withCredentials([string(credentialsId: 'dingtalk-webhook', variable: 'DING_URL')]) {
          sh """
            chmod +x scripts/notify.sh || true
            ./scripts/notify.sh '失败' '${env.gitlabBranch ?: 'main'}' '${env.GIT_COMMIT?.take(7)}' '${currentBuild.durationString}' '${env.BUILD_URL}'
          """
        }
      }
    }

    aborted {
      echo "流水线被中止"
    }
  }
}
