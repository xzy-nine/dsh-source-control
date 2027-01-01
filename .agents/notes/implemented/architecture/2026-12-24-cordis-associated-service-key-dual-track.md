# Agent Note: Cordis 关联服务键名迁移的双轨兼容与退出

Status: implemented

## Problem

DSH 0.4.0-alpha.1 及之后的 0.4.0 系列里，Cordis 把关联子服务的键名分隔符从 `.` 改为 `:`（`remote.desktopFiles` → `remote:desktopFiles`、`remote.sourceControl` → `remote:sourceControl`），属性访问 `ctx.remote.desktopFiles` 保持点号。运行时对点号键名做静默归一化，兼容层会在后续破坏性发布中移除。

兼容期插件需要同时服务仍只提供点号键名的旧宿主（0.3.0 系列）与只提供冒号键名的新宿主（0.4.0-alpha.1）：静态 `inject` 里写死任一键名，都会让另一类宿主上的插件停在等待态或找不到服务。版本下限上调到 `0.4.0-alpha.1` 后旧宿主不再声明支持，点号键回退随之删除。

## Decision

关联服务键名收在 `src/client/api/remote-keys.ts`：`REMOTE_DESKTOP_FILES_KEY`、`REMOTE_SOURCE_CONTROL_KEY` 分别是 `remote:desktopFiles` 与 `remote:sourceControl`；`remoteServiceOf` 按键名 `get`，缺席或取值抛错时返回 `undefined`。旧的 `remoteNamespaceOf` 与点号键回退已删除，调用方只走冒号键。

`src/client/index.ts` 的静态 `inject` 只声明 `remote`，不声明关联键名；冒号键名由 `scope.get` 与 `ctx.get` 读取。取不到桌面文件命名空间时“在文件管理器中打开”按既有降级提示。

`engines.dsh` 为 `>=0.4.0-alpha.1 <0.4.1-0 || 0.4.1-alpha.1 || 0.4.1-alpha.2`：接受 0.4.0 全部预发布与正式版及精确的 `0.4.1-alpha.1`、`0.4.1-alpha.2`，不接受其余 0.4.1 及之后版本；`peerDependencies` 与 `devDependencies` 里宿主提供的 DSH 模块范围与之对齐，`@deepseek-ai/cordis` 为 `>=4.2.2-alpha.3 <5`。

`pnpm run check:dual-track`（`scripts/check-dual-track-baseline.mjs`，判定与扫描在 `scripts/dual-track-scan.mjs`）守卫双轨：`baselines/dual-track-baseline.json` 记录插件主版本、`engines.dsh` 下限与点号键回退是否存在。插件主版本越过基线记录的主版本后，点号键回退必须删除且 `engines.dsh` 下限必须高于基线记录的下限，只做一半或已退出的旧轨重现都会报红。门禁挂在 `pretest` 上，失败提示指向 `Docs/实现/构建与测试.md` 的「双轨门禁」一节。

## Alternatives considered

**静态 `inject` 直接写 `remote:desktopFiles`。** 否决：旧宿主只提供 `remote.desktopFiles`，缺少必需注入时整个客户端插件不会启动，面板入口消失；这是静默降级，门禁也挡不住发布前的装载失败。

**只保留点号键，等运行时移除兼容层再迁移。** 否决：兼容层会在后续破坏性发布中移除，插件将在新宿主上找不到命名空间；迁移必须与运行时变更同步落地。

**`engines.dsh` 只写 `^0.4.0-alpha.1`，或逐个列出已验证的 0.4.0 预发布版本。** 否决：前者接受 0.4.1 及之后的版本，会把尚未验证的宿主一并声明为兼容；逐个列举在 0.4.0 的 alpha、beta、rc 与正式版之间要反复维护，且已验证的升级指南显示 0.4.0 区间内没有影响本插件的破坏性变更。单个 `0.4.0-alpha.1` 则放弃仍在使用的 0.3.x 系列。以 `<0.4.1-0` 封顶可在保留旧宿主的同时不逐个维护 0.4.0 的版本列表。

**把双轨门禁做成常驻检查，要求冒号键与点号键两条路径始终同时存在。** 否决：兼容层最终要移除，门禁应在插件主版本越过基线时推动删除旧轨，而不是永久要求保留回退。

## Consequences

插件只保留冒号键读取路径，`remote-keys.ts` 是键名的唯一书写处；`test/client/api/remote-keys.test.mjs` 覆盖冒号键命中、缺席与取值抛错。

`engines.dsh` 为 `>=0.4.0-alpha.1 <0.4.1-0 || 0.4.1-alpha.1 || 0.4.1-alpha.2`，`peerDependencies` 与 `devDependencies` 的 DSH 模块范围同步对齐；锁文件按区间解析并锁定 `0.4.0-rc.1` 与 cordis `4.3.0`，本地构建、类型检查与测试在新依赖上运行。`engines.dsh` 下限仍高于基线记录的 `0.3.0-rc.2`，基线无需修改；`check:dual-track` 报出「已退出双轨」。

门禁捕获过的规则在 `test/scripts/dual-track-gate.test.mjs` 中固化为用例：主版本在基线内放行、越过基线且回退仍在或下限未抬高时报出、基线记录已退出后回退重现报出；扫描只认带引号的关联键名字符串，避免把属性访问与说明文字误判为旧轨。

## Testing

- `test/scripts/dual-track-gate.test.mjs`：版本比较、引擎下限解析、点号键扫描、主版本越过基线后的三种失败与通过分支。
- `test/client/api/remote-keys.test.mjs`：冒号键命中、缺席或抛错时为 `undefined`。
- `test/scripts/client-bundle.test.mjs`：产物 `inject` 不再声明关联键名。
- 门禁自证：临时把 `package.json` 的 `version` 改为 `4.0.0` 运行 `node scripts/check-dual-track-baseline.mjs`，报出点号键回退仍在与下限未抬高两项，回退后恢复通过。
