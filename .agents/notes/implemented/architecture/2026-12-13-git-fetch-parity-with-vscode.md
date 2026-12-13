# Agent Note: git 取数对齐 VS Code 内建扩展

Status: implemented

## Problem

一次刷新、一次悬停、一次打开差异各自要起多少个 git 子进程，直接决定面板的等待时间：一次子进程的固定开销约 80ms，实测同一台机器上提交详情 122ms（三次子进程）、仓库配置 158ms、提交所属分支 126ms、单文件差异 161ms。VS Code 内建 git 扩展的取数形态是「一类事实一条命令」：`log({shortStats})` 一次拿到提交字段与改动，`fileSystemProvider` 每侧一次 `show`，`getRefs({contains})` 一次 `for-each-ref`。本插件此前把同一类事实拆成多条命令并行发出：并行只摊薄墙钟，不减少子进程总数与总 CPU，且每条命令各自走一次解析。

## Decision

### 一类事实一条命令

- **提交详情**：`git log -1 -z --format=<DETAILS_FORMAT> --raw --numstat --find-renames --diff-filter=AMDR --root -m --first-parent`。前 12 个 NUL 字段是详情字段，其后是 `--raw` 与 `--numstat` 交错记录（raw 段给状态字符与新旧路径，numstat 段给增删数）。解析在 `git-parse.ts` 的 `parseLogWithChanges`。合并提交取第一个父提交一侧，根提交取 `--root` 自身的全量新增，两者与原先的 `diff <hash>^ <hash>`、`diff-tree --root` 逐条相等。
- **仓库配置**：`git config --list -z --includes --show-scope`。输出按 `-z` 切成 NUL 字段，作用域自成一个字段、其后是 `键\n值`；git 按优先级从低到高输出，合并表顺序覆盖即以更近的作用域为准。解析在 `parseScopedConfigList`。
- **提交所属分支**：`git for-each-ref --contains <提交> --format=%(refname)%00%(refname:short)%00%(symref) refs/heads refs/remotes refs/tags`。本地取 `refs/heads/`，远程取 `refs/remotes/` 且符号引用为空（远程 HEAD 指向分支）。解析在 `parseContainingRefs`。
- **单文件两侧内容**：一次 `git cat-file --batch`，标准输入逐行给 `<引用>:<路径>`；对象不存在时 git 回答 `<查询> missing`，该侧按空处理。父提交的有无从同一次输入里的裸提交对象解析 `parent` 行得出（`parentCountOf`），不再先跑一条 `rev-parse`。合并视图的三个阶段、冲突两侧文本同样并进这一批（`batchContents`）。含换行或 NUL 的路径逐条改走 `cat-file -p`；该侧确实不存在时（路径不在该提交或索引里、索引阶段缺失、根提交上解析不出的父提交）按 `null`，其余失败抛错。

- **上游的完整引用**：`status --porcelain=v2 --branch` 只给短名，且 git 只在撞名时补 `heads/` 或 `remotes/` 前缀。本地分支本身可以叫 `heads/foo` 或 `remotes/origin/main`，因此前缀只用来多加候选、「整串就是分支名」这一种可能始终保留：`git-query.ts` 的 `upstreamCandidatesOf` 展开候选完整引用，`refHashesOf` 判存在性（松散引用与打包引用都读），恰好一个命中就直接用它；零个或多个命中说明短名判不出身份，退回一次 `for-each-ref --format=%(upstream)`。快照命令因此不再为上游引用各起一个子进程。

`runGit` 因此新增 `input` 选项；带标准输入的调用不进结果缓存、不与在途调用复用，因为缓存键只含参数。

### 差异页一次往返取全

`fileDiffContent` 的响应增 `hunkList`：工作区与暂存区作用域给出零上下文的补丁块表（分段暂存的块号来自那份补丁），其余作用域为 null。客户端删掉 `loadFileHunks` 的 effect，`fileHunks` 命令保留但不再被调用。

### 作废与取数同一趟往返

`loadCommits` 与 `loadWorkingTreeSnapshot` 增 `fresh` 参数。两者合同不同：`loadCommits` 的 `fresh` 让宿主在取数前作废该仓库的四层缓存（`invalidate.ts` 的 `invalidateAllCaches`），并接受 `resetScanBackoff` 决定是否顺带复位工具调用扫描的退避；`loadWorkingTreeSnapshot` 的 `fresh` 只清掉该仓库的不安全仓库登记，跳过快照缓存要另传 `noCache`。主动刷新与兜底轮询里单独的 `invalidateCache` 请求因此消失。

### 死路径清理

`loadWorkingTree` 命令删除：它与 `loadWorkingTreeSnapshot` 是同一次 `status` 的两套解析，生产客户端零调用，只被测试当作独立实现对照。对照断言改为与 `git status --porcelain -z` 的原始输出比对，被测解析层不参与推导。

## Choices made along the way

- `--diff-merges=first-parent` 需要 git ≥ 2.31，而 `-m --first-parent` 更早即已可用且输出一致，因此取后者。
- `cat-file --batch` 的字节数按 UTF-8 字节计，解析前把整份输出还原成字节再按偏移切片，多字节字符不会错位（`parseBatchContents`）。含换行或 NUL 的路径无法与其余查询同批，逐条用 `cat-file -p` 取；成批输出里出现 U+FFFD 时（原始字节不是合法 UTF-8，替换字符占三个字节）同样退回逐条读取。命令整体失败抛错，只有 git 明确回答目标缺失才按 `null`。
- 引用包含关系不取标签：提交所属分支只关心分支。远程 HEAD 以符号引用为空过滤，不另跑 `git remote` 比对远程名。

## Alternatives considered

**继续并行发多条命令。** 否决：并行只把墙钟压到最慢的那条，子进程总数、进程启动的 CPU 与各自一遍解析都在；而每条命令都要过一次仓库路径判定与日志。

**用 `--shortstat` 拿增删数。** 否决：`--shortstat` 只给全仓合计，不能按文件回填到改动列表；`--numstat` 与 `--raw` 可以同一次输出且逐条对应。

**逐侧 `git show`（VS Code 的做法）。** 否决：VS Code 一次只服务一个文件的一次读取，而差异页一次要两侧内容加父提交判定，三次子进程换一次即可。代价是解析要按字节切片，见上。

**在长驻进程里跑 `git cat-file --batch` 复用。** 否决：常驻进程要处理存活、失效与仓库切换，收益只在连续打开多个文件时出现，与现有「一次请求一批」的模型不同构。

**把 `invalidateCache` 从客户端删掉。** 否决：它仍服务「外部进程改了仓库、本进程没有任何写事件」的显式请求（面板刷新按钮之外的调用方），只是刷新路径不再需要单独发它。

## Consequences

**收益**（同一台机器、同一仓库、各 5 次取中位数）：提交详情 122ms → 41ms 与 3 进程 → 1；合并提交 195ms → 109ms；仓库配置 158ms → 38ms 与 3 → 1；提交所属分支 126ms → 42ms 与 4 → 1；单文件差异 161ms → 80ms 与 4 → 2（另加一次未合并探测）；常规刷新 3 进程 → 2（上游引用改由引用存在性判定）。差异页打开由两次往返降为一次，主动刷新由三次请求降为两次。

**代价**：

- 组合输出的解析耦合了 git 的输出形状：`--raw` 与 `--numstat` 的交错顺序、正文之后的换行前缀都要按实测形状处理，git 改版时首当其冲。锁住它的是 `test/api/api-commands.test.mjs` 与 `test/git/fetch-path.test.mjs` 里的 `commitDetails` 用例，覆盖普通提交、根提交与重命名三种形态：前者断言正文、改动列表非空与重命名的新旧路径，后者断言改动条数与进程数。工作区详情走 `getUncommittedDetails`（`status` 加两侧 `diff`），不经过这个组合解析器；贮藏详情只断言 `commitDetails` 非空，没有检查改动列表；`parseLogWithChanges` 本身没有独立的对照测试。
- `cat-file --batch` 的字节切片不能靠字符串长度，二进制文件的内容同样走这条路径（差异页在此之前已按 `binary` 标记跳过渲染）。
- `fresh` 让取数命令带上写语义（作废），命令分类上仍按只读处理：作废只影响本进程的缓存。
- `loadWorkingTree` 删除后，客户端只有一条读工作区的路径，快照解析成为唯一实现，其对照只能靠 `git status` 的原始输出。

## Testing

- `test/git/git-parse.test.mjs`：`parseScopedConfigList` 的作用域分流与覆盖顺序（`local` 只收 `local`，`worktree` 只进合并表）。
- `test/api/api-commands.test.mjs` 与 `test/git/fetch-path.test.mjs`：`commitDetails` 在普通、根与重命名三种形态下返回详情字段与改动列表，后者另有改动条数与进程数断言。工作区详情由 `getUncommittedDetails` 单独生成，贮藏详情只断言非空；`parseLogWithChanges` 没有独立的对照测试。
- `test/git/fetch-path.test.mjs`：提交详情 1 进程、仓库配置 1 进程、所属分支 1 进程、单文件差异 3 进程（含未合并探测）；把任一实现改回逐条命令即变红。
- `test/api/file-diff-content.test.mjs`：根提交不再起 `show`，旧侧空、hunk 仍在。
- `test/refresh/refresh-contract.test.mjs`：主动刷新不再发 `invalidateCache`，`loadCommits` 带 `fresh`；对账刷新两者都不带。
- `test/snapshot/snapshot.test.mjs`、`snapshot-stash.test.mjs`、`test/refresh/refresh-verify.test.mjs`：快照条目与 `git status --porcelain -z` 的独立推导逐条相等。
- `test/snapshot/snapshot.test.mjs` 与 `test/state/status-snapshot.test.mjs` 覆盖远程跟踪引用与本地分支上游两种情形：候选只剩一个命中时不起 `for-each-ref`；`remotes/` 前缀既可能是远程跟踪引用也可能是本地分支名，两种都按存在性判定。
- `scripts/bench-git-info.mjs` 增提交详情、仓库配置、单文件差异三个场景。

## Related

[取数性能与缓存分层](2026-10-28-fetch-performance-and-cache-layers.md) 与[刷新成本度量与抓取退避](2026-11-02-refresh-cost-and-backoff.md) 拥有缓存分层与刷新节拍；本记录拥有「一次取数起几条命令」这一层，并取代后者「差异旧侧先问父提交」一节的做法：父提交的有无改由 `cat-file --batch` 的同批回答给出。[第二轮余量](../../proposed/architecture/2026-10-28-fetch-performance-round-two.md) 的 R4（首屏远程信息读配置文件）以本记录的 `--show-scope` 单次读取落地，该提案其余候选项仍未实施。
