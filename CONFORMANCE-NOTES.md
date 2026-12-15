# 规范改造待办

本文只记尚未实施的规范项及其验证缺口；已实施事实由源码与正式文档各自持有，本文件只链接。

## 未实施事项

- Agent 工具：`sourceControl/*` 命令还没有对应的 `ctx.tools` 工具。命令面见 [remote 类型](src/remote-types.ts)与 [Remote 服务](src/source-control/remote-service.ts)。
- CSS 仍有字面色值（含 fallback 与引用色标前景色）未替换为主题 token；样式集中见 [client/css/](src/client/css/)。
- 提交草稿仍按[会话级存储](Docs/实现/显示与状态.md)写入浏览器 `sessionStorage`，未迁入宿主 storage 服务。
- DSH 兼容性区间与依赖版本以 [package.json](package.json) 为准，声明规则见[版本声明](Docs/实现/构建与测试.md#版本声明)。
- 构建阶段以 [package.json 的 build 脚本](package.json)为准（typert、host、client 三段），说明见[构建与测试](Docs/实现/构建与测试.md#构建)。
- 样式节点由 apply 的 effect 安装并清理，实现见 [client/index.ts](src/client/index.ts)。
- 插件显示元数据（`locale/*.json`）与 `dsh.client.inject` 声明见 [package.json](package.json) 与 [locale/](locale/)。
- 未在重启或重组合后的运行中 DSH Desktop 页面里实测样式、元数据渲染与 Remote 调用链路；现有证据为构建、类型检查、lint、单元测试与生成产物的导入检查。
- 其余宿主 Client 服务（如 `sidebarRightTabs` 与部分槽位属主）的激活顺序未逐一确认，见 [client/index.ts](src/client/index.ts)。
