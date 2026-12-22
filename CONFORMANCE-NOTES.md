# dsh-source-control 逻辑与测试架构审查

**范围**：全量 `src/`（271 个文件，约 51.7k 行）与 `test/`（109 个测试文件，约 19.6k 行），基于当前分支 `dev` 提交 `45cb8b2`。  
**方法**：用 TypeScript 编译器 API 解析 257 个 TS/TSX 源文件的真实导入关系（区分值导入与 `import type`），计算强连通分量，再结合测试源码逐一核对断言。**仅做静态审查，未运行测试，未修改任何源码或测试文件，`git status` 保持干净。**

**总体判断**：分层骨架是清楚的——纯解析层（[git-parse.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-parse.ts>)）、纯计算模块、[shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/>) 共享层、[invalidate.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/invalidate.ts>) 单一缓存作废入口都设计得不错。但实现层存在**四个真实循环依赖、一个巨大的宿主强连通簇、多个千行级上帝模块、大量模块级全局单例、以及一整套已经死掉的导出**。测试数量大、真实 git 契约测试质量高，但测试基础设施重复严重，并且有相当一部分测试在断言实现细节、源码文本、CSS 常量或第三方库行为。

---

## 1. 是否符合高内聚低耦合

**做得好的部分**

- 纯函数与副作用分离明确：[git-parse.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-parse.ts>) 无 git 调用；[lanes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/graph/lanes.ts>)、[merge-ranges.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/merge-ranges.ts>)、[patch-hunks.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/patch-hunks.ts>) 等纯计算可独立单测。
- 宿主能力面 [host-runtime.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/host-runtime.ts>) 是有意设计的接缝（见 Agent Note [host-capability-face](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/.agents/notes/implemented/architecture/2026-11-04-host-capability-face.md>)），不是偶然耦合。
- 仓库监视与仓库发现通过 [repo-watch-registry.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/repo-watch-registry.ts>) 解开了原本的直接环，这个方向是对的。

**主要问题：上帝模块，职责密度过高**

| 模块 | 规模 | 混杂的职责 |
|---|---|---|
| [git-exec.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-exec.ts>) | 975 行 | 子进程环境、取消/终止、运行操作登记、空闲监听、调用频率告警、只读结果缓存、在途复用、并发限流、写事件通知、参数脱敏、路径分批，全部塞在一个模块；模块级 `Map` 从 L97 一直排到 L584 |
| [routes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/routes.ts>) | 705 行 | 命令分派、并发合并、仓库路径缓存、AI 提示词、模型能力探测、工具事件订阅、会话空闲、路由注册全部混在一起 |
| [remote-service.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/remote-service.ts>) | 1263 行 | 94 个 `@Remote` 方法，每个都是 `return this.runCommand<T>('cmd', request, signal)` 的机械转发（L225–1262） |
| [client/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/index.ts>) | 1334 行 | 入口注册、页签、标题、头部入口之外，还内嵌了 678 行的 `GitDiffTab`（L251–926），含 17 个 `useCallback`、8 个 `useEffect` |
| [panel/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/index.ts>) | 1193 行、45 个相对导入 | 面板状态持有 + 数据加载 + 三个分区组装 |
| [state-store.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/state-store.ts>) | 1186 行 | 持久化、v1→v2 迁移、工作区裁剪、草稿、布局、引用筛选、仓库位置 |
| [changes.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/changes.ts>) | 812 行 | 路径拆分、树行渲染、行组件，与 [tree-rows.tsx](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/tree-rows.tsx>) 互相导入 |
| [repo-watcher.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/repo-watcher.ts>) | 838 行 | 退避算法、节流、工具事件、会话空闲、结构指纹、写入标记、定时器，模块级状态从 L54 到 L629 |

**耦合问题**

- 核心执行层反向依赖 `api/` 目录：[git-exec.ts:8](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-exec.ts#L8>) 导入 `./api/refresh-scope.js`，而整个 `api/` 又依赖执行层、查询层、缓存层，导致 `src/source-control` 与 `src/source-control/api` 形成目录级环（见第 2 节）。
- 客户端 `ui/`、`diff/`、`graph/` 反向依赖 `panel/`：[workspace-status.ts:13](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/ui/workspace-status.ts#L13>) 导入 `panel/repo-preload.ts`；[graph/index.ts:25-34](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/graph/index.ts#L25-L34>) 导入 `panel/language.ts`、`panel/github.ts`、`panel/use-stuck-folders.ts`；[use-diff-view.ts:9-11](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/diff/use-diff-view.ts#L9-L11>) 导入 `panel/storage.ts`、`panel/settings-model.ts`、`panel/use-mounted-read.ts`。所谓"通用 UI 层"与"差异页"实际依赖了具体面板实现。
- `client/shared/version.ts` 导入 `client/i18n.ts`，共享层反向依赖具体功能模块，属于轻微但明确的层次倒置。
- 错误处理约定在客户端 API 层分裂为六套：[callApi / callApiRaw / requireApi / throwIfError / commandError / errorList](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts#L65-L182>)，调用方需要自己记住哪类函数抛错、哪类返回文本，认知负担偏高。

---

## 2. 是否存在循环依赖

**存在。** 值级（运行时）强连通分量 2 个，含类型导入后共 4 个；另有目录级循环。

**运行时真环（文件级，共 2 个）**

1. **日志模块与日志桥互相依赖**
   - [logger.ts:16](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/logger.ts#L16>) `import { emitToChannel } from './log-bridge.js'`，在 [logger.ts:321](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/logger.ts#L321>) 调用。
   - [log-bridge.ts:14](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/log-bridge.ts#L14>) `import { writeRecord } from './logger.js'`，在 L91、L96 调用。
   - 这是双向运行时依赖，不只是类型环。两个模块都是模块级全局状态（`pending`、`fileExported`、`channel` 与 logger 的缓冲区/阈值），当前靠函数调用时序而不是依赖方向保证正确。可把 `writeRecord` 下移到独立的文件写入模块，或让桥只接收注入的写出函数。

2. **变更区与树行组件互相依赖**
   - [changes.ts:21](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/changes.ts#L21>) 从 `./tree-rows.tsx` 导入 `guidesOf`，用于 L281、L446。
   - [tree-rows.tsx:15](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/tree-rows.tsx#L15>) 从 `./changes.ts` 导入 `splitPath`，用于 L93。
   - `splitPath`（定义在 [changes.ts:61](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/changes.ts#L61>)）与 `guidesOf`（定义在 [tree-rows.tsx:24](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/tree-rows.tsx#L24>)）都是无状态纯函数，抽到独立模块即可断环。

**仅类型环（共 2 个，ESM 擦除后无运行时环，但仍是设计耦合信号）**

3. [settings.ts:9](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/settings.ts#L9>) 导入 `FeedbackTab` 组件，[feedback.ts:18](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/feedback.ts#L18>) 又 `import type { ExternalOpenHandlers } from './settings.ts'`。共享回调类型应放到独立契约模块。
4. [context-menu.ts:10](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/ui/context-menu.ts#L10>) 导入 `showSharedContextMenu`，[context-menu-host.ts:11](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/ui/context-menu-host.ts#L11>) 又 `import type { ContextMenuItem }`。菜单项类型应独立定义。

**目录级循环**

- **`panel/sections` ↔ `panel/conflict-group.ts`**：[conflict-group.ts:19](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/conflict-group.ts#L19>) 导入 `./sections/icon-button.ts` 的 `stopThen`，而 [sections/changes.ts:19](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/sections/changes.ts#L19>) 又导入 `../conflict-group.ts`。`stopThen` 是通用事件工具，放 `sections/` 下被上层复用导致目录环。
- **`client/ui` → `panel`、`client/graph` → `panel`、`client/diff` → `panel` 与反向依赖共同构成目录级环**（证据见第 1 节）。
- **宿主侧 `src/source-control` ↔ `src/source-control/api`**：`git-exec.ts` → `api/refresh-scope.ts`，同时 `api/*` 大量依赖执行、查询、缓存、发现模块，目录间形成环；`routes.ts` 与 `api/` 之间的相互引用属于正常的组合根方向，问题在 `git-exec.ts` 这一条反向边。

**缺失的防护**：仓库没有依赖方向门禁（无 `dependency-cruiser`/`eslint-plugin-boundaries` 之类规则），循环只能靠人工评审发现，这与 [工作约定](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/Docs/实现/工作约定.md#L18-L25>) 中"规则必须可执行"的原则不一致。

---

## 3. 是否存在不必要的薄封装

**明确多余或已无调用方的**

- **整份死模块**：[repo-locations.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/repo-locations.ts>) 共 75 行，导出 `loadRepoLocations`、`primeRepoLocations`、`saveRepoLocations`、`rememberRepoLocations`，在 `src/`、`test/`、`scripts/`、`Docs/` 中均无任何导入方。
- **死导出（全仓无引用，仅自身定义）**：
  - [dsh-home.ts:30](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/dsh-home.ts#L30>) `dshHome()`（实际只用 `pluginHome()`）。
  - [api/http.ts:112](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/api/http.ts#L112>) `readJsonBody()`。
  - [client/api/merge.ts:43](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/merge.ts#L43>) `loadFileHunks()`；[client/api/repos.ts:285](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/repos.ts#L285>) `invalidateHostCache()`。
  - [client/panel/change-events.ts:90](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/change-events.ts#L90>) `FALLBACK_POLL_ACTIVE_MS`；[graph-state.ts:19](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/graph-state.ts#L19>) `syncOfSnapshot()`；[refs.ts:28](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/refs.ts#L28>) `REF_FILTER_KEY`（其字面量在 [state-store.ts:633](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/state-store.ts#L633>) 另写了一遍）；[storage.ts:169](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/storage.ts#L169>) `subscribeStorage()` 与 L293 `resetStorageCache()`。
  - [client/shared/set-ops.ts:26](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/shared/set-ops.ts#L26>) `addAll()`；[shared/conflict-kind.ts:63](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/conflict-kind.ts#L63>) `conflictEntryOf()`；[shared/patch-hunks.ts:111](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/patch-hunks.ts#L111>) `hunkRanges()`。
  - [gh-cli.ts:214](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/gh-cli.ts#L214>) `clearGhAccountCache()`；[host-cache.ts:125](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/host-cache.ts#L125>) `isOversizedRepo()`；[state-store.ts:939/977/1035](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/state-store.ts#L939-L1037>) `readSettings()`、`readRefFilters()`、`listWorkspaces()`；[unsafe-repos.ts:86/137](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/unsafe-repos.ts#L86-L139>) `unsafeDirectoryOf()`、`clearAllUnsafeRepositories()`。
  - 这些内部模块不在 `package.json` 的对外 `exports` 里，属于内部死导出而非对外承诺的扩展 API，可以安全删除。

**纯转发桶文件（再导出层）**

| 文件 | 内容 | 评价 |
|---|---|---|
| [working-tree.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/working-tree.ts>) | 29 行，12 个 `export` 全是从 `git-exec`、`status-parse`、`worktree-ops` 等再导出 | 注释明说"调用方与测试的导入路径因此保持不变"，是兼容壳；但仓库内已有 10 余处导入方，应一次性改到真实模块并删除，而不是长期保留 |
| [client/api/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/index.ts>) | 27 行，19 个 `export *` | 对外汇总入口可以理解，但 `export *` 把 19 个命令域的内部辅助函数全部泄成公共面，是死导出难清理、依赖难追踪的根源；应收窄为具名导出 |
| [panel/sections.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/sections.ts>) | 12 行纯再导出 | 仅有 [panel/index.ts:20](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/index.ts#L20>) 一处调用，可直接导入 `sections/` 下三个组件 |
| [sections/section-kit.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/sections/section-kit.ts>) | 14 行聚合再导出 8 个符号 | 仅为让三个分区文件"导入清单只写一处"，是纯粹的语法便利封装，增加了间接层且没有行为内聚 |

**一行的转发函数**

- [client/api/http.ts:37-39](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts#L37-L39>) `stringsOf(value)` 仅返回 `stringListOf(value)`，纯改名。
- [client/api/tags.ts:19-35](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/tags.ts#L19-L35>)、[branches.ts:33-65](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/branches.ts#L33-L65>) 等每个函数都是 `callApiRaw` + `commandError`/`firstError` 两行转发。作为类型化 RPC 门面有可读性价值，但 20 个文件里大量同形函数可表驱动或由类型生成，当前手工维护成本高、且与第 5 节的错误约定分裂叠加。
- [remote-service.ts:225-1262](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/remote-service.ts#L225-L1262>) 的 94 个方法属于**必要的协议适配边界**（`@Remote` 装饰器需要静态方法名和类型），不是无意义封装；但每个方法都手写同样的 JSDoc + 转发，属于可生成的样板，建议由命令表生成或收窄注释模板。

**刻意保留、不应算作薄封装的**：[error-text.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/error-text.ts>)（12 行但统一错误文本提取）、[ai-deps.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/ai-deps.ts>)（依赖倒置接口）、[api/context.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/api/context.ts>)（处理器上下文契约）都是有真实边界的接口模块。

---

## 4. 是否存在分包不合理

**宿主侧 [src/source-control/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/>)：57 个文件平铺在一个目录，混合了至少 8 个不同领域**

- git 执行/查询/操作（`git-exec`、`git-query`、`git-actions`、`git-parse`、`status-parse`、`worktree-*`）
- 仓库发现与监视（`repo-discovery*`、`repo-enrich`、`repo-node`、`repo-facts`、`repo-sync`、`repo-watcher`、`repo-watch-registry`）
- 日志（`logger`、`log-bridge`、`log-format`、`log-retention`、`log-redact`）
- 插件状态持久化（`state-store`、`dsh-home`、`dsh-session-cwd`）
- 反馈与 GitHub 集成（`feedback*`、`gh-cli`、`ssh-status`）
- AI 提交信息（`ai-commit-*`、`commit-diff`、`ai-deps`）
- 冲突/合并/补丁（`conflict-ops`、`merge-ops`、`hunk-ops`、`diff-hunks`）
- 基础设施（`host-runtime`、`host-cache`、`limiter`、`invalidate`、`unsafe-repos`、`safe-directory`、`hooks`）

建议按领域拆子目录：`git/`、`repo/`、`log/`、`state/`、`feedback/`、`ai/`、`diff/`、`runtime/`、`api/`。目前领域边界只存在于文件名前缀，模块间可以任意互相导入（例如 `git-exec.ts` 直接导入 `api/refresh-scope.ts`），没有任何结构性约束。

**客户端 [src/client/panel/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/panel/>)：70 个文件平铺，职责混杂**

- React hooks（`use-*` 十余个）、纯计算（`refs.ts`、`busy.ts`、`optimistic.ts`、`refresh-scheduler.ts`、`submit-state.ts`）、持久化（`storage.ts`、`repo-preload.ts`）、菜单（`commit-menu.ts`、`repo-menu.ts`、`menu/`）、设置（`settings*.ts`）、反馈/调试页签（`feedback.ts`、`debug.ts`）、变更树/冲突行（`changes.ts`、`conflict-group.ts`、`tree-rows.tsx`）全部同层。
- 直接后果是第 2 节的环与第 1 节的反向依赖：`ui/`、`diff/`、`graph/` 不得不从 `panel/` 里导入工具函数和状态模块。按"功能域"而非"文件类型"拆成 `panel/changes/`、`panel/repo-tree/`、`panel/graph/`、`panel/settings/`、`panel/commit/` 后，`ui/`、`graph/`、`diff/` 需要的通用件（语言、平台判断、存储读取、挂载读取）应上移到 `client/shared/` 或 `client/ui/`。

**三层 `shared` 的边界模糊**

- [src/shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/shared/>) 同时承载两端共享的类型/算法（`merge-ranges.ts`、`patch-hunks.ts`）与只给宿主用的机制（`coalesce-timer.ts`、`lru-map.ts`、`listener-set.ts`、`debug-info.ts`）；[src/client/shared/](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/shared/>) 又放客户端共享类型与工具。名字相同、规则不同，新成员很难判断东西该放哪。

**测试目录与实际被测源码错位**

测试按"api / diff / git / refresh / repo / snapshot / state / tool / ui"分类，但归类大量与源码位置不符：

- `test/ui/feedback.test.mjs` 测的是宿主侧 [feedback-text.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/feedback-text.ts>) 与 [feedback-comment.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/feedback-comment.ts>)；`test/ui/comment-reference.test.mjs` 测 [client/diff/comment-reference.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/diff/comment-reference.ts>)；`test/ui/conflict-entry.test.mjs` 测 `client/panel/` 与 `src/shared/conflict-kind.ts`。
- `test/diff/` 里混入 `graph-state`、`graph-target`、`lanes`、`window-range`（实为 `client/graph` 与 `client/panel`）、`commit-diff`、`change-tree`、`ai-commit-diff`（实为宿主侧 `source-control`）。
- `test/git/git-messages.test.mjs` 测 `client/panel/git-messages.ts`；`test/tool/` 是杂项桶：日志、配置、提交框、丢弃提示、GitHub 远端、SSH 状态、git 钩子全在里面。
- 测试目录按源码领域一一对应（或直接就近放 `src` 旁的 `__tests__`）才能让"改动影响哪些测试"可推导。

---

## 5. 其他不符合现代架构理念的地方

1. **大量模块级可变全局状态，违背仓库自己的约定**  
   [工作约定.md:22](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/Docs/实现/工作约定.md#L22>) 写明"共享状态必须有归属者，模块级缓存、单例、全局注册表都要挂到服务、实例或显式作用域上"。但：
   - [git-exec.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/git-exec.ts#L97-L617>)：`environmentCache`、`runningOperations`、`idleListeners`、`callTimestamps`、`resultCache`、`inFlightGit`、`writeListeners` 全部模块级；
   - [logger.ts:28-77](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/logger.ts#L28-L77>)：阈值、缓冲、路径、计时器全局；
   - [repo-watcher.ts:54-154](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/repo-watcher.ts#L54-L154>)：20 余个模块级 `let`/`Map`/`Set`；
   - [routes.ts:52-65](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/routes.ts#L52-L65>)：`inFlightPayloads`、`repoPathChecks`；
   - [api/defaults.ts:8](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/api/defaults.ts#L8>)：`discoverMaxDepth` 全局读写；
   - [ui/context-menu.ts:68](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/ui/context-menu.ts#L68>) `sharedMenus`、[client/api/remote.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/remote.ts>) `installed`、[client/api/http.ts:17](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/http.ts#L17>) `reportApiFailure`。
   
   直接代价体现在测试上：[host-runtime.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/git/host-runtime.test.mjs#L8>)、[repo-watcher.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/repo-watcher.test.mjs#L7>)、[session-idle.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/session-idle.test.mjs#L5>) 都因为模块级单例被迫整文件串行；实例化作用域（每插件实例一个 `GitRuntime`、`Logger`、`Watcher`）能同时改善可测试性与多实例安全。

2. **静态类型约束被主动放松，导致测试去补类型系统的工作**  
   [tsconfig.client.json](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/tsconfig.client.json>) `strict: false`、`noImplicitAny: false`，`.oxlintrc.json` 又对 `src/client/**` 关闭 `no-unsafe-*`。结果是 [primitives.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/primitives.test.mjs#L82-L126>) 用正则扫描源码来校验导入名、CSS 类名是否存在——这正是 TypeScript 编译期应当免费提供、且不需要在运行时重复实现的保证。

3. **"兼容性注释"变成永久壳**  
   [working-tree.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/source-control/working-tree.ts#L4>) 明确写"调用方与测试的导入路径因此保持不变"。重构后应同步迁移调用方并删除旧路径，保留别名会让后续读者误以为这是有语义的抽象层。

4. **`export *` 公共面失控**  
   [client/api/index.ts](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/src/client/api/index.ts#L8-L26>) 的 19 个星号导出把内部辅助（`stringsOf`、`hunksOf`、`commandError` 等）全部暴露，是上面十几个死导出长期无人发现的直接原因；也会阻碍 Tree-shaking 与接口演进。

5. **测试目录缺少共享基础设施归属**  
   见第 6 节：`makeRepo` 在 21 个文件里各写一遍，`platformModules`/`loadClientModule` 在 4 个文件里各写一遍，`snapshotGlobals` 在 `test/harness.mjs` 已导出（L82）却仍在 [refresh-contract.test.mjs:197](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/refresh-contract.test.mjs#L197>) 与 [client-bundle.test.mjs:55](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/client-bundle.test.mjs#L55>) 重复实现。测试基础设施本身没有按"夹具/替身/驱动"分层。

6. **依赖方向无自动化约束**  
   没有任何 lint 规则阻止 `ui/`、`shared/` 反向导入 `panel/`，也没有阻止 `git-exec` 导入 `api/`。已有 Agent Note 记录了为解除 `repo-discovery ↔ repo-watcher` 环而抽登记表的做法，说明团队已经意识到环的问题，但缺少让新增环立刻变红的门禁。

---

## 6. 哪些测试属于过度测试

先说明：**大量真实 git 契约测试（`api-*`、`snapshot-*`、`refresh-verify`、`submodule-*`、`fetch-path` 的大部分）是高质量测试，不属于过度测试。** 以下是具体过度或脆弱的部分。

### A. 断言实现细节 / 源码文本 / 第三方行为（建议删除或降级为静态检查）

| 测试 | 位置 | 问题 |
|---|---|---|
| [primitives.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/primitives.test.mjs#L141-L148>) | L141–148 正则检查 `build-client.mjs` 源码里是否有 `'\.css': 'local-css'`、`__DSH_SOURCE_CONTROL_CSS__`、`jsx: 'automatic'` | 测试构建脚本文本而非构建结果；脚本重构即误报，应该用构建产物行为或直接删 |
| 同上 | [L163–173](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/primitives.test.mjs#L163-L173>) 检查 `gate-hint.ts`、三个 `verify-*.ts`、两个 `.githooks/*` 的源码正则 | 测试门禁脚本自身文本，属于门禁自证工具的重复覆盖 |
| 同上 | [L92–96](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/primitives.test.mjs#L92-L96>) 断言第三方包导出表"有 `IconBranchOutlineRegular`、没有 `IconBranchOutline`" | 断言第三方依赖内部命名；注释自己写着"若上游改名需同步本测试" |
| 同上 | [L150–161](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/primitives.test.mjs#L150-L161>) 用拼接源码正则 `\n\t${action.id}: ` 判断注册表有处理函数 | 对缩进和换行敏感的格式断言；应改为导入注册表对象检查键 |
| [lanes.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/lanes.test.mjs#L223-L230>) | L223–230 正则读 `graph.module.css` 断言存在等于 `ROW_HEIGHT` 的像素高度 | 用正则解析 CSS 断言常量一致性，属于实现镜像；应由共享常量或构建期检查保证 |
| [hunk-lane.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/hunk-lane.test.mjs#L170-L188>) | L170–188 正则解析两个 CSS 模块的 `width`、`margin-left`、`column-gap` | 同上，且断言像素布局公式，UI 调整必然牵连测试 |
| [action-placement.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/action-placement.test.mjs#L80-L86>) | L80–86 正则读 CSS 断言 `position:fixed` | 该文件其余落位纯函数测试是好的，这一条属于样式文本检查 |
| [client-bundle.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/client-bundle.test.mjs#L135-L159>) | L138–145 硬编码复制宿主 `PLATFORM_MODULES` 清单；L161–166 断言 bundle 文本不含某包名；[L250](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/client-bundle.test.mjs#L250>) 正则断言 bundle 含占位常量名；L173、L190 精确断言 `inject` 数组与 `ctx.inject` 调用顺序 | 把外部平台清单和内部实现字面量固化进测试；应改为从宿主包导出清单或只断言行为（请求的模块都能被解析） |
| [forge-adapter.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs#L201-L510>) | 多段 jsdom 渲染用例（L201、L327、L359、L387、L402、L446、L493），包括断言内联 `<svg>` L482 | 适配层映射测试（L144–188）有价值；渲染大量断言的是第三方 forge 的视图行为，且依赖 `new Function(bundle)` 注入平台替身，测试了不该由本仓库负责的部分 |
| [duplication-threshold.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/tool/duplication-threshold.test.mjs#L45-L58>) | L45–47 断言 `MIN_LINES === EXPECTED_MIN_LINES - 1`，L49–58 验证 jscpd 对 2 行/3 行的行为 | 前者是自己常量与自己比较的恒真断言，后者验证第三方库行为；门禁自证只需保留"故意违规必须变红"的负向用例一条 |

### B. 白盒耦合过紧、易碎的测试

| 测试 | 位置 | 问题 |
|---|---|---|
| [refresh-contract.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/refresh-contract.test.mjs#L273-L283>) | L281 `assert.equal(state.commits, commitsBefore)` 断言数组引用同一性；[L452](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/refresh-contract.test.mjs#L452>) 再次断言 | 引用保持是实现优化（避免重渲染），不是用户可观察契约；一旦状态管理层改用不可变重算但内容相等就会误报。且 18 个用例用真实 `setTimeout` 的固定毫秒（L305、L337、L348、L356 等 `settle(harness, 80/150/180)`）推进时序，慢机器上易抖、整体耗时高 |
| [sticky-structure.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs#L93>) | `await new Promise(resolve => setTimeout(resolve, 50))` 后断言 DOM | 固定等待属于时序假设；并且用 `new Function` 求值整包后依赖组件类名/结构，重构样式即碎 |
| [feedback.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/feedback.test.mjs#L32-L47>) | L35–47、[L68](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/feedback.test.mjs#L68>) 用被测模块自己导出的 `FEEDBACK_TEXT`、`LOG_COMMENT_TEXT` 拼期望值，再断言输出包含它 | 典型的同义反复：把实现与期望同时改掉测试仍绿。段标题检查（L24–30）还有结构价值，这几条只验证"模板被替换进结果"，可保留一条代表性用例，其余删除 |
| [api-client.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/api/api-client.test.mjs#L54-L113>) | L54–62、L84–97、L99–113 多组用例反复测 `callApi`/`callApiRaw`/包装函数的错误文本搬运 | 对极薄转发层做多路径重复验证，L84"200 正常返回载荷"几乎无信息量；保留"抛错 vs 返回文本"两条即可 |
| [fetch-path.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/git/fetch-path.test.mjs#L115-L192>) | L134、148–151、163–164、175–176、189–192、250–251、265、280、292、447、452 精确断言 git 子进程数（2、1、3、0…） | 这是对性能契约的**有意白盒测试**，文档也有声明，保留价值较高；但写法上通过 monkeypatch `child_process.spawn` + `syncBuiltinESMExports()` 实现，且数字与当前实现命令编排一一对应，每次内部优化都要改断言。建议只保留"常规刷新 2 个""在途复用 1 个""只读缓存命中"几条关键不变量，其余断言具体子命令为 0 的可以删 |
| [remote-wire.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/api/remote-wire.test.mjs#L48-L61>) | 正则解析生成的 `lib/src/remote-types.d.ts` 文本断言接口字段 | 断言生成产物文本而非类型；用 `tsc` 类型检查即可保证，价值有限 |

### C. 重复覆盖或冗余用例

| 测试 | 位置 | 问题 |
|---|---|---|
| [snapshot.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/snapshot/snapshot.test.mjs#L392-L450>) | L392"合并状态：冲突合并与无冲突 `--no-commit` 合并都判为合并中"与 L426"无冲突的 `--no-commit` 合并也判为合并中" | 第二条完全被第一条的标题覆盖范围包含，用例名不同但断言场景重叠，应合并 |
| [snapshot-stash.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/snapshot/snapshot-stash.test.mjs#L1-L9>) | 9 个用例与 `snapshot.test.mjs`、`refresh-verify.test.mjs`、`api-commands.test.mjs` 重复建立同构真实 git 仓库、经真实路由调用同一批命令 | 单个用例都有价值，但每个文件自建 `makeRepo` + `makeCaller`（全仓 21 个文件各自实现 `makeRepo`），导致相同场景的准备逻辑重复数百行；属于**测试基础设施重复**而非单条断言过度 |
| [data-sources.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/data-sources.test.mjs#L75-L119>) | L101–107 断言三个目标菜单都含 `stage`/`discard`/`unstage` 三个具体 id；L92–98 校验 `titles` 键属于 `targets` | 前半段形状校验有价值；"必须有某几个业务操作"把产品配置清单复制进测试，新增/重命名操作要改两处，建议删除具体 id 清单，只保留结构校验 |

### D. 不属于过度测试、但属于测试债务的观察

- [repo-watcher.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/refresh/repo-watcher.test.mjs>)（36 个用例、929 行）、[repo-preload.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/repo/repo-preload.test.mjs>)（612 行）用例数多，但覆盖的是退避、取消、在途去重、重试上限等真实并发契约，**不是过度测试**；它们体量大的根因是生产模块全局状态多、分支多，应该重构生产模块而不是删测试。
- [line-range.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/line-range.test.mjs>)、[hunk-chunking.test.mjs](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/hunk-chunking.test.mjs>) 等纯函数边界测试属于合理投入。
- 4 个文件各自复制了约 50 行的 `platformModules()`/`loadClientModule()`（[forge-adapter.test.mjs:57](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/diff/forge-adapter.test.mjs#L57>)、[selection-drag.test.mjs:22](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/selection-drag.test.mjs#L22>)、[sticky-structure.test.mjs:19](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/sticky-structure.test.mjs#L19>)、[client-bundle.test.mjs:71](<E:/GitHubCode/02DSH/dshPlugins/dsh-source-control/test/ui/client-bundle.test.mjs#L71>)），应提取为 `test/helpers/client-module.mjs` 共享。