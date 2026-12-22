# dsh-source-control 逻辑与测试架构审查

**总体判断**：分层骨架是清楚的——纯解析层（[git-parse.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-parse.ts>)）、纯计算模块、[shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/>) 共享层、[invalidate.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/invalidate.ts>) 单一缓存作废入口都设计得不错。循环依赖与反向依赖已全部消除，并由依赖方向门禁约束（`pnpm run check:dependencies`，基线为零）；宿主侧的模块级单例已改为按插件实例持有的运行期。实现层仍存在**多个上帝模块与若干薄封装**；客户端仍有若干单页面服务接入点以模块级变量持有。测试数量大、真实 git 契约测试质量高，主要剩余债务是客户端模块测试替身仍需在多个文件各写一遍。

---

## 1. 是否符合高内聚低耦合

**做得好的部分**

- 纯函数与副作用分离明确：[git-parse.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-parse.ts>) 无 git 调用；[lanes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/graph/lanes.ts>)、[merge-ranges.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/merge-ranges.ts>)、[patch-hunks.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/patch-hunks.ts>) 等纯计算可独立单测。
- 宿主能力面 [host-runtime.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/host-runtime.ts>) 是有意设计的接缝（见 Agent Note [host-capability-face](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/.agents/notes/implemented/architecture/2026-11-04-host-capability-face.md>)），不是偶然耦合。
- 仓库监视与仓库发现通过 [repo-watch-registry.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/repo-watch-registry.ts>) 解开了原本的直接环，这个方向是对的。

**主要问题：上帝模块，职责密度过高**

| 模块 | 混杂的职责 |
|---|---|
| [git-exec.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-exec.ts>) | 子进程环境、取消/终止、运行操作登记、空闲监听、调用频率告警、只读结果缓存、在途复用、并发限流、写事件通知、参数脱敏、路径分批 |
| [routes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/routes.ts>) | 命令分派、并发合并、仓库路径缓存、AI 提示词、模型能力探测、工具事件订阅、会话空闲、路由注册 |
| [remote-service.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/remote-service.ts>) | 数十个 `@Remote` 方法，每个都是 `return this.runCommand<T>('cmd', request, signal)` 的机械转发 |
| [client/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/index.ts>) | 入口注册、页签、标题、头部入口之外，还内嵌了整份 `GitDiffTab` |
| [panel/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/index.ts>) | 面板状态持有 + 数据加载 + 三个分区组装，相对导入数量可观 |
| [state-store.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/state-store.ts>) | 持久化、v1→v2 迁移、工作区裁剪、草稿、布局、引用筛选、仓库位置 |
| [changes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/changes.ts>) | 变更树行渲染、行组件与右键菜单接线 |
| [repo-watcher.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/repo-watcher.ts>) | 退避算法、节流、工具事件、会话空闲、结构指纹、写入标记、定时器 |

**耦合问题**

- 错误处理约定在客户端 API 层分裂为六套：[callApi / callApiRaw / requireApi / throwIfError / commandError / errorList](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts>)，调用方需要自己记住哪类函数抛错、哪类返回文本，认知负担偏高。

---

## 2. 是否存在不必要的薄封装

**纯转发桶文件（再导出层）**

| 文件 | 内容 | 评价 |
|---|---|---|
| [working-tree.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/working-tree.ts>) | 十来个 `export` 全是从 `git-exec`、`status-parse`、`worktree-ops` 等再导出 | 注释明说"调用方与测试的导入路径因此保持不变"，是兼容壳；但仓库内已有十余处导入方，应一次性改到真实模块并删除，而不是长期保留 |
| [panel/sections.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/sections.ts>) | 纯再导出 | 仅有 [panel/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/index.ts>) 一处调用，可直接导入 `sections/` 下三个组件 |
| [sections/section-kit.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/sections/section-kit.ts>) | 聚合再导出数个符号 | 仅为让三个分区文件"导入清单只写一处"，是纯粹的语法便利封装，增加了间接层且没有行为内聚 |

**一行的转发函数**

- [client/api/http.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts>) 的 `stringsOf(value)` 仅返回 `stringListOf(value)`，纯改名。
- [client/api/tags.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/tags.ts>)、[branches.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/branches.ts>) 等每个函数都是 `callApiRaw` + `commandError`/`firstError` 两行转发。作为类型化 RPC 门面有可读性价值，但各命令域文件里大量同形函数可表驱动或由类型生成，当前手工维护成本高、且与第 1 节的错误约定分裂叠加。
- [remote-service.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/remote-service.ts>) 的方法属于**必要的协议适配边界**（`@Remote` 装饰器需要静态方法名和类型），不是无意义封装；但每个方法都手写同样的 JSDoc + 转发，属于可生成的样板，建议由命令表生成或收窄注释模板。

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

建议按领域拆子目录：`git/`、`repo/`、`log/`、`state/`、`feedback/`、`ai/`、`diff/`、`runtime/`、`api/`。目前领域边界只存在于文件名前缀，依赖方向由门禁约束（见[构建与测试](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/Docs/实现/构建与测试.md>)「依赖方向门禁」），目录内仍可任意互相导入。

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
   `makeRepo` 与 `makeCaller` 已提取到 `test/helpers/repo-maker.mjs` 与 `test/helpers/route-caller.mjs`，多数真实路由测试改用共享夹具；其余带文件专属初始内容的测试仍各自保留 `makeRepo`。客户端模块替身 `platformModules()` / `loadClientModule()` 仍在多个文件各写一遍（[forge-adapter.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs>)、[selection-drag.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/selection-drag.test.mjs>)、[sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs>)、[client-bundle.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/client-bundle.test.mjs>)），应提取为 `test/helpers/client-module.mjs` 共享。

---

## 5. 剩余的测试债务

先说明：**真实 git 契约测试（`api-*`、`snapshot-*`、`refresh-verify`、`submodule-*`、`fetch-path` 的大部分）是高质量测试，不属于过度测试。** 断言实现细节、源码文本、CSS 常量、第三方行为、同义反复与重复用例已全部清理，固定毫秒等待已改为条件轮询。剩余项如下。

| 测试 | 位置 | 问题 |
|---|---|---|
| [sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs>) | 用 `new Function` 求值整包后按 `changesStyles` 的类名查询 DOM | 依赖组件内部类名与结构；样式或类名改名即碎。等待已改为 `act`，类名耦合仍在 |
| 客户端模块替身 | [forge-adapter.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs>) 等 | `platformModules()`/`loadClientModule()` 各写一遍，替身面随平台模块增减要逐处同步 |
| [repo-watcher.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/repo-watcher.test.mjs>)、[repo-preload.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/repo/repo-preload.test.mjs>) | 用例数多、体量大 | 覆盖退避、取消、在途去重、重试上限等真实并发契约，**不是过度测试**；体量大的根因是生产模块分支多，应继续重构生产模块而不是删测试 |
| [line-range.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/line-range.test.mjs>)、[hunk-chunking.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/hunk-chunking.test.mjs>) | 纯函数边界测试 | 属于合理投入，无需改动 |
