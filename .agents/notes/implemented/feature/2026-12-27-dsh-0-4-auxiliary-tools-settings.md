# Agent Note: 源代码管理 0.4 适配：辅助模型默认、Agent 工具开关与规范设置页

Status: implemented

## Problem

DSH `0.4.0-alpha.1` 起，辅助模型服务、工具注册表与 `settings.section` 插件设置页成为基础能力。源代码管理此前有三处没有接上这些能力：

- 未配置专用模型时提交信息回退会话模型，不使用共享辅助模型，也没有任务级别的模型选择控件；
- Agent 无法直接暂存、取消暂存或提交，界面与工具各有一套实现的风险；
- 设置只在自绘弹窗中提供，DSH 设置的插件行与设置导航中没有入口。

## Decision

### 版本下限与依赖

`engines.dsh` 上调为 `>=0.4.0-alpha.1 <0.4.1-0`，`devDependencies` 与 `peerDependencies` 的 DSH 模块同步对齐，并新增 `@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-auxiliary-model`；`@deepseek-ai/cordis` 下限为 `>=4.2.2-alpha.3 <5`。旧宿主不再声明支持后，`src/client/api/remote-keys.ts` 的点号键回退直接删除，只按冒号键读取；`baselines/dual-track-baseline.json` 不变。

### 辅助模型默认路径

`apply` 用 `AuxiliaryModel.bindSlot(ctx, { id: 'source-control-commit', label, defaultModel: 'auxiliary', defaultEffort: 'lowest' }, 'bundle')` 声明提交信息任务，`cordis.patch.yml` 增加 `auxiliary-model-source-control-commit` 偏好行，设置页的「插件 → 源代码管理 → 设置」显示模型选择控件。

`generateAiCommit` 分两条路径：

- 手动指定供应商与模型（两者都非空）保持 `llm.stream`；
- 默认（任一为空）经 `slot.resolve(primary, signal)` 取路由与 `configure`，再交给 `llm.prepareCall(route, signal, configure)`，用 `prepared.config` 发请求。自动模式命中候选走辅助模型，全部未命中回退会话模型；主模型缺失时 `resolve` 抛 `AUXILIARY_MODEL_UNAVAILABLE`，作为错误帧返回。

推理等级保持「默认不开启思考」：在 `configure` 之后若模型声明 `off` 档位则设 `reasoningEffort: 'off'`，否则沿用 `configure` 给出的最低档；手动路径只在模型声明 `off` 时发送。两条路径共用同一段 chunk 解析与统计，统计帧新增实际使用的 `provider/model`。

`collectAiModels` 用 `auxiliaryModel.previewAutomatic(catalog)` 预览默认路由并返回 `defaultMode`；设置页默认项、提交框 tooltip 与生成告警都按默认模式切换文案，回退会话模型时保留原文案。

### Agent 工具

`src/source-control/agent-tools.ts` 用 `defineTool` 定义 `source_control_stage`、`source_control_unstage`、`source_control_commit` 三个工具，内部复用 `stagePaths`、`unstagePaths`、`commitStaged` 与 `generateAiCommit`。`Config.agentTools` 是默认 `false` 的 volatile 布尔字段；关闭时插件不调用 `ctx.tools.register`，模型看不到任何工具 schema。开启时注册三个工具并保存 disposer，监听 `loader/volatile-update` 做到开关注册即开、关即注销，插件卸载一并释放。`inject` 增加 `'tools'`。`repo` 省略时取调用会话的 `workingDirectory`，其次会话 header 的 `cwd`；提交工具生成失败或信息为空时不提交，把原因作为工具错误返回。

### 规范设置页

保留自绘 `SettingsPanel` 弹窗。客户端 `installSettingsSection` 同时注册组合包设置页 `plugins.bundle.config`（key `dsh-source-control`，供「插件 → 源代码管理」的「设置」页签渲染）、`settings.section`（id `source-control`、label 随语言，供 DSH 设置导航使用）与 `settings.section.icon`。只注册 `settings.section` 时组合包行不会渲染条目，因此以 `plugins.bundle.config` 提供组合包级设置页。`SettingsPanel` 的页签内容抽到共享的 `renderSettingsSections`，数据读取抽到 `useSettingsData`；规范页 `SourceControlSettingsPage` 独立加载数据，不依赖面板实例。共享分区接收可选仓库上下文：弹窗传入时「仓库设置」照常显示，规范页拿不到仓库上下文时隐藏该页签并默认落在「全局设置」，只展示全局、反馈、调试。规范页使用 DSH 设置内容列与主题 token，不使用弹窗遮罩与固定高度。

## Alternatives considered

**保留 0.3.x 兼容，同时声明辅助模型与工具。** 否决：旧宿主没有 `@deepseek-ai/dsh-tools` 与 `dsh-auxiliary-model`，声明这些依赖会把未验证的宿主一并纳入支持范围。

**删除点号键回退时顺手把客户端 `inject` 改为声明关联键名。** 否决：条目只声明 `remote` 并按键名读取，取不到桌面文件命名空间时既有降级提示仍成立，无需让整个客户端插件等待关联服务。

**借助 Typert 静态分析直接导入 `@deepseek-ai/dsh-tools`。** 否决：该包的类型会沿 `dsh-session` 等声明拉进无关的宿主包合并接口，生成器按外部声明拒绝；改为 `installAgentToolsFromService` 在运行时动态导入，业务逻辑仍复用 `defineTool`。

**规范设置页从自绘弹窗或面板 store 取数据。** 否决：规范页可能在面板未挂载时独立打开；改为 `useSettingsData` 自行读取设置、远端、身份与模型目录，弹窗维持原数据流。

**只注册 `settings.section`，靠包名匹配的组合包行认领。** 否决：该认领要求条目的注册模块名（渲染期记录的上报 Loader 条目名）等于组合包行的模块名；本包客户端模块由 `dsh-source-control/client.js` 工厂装载，条目 `registrant` 与组合包行模块名不一致，组合包「设置」页签因此没有内容。同时注册 `plugins.bundle.config` 按组合包名认领，组合包设置页与 DSH 设置导航都能渲染同一设置页。

**为规范页在拿不到仓库上下文时伪造仓库页签。** 否决：仓库页签的远程与身份操作需要真实仓库路径；隐藏并默认落在全局设置，宿主将来提供仓库上下文时自动恢复。

## Consequences

**收益**：提交信息默认使用共享辅助模型且可逐任务选择；Agent 获得与界面同源的暂存、取消暂存与提交能力；设置同时有两个入口且共用分区内容。

**代价**：`src/index.ts` 经动态导入装配 Agent 工具，卸载路径需保留 `asyncDisposers` 清理；`collectAiModels` 契约新增 `defaultMode` 字段，`lib/typert.*` 需随构建重新生成；默认模式统计帧新增 `model` 字段。

## Testing

- `test/source-control/ai/ai-commit-route.test.mjs`：默认走辅助模型路由、手动模型保持 `stream`、自动回退会话模型、`prepareCall` 的 `configure` 与 `off` 覆盖、`AUXILIARY_MODEL_UNAVAILABLE` 错误帧、目录 `defaultMode` 预览。
- `test/source-control/runtime/agent-tools.test.mjs`：默认不注册、开启注册/关闭注销/卸载释放、暂存与取消暂存指定文件与文件夹、生成并提交成功、生成失败与空信息不提交。
- `test/client/panel/settings-page.test.mjs`：`plugins.bundle.config`、`settings.section` 与图标注册及撤销，组合包设置页组件与无仓库上下文时隐藏仓库页签并默认落在全局设置。
- `test/client/api/remote-keys.test.mjs`：冒号键命中、缺席与抛错。
- `pnpm lint`、`pnpm run typecheck`、`pnpm test`、`pnpm run test:docs`、`git diff --check`。
