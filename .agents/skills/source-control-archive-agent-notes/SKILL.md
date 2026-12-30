---
name: source-control-archive-agent-notes
description: 用于新增、审计、精简、归档、恢复或评审 dsh-source-control 中的 Agent Note；检查每份新记录是否取代了活跃记录，删除仅涉小型 UI 与纯机械变更的记录，按未来决策价值为其他已实施记录分类，删除已不再阻止诱人谬误的 rejected 记录，并执行冻结的 archived/{kind} 与 manifest 规则。
---

<a id="archive-dsh-source-control-agent-notes"></a>

# 归档 dsh-source-control Agent Note

在不抹除仍能指导工作的历史的前提下压缩活跃决策语料。对每份记录做语义判断；字数和存续时间只是发现线索，从来不是归档判据。

<a id="read-the-contracts"></a>

## 阅读约定

分类前先读 [Agent Note 规则](../../notes/README.md)、[归档说明](../../notes/archived/AGENTS.md) 与适用的活跃生命周期说明。用当前代码、配置、包文档、生成目录、更新的 Agent Note 以及入站链接，判定某项理由是否仍然拥有或约束任何东西。

<a id="check-supersession-when-adding-a-note"></a>

## 新增记录时检查取代关系

起草前先套用[创建标准](../../notes/README.md#何时需要写一份)。每份新 Agent Note 都触发一次范围受限的审计，覆盖同一决策、机制或被否决备选方案的活跃记录。撰写新记录时逐项分类完全或部分取代：在同一 PR 中归档符合条件的已实施记录，保留并互相链接部分取代或独立有用的理由，否决过时提案，删除已不再阻止一种可能错误的 rejected 记录。当新记录吸收了全部独有命题时，套用 Agent Note 合并规则；不要把已知匹配推迟到后续语料审计。

<a id="classify-by-future-value"></a>

## 按未来价值分类

套用以下按生命周期区分的结论：

- **`implemented`——删除：** 删除仅描述小型 UI 调整或纯机械变更的整份记录，并修复或移除入站链接。局部 bug 修复、性能变更、新能力以及实质性的行为或归属决策，不会仅因已实施就符合条件。本条判据在保留/归档分类之前套用。
- **`implemented`——保留活跃：** 当记录的理由、备选方案、否定性保证、持久化/协议语义、归属边界、安全规则或重新引入条件仍可能指导未来变更时，保留该记录。判断决策本身，而非其实现机制：一次机械重命名或类型抽取仍可能记录下长期有效的命名、兼容或归属规则。长度无关。
- **`implemented`——归档：** 当一项实质历史决策已完整落地、不太可能再指导未来工作，但其历史理由仍值得保存时，归档它。符合直接删除判据的记录不得归档。
- **`proposed`——永不归档：** 仍在推进的提案保持活跃；若它已不值得推进，用诚实的理由将其转为 rejected，并满足 rejected 生命周期的格式。
- **`rejected`——仅作为护栏保留：** 只有当落败提案仍是一种诱人且有分量的错误，且记录解释了它为何落败时，才保留该否决。
- **`rejected`——删除：** 当被否决的想法已过时、被取代、不再可能发生，或不太可能阻止重新争论时，删除整份记录。修复或删除入站链接。

对照每个消费方，逐部分检查提案。未解决的部分保持 `proposed` 并记录其余部分为何被否决。当前测试或 README 只确立行为，可能并未说明某个被否决方案为何行不通；引用本身不构成保留理由。找出该理由约束的未来选择，对每份相关记录都如此。当某项当前规则已有维护中的归属方时，把引用改指向该归属方。封存前，确认没有活跃指令仍把归属指向该快照，或要求未来作者更新它。

不要为凑配额而归档。检查范围内每份记录，把同类分组在同一原则下分类，对边界情形作最佳判断，并把真正处于交界处的决策记录下来交给后续接手者。

<a id="calibrated-examples"></a>

## 经过校准的示例

这些示例设定了门槛；其中的字数说明篇幅不是判据。

删除此类已实施记录：仅描述小型 UI 调整或纯机械变更的记录，例如只改展示文案或只做重命名搬迁（当前活跃语料没有已确认符合删除条件的样本；遇到时按此判据删除，不归档）。

保留此类已实施记录：

- [host-capability-face](../../notes/implemented/architecture/2026-11-04-host-capability-face.md)：宿主能力面与进程树终止的跨平台边界仍约束未来接入；
- [test-execution-topology](../../notes/implemented/testing/2026-11-02-test-execution-topology.md)：测试并发与断言口径是长期测试策略。

对于 rejected 记录：

- [host-capability-non-adoption](../../notes/rejected/architecture/2026-11-04-host-capability-non-adoption.md)：逐项说明宿主能力为何在数据模型、作用域或生命周期上不对齐，仍能阻止反复重估。

<a id="archive-one-implemented-note"></a>

## 归档一份已实施记录

每份 Agent Note 是单个 `.md` 文件：归档移动这一个文件，不涉及对侧译本或伴随记录。

1. 先判断记录该归档（上述分类）。确定归档后运行 `pnpm run archive-agent-note -- .agents/notes/implemented/<kind>/<file>.md`：脚本把文件 `git mv` 到 `archived/<kind>/`（路径中有意不含 `implemented`），在 `Status: implemented` 紧下方插入归档日期行，并以 `--write` 重记封存哈希。
2. 脚本不改正文其余部分。既有标题标点与空行布局原样保留，不是归档的前提。
3. 不要翻译、重排、更新事实或修复记录内的链接。脚本结束时列出来自活跃文档的入站链接：把它们改指向当前权威，仅当有意引用历史快照时才改为归档路径，否则删除。绝不从归档记录向外校验或修复链接。
4. 运行 `pnpm run verify-archived-agent-notes` 与常规校验。

记录封印后，永不编辑、移动、翻译、重排或删除它。归档记录仍是有效的入站链接目标，但它们是历史快照，不是当前行为的权威。

<a id="validate-and-report"></a>

## 校验并汇报

运行归档校验器的聚焦测试、`pnpm run verify-archived-agent-notes`、`pnpm run test:docs`、`pnpm run lint` 与 `git diff --check`；额外证据按改动面选择。

汇报保留的活跃已实施记录、删除或归档的已实施记录、保留/删除的 rejected 记录、如有则被否决的 proposed 记录，以及每个真正处于交界处的案例及其字数与所选结论。不要声称归档记录的外向链接有效：归档校验器有意从不检查它们。
