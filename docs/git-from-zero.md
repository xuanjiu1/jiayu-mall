# Git 从 0 到 1：把这个项目交到 GitLab 上

> 写给第一次用 Git 的人。每一步都有：**为什么要做 → 敲什么 → 敲完应该看到什么 → 出错怎么办**。
> 文中所有命令都在 Windows 的 Git Bash 里实测过，可以直接复制粘贴。

---

## 先搞懂一件事：代码是怎么从你电脑跑到服务器的

Git 有四个位置，代码只会朝一个方向流动：

```
你的文件夹        暂存区            本地仓库           远程仓库（GitLab）
（工作区）        （待提交清单）      （本机历史）        （团队共享）
   │                │                  │                   │
   │  git add .     │                  │                   │
   ├───────────────►│                  │                   │
   │                │  git commit -m   │                   │
   │                ├─────────────────►│                   │
   │                │                  │   git push        │
   │                │                  ├──────────────────►│
```

对应三句话：

| 你想干什么 | 命令 | 打个比方 |
|---|---|---|
| 把改动挑进「待提交清单」 | `git add <文件>` | 把商品放进购物车 |
| 把清单固化成一条历史记录 | `git commit -m "说明"` | 结账，生成一张小票 |
| 把小票同步到服务器 | `git push` | 把账本复印一份交给财务 |

**新手最常卡的地方**：以为 `git add` 就等于上传了。不是——`add` 只到暂存区，`push` 才到服务器。

---

## 第 0 步：检查环境（只做一次）

```bash
git --version
```

应该输出 `git version 2.5x.x`。看到这个就说明装好了（Windows 装 Git 时自带 Git Bash，用它敲命令）。

然后**必须**配置身份，否则第一次提交会报 `Please tell me who you are`：

```bash
git config --global user.name "张三"
git config --global user.email "zhangsan@company.com"
```

为什么要配：每条提交都会记录「谁、什么时候、改了什么」。这是团队追责和 Code Review 的基础。邮箱建议用公司/平台账号的邮箱，GitLab 靠它把你的提交和账号关联起来。

顺手看一眼配置是否生效：

```bash
git config --global --list | grep user
# user.name=张三
# user.email=zhangsan@company.com
```

---

## 第 1 步：把项目变成 Git 仓库

### 动手前先花 10 秒：远端是空的吗？

这一步决定了后面所有命令怎么走，判断错了就会撞上 `refusing to merge unrelated histories`。

```bash
git ls-remote <仓库地址>
```

| 输出 | 含义 | 该走哪条路 |
|---|---|---|
| **什么都没有** | 空仓库 | 情况 A：本地 `init` 后 push |
| 有 `refs/heads/main` 这类行 | 远端已经有提交（多半是建项目时勾了 README） | 情况 B：**必须** `clone`，绝对不要再 `init` |

> 为什么这么严格：`init` 出来的仓库和远端是两个独立的根，Git 认为它们毫不相干，
> 既不肯合并、也不肯覆盖。这不是操作失误，是 Git 的自我保护。

### 情况 A：远端是空的，代码在本地（**本项目属于这种**）

```bash
cd /c/Users/wjl/WorkBuddy/电商     # 进到项目目录
git init -b main
```

- `init` = 初始化，会在当前目录生成一个隐藏的 `.git` 文件夹（所有历史都存在这里，**别删**）
- `-b main` = 主分支叫 `main`（老教程里的 `master` 是同样的东西，只是名字）

输出：`Initialized empty Git repository in .../.git/`

### 情况 B：远端已有提交，或代码在服务器上（入职第一天最可能遇到）

```bash
git clone https://gitlab.company.com/team/project.git
cd project
# 把要提交的文件放进这个目录，然后正常 add / commit / push
```

`clone` = 把远程仓库连同**全部历史**复制下来，本地和远端天然共享同一个根。不需要 `init`，也不需要 `remote add`。

**已经有本地代码、远端也已初始化**的情况也走这条：先 clone 一个空壳，把文件拷进去再提交。

### 立刻做一件事：写 `.gitignore`

**在 `git add` 之前**写好忽略规则。顺序反了会很麻烦（后面「常见错误 3」讲怎么救）。


本项目已经有 `.gitignore`，内容大意是：

```
node_modules/     # 依赖包，几十 MB，别人用 npm ci 能装回来
.env              # 真实密钥，绝不能上传
data/             # 本地数据
.workbuddy/       # 本地协作数据
*.log             # 日志
```

### 看一眼现在的状态

```bash
git status
```

你会看到文件被分成几类，这个命令**每天要敲几十次**，认准符号：

| 符号 | 含义 | 下一步 |
|---|---|---|
| `??` | 未跟踪（Git 没见过这个文件） | `git add` 收进来 |
| `A` | 已暂存（在购物车里） | 等着 `commit` |
| `M` | 已修改（改了但没 add） | 再 `git add` 一次 |
| `D` | 已删除 | `git add` 记录这次删除 |

---

## 第 2 步：第一次提交

```bash
git add .
```

`.` 表示「当前目录下所有改动」。**但 `.gitignore` 里写过的文件不会被加进来**——这就是上一步要先写它的原因。

确认一下加了什么（**这一步不要跳过**，是防止误提交的关键动作）：

```bash
git status --short
```

正常应该是一堆 `A`，**看不到 `node_modules/`、`.env`**。如果看到了，先别 commit，回到「常见错误 3」。

```bash
git commit -m "feat: 初始化多商家电商平台"
```

- `-m` 后面是这条提交的说明。本项目的规范是 `<type>(scope): 描述`，`feat` 表示新功能
- 提交后会输出 `N files changed, M insertions(+)`

看历史：

```bash
git log --oneline
# 3153bf1 feat: 初始化多商家电商平台
```

---

## 第 3 步：连上远程仓库并推送

### 在 GitLab 上建项目

网页操作，注意两点：

1. **Create blank project**，页面上的三个勾**全部不要勾**：
   - Initialize repository with a README
   - Add a .gitignore
   - Add a license

   勾了任意一个，远端就会自带提交；本地再 `init` 就成了两个互不相干的仓库，
   推送时必然撞上「不相干历史」（见「常见错误 10」）。这些文件本地都已经有了，
   让平台再生成一份只会制造冲突。
2. 建完在项目首页点 **Clone**，复制 **HTTPS** 地址，形如
   `https://gitlab.com/你的用户名/jiayu-mall.git`

### 本地关联 + 推送

```bash
git remote add origin https://gitlab.com/你的用户名/jiayu-mall.git
git remote -v          # 确认地址没错

git push -u origin main
```

- `origin` 是给这个远程地址起的别名，约定俗成叫 origin
- `-u` 表示「记住这个对应关系」，之后在这个分支上直接敲 `git push` 就行，不用再写 `origin main`

成功后输出类似：

```
 * [new branch]      main -> main
branch 'main' set up to track 'origin/main'.
```

刷新 GitLab 页面，能看到文件了。

### 第一次 push 会要账号密码

GitLab 早就不让用登录密码了，必须用 **Personal Access Token**：

> GitLab 右上头像 → **Preferences** → 左侧 **Access Tokens** → 建一个，勾 `write_repository` → 复制生成的 token
> → 回到终端，用户名填 GitLab 用户名，**密码粘贴 token**

（想免密就配 SSH，见 CONTRIBUTING.md 第五节。）

---

## 第 4 步：日常开发循环（以后 90% 的时间都在重复这 6 条）

假设要改「商家的商品列表」。

```bash
# ① 永远从最新的 main 开始
git switch main
git pull

# ② 拉一条功能分支（不要直接在 main 上改！）
git switch -c feature/merchant-batch-ship

# ③ 改代码……

# ④ 提交（一次提交只做一件事）
git add server/routes/merchant.js public/merchant/merchant.js
git commit -m "feat(merchant): 商品列表支持批量上下架"

# ⑤ 推送这条分支
git push -u origin feature/merchant-batch-ship

# ⑥ 去 GitLab 页面开 Merge Request（右上角蓝色的 Create merge request）
```

**为什么不能直接在 main 上改**：企业里 `main` 是保护分支，推送会被服务器拒绝。就算没设保护，直接改也意味着代码没经过任何人 review 就进了主干，出事找不到责任人。

### 分支命名约定（团队一看名字就知道在干什么）

| 类型 | 命名 | 例子 |
|---|---|---|
| 新功能 | `feature/模块-动作` | `feature/merchant-batch-ship` |
| 缺陷修复 | `fix/现象` | `fix/refund-amount-round` |
| 线上紧急 | `hotfix/现象` | `hotfix/login-500` |

### MR（合并请求）要做什么

1. 标题写成提交规范格式：`feat(merchant): 商品列表支持批量上下架`
2. 描述里回答三个问题（模板会自动带出来）：
   - 改了什么、为什么改
   - **怎么验证的**（贴 `npm run verify` 的结果）
   - 出问题怎么回滚
3. 等 CI 变绿（本项目的流水线会跑提交规范 + 六层验证）
4. 找一位同事点 **Approve**
5. 点 **Merge**，勾上 **Delete source branch**

---

## 第 5 步：合并之后，本地怎么同步

网页上合并完成后，你本地的 `main` 还是旧的：

```bash
git switch main
git pull                    # 把远端的合并结果拉下来
git branch -d feature/merchant-batch-ship    # 本地分支删掉
```

`-d` 只能删「已经合并过」的分支；如果提示 `not fully merged`，说明里面有没合并的提交，先确认清楚再决定要不要 `-D` 强删。

---

## 第 6 步：发版（打 tag）

一个阶段的功能都合并完了，要发版：

```bash
git switch main
git pull

npm version minor -m "chore(release): v%s"
# 这一条会做三件事：改 package.json 版本号 → 提交 → 打一个 v1.1.0 的标签

git push origin main --follow-tags
```

- `minor` = 次版本号 +1（有新功能）；只修 bug 用 `patch`；不兼容改动用 `major`
- `--follow-tags` = 把标签一起推上去，漏了这个，GitLab 上看不到版本

然后更新 `CHANGELOG.md` 里对应版本的内容。

---

## 第 7 步：验证「别人拿到能跑起来」

最可靠的检查方式：重新克隆一份，从零跑。

```bash
cd /tmp
git clone https://gitlab.com/你的用户名/jiayu-mall.git check
cd check
npm ci                 # 严格按 package-lock.json 装依赖
npm start              # 能起来就说明仓库是完整的
```

如果这一步报「找不到文件」，说明有应该提交的文件被遗漏了。

---

## 常见错误对照表（新手 90% 的卡点都在这）

### 1. `Please tell me who you are`

没配身份。

```bash
git config --global user.name "张三"
git config --global user.email "zhangsan@company.com"
```

### 2. `fatal: not a git repository`

当前目录不是 Git 仓库，或者路径敲错了。

```bash
pwd                # 先看自己在哪
ls -a | grep .git  # 有没有 .git 文件夹
```

### 3. 不小心把 `node_modules` / `.env` 提交了

**这是最危险的一个**。分两步救：

```bash
git rm -r --cached node_modules     # 从 Git 的跟踪列表里移除，但保留本地文件
git rm --cached .env

# 确认 .gitignore 里有这两行
echo "node_modules/" >> .gitignore
echo ".env" >> .gitignore

git add .gitignore
git commit -m "chore: 移除误提交的依赖与密钥"
```

⚠️ **如果 `.env` 已经 push 到服务器了**：先去平台**把这个密钥作废**（重新生成），再删文件。
因为历史里已经留了一份，谁 clone 都能翻出来——删文件不等于删除历史。

### 4. `! [rejected] main -> main (fetch first)`

远端有你本地没有的提交（常见于别人先推了，或者你在网页上改过文件）。

```bash
git pull --rebase origin main
git push
```

**不要**用 `git push --force`，那会覆盖掉别人的提交。

### 5. `Authentication failed` / `HTTP Basic: Access denied`

用了登录密码而不是 token。回到「第 3 步」最后一段，去建 Personal Access Token。

### 6. 克隆下来提示 `remote HEAD refers to nonexistent ref`

远端的默认分支名和本地不一致（比如远端是 `master`，你推的是 `main`）。

```bash
git switch main
```

然后在 GitLab 项目 → **Settings → Repository → Default branch** 把默认分支改成 `main`，以后所有人克隆都正常。

### 7. 改了代码，`git status` 却没显示改动

两种可能：文件被 `.gitignore` 忽略了，或者你改的是另一个目录的文件。

```bash
git check-ignore -v 路径/文件名    # 看是哪个规则把它忽略了
```

### 8. `fatal: pathspec 'xxx' did not match any files`

`git add` 后面的路径写错了，或者文件还没保存。用 `git status` 看真实路径。

### 9. 提交信息被拒绝（本项目的 hook）

```
✖ 提交信息不符合规范，本次提交已取消
```

本项目装了提交校验。改成 `feat(模块): 描述` 这种格式，重新 commit。规则见 `CONTRIBUTING.md` 第四节。
紧急情况可以 `git commit --no-verify` 绕过，但别养成习惯。

### 10. `refusing to merge unrelated histories` / `! [rejected] (non-fast-forward)`

**现象**：

```
$ git pull origin main
fatal: refusing to merge unrelated histories

$ git push -u origin main
 ! [rejected]        main -> main (non-fast-forward)
```

**原因**：远端仓库里已经有一个提交（几乎是建项目时勾了 **"Initialize repository with a README"** 自动生成的），
而本地是 `git init` 自建的。两边**没有共同的祖先**，Git 认为这是两个不同的项目，既不肯合并、也不肯覆盖。

**三种解法，按场合选：**

**A. 远端那个提交没价值（只有自动生成的 README）—— 合并，保留自己的文件**

```bash
git pull origin main --allow-unrelated-histories
# 会提示 README.md 冲突（两边都创建了同一个文件）
git checkout --ours README.md      # 保留本地这一份
git add README.md
git commit --no-edit              # 用默认的合并信息
git push origin main
```

结果：远端的历史里多一个 `Initial commit` 和一个 merge 节点，不影响使用。

**B. 想彻底以本地为准 —— 强制覆盖**

```bash
git push -u --force-with-lease origin main
```

⚠️ 前提是**确认远端没有别人的提交**。而且在 GitLab 上大概率会失败：

```
remote: GitLab: You are not allowed to force push code to a protected branch
```

因为 `main` 默认是保护分支（这是好事，别为了图省事去关掉它）。这时只能回到 A。

**C. 最干净 —— 删掉远端项目重建**

在 GitLab 上删掉项目 → 重新建，**选 "Create blank project"，不要勾 README** → 再 push。
代价是重来一次，但历史最干净。

**预防**：建项目时永远选空项目。如果已经勾了 README，正确姿势是
`git clone` 下来、把项目文件放进去、再提交，而不是另外 `git init` 一个本地仓库。

---

## 每天只需要记住这 6 条

```bash
git status                  # 我在什么状态
git switch main && git pull # 同步主干
git switch -c feature/xxx   # 开新分支
git add <文件>              # 挑改动
git commit -m "feat: xxx"   # 提交
git push                    # 上传
```

---

## 附：本项目真实的历史长什么样

走完上面全部流程后，`git log --graph --oneline --decorate` 的输出：

```
* 3a6b5bf (HEAD -> main, tag: v1.1.0) chore(release): v1.1.0
*   1ffde88 Merge branch 'feature/git-workflow' into main
|\
| * 1a03f01 docs: 补充研发流程、MR 模板与变更记录
| * 87ca0ee ci: 流水线增加提交规范检查
| * 2785a77 ci: 增加提交信息规范校验
|/
* 3153bf1 feat: 初始化多商家电商平台
```

读法：

- 中间竖线是主干，分支从主干长出去、又合回主干（`|\` 和 `|/`）
- `tag: v1.1.0` 是版本标签，指向某一条具体的提交
- 每条提交都是「类型 + 说明」，不需要点开就知道改了什么
