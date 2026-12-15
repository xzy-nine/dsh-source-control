# Agent Note: 提交草稿迁入宿主并明确失败与资源的归属

Status: implemented

## Problem

审计发现三处行为与当前契约不一致。提交草稿只写浏览器 `sessionStorage`，关闭标签页或换浏览器后丢失，并与已在使用的宿主 storage domain 形成两套持久化路径。状态写入发后即忘，`storageDomain` 落盘失败只写日志，而命令已经向界面返回成功；连续写入也没有串行化。插件卸载时只注销路由与监听器，不会终止受管的 git/gh 子进程、关闭已打开的 SSE 连接或清空覆盖层登记表，模块级登记表跨实例残留。

旧的草稿决策见[展示与弹层改为复用宿主原语](../simplification/2026-11-04-ui-primitives-reuse.md)与[不迁往宿主能力面的判定](../../rejected/architecture/2026-11-04-host-capability-non-adoption.md)，本记录取代其中“草稿留在浏览器会话存储”的判定。

## Decision

### 草稿归宿主 storage domain 所有

`state-store.ts` 的 `drafts.commitMessages` 分区是草稿的唯一存储，新增 `writeDraft(repoPath, text)` 与 `writeDraft` Remote 命令；空串删除该仓库条目。客户端 `panel/storage.ts` 的 `scheduleDraftSave` 按仓库防抖 250ms 写入宿主，`flushDraftSave` 在切换仓库或卸载时立即刷写，`clearDraftSave` 清除草稿。`use-commit-composer.ts` 从宿主读取草稿，不再读写 `sessionStorage`。浏览器遗留的 `ggg-commit-msg:<仓库>` 键由 `migrateLegacyDrafts(cwd)` 写入宿主后删除，写入失败时保留浏览器键。

### 写入等待落盘并上报失败

`state-store.ts` 用 `persistChain` 串行执行每次写入的文档快照，失败原因累积到 `persistFailures`。命令写路径在调用同步写入器后 `await flushState()`，失败随 `respondResult` 的 `error` 回投给客户端；`panel/storage.ts` 的写入失败经 `setStorageFailureReporter` 在面板弹出可复制的错误提示，`repo-locations.ts` 与草稿写入共用同一上报入口。

### 卸载清理归插件生命周期

`src/index.ts` 的 effect 清理按顺序注销路由与监视、终止受管子进程（`killRunningGit`）、清空宿主能力引用与可取消登记、关闭状态存储域。`routes.ts` 的 disposer 调用 `closeEventStreams()` 关闭全部 SSE 连接、释放名额与保活定时器；`overlay-host.ts` 的注册清理同步清空模块级弹窗队列与提示。DSH subprocess 服务保留宿主退出时的兜底清理。

### 读取失败可恢复

合并视图的三方内容读取失败不再把错误吞成空值，而是在页面内显示失败原因与「重试」按钮。

## Alternatives considered

**继续把草稿放在 `sessionStorage`，只改文档说明。** 否决：跨标签页与浏览器丢失，且用户要求状态保存范围收敛为窗口级与宿主持久化两级。

**保留发后即忘的写入，只在日志记录失败。** 否决：命令向界面返回成功，用户无法得知改动只存在于内存；失败上报要求有可见、可操作的出口。

**在卸载时依赖宿主 subprocess 或路由注销自动清理。** 否决：subprocess 只在服务卸载与宿主退出时清理受管进程，路由注销不关闭已打开的响应流；插件自己登记的进程与连接必须由插件清理。

**让每次状态写入直接调用 `global.set` 而不排队。** 否决：并发写入可能乱序到达，关闭域时也无人等待在途落盘；串行队列同时保留每次入队的快照。

## Consequences

草稿跨标签页、浏览器与重启保留。输入停顿 250ms 后客户端才发起宿主写入；该防抖等待结束后，仍要等待宿主写入与 storage domain 落盘确认。尚未完成保存的草稿在关闭标签页或宿主落盘失败时可能丢失，250ms 只是客户端合并输入的等待，不是草稿丢失上限。状态写入失败对用户可见并可由重试恢复；插件热重载不再遗留旧子进程、事件流或覆盖层条目。

## Testing

`test/state/state-store.test.mjs` 覆盖草稿写入、串行落盘与失败上报；`test/state/draft-storage.test.mjs` 覆盖防抖、立即刷写、失败上报与遗留键迁移；`test/refresh/refresh-verify.test.mjs` 覆盖草稿命令往返；`test/ui/keyboard-access.test.mjs` 覆盖键盘与焦点辅助行为。
