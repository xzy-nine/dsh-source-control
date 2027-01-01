# dsh-source-control

DSH 插件：在 DSH Web GUI 内置右侧 Sidebar 中以「源代码管理」页显示**当前会话工作区**的仓库、提交图、变更列表与提交框。界面控件取自 DSH 内置组件。仓库自动绑定当前会话工作区。

[English](README.en.md)

![源代码管理页：存储库、更改与提交图](assets/panel-overview.svg)

<details>
<summary>给 AI 文档维护者的提示</summary>

本文件即插件详情正文，由 DSH 直接展示 README。不要为本插件创建 DETAIL 文件或添加插件名录字段；修改可见文案时同步更新本文件与 [English](README.en.md)。

</details>

## 功能

- **提交图**：泳道图显示提交与引用标记，分页加载，悬停出卡片，点击展开改动文件，右键检出、管理分支与标签。
- **变更与提交**：分组列出变更，可暂存、丢弃与修补提交；AI 生成提交信息，支持修补提交。
- **设置与工具**：设置同时提供自绘弹窗与规范设置页；Agent 工具默认关闭，可在 `cordis.patch.yml` 开启。
- **差异页**：并排 / 统一视图、自动换行、按 hunk 显示，支持逐块暂存与合并冲突处理。
- **GitHub 集成**：通过 `gh` CLI 新建仓库并推送，以及创建 Pull Request；未安装 / 未登录 / 缺权限时降级。
- **远程协议**：远程地址可在 HTTPS 与 SSH 之间双向切换，切换前检测本地 SSH 状态。
- **文本日志**：按 Android logcat threadtime 格式记录，按启动分文件、按日归档，保留 15 天、单日上限 15 MB。
- **反馈**：在设置「反馈」页签或存储库标题栏提交 issue；可附带脱敏日志，按评论上限分条追加。
- **安全**：破坏性操作先确认，失败以弹窗说明原因，操作结果以轻量提示告知。

每一项功能的完整说明见[功能说明](Docs/功能/功能说明.md)。

数据与网络：本地 Git 命令读写当前仓库；发布、推送与 Pull Request 经 GitHub CLI 访问 GitHub；提交信息的 diff 发给「插件 → 源代码管理 → 设置」配置的模型（默认辅助模型）；反馈日志脱敏后发往 GitHub issue。

## 兼容性

需要 DSH `>=0.4.0-alpha.1 <0.4.1-0 || 0.4.1-alpha.1 || 0.4.1-alpha.2` 与 `@deepseek-ai/cordis` `>=4.2.2-alpha.3 <5`。版本声明与锁文件解析见[构建与测试](Docs/实现/构建与测试.md#版本声明)。

## 打开入口

两个入口打开同一个页面：

| 入口 | 行为 |
|---|---|
| 引导页入口 | 右侧栏「+」→「源代码管理」胶囊 |
| 会话头部图标 | 打开页面；已打开时聚焦 |

切换侧栏页或工作区再回来时，页面保留展开状态。

## 安装

```sh
dsh plugin --profile web add dsh-source-control
# 重启 dsh web；右侧栏「+」→ 引导页出现「源代码管理」，会话头部出现图标
```

## 开发

```sh
pnpm install
pnpm run test:docs   # 文档门禁
pnpm lint            # 静态检查
pnpm test            # 构建、重复代码门禁与单元测试
```

架构与构建约定见[代码结构](Docs/实现/代码结构.md)与[构建与测试](Docs/实现/构建与测试.md)。

## 许可

本项目自身代码为 MIT，见 [LICENSE](LICENSE)。
