# Agent Note: 源代码管理 0.4 适配：辅助模型默认、Agent 工具开关与规范设置页

Status: implemented

## Problem

DSH `0.4.0-alpha.1` 起，辅助模型服务、工具注册表与 `plugins.bundle.config` 插件设置页成为基础能力。源代码管理此前有三处没有接上这些能力：

- 未配置专用模型时提交信息回退会话模型，不使用共享辅助模型，也没有任务级别的模型选择控件；
- Agent 无法直接暂存、取消暂存或提交，界面与工具各有一套实现的风险；
- 设置只在自绘弹窗中提供，组合包「设置」页签中没有入口。

## Decision

### 版本下限与依赖

`engines.dsh` 上调为 `>=0.4.0-alpha.1 <0.4.1-0 || 0.4.1-alpha.1 || 0.4.1-alpha.2`，`devDependencies` 与 `peerDependencies` 的 DSH 模块同步对齐，并新增 `@deepseek-ai/dsh-tools` 与 `@deepseek-ai/dsh-auxiliary-model`；`@deepseek-ai/cordis` 下限为 `>=4.2.2-alpha.3 <5`。旧宿主不再声明支持后，`src/client/api/remote-keys.ts` 的点号键回退直接删除，只按冒号键读取；`baselines/dual-track-baseline.json` 不变。

### 辅助模型默认路径

`apply` 用 `AuxiliaryModel.bindSlot(ctx, { id: 'source-control-commit', label, defaultModel: 'auxiliary', defaultEffort: 'lowest' }, 'bundle')` 声明提交信息任务，`cordis.patch.yml` 增加 `auxiliary-model-source-control-commit` 偏好行；官方 `PluginModels` 在「插件 → 源代码管理 → 设置」自动渲染该任务的模型与推理等级控件，本插件不保存模型选择。

`generateAiCommit` 只走辅助模型路径：经 `slot.resolve(primary, signal)` 取路由与 `configure`，再交给 `llm.prepareCall(route, signal, configure)`，用 `prepared.config` 发请求。自动模式命中候选走辅助模型，全部未命中由辅助模型服务回退会话模型；主模型缺失时 `resolve` 抛 `AUXILIARY_MODEL_UNAVAILABLE`，作为错误帧返回。辅助模型服务缺席时回退会话默认模型，经 `llm.stream` 发请求。

推理等级保持「默认不开启思考」：在 `configure` 之后若模型声明 `off` 档位则设 `reasoningEffort: 'off'`，否则沿用 `configure` 给出的最低档。统计帧携带实际使用的 `provider/model`。生成流程不发模型来源告警：命中辅助模型、回退会话模型与服务缺席回退都静默，只有真实失败与文件丢弃提示走 `warning` 帧。

`collectAiModels` 只返回供应方、各供应方模型 id 与默认会话模型；不预览默认路由。设置页的 AI 提交信息区只保留自定义规则，提交框 tooltip 使用中性的「按默认模型生成变更内容」。

### Agent 工具

`src/source-control/agent-tools.ts` 用 `defineTool` 定义 `source_control_stage`、`source_control_unstage`、`source_control_commit` 三个工具，内部复用 `stagePaths`、`unstagePaths`、`commitStaged` 与 `generateAiCommit`。`Config.agentTools` 是默认 `false` 的 volatile 布尔字段；关闭时插件不调用 `ctx.tools.register`，模型看不到任何工具 schema。开启时注册三个工具并保存 disposer，监听 `loader/volatile-update` 做到开关注册即开、关即注销，插件卸载一并释放。`inject` 增加 `'tools'`。`repo` 省略时取调用会话的 `workingDirectory`，其次会话 header 的 `cwd`；提交工具生成失败或信息为空时不提交，把原因作为工具错误返回。

### 规范设置页

保留自绘 `SettingsPanel` 弹窗。客户端 `installSettingsSection` 只注册组合包设置页 `plugins.bundle.config`（key `dsh-source-control`，供「插件 → 源代码管理」的「设置」页签渲染），不注册 `settings.section` 与 `settings.section.icon`。`SettingsPanel` 的页签内容抽到共享的 `renderSettingsSections`，数据读取抽到 `useSettingsData`；规范页 `SourceControlSettingsPage` 独立加载数据，不依赖面板实例。共享分区接收可选仓库上下文：弹窗传入时「仓库设置」照常显示，规范页拿不到仓库上下文时隐藏该页签并默认落在「全局设置」，只展示全局、反馈、调试。规范页使用 DSH 设置内容列与主题 token，不使用弹窗遮罩与固定高度。自绘弹窗的「AI 提交信息」区显示说明与「前往插件设置」按钮，经 `ctx.get('pluginNavigation')?.openBundle('dsh-source-control')` 切到插件页的组合包「设置」页签并关闭弹窗；规范页不显示该说明与按钮，由官方 `PluginModels` 提供模型控件。设置页「全局设置 → Agent 工具」提供开关，经 `ctx.configForms.get('source-control')` 读写宿主 `Config.agentTools`。

## Alternatives considered

**保留 0.3.x 兼容，同时声明辅助模型与工具。** 否决：旧宿主没有 `@deepseek-ai/dsh-tools` 与 `dsh-auxiliary-model`，声明这些依赖会把未验证的宿主一并纳入支持范围。

**删除点号键回退时顺手把客户端 `inject` 改为声明关联键名。** 否决：条目只声明 `remote` 并按键名读取，取不到桌面文件命名空间时既有降级提示仍成立，无需让整个客户端插件等待关联服务。

**借助 Typert 静态分析直接导入 `@deepseek-ai/dsh-tools`。** 否决：该包的类型会沿 `dsh-session` 等声明拉进无关的宿主包合并接口，生成器按外部声明拒绝；改为 `installAgentToolsFromService` 在运行时动态导入，业务逻辑仍复用 `defineTool`。

**规范设置页从自绘弹窗或面板 store 取数据。** 否决：规范页可能在面板未挂载时独立打开；改为 `useSettingsData` 自行读取设置、远端与身份，弹窗维持原数据流。

**同时注册 `settings.section` 与导航图标。** 否决：组合包设置页只需 `plugins.bundle.config` 按包名认领；额外注册会把同一设置页重复放进 DSH 设置导航。自绘弹窗保留为独立入口，模型设置跳转到插件页由官方控件承载。

**在自绘弹窗内直接渲染官方 `PluginModels`。** 否决：官方组件未作为独立组件或 Factory 导出，slots 规则只允许 `import type` 引用声明；弹窗改为说明加 `pluginNavigation.openBundle` 跳转，规范页由官方自动添加控件，不重复。

**保留自有专用模型下拉与 `defaultMode` 预览。** 否决：官方辅助模型已有全局默认厂商与模型，且支持逐任务选择；本插件自有选择会与官方控件重复，`previewAutomatic` 也不看任务偏好与固定模型，预览文案与实际路由不符。

**为规范页在拿不到仓库上下文时伪造仓库页签。** 否决：仓库页签的远程与身份操作需要真实仓库路径；隐藏并默认落在全局设置，宿主将来提供仓库上下文时自动恢复。

## Consequences

**收益**：提交信息由官方辅助模型服务统一选路并可逐任务配置；Agent 获得与界面同源的暂存、取消暂存与提交能力；组合包设置页与自绘弹窗共用分区内容。

**代价**：`src/index.ts` 经动态导入装配 Agent 工具，卸载路径需保留 `asyncDisposers` 清理；`AiCommitGenerateRequest` 与 `AiModelsResult` 字段变化，`lib/typert.*` 需随构建重新生成；统计帧新增 `model` 字段。

## Testing

- `test/source-control/ai/ai-commit-route.test.mjs`：辅助模型路由、回退会话模型与服务缺席回退均不发模型来源告警、`prepareCall` 的 `configure` 与 `off` 覆盖、`AUXILIARY_MODEL_UNAVAILABLE` 错误帧、目录只返回供应方与模型。
- `test/source-control/runtime/agent-tools.test.mjs`：默认不注册、开启注册/关闭注销/卸载释放、暂存与取消暂存指定文件与文件夹、生成并提交成功、生成失败与空信息不提交。
- `test/client/panel/settings-page.test.mjs`：只注册 `plugins.bundle.config` 及撤销，组合包设置页组件与无仓库上下文时隐藏仓库页签并默认落在全局设置。
- `test/client/api/remote-keys.test.mjs`：冒号键命中、缺席与抛错。
- `pnpm lint`、`pnpm run typecheck`、`pnpm test`、`pnpm run test:docs`、`git diff --check`。
