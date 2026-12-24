# Agent Note: 依赖方向门禁

Status: implemented

## Problem

工作约定要求规则必须可执行，而依赖方向此前只存在于评审与文档里：模块之间的循环依赖、客户端通用层对面板实现的反向依赖、宿主执行层对命令分派层的反向依赖都没有门禁拦下。循环依赖在运行时会让正确性依赖导入顺序，在结构上让职责边界失效；仅类型导入的环虽然擦除后不影响运行，仍是设计耦合的信号，并且不纳入门禁就会随重构重新长成值环。

## Decision

`pnpm run check:dependencies` 用 dependency-cruiser 扫描 `src/`，与 `baselines/dependencies-baseline.json` 逐条比对，出现基线之外的违规即以退出码 1 失败。规则表、指纹与比对逻辑在 `scripts/dependency-scan.mjs`，CLI 在 `scripts/verify-dependencies.ts`，入口为 `check:dependencies` 与 `verify-dependencies`，挂在 `pretest` 与 `test:docs` 上，失败提示指向 `Docs/实现/构建与测试.md` 的「依赖方向门禁」一节。

扫描开启 `tsPreCompilationDeps`，仅类型导入与值导入同等计入，模块级环与目录级环都拦。方向规则：客户端 `ui/`、`shared/`、`store/` 不依赖 `panel/`，`diff/`、`graph/`、`api/` 不依赖 `panel/`，`shared/` 不依赖 `i18n.ts`，`client/` 除入口 `index.ts` 外不依赖入口；宿主侧 `src/source-control/` 除 `routes.ts` 外不依赖 `api/`，也不依赖 `src/index.ts`；`repo-watcher.ts` 不依赖 `repo-discovery.ts`。

基线指纹由「规则 + 起点 + 终点 + 环路径」构成，不含行号，按出现次数核销；基线只允许调低，新增违规先消除，确需保留时用 `tsx scripts/verify-dependencies.ts --update` 调高并说明理由。

门禁落地时基线为零：两对仅类型环（`feedback.ts` ↔ `settings.ts`、`context-menu.ts` ↔ `context-menu-host.ts`）通过把共享类型抽到 `settings-types.ts` 与 `menu-items.ts` 断开；`stopThen` 从 `sections/icon-button.ts` 抽到 `ui/stop-then.ts`；`refresh-scope.ts` 从 `api/` 上移到 `source-control/`；通用件 `github.ts`、`language.ts`、`change-events.ts`、`settings-model.ts`、`use-mounted-read.ts`、`use-stuck-folders.ts` 从 `panel/` 上移，`storage.ts` 移到 `store/`，`version.ts` 移到 `client/`，`workspace-status.ts` 归入 `panel/`。

## Alternatives considered

**用自写 TypeScript AST 扫描器统计循环。** 否决：解析 `import type`、再导出、动态导入、CSS 模块与 TSConfig 路径别名都需要自行处理，dependency-cruiser 已提供这些解析与 `circular` 规则，自己重造会引入新的漏报面。

**只拦运行时值环。** 否决：值环当时已为零，仅类型环仍留在代码里；用户明确类型导入同样计入，门禁按依赖关系而非运行结果判定。

**先补门禁再清理存量，以非零基线放行。** 否决：用户要求尽量以零基线完成，存量违规已在本变更内全部消除。

**只拦循环，不拦方向。** 否决：文档点名的 `ui/`、`diff/`、`graph/` → `panel/`、`git-exec.ts` → `api/` 等反向边不是环，但同样破坏分层，规则一并纳入。

## Consequences

模块数从 274 增至 276，依赖方向违规为零，基线文件保持零条；新增违规会被 `pretest`、`test:docs` 与 `pre-push` 拦下。代价是若干模块搬家：`panel/storage.ts` 成为 `store/storage.ts`，`panel/language.ts` 与 `panel/settings-model.ts` 成为 `ui/` 下模块，测试与文档中的路径同步更新；`client/shared/` 只保留不依赖 `i18n.ts` 的共享件。

## Testing

`test/tool/dependency-gate.test.mjs` 覆盖规则表、指纹稳定性、按次数核销与描述格式，并以隔离目录里的真实值环、仅类型环与单向依赖验证扫描器的检出与放行。门禁自证：往 `src/client/ui/menu-items.ts` 注入对 `context-menu.ts` 的导入后门禁变红（`no-circular`），回退后恢复绿；往 `src/client/ui/stop-then.ts` 注入对 `panel/repo-preload.ts` 的导入后 `ui-shared-not-to-panel` 与目录环同时变红，回退后恢复绿。
