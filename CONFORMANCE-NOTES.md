# 规范改造待办

本文只记尚未实施的规范项及其验证缺口；已实施事实由源码与正式文档各自持有，本文件只链接。

## 未实施事项

- Agent 工具：`sourceControl/*` 命令还没有对应的 `ctx.tools` 工具。命令面见 [remote 类型](src/remote-types.ts)与 [Remote 服务](src/source-control/remote-service.ts)。
- 未在重启或重组合后的运行中 DSH Desktop 页面里实测浅色/深色样式、键盘与焦点行为、元数据渲染与 Remote 调用链路；现有证据为构建、类型检查、lint、单元测试、生成产物的导入检查与 Slot/Config 注册检查。
- 其余宿主 Client 服务（如 `sidebarRightTabs` 与部分槽位属主）的激活顺序未逐一确认，见 [client/index.ts](src/client/index.ts)。
