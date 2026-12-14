# 规范改造记录

本文件记录按 DSH 文档执行的改造与仍未实施的事项，不受 `Docs/` 文档门禁管辖。

## 本次已实施

- Typert Remote：Host 服务 `SourceControlRemote` 为 91 条在用的一元命令各提供一条强类型 `@Remote` 方法，另有 `sourceControl/models` 与流式 `sourceControl/commit`；每条命令有各自的 `XxxRequest` / `XxxResult` 公开类型（`src/remote-types.ts`），Client 经 `ctx.remote.sourceControl` 调用对应方法，`ai-commit` SSE 与 `ai-models` 精确 Fetch 路由已移除，只保留仓库事件流 `GET /api/source-control/events`。
- 插件显示元数据：新增 `locale/en.json`、`locale/zh.json`；详情页使用 DSH 的 README 回退，不创建 `detail/` 文档或 `meta.detail`；README 中的截图链接指向 `assets/panel-overview.svg`，该图为按实际界面布局绘制的无文本自包含 SVG，`files` 纳入该图。
- Client locale：注册宿主 `locale` 服务的 `dsh-source-control` 命名空间字典；客户端源码中所有含中文的字符串与模板字符串都经 `t()` 读取宿主 locale 服务（仅注释与 `locale/en.json`、`locale/zh.json` 的 `messages` 字典保留原始中文），`interfaceLanguage()` 读取 locale 活动语言；字典英文条目覆盖全部登记键。
- 客户端资源生命周期：样式文本改为模块常量，`<style>` 由 `apply` 的 `ctx.effect` 安装并返回移除函数；`installClientLog()` 返回清理函数，卸载时撤销转报钩子、取消合并定时器并清空队列。

## 未实施事项

- Agent 工具：本次按要求不实现；`sourceControl/*` 命令仍没有对应的 `ctx.tools` 工具。
- CSS 的字面色值（约 12 行，含 fallback 与引用色标前景色）未替换为主题 token。
- 提交草稿仍按原设计写入浏览器 `sessionStorage`，未迁入宿主 storage 服务。
- `engines.dsh` 仍为 `>=0.2.3-alpha.3 <0.3.1-0`，插件依赖仍为 `0.3.0-rc.1`，运行实例为 `0.3.0-rc.2`；本次只新增 Typert 包到 `0.3.0-rc.2`，未整体升级依赖或收紧引擎范围。
- 未在重启或重组合后的运行中 DSH Desktop 页面里实测样式、元数据渲染与 Remote 调用链路；当前证据为构建、类型检查、lint、单元测试与生成产物的导入检查。
- `Docs/` 下既有实现文档未更新：`Docs/实现/构建与测试.md` 仍只列 `build:host`、`build:client`，未列新增的 `build:typert`；其余架构描述未改。
- `dsh.client.inject` 已补 `@deepseek-ai/dsh-api-remotes`、`@deepseek-ai/dsh-client-locale`；其余宿主 Client 服务（如 `sidebarRightTabs` 与部分槽位属主）的激活顺序未逐一确认。
