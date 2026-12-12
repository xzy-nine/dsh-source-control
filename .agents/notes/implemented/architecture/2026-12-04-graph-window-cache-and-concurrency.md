# Agent Note: 提交图窗口、缓存分层与全局并发闸门

Status: implemented

## Problem

宿主内存随浏览深度单调增长、缓存分层与客户端节奏不匹配、稳态下持续付出可避免的 CPU。监视句柄随目录规模增长是另一条，其机制与替代方案由[零句柄扫描](2026-12-12-zero-handle-repo-scan.md)拥有。

取数的边界缺失是最直接的一条。`loadCommits` 的 `limit` 与 `skip` 直接取客户端给的值，两个都没有上限，而宿主侧单条 git 命令的输出上限是 64 MiB。客户端在对账刷新时按「已加载的日志记录数」请求整个前缀，于是往下翻得越深，每一次后台刷新重取的窗口越大：窗口被写进容量 64 的 `graphs`，而条目数上限挡不住单个条目过大。提交图窗口缓存因此既是 OOM 路径，也是重复取数的来源。

缓存分层与客户端节奏不匹配是第二条。`resultCache` 的 200ms 与 `snapshots` 的 500ms 按「一次刷新内重复读」定，而稳态节奏是 10 秒；`invalidateCache` 只清四层缓存中的一层，外部写之后另外三层继续回投旧值。

## Decision

### 请求边界

`api/graph.ts` 把两个取值都夹到上限：`MAX_WINDOW = 2000`（单次取回的提交数）与 `MAX_SKIP = 10000`（偏移）。夹取发生时在响应里带 `windowLimitReached: true`，并调 `noteOversizedRepo` 记下该仓库。

### 混合分页

`maxCommits` 是客户端持有的窗口大小，两条取数路径按已加载的日志记录数切换：

| 条件 | 请求 | 客户端写入 | 宿主缓存 |
|---|---|---|---|
| `skip < 2000` | `{ skip: 0, limit: min(2000, skip + 200) }` | 整窗替换 | 写入 |
| `skip ≥ 2000` | `{ skip, limit: 200 }` | 追加去重 | 不写入 |

窗口缓存只保存从起点开始的整窗（`skip` 为 0 的那一页）：带偏移的增量页每次起点都不同，取回后不会被同一参数再读第二次。`graphKey` 因此去掉 `skip`，`GRAPH_LIMIT` 从 64 降到 8（全局最多 8 个窗口条目；键含 HEAD、`maxCommits` 与筛选参数，同一仓库的不同窗口可以同时占位）。对账刷新用 `min(WINDOW_MAX, max(maxCommits, nextSkip))`，并用 `mergeWithTail` 把窗口之外已加载的尾部拼回：只在窗口仍是上一份列表的前缀时保留尾部，历史被改写时丢掉它。

`loadMore` 的整窗路径要保住客户端补出的未提交伪提交行（`hash` 为 `*`），宿主不回投它。

### 缓存分层

`graphs` 增加第二重上限 `GRAPH_COMMIT_BUDGET = 20000` 条提交：越界时按最久未用淘汰整窗，淘汰到只剩这一条仍越界就放弃写入。`invalidateCache` 改为清全部四层（`host-cache`、`git-exec` 的 `resultCache`、`repo-facts` 的 `layouts`、发现缓存）。`LruMap` 的 `trim` 接受目标条目数，并新增 `entriesForBudget` 供按值预算淘汰。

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
| 图形区与更改区的刷新按钮（`refresh('full')`） | 先 `invalidateHostCache` 作废宿主四层缓存，快照请求带 `noCache`，窗口按 `max(maxCommits, nextSkip)` 取 |
| 仓库树的重新扫描按钮（`rescanTree`） | `rescanWorkspace` 置位 `nextFullScan`，绕开持久化的仓库位置做完整扫描；同步取数带 `noCache`，不吃 200ms 结果缓存 |
| 仓库树的结构事件重取（`refreshTree`） | 作废发现缓存后按最新结构重取，不受 30 秒重取冷却约束 |

主动刷新（`mode === 'full'`）不作废已加载的分页：窗口按 `min(WINDOW_MAX, max(maxCommits, nextSkip))` 取（`nextSkip` 是宿主给出的已加载日志记录数），`mergeWithTail` 拼回尾部。收回初始一页会让用户翻过的位置消失。

## Consequences

收益：宿主内存不再随浏览深度增长；`graphs` 的条目数与提交条数都有上限；外部写之后四层缓存一起失效；稳态轮询由 10 秒一次 `git status` 降到 120 秒一次；客户端常驻内存不再持有整份提交与条目。

代价与已知缺口：

- 超过 2000 条之后的对账刷新只重取前缀，尾部依赖前缀关系拼回；历史被改写时尾部会被丢弃，用户需重新加载。
- `pollActiveSeconds` 从设置类型中删除；已存设置里该字段被忽略。

## Testing

| 文件 | 内容 |
|---|---|
| `test/state/host-cache.test.mjs` | 窗口按 `maxCommits` 区分、命中即最近使用、容量淘汰落在最久未用（断言上限 8） |
| `test/state/panel-remount.test.mjs` | 只取回标量；响应里不含 `commits` 与 `entries` |
| `test/refresh/refresh-contract.test.mjs` | 换仓库清空条目与提交、full 刷新不清分支字段、对账不收回已加载分页、主动刷新先作废宿主缓存且不收回已加载分页、对账刷新不作废缓存 |

仓库变化监视的测试见其持有记录。

## Alternatives considered

**继续用偏移分页，只收紧上限。** 否决：缓存条目仍随页数增长，`skip` 仍让每次触底多付 O(skip) 的遍历。

**超过上限即停止加载。** 否决：用户在大仓库里翻到 2000 条之后会直接断流；增量追加在这一段只多一次 200 条遍历。

**给 `graphs` 只设条目数上限。** 否决：单条窗口本身可以到 2000 条提交，条目数挡不住总量。

## 参考实现

参考 `E:\GitHubCode\98Ref\03Windows\vscode\extensions\git\src` 与 `E:\GitHubCode\98Ref\03Windows\vscode-git-graph`，只取模式，不复制代码。

| 参考 | 模式 | 落点 |
|---|---|---|
| git-graph `web/main.ts` 的 `maxCommits` 增长与 `loadCommits` 整窗替换 | 客户端持有窗口大小，响应整份替换 | 混合分页的整窗路径 |
| git-graph `web/main.ts` 的 `arraysEqual` 短路 | 数据未变时保持数组引用 | `mergeCommits` / `commit-diff.ts` 的判据 |
| vscode `util.ts` 的 `Limiter` 与 `model.ts` 的 `Limiter(5)` | 并发上限队列 | `createLimiter(8)` 的只读闸门 |
| vscode `repository.ts` 的 `isRepositoryHuge` | 触到上限后不再响应文件变化 | `noteOversizedRepo` 与 `windowLimitReached` |
| vscode `cache.ts` 的 `trimOld(newSize)` | 批量淘汰到目标条目数 | `LruMap.trim(target)` |
| vscode `repository.ts` 的取消信号终止子进程 | 取消即终止 | `runCollect` 的 `abortSignal` 与 `spawnGit` 的中止检查 |

## 相关记录

本记录与[取数性能与缓存分层](2026-10-28-fetch-performance-and-cache-layers.md)部分重叠：那份记录拥有仓库事实层、在途复用与引用标注并入日志的决策，本记录拥有窗口大小、缓存容量与失效范围、并发闸门。两份记录都保持活跃并互相链接。

本记录取代[提交图窗口、监视范围与全局并发闸门](../../archived/architecture/2026-12-04-graph-window-and-watch-scope.md)中仍属决策的部分：那份记录已归档，不再描述当前监视机制。

