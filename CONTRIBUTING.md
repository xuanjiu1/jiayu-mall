# 研发流程与协作规范

> 这份文档回答一个问题：**一个需求从「领到任务」到「上线」，每一步该敲什么命令、该由谁点哪个按钮。**
> 规矩不多，但每条都对应一个真实踩过的坑，不是形式主义。

---

## 一、分支模型：主干可发布 + 短生命周期分支

```
main    ●────●──────────●──────────●────→  永远处于可发布状态（保护分支）
         \              /          /
          ●──●──●──────●          /        feature/*   1~3 天，合并即删
                                 ●──●      fix/*        1 天内
```

| 分支 | 从哪拉 | 合到哪 | 命名示例 | 生命周期 |
|---|---|---|---|---|
| `main` | — | — | `main` | 永久，**保护** |
| `feature/*` | `main` | `main`（走 MR） | `feature/merchant-batch-ship` | ≤ 3 天 |
| `fix/*` | `main` | `main`（走 MR） | `fix/refund-amount-round` | ≤ 1 天 |
| `hotfix/*` | `main` | `main`（MR + 立即发版） | `hotfix/login-500` | 小时级 |

**为什么不搞完整 Git Flow**（develop / release / 多条长期分支）：
分支越多，合并冲突越多，且 `develop` 和 `main` 的差异会随时间漂移。
本项目 CI 一次跑完 3 分钟，`main` 始终可发布，用短分支足够；等到有多人并行发版、需要「下个版本已在测试但线上要紧急修 bug」时，再加 `release/*` 也不迟。

**分支命名**：`类型/模块-短描述`，全小写、连字符分隔。`feature/新功能` 这种中文分支名在部分 CI 和终端里会乱码，别用。

---

## 二、一次完整的交付流程（7 步）

```bash
# ① 同步主干，永远从最新的 main 拉分支
git switch main
git pull --ff-only origin main

# ② 建功能分支
git switch -c feature/merchant-batch-ship

# ③ 写代码……（中途可以多次提交，但每条都要合规，见第四节）
git add server/routes/merchant.js public/merchant/merchant.js
git commit -m "feat(merchant): 商品列表支持批量上下架"

# ④ 提交前先自检（0.5 秒，别等 CI 替你发现拼写和分层违规）
npm run check:arch && npm run test:unit

# ⑤ 推送前跑完整验证（约 3 分钟，等于在本地预演一遍 CI）
npm run verify

# ⑥ 推分支，创建 MR
git push -u origin feature/merchant-batch-ship

# ⑦ Code Review 通过 + CI 全绿 → 合并 → 删分支
#    GitLab 页面上点 Merge（Merge commit 或 Squash，见第五节）
git switch main && git pull --ff-only origin main
git branch -d feature/merchant-batch-ship
```

**关于「什么时候提交」**：一次提交只做一件事。改了三处不相关的代码就拆三次提交——
不是为了好看，是因为**出问题时要能只回滚其中一处**（`git revert <sha>` 精确撤销）。
「一个功能一个巨大的提交」在回滚时只能整块撤销，把不相干的修复也带走了。

---

## 三、分支保护（仓库管理员一次性配置）

GitLab：**Settings → Repository → Protected branches**

| 配置项 | 值 | 原因 |
|---|---|---|
| Allowed to push | **No one** | 所有人（包括管理员）只能通过 MR 进主干 |
| Allowed to merge | Maintainers | 同上，避免自审自合 |
| Force push | 禁止 | 会改写别人的提交，冲突时丢代码 |

**Settings → Merge requests** 再勾三项：

- ✅ Pipelines must succeed（CI 不绿不能合）
- ✅ All discussions must be resolved（review 意见必须处理完）
- ✅ Delete source branch when merge request is accepted（自动删分支）

> 单人项目可以放宽 `Allowed to merge` 到自己的角色，但**保留「只能通过 MR 进主干」**——
> 因为 MR 会强制你写清楚「改了什么、怎么验证的」，这份记录在三个月后排查问题时价值极高。

### 唯一的例外：首次导入已有项目

`main` 只接受 MR，但有一个场景天然走不了 MR —— **首次把已有代码导入一个空仓库**：
远端连一个分支都没有，不存在「从哪合并到哪」。这时只能先推主干：

```bash
git push -u origin main      # 只允许发生这一次
```

这个例外必须同时满足三条，缺一条都不算例外：

1. 远端确实是空的 —— `git ls-remote origin` 没有任何输出（有输出说明远端已有提交，见
   [docs/git-from-zero.md](docs/git-from-zero.md) 常见错误 10）
2. 推送前本地跑过 `npm run verify`，结果全绿
3. 推送后立刻把 `main` 设为保护分支，`Allowed to push` 改为 **No one**

**除此之外，任何改动都必须走 MR**，哪怕只改一个错别字。
「本地 `git merge` 之后再推 main」不算走 MR —— 那只是自己合并自己，
CI 是在合并**之后**才跑的，失败时代码已经进主干，也没有任何 review 记录。

| 做法 | CI 何时跑 | 有 review 记录 | 能整体回滚 |
|---|---|---|---|
| 本地 `git merge` 后推 main | 合并**之后** | ❌ | 手工 revert |
| 推分支 + 平台 MR 合并 | 合并**之前** | ✅ | ✅ 一键 Revert |

### 日常改动应该长这样

```bash
git switch main && git pull
git switch -c fix/refund-round          # ① 开分支
git add . && git commit -m "fix(order): 退款金额四舍五入到分"
git push -u origin fix/refund-round     # ② 推分支（不是推 main）
# ③ 在 GitLab 页面 Create merge request → 等 CI 绿 → 找人 Approve → Merge
git switch main && git pull && git branch -d fix/refund-round   # ④ 同步
```

---

## 四、提交信息规范

格式：`<type>(<scope>): <描述>`

```
feat(merchant): 商品列表支持批量上下架
│    │          │
│    │          └─ 一句话结论，≤ 50 字，不加句号
│    └─ 影响范围：模块名（可省略）
└─ 变更类型
```

### type 一览

| type | 含义 | 会触发发版吗 |
|---|---|---|
| `feat` | 新功能 | ✅ minor |
| `fix` | 缺陷修复 | ✅ patch |
| `perf` | 性能优化 | ✅ patch |
| `refactor` | 重构（不改变外部行为） | ❌ |
| `docs` | 文档 | ❌ |
| `style` | 格式（空格、分号，不影响逻辑） | ❌ |
| `test` | 测试 | ❌ |
| `build` | 构建脚本、依赖版本 | ❌ |
| `ci` | CI 配置 | ❌ |
| `chore` | 杂项（版本号、忽略规则） | ❌ |
| `revert` | 回滚某次提交 | 视情况 |

**BREAKING CHANGE**：type 后加 `!`，例如 `feat(api)!: 商家订单接口改为分页返回`，对应 major 版本。

### 好与坏

| ✅ 合格 | ❌ 不合格 | 问题 |
|---|---|---|
| `fix(order): 跨店订单禁止商家单方发货` | `fix bug` | 没说修了什么、影响哪里 |
| `feat(merchant): 支持批量上下架` | `update` | type 缺失，无法区分功能与修复 |
| `ci: 增加提交信息校验` | `修改了一下` | 没有类型，无法生成 changelog |
| `docs: 补充研发流程说明` | `feat: 新增批量上下架并修复了登录问题顺便改了文案` | 一个提交做三件事，标题过长 |

### 正文写什么

标题写「做了什么」，**正文写「为什么」**——因为「改了什么」diff 里已经写着了。

```
fix(order): 跨店订单禁止商家单方发货

商家 A 能在后台把包含商家 B 商品的订单标记为已发货，
导致 B 的订单状态失真、买家收到空包裹。

改为整单归属校验：订单行项全部属于本店才允许发货，
跨店订单由平台在后台统一处理。
```

### 自动校验（已配置好）

- **本地**：`.githooks/commit-msg` 在 `git commit` 时校验，不合规直接拒绝
- **CI**：`npm run commitlint` 把分支上所有提交再过一遍（防 `--no-verify` 和网页端提交）

`npm install` / `npm ci` 后 `prepare` 脚本会自动把 `core.hooksPath` 指到 `.githooks`，不需要手动装。
想手动重装：`npm run hooks`。

> 临时绕过：`git commit --no-verify`。只用于合并冲突、紧急修复，事后记得回来改。

---

## 五、MR（Merge Request）规范

### 创建时

标题直接沿用提交规范（squash 合并后它就是主干上的提交信息）：

```
feat(merchant): 商品列表支持批量上下架
```

描述用模板（`.gitlab/merge_request_templates/default.md`，GitHub 侧是
`.github/pull_request_template.md`），至少要写清三件事：

1. **改了什么** + 为什么要改（关联 issue 号）
2. **怎么验证的**——贴 `npm run verify` 的结果，或写清手工复现步骤
3. **风险与回滚**——是否动了数据库/线上配置，出问题怎么退

### 体量控制

单个 MR 的 diff 控制在 **400 行以内**。超过就拆：
review 质量在 400 行之后断崖式下降，2000 行的 MR 最后往往变成「都看了一遍，应该没问题」——
那等于没 review，只是走了个流程。

### Review 关注点（按优先级）

1. **正确性**：边界条件（空数组、0、负数、并发）、异常路径是否被吞掉
2. **资损风险**：金额计算、库存扣减、优惠分摊是否仍然守恒
3. **数据边界**：商家接口有没有漏 `merchant_id` 条件（这是本项目的核心约束）
4. **可回滚**：数据库变更是否向前兼容（新列是否允许 NULL、是否有默认值）
5. **可读性**：命名、注释是否解释了「为什么」，而不是复述代码

### 合并方式

| 方式 | 适用 | 结果 |
|---|---|---|
| **Squash merge**（推荐） | 功能分支里的过程提交（「改错字」「再试一次」） | 主干上一条干净的提交 |
| Merge commit | 想保留分支上的提交粒度 | 主干上多一个 merge 节点 |

本项目推荐 **Squash**：过程提交对主干没有价值，反而是 `git log` 的噪音。
但要注意——squash 后分支上的多条提交会被压成一条，**提交信息用 MR 标题**，所以标题必须规范。

---

## 六、版本与发布

版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)：`主版本.次版本.修订号`

| 变更 | 版本 | 命令 |
|---|---|---|
| 不兼容的接口/数据变更 | major | `npm version major` |
| 新增功能（向后兼容） | minor | `npm version minor` |
| 缺陷修复 | patch | `npm version patch` |

```bash
# 1. 主干上打版本（会自动改 package.json 并创建 tag）
git switch main && git pull --ff-only
npm version minor -m "chore(release): v%s"

# 2. 推 tag（CI 里可以挂「构建镜像 + 部署」的 job）
git push origin main --follow-tags

# 3. 更新 CHANGELOG.md（按提交类型归类），单独提交
git commit -am "docs(changelog): 补充 v1.1.0 变更记录"
```

**CHANGELOG 只写「对人有用」的内容**：新增了什么能力、修了哪个用户能感知的问题。
「修复了某个拼写」「调整了缩进」不用写——它们属于 `style`/`chore`，读者不关心。

---

## 七、出问题了怎么办

### 提交信息写错了（还没推送）

```bash
git commit --amend            # 改最近一条
git rebase -i HEAD~3          # 改更早的：把 pick 改成 reword
```

### 提交信息写错了（已推送、还没合并）

改完 `git push --force-with-lease`。
用 `--force-with-lease` 而不是 `--force`：它会在远端有你不知道的新提交时拒绝，避免覆盖别人的工作。

### 代码有问题（已合进主干）

```bash
git switch -c fix/revert-batch-ship
git revert <出问题的提交sha>     # 生成一条反向提交，历史保留
git commit -m "revert: 回滚批量上下架（导致库存同步异常）"
```

**不要** `git reset --hard` 后 `push --force` 主干——那是改写公共历史，别人本地的提交会全部错乱。

### 误提交了密钥

顺序很重要：

1. **先去平台吊销这个密钥**（Token / 数据库密码）——密钥一旦进了远端，就算删了历史也可能已被抓取
2. 本地移除：`git rm --cached .env`，确认 `.gitignore` 里有 `.env`，正常提交这次删除
3. 若密钥已推到远端且敏感级别高：用 `git filter-repo` 重写历史，然后通知所有人重新 clone

### 分支落后主干，有冲突

```bash
git fetch origin
git rebase origin/main          # 把本地提交"搬到"最新主干之上
# 解决冲突 → git add <文件> → git rebase --continue
git push --force-with-lease
```

用 `rebase` 而不是 `git merge main`：前者得到一条线性历史，后者会在功能分支里塞进一堆 merge 节点。

---

## 八、命令速查

| 场景 | 命令 |
|---|---|
| 看当前状态 | `git status -sb` |
| 看将要提交的内容 | `git diff --staged` |
| 只提交部分改动 | `git add -p` |
| 暂存当前工作（切分支用） | `git stash` / `git stash pop` |
| 撤销未暂存的修改 | `git restore <文件>` |
| 取消暂存 | `git restore --staged <文件>` |
| 看分支图 | `git log --oneline --graph --all -20` |
| 找某行代码是谁改的 | `git blame -L 40,60 <文件>` |
| 查某个提交改了啥 | `git show <sha>` |
| 本地跑一遍 CI | `npm run verify` |
| 校验提交规范 | `npm run commitlint` |

---

## 九、提交前自检清单

- [ ] 分支是从最新 `main` 拉的，不是从别人的旧分支拉的
- [ ] 没有提交 `node_modules/`、`.env`、日志、临时截图（`git status` 里扫一眼）
- [ ] 每条提交只做一件事，信息符合 `<type>(scope): 描述`
- [ ] `npm run check:arch && npm run test:unit` 通过（1 秒，最低门槛）
- [ ] 改动涉及接口/事务/金额时，跑过 `npm run verify`
- [ ] MR 描述里写清了「怎么验证的」和「怎么回滚」
