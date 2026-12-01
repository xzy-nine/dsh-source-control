# Agent Note: 停下的操作按操作名中止，子模块按自己的声明逐层枚举

Status: implemented

## Problem

两处缺口都来自「只覆盖最常见的那个形态」。

中止入口只认合并：`merging` 由 `MERGE_HEAD` 判定，提交框据此显示「取消合并」。拣选、还原与变基停在冲突上时，git 写出的是 `CHERRY_PICK_HEAD`、`REVERT_HEAD` 与 `rebase-merge`，这三者都不产生 `MERGE_HEAD`，界面因此既没有中止入口，提示行也退回空：用户只能到终端执行 `--abort`。变基还有第二处：`rebase.backend=apply` 时它写在 `rebase-apply` 目录里，与 `git am` 共用同一目录名。

仓库树只把子模块列一层：`submodulesOf` 读完父仓库的 `.gitmodules` 就停，子模块的 `children` 恒为空。仓库内部自己声明的子模块因此完全不可见，层级也只表达「仓库的第一层子模块」。

## Decision

**判定收成「停下的操作」。** 快照字段由布尔 `merging` 换成 `operation: 'merge' | 'cherry-pick' | 'revert' | 'rebase' | null`，判定读 git 目录里的登记项，不起子进程：

- `rebase-merge` 或 `rebase-apply/rebasing` → `rebase`；
- `CHERRY_PICK_HEAD` → `cherry-pick`；
- `REVERT_HEAD` → `revert`；
- `MERGE_HEAD` → `merge`。

`rebase-apply` 单独存在时不算：`git am` 停在同一目录上但没有 `rebasing` 标记，把它当变基会让「取消变基」对一个不属于变基的状态发命令。判定顺序上变基优先，因为一次操作只登记一个入口。

**中止命令按操作名拼。** 路由命令 `abortMerge` 换成 `abortOperation`，参数是操作名，动作是 `git <操作> --abort`。四种操作的中止语义一致（工作区回到操作前），差别只在命令词；每个操作各写一个命令与各写一个分支函数都只是把同一张表拆成四份。

**主按钮只在合并期间让位。** `primaryActionOf` 与 `canSubmitOf` 仍收布尔，由调用点按 `operation === 'merge'` 折算：合并能靠提交结束（空信息即沿用 `MERGE_MSG`），拣选、还原与变基停下时提交只应用当前这一步，收尾由各自的 `--continue` 接着做，让位给提交反而会让「同步」这类与当前操作无关的入口消失。

**子模块逐层枚举，只读已检出的。** `submodulesOf` 对已检出的子模块用它自己的 `.gitmodules` 递归一层；未检出的止于自身一行。未检出的子模块没有工作树，磁盘上读不到它那份声明；要覆盖它必须起 git 读父仓库索引里的 gitlink，代价是多一层子进程，而那一行本来也没有可展开的内容。

**节点不再带层级字段。** `RepoNode.depth` 删除：仓库树的缩进由 `flattenVisible` 沿 `children` 现算，该字段只写不读，且与显示层级同名不同义——保留它会让「改它就能改缩进」成为错觉。递归层数另用一个只在 `submodulesOf` 内部传递的计数（`nesting`），与显示无关。

递归有上限（`MAX_SUBMODULE_NESTING`）：`.gitmodules` 是仓库内可改写的普通文件，声明互相指向或经符号链接形成的环会让递归不终止。

监视侧不变：每个已检出的子模块自身也是被监视的仓库（`api/repos.ts` 按可用节点收集路径），它声明的下一层由它自己的那份声明覆盖。

## Alternatives considered

**保留 `merging` 布尔，另加一个中止入口。** 否决：两种信息描述同一件事，判据会分叉（提示行按 `merging`、中止入口按新字段），而 `merging` 能表达的内容是 `operation` 的真子集。

**每种操作一条路由命令（`abortCherryPick` 等）。** 否决：四条命令的参数与失败处理完全相同，差别只是一个 git 子命令；命令名换成参数后，前端的入口与后端的处理都只剩一张表。

**拣选、还原与变基停下时也让位给提交按钮。** 否决：让位的前提是「提交能结束当前状态」，而这三者提交后仍停在操作里，主按钮的动作与它给人的承诺不一致。

**子模块递归时也展开未检出的。** 否决：声明只在工作树里，未检出时读不到；从父仓库索引补出声明要多起一层 git 子进程，而那些节点展开后也只有空行——它们连 `.git` 都没有。

**保留 `RepoNode.depth`，让数据层也带一份层级。** 否决：显示层的 `flattenVisible` 已按 `children` 算出层级，数据层的这一份没有任何读取方；两份同名不同义的层级只会让人以为改数据字段能改缩进。

**监视侧也递归读下一层的 `.gitmodules`。** 否决：已检出的子模块自身就是被监视仓库，重复读同一份声明只是把同一事实收两遍，还会让父仓库的句柄数随嵌套层数增长。

## Consequences

**收益**：拣选、还原与变基停在冲突上时界面给出对应的中止入口与提示行，不必切到终端；变基的两种后端都能识别，`git am` 不会误判。子模块能逐层展开，仓库内部的子模块结构与父仓库一致地可见。

**代价**：

- 快照多四次 `stat`（每次判定最多走到 `MERGE_HEAD` 那一步）。都是文件系统调用，不起子进程。
- 中止入口的文案随操作名变化，四种操作各有一套「取消…」措辞；新增一种停下状态要同时补文案表与判定。
- 子模块递归为每个已检出的子模块多读一次 `.gitmodules`；深层嵌套时枚举代价随层数线性增长。
- 未检出的子模块不展开，界面上「没有子模块」与「有但读不到」在视觉上一致。

## Testing

- `test/snapshot/snapshot.test.mjs`「操作状态：拣选、还原与变基停下都判出具体操作」：四种操作各自停下后 `operation` 的取值、拣选停下时 `operation` 不是 `merge`、以及 `abortOperation` 对三种非合并操作的中止结局；「apply 后端的变基与 git am 共用目录名，只认变基」锁定 `rebase-apply` 的两个分支。把 `REBASE_MARKERS` 里的 `rebase-apply/rebasing` 读成目录本身后，`git am` 那条断言转红。
- `test/repo/repo-submodule.test.mjs`「已检出的子模块按自己的声明列出嵌套子模块，未检出的止于自身」：嵌套节点的种类、路径与 `children`，以及未检出子模块的 `children` 为空。去掉 `children` 的递归后该断言转红。
- `test/tool/submit-state.test.mjs`、`test/diff/graph-state.test.mjs`、`test/state/*.test.mjs`：状态形状从 `merging` 改成 `operation` 后的合并与判据回归。
