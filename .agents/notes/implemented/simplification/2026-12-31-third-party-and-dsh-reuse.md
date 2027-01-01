# Agent Note: 自实现替换为第三方依赖与 DSH 功能

Status: implemented

## Problem

仓库里有多处自写实现与宿主或成熟库能力重叠：模态焦点管理、资源地址编码、覆盖层状态、LRU、并发限流、行差异、补丁块解析、远程地址解析、SSE 分帧、ANSI 解析、差异渲染错误边界、`.gitmodules` 与 git config 解析、列表窗口化、合并窗口定时器与类名拼接。自写版本各自维护边界与测试，宿主已公开的接口没有复用。

## Decision

能复用宿主公开接口的改用宿主接口：`useModalLayer` 替代自写 `useModalFocus`；`sessionFileAddress` 承担文件资源地址编码；`createSnapshotStore` 持有覆盖层状态。其余按领域引入第三方库并保留薄适配层：`lru-cache` 承担 LRU 次序与存取，`p-limit` 承担并发调度，`diff` 的 `diffArrays` 承担行差异，`parse-diff` 承担块头与行号解析，`git-url-parse` 承担远程地址解析，`eventsource-parser` 承担 SSE 分帧，`anser` 承担 ANSI 解析，`react-error-boundary` 承担差异正文错误边界，`ini` 承担 `.gitmodules` 与 git config 解析，`@tanstack/react-virtual` 承担提交图窗口化，`throttle-debounce` 承担合并窗口调度，`clsx` 承担类名拼接。

### 适配边界

- `patch-hunks.ts` 由 `parse-diff` 解析块头与行号，块体仍按原始文本切片，重放要求字节级原文；`diff-hunks.ts` 直接映射 `parse-diff` 的块。
- `remote-url.ts` 先判 Windows 盘符与本地路径，再用 `git-url-parse`；`forge.ts` 继续按主机模板拼提交页，通用主机与 `commits` 路径表保留。
- `worktree-branches.ts` 的 `parseCoreConfig` 先拼接续行再交 `ini`，保留 git 布尔求值；`submodule-parse.ts` 只取 `submodule "…"` 段的 `path`。
- `use-graph-windowing.ts` 用 `useVirtualizer` 替换手写偏移表与区间计算；行按 `ROW_HEIGHT` 估算，展开详情的行由 `measureElement` 实测，定位改用 `scrollToIndex`。
- `coalesce-timer.ts` 对不需要 `unref` 的调用方用 `throttle-debounce` 的尾沿节流，`cancel` 后重建实例以清除内部时钟；`unref=true` 的宿主日志路径保留本地定时器。
- `ansi.ts` 把 `anser` 的 RGB 文本转成十六进制，并只保留加粗、暗淡、斜体与下划线四种装饰。
- `repo-events.ts` 用 `createParser` 处理流，兼容帧解析包装仍走同一解析器；多行 `data`、注释、CRLF 与坏帧由解析器承担。

### 依赖归属

客户端被 esbuild 打包的库与宿主侧运行期依赖进 `dependencies`；只供类型的包与宿主平台模块 `@tanstack/react-virtual` 进 `devDependencies`。`clsx` 移入 `dependencies`，`zustand` 与 `immer` 从 `devDependencies` 删除。

### 与既有记录的关系

本记录部分取代[展示与弹层改为复用宿主原语](2026-11-04-ui-primitives-reuse.md)：弹层挂载与缓存淘汰收口的决策保留，具体实现改由本记录所述库承担，两份记录互相链接。[提交图窗口、缓存分层与全局并发闸门](../architecture/2026-12-04-graph-window-cache-and-concurrency.md)中的缓存与并发语义不变，实现位置由本记录补充。

## Alternatives considered

**把 DSH 未公开导出的 ANSI 解析直接从内部路径导入。** 否决：内部路径不是公开契约，宿主升级会破坏构建；改用同款底层库 `anser`。

**保留自写 LCS 与并发队列。** 否决：平局切分、大文件预算与失败归还额度需要长期维护；第三方库覆盖同一语义，适配器只保留调用点需要的接口。

**整份补丁交给 `parse-diff` 生成重放文本。** 否决：重放要求字节级原文，`parse-diff` 不保留原始行尾与无换行标记；只让它解析块头，块体保留原文切片。

**用 `throttle-debounce` 替换全部合并窗口定时器。** 否决：该库不暴露底层定时器，无法 `unref`；宿主日志需要不阻止进程退出，因此保留一条本地定时器路径。

**用 `git-url-parse` 替代 `forge.ts` 的提交页拼接。** 否决：它不生成提交页地址，且 `source` 字段会丢掉子域前缀；主机名、端口与提交路径仍由本插件维护。

## Consequences

自写实现与对应测试减少，行为语义由各库的公开接口承担。代价是新增运行期依赖与打包体积，并需要对若干差异点做适配：`anser` 的默认调色板色值与旧手写表不同（测试期望已按 `anser` 更新）；`throttle-debounce` 的 `cancel` 不重置内部时钟，需重建实例；`lru-cache` 不存 `undefined`，`LruMap` 用包装值保留该语义；`ini` 对重复段按后者覆盖，`.gitmodules` 同名段的后声明生效。

## Testing

`test/client/ui/keyboard-access.test.mjs` 断言三个弹窗挂载时调用 `useModalLayer`；`test/client/diff/resource-path.test.mjs` 保持原断言；`test/client/diff/diff-body-boundary.test.mjs` 覆盖渲染抛错与重试；`test/client/shared/cache.test.mjs` 与 `test/source-control/runtime/host-cache.test.mjs` 覆盖 `LruMap` 与宿主缓存；`test/source-control/runtime/limiter.test.mjs` 覆盖并发统计与失败归还；`test/shared/merge-ranges.test.mjs` 覆盖行差异与大文件回退；`test/source-control/diff/diff-hunks.test.mjs` 与 `test/source-control/diff/hunk-apply.test.mjs` 覆盖块解析与重放；`test/client/git/remote-url.test.mjs`、`test/client/shared/github-remote.test.mjs` 覆盖地址与托管站；`test/client/api/repo-events.test.mjs` 覆盖分帧与坏帧；`test/client/ui/ansi.test.mjs` 覆盖配色；`test/source-control/git/worktree-branches.test.mjs` 与 `test/source-control/repo/repo-submodule*.test.mjs` 覆盖配置与子模块解析；`test/shared/coalesce-timer.test.mjs` 覆盖合并窗口；`test/client/graph/graph-windowing.test.mjs` 覆盖提交图渲染；`test/scripts/client-bundle.test.mjs` 断言产物只请求平台模块表内的模块。
