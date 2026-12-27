# dsh-source-control

A [DeepSeek Harness](https://github.com/DeepSeek-ai/deepseek-harness) (dsh) plugin that adds a **Source Control page** to the built-in right sidebar: repositories, commit graph, changes, and commit box for the current session's workspace. Controls use DSH's own components.

[中文文档](README.md)

![Source Control page: repositories, changes, and commit graph](assets/panel-overview.svg)

<details>
<summary>Note for AI documentation maintainers</summary>

DSH displays this README as the plugin detail body. Do not create a DETAIL file or add a plugin catalog entry. Keep these visible strings in sync with [中文文档](README.md).

</details>

## Features

- **Commit graph**: a lane graph of commits and ref markers, with automatic paging, hover cards, in-place changed-file expansion, and right-click checkout, branch, and tag actions.
- **Changes and commits**: stage, discard, amend, or generate commit messages with AI. Drafts persist on the host.
- **Settings and tools**: settings are available both in a custom dialog and in the standard Host page under **Plugins → Source Control → Settings**. Agent tools (stage, unstage, generate and commit) are off by default and can be enabled in the profile's `cordis.patch.yml`.
- **Diff page**: side-by-side and unified views, word wrap, hunk actions, and merge-conflict resolution.
- **GitHub integration**: create and push repositories and open pull requests with the `gh` CLI; missing tools, sign-in, or scopes produce readable notices.
- **Remote protocols**: switch between HTTPS and SSH, checking local SSH status first.
- **Logs**: Android logcat threadtime format, one file per launch, grouped by day, kept 15 days with a 15 MB daily cap.
- **Feedback**: submit an issue from the settings **Feedback** tab or the repositories header, with optional redacted logs appended as comments.
- **Safety**: destructive actions ask for confirmation, failures appear in dialogs, and results appear as brief notices.

Full feature reference: [功能说明](Docs/功能/功能说明.md) (Chinese).

Data and network: local Git commands access the current repository; publishing, pushing, and pull requests use the GitHub CLI. Commit-message diffs go to the model configured under **Plugins → Source control → Settings** (auxiliary by default). Feedback logs are sent redacted to the GitHub issue.

## Compatibility

Requires DSH `0.4.0-alpha.1` through the `0.4.0` series (`>=0.4.0-alpha.1 <0.4.1-0`) and `@deepseek-ai/cordis` `>=4.2.2-alpha.3 <5`. Full version declarations and lockfile resolution: [构建与测试](Docs/实现/构建与测试.md#版本声明) (Chinese).

## Entry points

Two entries open the same page:

| Entry | Action |
|---|---|
| Guide entry | Right sidebar `+` → **Source control** capsule |
| Session header icon | Opens the page, or focuses the open one |

Switching pages or workspaces keeps the expanded state.

## Install

```sh
dsh plugin --profile web add dsh-source-control
# restart `dsh web`; the right sidebar `+` → guide shows Source control, and the session header gains an icon
```

## Development

```sh
pnpm install
pnpm run test:docs   # documentation gates
pnpm lint            # static checks
pnpm test            # build, duplication gate, and unit tests
```

Architecture and build conventions: [代码结构](Docs/实现/代码结构.md) and [构建与测试](Docs/实现/构建与测试.md) (Chinese).

## License

MIT. See [LICENSE](LICENSE).
