# Agent Note: 提交图窗口、监视范围与全局并发闸门

Status: implemented

## Problem

三类问题叠在一起：宿主内存随浏览深度单调增长、监视句柄随目录规模增长、稳态下持续付出可避免的 CPU。

取数的边界缺失是最直接的一条。`loadCommits` 的 `limit` 与 `skip` 直接取客户端给的值，两个都没有上限，而宿主侧单条 git 命令的输出上限是 64 MiB。客户端在对账刷新时按「已加载的日志记录数」请求整个前缀，于是往下翻得越深，每一次后台刷新重取的窗口越大：窗口被写进容量 64 的 `graphs`，而条目数上限挡不住单个条目过大。提交图窗口缓存因此既是 OOM 路径，也是重复取数的来源。

缓存分层与客户端节奏不匹配是第二条。`resultCache` 的 200ms 与 `snapshots` 的 500ms 按「一次刷新内重复读」定，而稳态节奏是 10 秒；`invalidateCache` 只清四层缓存中的一层，外部写之后另外三层继续回投旧值。

监视句柄随目录规模增长是第三条。工作区级监视给根与每个直接子目录各挂一个句柄，仓库级每个仓库挂两个；一个 20 仓库、10 个子目录的工作区约 51 个句柄，全部靠不带文件名的回调驱动，每次事件还要读一遍结构状态才能判断是否真的变了。

## Decision

### 请求边界

`api/graph.ts` 把两个取值都夹到上限：`MAX_WINDOW = 2000`（单次取回的提交数）与 `MAX_SKIP = 10000`（偏移）。夹取发生时在响应里带 `windowLimitReached: true`，并调 `noteOversizedRepo` 记下该仓库。

### 混合分页

`maxCommits` 是客户端持有的窗口大小，两条取数路径按已加载的日志记录数切换：

| 条件 | 请求 | 客户端写入 | 宿主缓存 |
|---|---|---|---|
| `skip < 2000` | `{ skip: 0, limit: min(2000, skip + 200) }` | 整窗替换 | 写入 |
| `skip ≥ 2000` | `{ skip, limit: 200 }` | 追加去重 | 不写入 |

窗口缓存只保存从起点开始的整窗（`skip` 为 0 的那一页）：带偏移的增量页每次起点都不同，取回后不会被同一参数再读第二次。`graphKey` 因此去掉 `skip`，`GRAPH_LIMIT` 从 64 降到 8（一仓库一条）。对账刷新用 `min(maxCommits, WINDOW_MAX)`，并用 `mergeWithTail` 把窗口之外已加载的尾部拼回：只在窗口仍是上一份列表的前缀时保留尾部，历史被改写时丢掉它。

`loadMore` 的整窗路径要保住客户端补出的未提交伪提交行（`hash` 为 `*`），宿主不回投它。

### 缓存分层

`graphs` 增加第二重上限 `GRAPH_COMMIT_BUDGET = 20000` 条提交：越界时按最久未用淘汰整窗，淘汰到只剩这一条仍越界就放弃写入。`invalidateCache` 改为清全部四层（`host-cache`、`git-exec` 的 `resultCache`、`repo-facts` 的 `layouts`、发现缓存）。`LruMap` 的 `trim` 接受目标条目数，并新增 `entriesForBudget` 供按值预算淘汰。

### 监视范围

监视不挂任何目录句柄，触发源是三个，句柄数恒为零：

| 触发源 | 来源 | 动作 |
|---|---|---|
| 工具调用结算 | `tools/result`，嵌套调用按 `exec.parent` 冒泡到顶层，一个程序化调用树只算一次 | 3 秒窗口节流后调 `scanRepositoriesNow()` |
| 会话空闲 | 单定时器取两个截止时刻的较早者：`agent/turn-stopping` 后 5 秒，或首次工具活动起 30 秒的保底；工具活动不重置判定 | 全局刷新：扫描仓库树，并对扫描看不到的已登记工作树与子模块逐个发 `repository-write` |
| 手动刷新 | 面板的重新扫描与主动刷新 | 直接取数，不经过 `repo-watcher.ts` |

扫描走 `discoverWorkspace(root, { shallow: true, knownRepos })` 的持久化快路径：每个已知仓库位置一次 `.git` 探测，不列目录，成本 O(仓库数)。距上次完整扫描超过 `FULL_SCAN_INTERVAL_MS`（10 分钟）、已知位置为空或调用方强制时改为完整扫描，用来发现新建的仓库。扫描结果与上次快照比对：仓库集合变化按工作区根发 `repository-tree`，集合未变的仓库逐个发 `repository-write`——浅层扫描看不到内容，而两个触发源都意味着内容可能已变。

`repo-watch-registry.ts` 只存登记表，`repo-watcher.ts` 的扫描实现由宿主入口注入 `discoverWorkspace`，发现层经登记表登记目标。依赖因此是单向的：监视模块不导入发现层，两边没有循环边。

会话空闲用单定时器调度两个截止时刻，不用两个定时器：工具活动重置单一 idle 定时器会让持续工作期间的全局刷新永不执行；两个定时器同时到期又有清理竞态。单定时器取较早者、一个回调消费两个候选，因此工作中按 30 秒保底刷新，短回合按 5 秒刷新，任一时刻都只有一次刷新。

登记表承担路径归属折算与会话空闲的逐个通知。`noteContextTouch` 与 `repositoryOwningPath` 保留零成本路径折算。`muteRepositoryEvents` 随句柄一并删除：没有句柄就没有自触发回路，执行层的写事件直接广播。

`api/refresh-scope.ts` 之外的三处接线都在 `routes.ts`：`registerToolActivity` 与 `registerSessionIdle` 各订阅一个事件，`onRepositoryTreeChange` / `onRepositoryWorktreeChange` 两条广播接线不变。

### 全局并发闸门与中止传播

只读命令的首次执行走 `createLimiter(8)`；在途复用命中时立即返回、不占额度；写命令不入闸门。`handleApi` 把响应的 `close` 事件接到 `AbortController`，信号经 `refresh-scope.ts` 的 AsyncLocalStorage 上下文传到执行层：已中止的轮次不再启动子进程，在跑的受管进程随之终止。

### 客户端渲染态

`lastPanelState` 只保存标量（分支、HEAD、选中项、分页位置、操作状态与完成时刻），不保存 `commits` 与 `entries`。`rememberPanelState` 的依赖改为这组标量而不是整个 `state`。

### 兜底轮询

只有一档，间隔取 `pollIdleSeconds`（默认 120s）。快档、`pollActiveSeconds` 设置项与自适应跳过一并删除。

### 手动刷新必然生效

降频的代价是遗漏风险，因此三处手动刷新各有独立保证：

| 入口 | 保证 |
|---|---|
| 图形区与更改区的刷新按钮（`refresh('full')`） | 先 `invalidateHostCache` 作废宿主四层缓存，快照请求带 `noCache`，窗口按已加载的记录数取 |
| 仓库树的重新扫描按钮（`rescanTree`） | `rescanWorkspace` 置位 `nextFullScan`，绕开持久化的仓库位置做完整扫描；同步取数带 `noCache`，不吃 200ms 结果缓存 |
| 仓库树的结构事件重取（`refreshTree`） | 作废发现缓存后按最新结构重取，不受 30 秒重取冷却约束 |

主动刷新（`mode === 'full'`）不作废已加载的分页：窗口按 `min(maxCommits, 已加载记录数)` 取，`mergeWithTail` 拼回尾部。收回初始一页会让用户翻过的位置消失。

## Consequences

收益：宿主内存不再随浏览深度增长；`graphs` 的条目数与提交条数都有上限；外部写之后四层缓存一起失效；仓库变化监视不持有任何目录句柄，稳态轮询由 10 秒一次 `git status` 降到 120 秒一次；客户端常驻内存不再持有整份提交与条目。

代价与已知缺口：

- 不经本进程 agent 的改动（编辑器保存、用户终端里跑 git）不再即时反映，依赖手动刷新或兜底轮询。
- 只改引用的操作（`git fetch` 拉到新分支、`git tag`、`git branch -f`）轮询发现不了：轮询的两条判据——工作区签名与 HEAD——都命中不了。插件自己发起的抓取有 `onFetched` 主动重载，不受影响；用户手动抓取需手动刷新。会话空闲的全局刷新无条件对每个已登记仓库发 `repository-write`，因此这类改动在一个回合结束后也会被覆盖，代价是每个回合重取一次。
- 工具调用扫描走持久化快路径，新建仓库要等周期性完整扫描（最长 10 分钟）或手动重扫才出现。
- 超过 2000 条之后的对账刷新只重取前缀，尾部依赖前缀关系拼回；历史被改写时尾部会被丢弃，用户需重新加载。
- `pollActiveSeconds` 从设置类型中删除；已存设置里该字段被忽略。

## Testing

| 文件 | 内容 |
|---|---|
| `test/refresh/repo-watcher.test.mjs` | 路径归属按最深仓库折算、上下文事件发一次内容变化通知、工具调用节流窗口内只扫描一次、窗口过后另起一次、`tools/result` 的嵌套调用不计数、会话空闲对扫描看不到的工作树逐个通知、仓库集合增删发结构事件而其余发内容变化通知、新建仓库由工具调用扫描发现、在跑的扫描被复用并在结束后补跑、关闭后登记与定时器一并清空、同一工作区的不同写法只登记一次 |
| `test/refresh/session-idle.test.mjs` | 静默到期才扫描、静默期内再排一次会重置计时、工具调用结算同样重置计时、没排过判定时不扫描 |
| `test/state/host-cache.test.mjs` | 窗口按 `maxCommits` 区分、命中即最近使用、容量淘汰落在最久未用（断言上限 8） |
| `test/state/panel-remount.test.mjs` | 只取回标量；响应里不含 `commits` 与 `entries` |
| `test/refresh/refresh-contract.test.mjs` | 换仓库清空条目与提交、full 刷新不清分支字段、对账不收回已加载分页、主动刷新先作废宿主缓存且不收回已加载分页、对账刷新不作废缓存 |

监视用例的扫描经 `setRepositoryScanForTest` 换成计数替身，节流窗口与静默时长经 `setToolScanThrottleForTest` / `setSessionIdleDelayForTest` 收窄到毫秒级，因此不读文件系统、不依赖目录事件。

## Alternatives considered

**继续用偏移分页，只收紧上限。** 否决：缓存条目仍随页数增长，`skip` 仍让每次触底多付 O(skip) 的遍历。

**超过上限即停止加载。** 否决：用户在大仓库里翻到 2000 条之后会直接断流；增量追加在这一段只多一次 200 条遍历。

**只靠 `ctx.fs.watch` 递归监视工作区树。** 否决：宿主契约的 `watch` 只观察直接子项且回调不带文件名，递归要靠逐层挂句柄，正是句柄数膨胀的来源。

**给工作区根与每个直接子目录各挂一个句柄。** 否决：目录句柄不递归，Linux 的 inotify 收不到子目录内部的变化，覆盖「目录已存在、随后在其中新建仓库」要给每个直接子目录挂一个，句柄数随目录规模增长。工具调用结算与会话空闲的扫描不持有句柄，代价是新建仓库要等一次完整扫描。

**在仓库工作树上挂递归句柄以覆盖编辑器保存。** 否决：句柄数按目录计，且编辑器保存与终端里的 git 命令本来就要靠兜底轮询兜底。

**给 `graphs` 只设条目数上限。** 否决：单条窗口本身可以到 2000 条提交，条目数挡不住总量。

## 参考实现

参考 `E:\GitHubCode\98Ref\03Windows\vscode\extensions\git\src` 与 `E:\GitHubCode\98Ref\03Windows\vscode-git-graph`，只取模式，不复制代码。

| 参考 | 模式 | 落点 |
|---|---|---|
| git-graph `web/main.ts` 的 `maxCommits` 增长与 `loadCommits` 整窗替换 | 客户端持有窗口大小，响应整份替换 | 混合分页的整窗路径 |
| git-graph `web/main.ts` 的 `arraysEqual` 短路 | 数据未变时保持数组引用 | `mergeCommits` / `commit-diff.ts` 的判据 |
| git-graph `repoFileWatcher.ts` 的 `mute()` 与 `resumeAt` | 自己执行动作期间及随后一段时间忽略事件 | 不采用：监视不持有句柄，执行层的写事件直接广播 |
| vscode `util.ts` 的 `Limiter` 与 `model.ts` 的 `Limiter(5)` | 并发上限队列 | `createLimiter(8)` 的只读闸门 |
| vscode `repository.ts` 的 `isRepositoryHuge` | 触到上限后不再响应文件变化 | `noteOversizedRepo` 与 `windowLimitReached` |
| vscode `cache.ts` 的 `trimOld(newSize)` | 批量淘汰到目标条目数 | `LruMap.trim(target)` |
| vscode `repository.ts` 的取消信号终止子进程 | 取消即终止 | `runCollect` 的 `abortSignal` 与 `spawnGit` 的中止检查 |

## 相关记录

本记录与[取数性能与缓存分层](../architecture/2026-10-28-fetch-performance-and-cache-layers.md)部分重叠：那份记录拥有仓库事实层、在途复用与引用标注并入日志的决策，本记录拥有窗口大小、缓存容量与失效范围、监视范围与并发闸门。两份记录都保持活跃并互相链接。