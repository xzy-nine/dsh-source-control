# dsh-source-control 逻辑与测试架构审查

**总体判断**：分层骨架是清楚的——纯解析层（[git-parse.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-parse.ts>)）、纯计算模块、[shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/>) 共享层、[invalidate.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/invalidate.ts>) 单一缓存作废入口都设计得不错。循环依赖与反向依赖已全部消除，并由依赖方向门禁约束（`pnpm run check:dependencies`，基线为零）；宿主侧的模块级单例已改为按插件实例持有的运行期。实现层仍存在若干薄封装；客户端仍有若干单页面服务接入点以模块级变量持有。测试数量大、真实 git 契约测试质量高，主要剩余债务是客户端模块测试替身仍需在多个文件各写一遍。

---

## 1. 是否符合高内聚低耦合

**耦合问题**

- 错误处理约定在客户端 API 层分裂为六套：[callApi / callApiRaw / requireApi / throwIfError / commandError / errorList](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts>)，调用方需要自己记住哪类函数抛错、哪类返回文本，认知负担偏高。

---

## 2. 是否存在不必要的薄封装

**一行的转发函数**

- [client/api/tags.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/tags.ts>)、[branches.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/branches.ts>) 等每个函数都是 `callApiRaw` + `commandError`/`firstError` 两行转发。作为类型化 RPC 门面有可读性价值，但各命令域文件里大量同形函数可表驱动或由类型生成，当前手工维护成本高、且与第 1 节的错误约定分裂叠加。

**刻意保留、不应算作薄封装的**：[error-text.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/error-text.ts>)（统一错误文本提取）、[ai-deps.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/ai-deps.ts>)（依赖倒置接口）、[api/context.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/api/context.ts>)（处理器上下文契约）都是有真实边界的接口模块。

---

## 3. 是否存在分包不合理

**宿主侧 [src/source-control/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/>)：几十个文件平铺在一个目录，混合了至少 8 个不同领域**

- git 执行/查询/操作（`git-exec`、`git-query`、`git-actions`、`git-parse`、`status-parse`、`worktree-*`）
- 仓库发现与监视（`repo-discovery*`、`repo-enrich`、`repo-node`、`repo-facts`、`repo-sync`、`repo-watcher`、`repo-watch-registry`）
- 日志（`logger`、`log-bridge`、`log-format`、`log-retention`、`log-redact`）
- 插件状态持久化（`state-store`、`dsh-home`、`dsh-session-cwd`）
- 反馈与 GitHub 集成（`feedback*`、`gh-cli`、`ssh-status`）
- AI 提交信息（`ai-commit-*`、`commit-diff`、`ai-deps`）
- 冲突/合并/补丁（`conflict-ops`、`merge-ops`、`hunk-ops`、`diff-hunks`）
- 基础设施（`host-runtime`、`host-cache`、`limiter`、`invalidate`、`unsafe-repos`、`safe-directory`、`hooks`）

已落位的子目录是 `exec/`、`watch/`、`state/` 与 `routes/`；其余领域仍只靠文件名前缀区分，`git/`、`repo/`、`log/`、`feedback/`、`ai/`、`diff/`、`runtime/` 尚未拆出。依赖方向由门禁约束（见[构建与测试](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/Docs/实现/构建与测试.md>)「依赖方向门禁」），目录内仍可任意互相导入。

**客户端 [src/client/panel/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/>)：几十个文件平铺，职责混杂**

- React hooks（`use-*`）、纯计算（`refs.ts`、`busy.ts`、`optimistic.ts`、`refresh-scheduler.ts`、`submit-state.ts`）、持久化（`repo-preload.ts`）、菜单（`commit-menu.ts`、`repo-menu.ts`、`menu/`）、设置（`settings*.ts`）、反馈/调试页签（`feedback.ts`、`debug.ts`）、变更树/冲突行（`changes.ts`、`conflict-group.ts`、`tree-rows.tsx`）全部同层。
- 通用件（语言、平台判断、存储读取、挂载读取）已上移到 `client/ui/`、`client/shared/` 与 `client/store/`，目录级反向依赖已解除。按"功能域"而非"文件类型"拆成 `panel/changes/`、`panel/repo-tree/`、`panel/graph/`、`panel/settings/`、`panel/commit/` 的职责重排仍待进行。

**三层 `shared` 的边界模糊**

- [src/shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/>) 同时承载两端共享的类型/算法（`merge-ranges.ts`、`patch-hunks.ts`）与只给宿主用的机制（`coalesce-timer.ts`、`lru-map.ts`、`listener-set.ts`、`debug-info.ts`）；[src/client/shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/shared/>) 又放客户端共享类型与工具。名字相同、规则不同，新成员很难判断东西该放哪。

**测试目录与实际被测源码错位**

测试按"api / diff / git / refresh / repo / snapshot / state / tool / ui"分类，但归类大量与源码位置不符：

- `test/ui/feedback.test.mjs` 测的是宿主侧 [feedback-text.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/feedback-text.ts>) 与 [feedback-comment.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/feedback-comment.ts>)；`test/ui/comment-reference.test.mjs` 测 [client/diff/comment-reference.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/diff/comment-reference.ts>)；`test/ui/conflict-entry.test.mjs` 测 `client/panel/` 与 `src/shared/conflict-kind.ts`。
- `test/diff/` 里混入 `graph-state`、`graph-target`、`lanes`、`window-range`（实为 `client/graph` 与 `client/panel`）、`commit-diff`、`change-tree`、`ai-commit-diff`（实为宿主侧 `source-control`）。
- `test/git/git-messages.test.mjs` 测 `client/panel/git-messages.ts`；`test/tool/` 是杂项桶：日志、配置、提交框、丢弃提示、GitHub 远端、SSH 状态、git 钩子全在里面。
- 测试目录按源码领域一一对应（或直接就近放 `src` 旁的 `__tests__`）才能让"改动影响哪些测试"可推导。

---

## 4. 其他不符合现代架构理念的地方

1. **客户端仍有单页面服务接入点以模块级变量持有**  
   [工作约定.md](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/Docs/实现/工作约定.md>) 要求"共享状态必须有归属者，模块级缓存、单例、全局注册表都要挂到服务、实例或显式作用域上"。宿主侧的 `git-exec`、`logger`、`repo-watcher`、`routes` 已改为按插件实例持有，剩下三处都在客户端：
   - [ui/context-menu.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/ui/context-menu.ts>) 的 `sharedMenus`；
   - [client/api/remote.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/remote.ts>) 的 `installed`；
   - [client/api/http.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts>) 的 `reportApiFailure`。
   
   三处都对应单个页面内唯一的宿主服务，因此在页面生命周期内只有一个归属；剩余代价是其测试必须整文件串行安装与卸载替身。

2. **静态类型约束被主动放松**  
   [tsconfig.client.json](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/tsconfig.client.json>) `strict: false`、`noImplicitAny: false`，`.oxlintrc.json` 又对 `src/client/**` 关闭 `no-unsafe-*`。客户端大量界面代码依赖宽松类型，收紧需要先补齐界面层的类型标注。

3. **测试夹具仍缺统一归属**  
   `makeRepo` 与 `makeRouteCaller` 已提取到 [test/helpers/repo-maker.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/helpers/repo-maker.mjs>) 与 [test/helpers/route-caller.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/helpers/route-caller.mjs>)，多数真实路由测试改用共享夹具；其余带文件专属初始内容的测试仍各自保留 `makeRepo`。客户端模块替身 `platformModules()` / `loadClientModule()` 仍在三个文件各写一遍（[forge-adapter.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs>)、[selection-drag.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/selection-drag.test.mjs>)、[sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs>)），应提取为 `test/helpers/client-module.mjs` 共享。

---

## 5. 剩余的测试债务

先说明：**真实 git 契约测试（`api-*`、`snapshot-*`、`refresh-verify`、`submodule-*`、`fetch-path` 的大部分）是高质量测试，不属于过度测试。** 断言实现细节、源码文本、CSS 常量、第三方行为、同义反复与重复用例已全部清理，固定毫秒等待已改为条件轮询。剩余项如下。

| 测试 | 位置 | 问题 |
|---|---|---|
| [sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs>) | 用 `new Function` 求值整包后按 `changesStyles` 的类名查询 DOM | 依赖组件内部类名与结构；样式或类名改名即碎。等待已改为 `act`，类名耦合仍在 |
| 客户端模块替身 | [forge-adapter.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs>)、[selection-drag.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/selection-drag.test.mjs>)、[sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs>) | `platformModules()`/`loadClientModule()` 三个文件各写一遍，替身面随平台模块增减要逐处同步 |
| [repo-watcher.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/repo-watcher.test.mjs>)、[repo-preload.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/repo/repo-preload.test.mjs>) | 用例数多、体量大 | 覆盖退避、取消、在途去重、重试上限等真实并发契约，**不是过度测试**；体量大的根因是生产模块分支多，应继续重构生产模块而不是删测试 |
| [line-range.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/line-range.test.mjs>)、[hunk-chunking.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/hunk-chunking.test.mjs>) | 纯函数边界测试 | 属于合理投入，无需改动 |
