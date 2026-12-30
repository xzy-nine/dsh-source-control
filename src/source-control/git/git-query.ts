/**
 * 宿主侧 git 查询层：读取仓库信息、提交图、提交详情、标签详情与工作区状态。
 *
 * 只读仓库，不修改引用与文件；git 的失败一律写进返回值的 `error` 字段，不向调用方抛错。
 * 命令输出交给 `git-parse.ts` 的纯解析函数，执行与错误处理复用 `git-exec.ts`。
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { gitOrThrow, runGit } from '../git-exec.js';
import { STATUS_LIMIT, forEachStatusRecord, parseStatusSnapshot } from './status-parse.js';
import type { WorkingTreeEntry, WorkingTreeSnapshot } from './status-parse.js';
import { pickByDepth } from './depth-limit.js';
import { conflictKindOfPair } from '../../shared/conflict-kind.js';
import { errorText } from '../../shared/error-text.js';
import { readHeadRef } from './worktree-branches.js';
import { refHashesOf, repoGitDir, repoHead, repoLayout } from './repo-facts.js';
import type { RepoOperation } from '../../shared/repo-operation.js';
import type { HeadRef } from './worktree-branches.js';
import {
	assembleCommits, generateFileChanges, parseLog, parseLogWithChanges, parseNameStatus, parseScopedConfigList,
	parseNumStat, parseRefsAndBranches, parseStashReflog, refsFromDecorations,
	DETAILS_FORMAT, LOG_FORMAT, REF_BRANCH_FORMAT, STASH_FORMAT, UNCOMMITTED,
} from './git-parse.js';
import type { DiffNameStatusRecord, DiffNumStatRecord, LogRecord, LogWithChanges, RefData, RefsAndBranches, ScopedConfigs, StatusFiles } from './git-parse.js';
import type {
	BranchBase, CommitComparisonData, CommitData, CommitDetails, CommitDetailsData, CommitOrdering, CommitStash, ErrorInfo,
	FileChange, RefSummary, RepoConfig, RepoConfigBranch, RepoConfigData, RepoInfo, SettingsRemote, StashEntry,
} from './git-types.js';

/**
 * 包装一次成功的提交详情读取。
 *
 * @param details - 提交详情。
 * @returns 带 `error: null` 的读取结果。
 */
function detailsOk(details: CommitDetails): CommitDetailsData {
	return { commitDetails: details, error: null };
}

/**
 * 包装一次失败的提交详情读取。
 *
 * @param error - 捕获到的失败值。
 * @returns `commitDetails` 为 null、带错误文本的读取结果。
 */
function detailsError(error: unknown): CommitDetailsData {
	return { commitDetails: null, error: errorText(error) };
}

/**
 * 把按行输出的命令结果切成去空白后的非空行。
 *
 * @param stdout - git 的标准输出。
 * @returns 非空行。
 */
function trimmedLinesOf(stdout: string): string[] {
	return stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

/**
 * 一次提交详情（或提交对比）里列出的改动文件上限。
 *
 * 改动数量达到这个量级时，响应载荷与客户端的行列表都随条目数线性增长。超出时按完整深度
 * 保留：浅层的改动优先留下，更深的整层丢弃，因此界面看到的仍是一棵尽量完整的树。
 */
export const DETAIL_FILE_LIMIT = 1000;

/**
 * 按上限截断改动文件列表：浅层路径优先保留。
 *
 * @param fileChanges - 完整的改动列表。
 * @returns 截断后的列表与是否截断。
 */
function capFileChanges(fileChanges: FileChange[]): { fileChanges: FileChange[]; truncated: boolean } {
	return fileChanges.length > DETAIL_FILE_LIMIT
		? { fileChanges: pickByDepth(fileChanges, DETAIL_FILE_LIMIT, (change) => change.newFilePath), truncated: true }
		: { fileChanges, truncated: false };
}

/**
 * 把未跟踪 / 已删除路径的截断标记并入改动列表的截断标记。
 *
 * @param capped - 改动列表与它自身的截断标记。
 * @param status - 本轮用于叠加未跟踪 / 已删除路径的读取结果；不需要时为 null。
 * @returns 合并后的改动列表与截断标记。
 */
function withStatusTruncation(
	capped: { fileChanges: FileChange[]; truncated: boolean },
	status: StatusFilesResult | null,
): { fileChanges: FileChange[]; truncated: boolean } {
	return capped.truncated || status?.truncated === true ? { ...capped, truncated: true } : capped;
}

/** 差异记录的类型过滤集。 */
const DIFF_FILTER = 'AMDR';

/**
 * 读取仓库的分支、远程与贮藏概览。
 *
 * @param repo - 仓库路径。
 * @param showRemoteBranches - 是否列出远程分支。
 * @param showStashes - 是否列出贮藏。
 * @param hideRemotes - 要隐藏的远程名。
 * @returns 仓库信息；任一读取失败时各列表为空且 `error` 为错误文本。
 */
export async function getRepoInfo(
	repo: string, showRemoteBranches: boolean, showStashes: boolean, hideRemotes: readonly string[],
): Promise<RepoInfo> {
	try {
		/* 三路互不依赖，同批取：串行要等三个子进程依次结束，并行只等最慢的一个。 */
		const [branchData, configs, stashes] = await Promise.all([
			getRefsAndBranches(repo, showRemoteBranches, hideRemotes),
			readConfigScoped(repo).then((scoped) => scoped.merged),
			showStashes ? getStashes(repo) : Promise.resolve<StashEntry[]>([]),
		]);
		/* 远程名多数可从配置派生；配置里没有任何远程时才回退读取。 */
		const configured = remoteNamesFromConfig(configs);
		const remoteNames = configured ?? await getRemoteNames(repo);
		return {
			branches: branchData.branches,
			head: branchData.branch,
			remotes: remoteNames.map((name): SettingsRemote => ({
				name,
				url: configs[`remote.${name}.url`] ?? null,
				pushUrl: configs[`remote.${name}.pushurl`] ?? null,
			})),
			stashes,
			error: null,
		};
	} catch (error) {
		return { branches: [], head: null, remotes: [], stashes: [], error: errorText(error) };
	}
}

/**
 * 从配置键值对派生远程名。
 *
 * 键形如 `remote.<name>.<子键>`，子键可以是 `url`、`pushurl`、`fetch` 等任意一种；名称取最后一个
 * 点之前的部分，因此名称本身含点时同样解析正确。只要某个远程在配置里出现过任意一个子键就计入，
 * 不因别的远程有 `url` 而漏掉只有 `fetch` 的远程。
 *
 * @param configs - `git config --list` 的键值对。
 * @returns 升序去重的远程名；配置里没有任何 `remote.<name>.<子键>` 时为 null。
 */
function remoteNamesFromConfig(configs: Record<string, string>): string[] | null {
	const names = new Set<string>();
	for (const key of Object.keys(configs)) {
		const match = /^remote\.(.+)\./.exec(key);
		if (match === null) continue;
		const name = match[1];
		if (name !== '') names.add(name);
	}
	return names.size === 0 ? null : [...names].sort();
}

/** 一次提交图取数与日志取数共用的取数参数。 */
interface LogQuery {
	/** 要显示的提交起点；null 表示全部（`--branches` 等）。 */
	readonly branches: readonly string[] | null;
	/** 本页要显示的提交数上限。 */
	readonly num: number;
	/** 是否包含仅被标签引用的提交。 */
	readonly includeTags: boolean;
	/** 是否包含远程分支，并按 {@link remotes} 与 {@link hideRemotes} 过滤。 */
	readonly includeRemotes: boolean;
	/** 是否包含仅被 reflog 提及的提交。 */
	readonly includeCommitsMentionedByReflogs: boolean;
	/** 是否只沿第一父提交回溯。 */
	readonly onlyFollowFirstParent: boolean;
	/** 提交排序方式。 */
	readonly ordering: CommitOrdering;
	/** 已知远程名，用于远程分支过滤；可直接给出，也可给一个 promise。 */
	readonly remotes: readonly string[] | Promise<readonly string[]>;
	/** 要隐藏的远程名。 */
	readonly hideRemotes: readonly string[];
	/** 仓库中的贮藏；其基提交一并作为取数起点。 */
	readonly stashes: readonly StashEntry[];
	/** 从起点跳过的提交数；双向分页都按绝对偏移取用。 */
	readonly skip: number;
}

/**
 * 读取提交图。
 *
 * 日志按 `num + 1` 条取回：多出的一条是「是否还有更多」的哨兵，由 {@link assembleCommits}
 * 丢弃并置 `moreCommitsAvailable`。未提交变更以哈希为 `*` 的伪提交排在最前；贮藏插入到
 * 其基提交之前。
 *
 * @param repo - 仓库路径。
 * @param query - 取数参数。
 * @param head - 当前 HEAD 指向的提交哈希；`HEAD` 文件由调用方读取，本函数不重复读。
 * @returns 提交图；读取失败时为空图且 `error` 为错误文本。
 */
export async function getCommits(
	repo: string,
	query: LogQuery,
	head: string | null = null,
): Promise<CommitData> {
	const { stashes, skip, num, remotes, hideRemotes, includeTags, includeRemotes } = query;
	try {
		/*
		 * 引用标记来自 `git log` 的装饰（`--decorate=full` 的 `%D`），不单独枚举引用：
		 * 同一次日志已经带出窗口内提交上的全部分支、标签与远程分支。
		 *
		 * 远程名可能与仓库信息同批取，标注要用它，因此这里才等它落地；日志与它并行。
		 */
		// 多取一条作哨兵：够不够一页由它决定是否还有更多。
		const logSource = getLog(repo, { ...query, num: num + 1 });
		const [records, remoteNames] = await Promise.all([logSource, remotes]);
		const refs: RefData = { ...refsFromDecorations(records, hideRemotes, includeRemotes), head };
		return { ...assembleCommits(records, refs, stashes, remoteNames, includeTags, num, skip), error: null };
	} catch (error) {
		return { commits: [], head: null, tags: [], moreCommitsAvailable: false, nextSkip: skip, error: errorText(error) };
	}
}

/**
 * 读取设置面板使用的仓库配置。
 *
 * 仓库路径为空时读取全局配置，不依赖任何仓库。
 *
 * @param repo - 仓库路径；空串表示只读全局配置。
 * @param remotes - 已知远程名。
 * @returns 仓库配置；读取失败时 `config` 为 null 且 `error` 为错误文本。
 */
export async function getConfig(repo: string, remotes: readonly string[]): Promise<RepoConfigData> {
	try {
		const { merged: consolidated, local, global } = await readConfigScoped(repo);

		const branches: Record<string, RepoConfigBranch> = {};
		for (const key of Object.keys(local)) {
			if (!key.startsWith('branch.')) continue;
			if (key.endsWith('.remote')) {
				const branchName = key.slice('branch.'.length, -'.remote'.length);
				branches[branchName] = { pushRemote: branches[branchName]?.pushRemote ?? null, remote: local[key] };
			} else if (key.endsWith('.pushremote')) {
				const branchName = key.slice('branch.'.length, -'.pushremote'.length);
				branches[branchName] = { pushRemote: local[key], remote: branches[branchName]?.remote ?? null };
			}
		}

		const config: RepoConfig = {
			branches,
			diffTool: consolidated['diff.tool'] ?? null,
			guiDiffTool: consolidated['diff.guitool'] ?? null,
			pushDefault: consolidated['remote.pushdefault'] ?? null,
			remotes: remotes.map((name): SettingsRemote => ({
				name,
				url: local[`remote.${name}.url`] ?? null,
				pushUrl: local[`remote.${name}.pushurl`] ?? null,
			})),
			user: {
				name: { local: local['user.name'] ?? null, global: global['user.name'] ?? null },
				email: { local: local['user.email'] ?? null, global: global['user.email'] ?? null },
			},
		};
		return { config, error: null };
	} catch (error) {
		return { config: null, error: errorText(error) };
	}
}

/**
 * 读取一次提交的详情。
 *
 * 差异以第一个父提交为基准，因此合并提交也按单侧差异列出改动文件；根提交没有父提交，
 * 差异基准取提交自身。父提交的有无从提交自身解析，不取信调用方传入的布尔值。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希。
 * @param _hasParents - 已废弃，保留以兼容旧客户端；父提交的有无从提交自身解析。
 * @returns 提交详情；读取失败时 `commitDetails` 为 null 且 `error` 为错误文本。
 */
export async function getCommitDetails(repo: string, commitHash: string, _hasParents: boolean): Promise<CommitDetailsData> {
	try {
		// 详情字段与改动由同一次 `git log` 给出：分开取要跑三次子进程。
		const parsed = await getLogWithChanges(repo, commitHash);
		if (parsed === null) throw new Error('无法解析提交详情');
		return detailsOk({ ...parsed.base, ...capFileChanges(generateFileChanges(parsed.nameStatus, parsed.numStat, null)) });
	} catch (error) {
		return detailsError(error);
	}
}

/**
 * 读取一次贮藏的详情。
 *
 * 差异以贮藏的基提交为基准；贮藏的未跟踪文件提交以 `diff-tree --root` 单独取新增文件，
 * 并标记为 `U`。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 贮藏提交哈希。
 * @param stash - 贮藏的标记信息。
 * @returns 提交详情；读取失败时 `commitDetails` 为 null 且 `error` 为错误文本。
 */
export async function getStashDetails(repo: string, commitHash: string, stash: CommitStash): Promise<CommitDetailsData> {
	try {
		/*
		 * 贮藏提交的三个父提交依次是基提交、索引侧与未跟踪文件提交；取数按第一个父提交作
		 * 基准，与 `-m --first-parent` 的合并口径一致。
		 */
		const untracked = stash.untrackedFilesHash;
		const [parsed, untrackedNameStatus, untrackedNumStat] = await Promise.all([
			getLogWithChanges(repo, commitHash),
			untracked === null ? Promise.resolve<DiffNameStatusRecord[]>([]) : getDiffNameStatus(repo, untracked, untracked),
			untracked === null ? Promise.resolve<DiffNumStatRecord[]>([]) : getDiffNumStat(repo, untracked, untracked),
		]);
		if (parsed === null) throw new Error('无法解析提交详情');

		const fileChanges = generateFileChanges(parsed.nameStatus, parsed.numStat, null);
		if (untracked !== null) {
			for (const change of generateFileChanges(untrackedNameStatus, untrackedNumStat, null)) {
				if (change.type === 'A') fileChanges.push({ ...change, type: 'U' });
			}
		}
		return detailsOk({ ...parsed.base, ...capFileChanges(fileChanges) });
	} catch (error) {
		return detailsError(error);
	}
}

/**
 * 读取工作区未提交变更的详情。
 *
 * 差异以 HEAD 为基准、终到工作区，并叠加未跟踪与已删除的路径；提交字段取伪提交的占位值。
 *
 * @param repo - 仓库路径。
 * @returns 提交详情；读取失败时 `commitDetails` 为 null 且 `error` 为错误文本。
 */
export async function getUncommittedDetails(repo: string): Promise<CommitDetailsData> {
	try {
		const [nameStatus, numStat, status] = await Promise.all([
			getDiffNameStatus(repo, 'HEAD', ''),
			getDiffNumStat(repo, 'HEAD', ''),
			getStatus(repo),
		]);
		return detailsOk({
			hash: UNCOMMITTED, parents: [],
			author: '', authorEmail: '', authorDate: 0,
			committer: '', committerEmail: '', committerDate: 0, signature: null,
			body: '', ...withStatusTruncation(capFileChanges(generateFileChanges(nameStatus, numStat, status)), status),
		});
	} catch (error) {
		return { commitDetails: null, error: errorText(error) };
	}
}

/**
 * 读取两个修订之间的改动。
 *
 * @param repo - 仓库路径。
 * @param fromHash - 基准修订。
 * @param toHash - 目标修订；`*` 表示工作区。
 * @returns 改动列表；读取失败时为空列表且 `error` 为错误文本。
 */
export async function getCommitComparison(repo: string, fromHash: string, toHash: string): Promise<CommitComparisonData> {
	try {
		const target = toHash === UNCOMMITTED ? '' : toHash;
		const [nameStatus, numStat, status] = await Promise.all([
			getDiffNameStatus(repo, fromHash, target),
			getDiffNumStat(repo, fromHash, target),
			toHash === UNCOMMITTED ? getStatus(repo) : Promise.resolve(null),
		]);
		return { ...withStatusTruncation(capFileChanges(generateFileChanges(nameStatus, numStat, status)), status), error: null };
	} catch (error) {
		return { fileChanges: [], truncated: false, error: errorText(error) };
	}
}


/**
 * 读取仓库中的贮藏。
 *
 * 先按文件系统判定 `logs/refs/stash` 是否存在：不存在时仓库必然没有贮藏，直接返回空列表，
 * 不起子进程。存在时才按 reflog 枚举。
 *
 * @param repo - 仓库路径。
 * @returns 贮藏列表；`refs/stash` 不存在时为空列表。
 */
export async function getStashes(repo: string): Promise<StashEntry[]> {
	const layout = await repoLayout(repo);
	if (layout === null || !(await stashLogExists(layout.commonDir))) return [];
	const result = await runGit(['reflog', '-z', `--format=${STASH_FORMAT}`, 'refs/stash', '--'], repo);
	/* 仓库没有贮藏时 git 以非零退出。 */
	if (result.code !== 0) return [];
	return parseStashReflog(result.stdout);
}

/**
 * 判定 git 公共目录下是否存在贮藏的 reflog 文件。
 *
 * @param commonDir - git 公共目录的绝对路径。
 * @returns `logs/refs/stash` 是否为常规文件。
 */
async function stashLogExists(commonDir: string): Promise<boolean> {
	try {
		return (await stat(join(commonDir, 'logs', 'refs', 'stash'))).isFile();
	} catch {
		return false;
	}
}

/** 工作区中已删除与未跟踪的路径，以及是否因上限而截断。 */
export interface StatusFilesResult extends StatusFiles {
	/** 是否还有未列出的已删除 / 未跟踪路径。 */
	readonly truncated: boolean;
}

/**
 * 读取工作区中已删除与未跟踪的路径。
 *
 * 只收集 `limit` 条：详情列表本就按上限截断，超大工作区因此不必先攒出几十万条路径。
 * 记录扫描另有上限（同快照的条目上限），到上限即按截断处理。
 *
 * @param repo - 仓库路径。
 * @param limit - 最多收集的路径数。
 * @returns 已删除与未跟踪的路径列表与截断标记。
 */
export async function getStatus(repo: string, limit = DETAIL_FILE_LIMIT): Promise<StatusFilesResult> {
	const stdout = await gitOrThrow(['status', '-s', '--untracked-files=all', '--porcelain', '-z'], repo);
	// 这里两列都要看 R/C：与快照解析的判据不同，故显式打开工作区列。
	const matched: WorkingTreeEntry[] = [];
	forEachStatusRecord(stdout, STATUS_LIMIT, (record) => {
		const isDeleted = record.index === 'D' || record.worktree === 'D';
		const isUntracked = record.index === '?' || record.worktree === '?';
		if (!isDeleted && !isUntracked) return;
		matched.push({ path: record.path, origPath: record.origPath, index: record.index, worktree: record.worktree, unmerged: conflictKindOfPair(record.index, record.worktree) !== null });
	}, true);
	// 上限按完整深度取：浅层路径优先保留，与快照的截断规则一致。
	const truncated = matched.length > limit;
	const kept = truncated ? pickByDepth(matched, limit, (entry) => entry.path) : matched;
	const deleted = kept.filter((entry) => entry.index === 'D' || entry.worktree === 'D').map((entry) => entry.path);
	const untracked = kept.filter((entry) => entry.index !== 'D' && entry.worktree !== 'D').map((entry) => entry.path);
	return { deleted, untracked, truncated };
}

/** 工作区快照的读取结果：条目、分支与上游关系，或错误文本。 */
export interface WorkingTreeSnapshotData extends WorkingTreeSnapshot {
	/**
	 * 上游的完整引用，如 `refs/remotes/origin/main` 或 `refs/heads/localbase`；无上游时为 null。
	 *
	 * 由本层按分支名另查 `%(upstream)` 得到：解析层的 `branch.upstream` 只有短名，
	 * 判定不出上游是本地分支还是远程跟踪引用。
	 */
	readonly upstreamRef: string | null;
	readonly error: ErrorInfo;
}

/**
 * 没有仓库或读不出工作区时的空快照。
 *
 * 非仓库路径与读取失败共用同一份形状：两者都没有条目，区别只在 `error` 是否为 null。
 *
 * @param error - 失败文本；读取成功或路径不是仓库时为 null。
 * @returns 空快照。
 */
export function emptySnapshot(error: ErrorInfo): WorkingTreeSnapshotData {
	return {
		entries: [], head: null, branch: null, upstream: null, upstreamRaw: null, upstreamRef: null, ahead: 0, behind: 0,
		operation: null, truncated: false, error,
	};
}

/**
 * git 在操作停下时写进 git 目录的登记项。
 *
 * 变基按两种后端各写一个目录：`rebase-merge` 是本仓库使用的默认后端，`rebase-apply` 由
 * `rebase.backend` 配置选择，后者与 `git am` 共用同一目录名，只有其中的 `rebasing` 标记
 * 表示这是一次变基。
 */
const REBASE_MARKERS: readonly string[] = ['rebase-merge', 'rebase-apply/rebasing'];

/**
 * 判定工作区里是否有停下等待收尾的操作。
 *
 * 只读 git 目录下的登记文件，不起子进程：位置由仓库事实层（`repo-facts.ts`）给出，链接
 * 工作树与子模块各自的 git 目录因此同样正确。一次操作只登记一个入口，判定按变基优先：
 * `rebase-apply` 与 `git am` 共用同一目录名，变基命中时其它登记项不参与判定。
 *
 * @param repo - 仓库路径。
 * @returns 进行中的操作；没有时为 null。
 */
async function operationInProgress(repo: string): Promise<RepoOperation | null> {
	const gitDir = await repoGitDir(repo);
	if (gitDir === null) return null;
	const kindOf = async (name: string): Promise<'absent' | 'file' | 'directory'> => {
		try {
			const info = await stat(join(gitDir, name));
			return info.isDirectory() ? 'directory' : 'file';
		} catch {
			return 'absent';
		}
	};
	for (const marker of REBASE_MARKERS) {
		if (await kindOf(marker) !== 'absent') return 'rebase';
	}
	if (await kindOf('CHERRY_PICK_HEAD') === 'file') return 'cherry-pick';
	if (await kindOf('REVERT_HEAD') === 'file') return 'revert';
	return await kindOf('MERGE_HEAD') === 'file' ? 'merge' : null;
}

/**
 * 由 `status` 给出的上游短名推出可能的完整引用。
 *
 * git 打印短名时会在撞名处补前缀：本地分支上游写成 `heads/<名>`，远程跟踪引用写成
 * `remotes/<名>`。前缀只用来多加候选，不能当种类：本地分支本身也可以叫 `heads/foo` 或
 * `remotes/origin/main`，因此「整串就是分支名」这一种可能始终保留。
 *
 * @param upstream - `status` 给出的上游短名。
 * @returns 去重后的候选完整引用。
 */
function upstreamCandidatesOf(upstream: string): string[] {
	/*
	 * 前缀只用来收窄候选，不能当成种类：本地分支本身就可以叫 `heads/foo` 或 `remotes/origin/main`，
	 * 因此每个带前缀的名字都要保留「整串就是分支名」这一种可能。
	 */
	const candidates = [`refs/remotes/${upstream}`, `refs/heads/${upstream}`, `refs/tags/${upstream}`];
	for (const [prefix, namespace] of [['heads/', 'refs/heads/'], ['remotes/', 'refs/remotes/'], ['tags/', 'refs/tags/']] as const) {
		if (!upstream.startsWith(prefix)) continue;
		candidates.push(`${namespace}${upstream.slice(prefix.length)}`);
		// `remotes/` 前缀同样可能指本地分支，两种命名空间都要留。
		if (prefix === 'remotes/') candidates.push(`refs/heads/${upstream}`);
	}
	return [...new Set(candidates)];
}

/**
 * 读取一个分支上游的完整引用。
 *
 * `git status` 的 `branch.upstream` 只有短名，而短名同时可能是远程跟踪引用与本地分支名
 * （本地分支上游时同样只是分支名）。候选里恰好一个引用存在时直接用它，因此不必起子进程；
 * 零个或多个命中说明短名判不出身份，交由 `%(upstream)` 给出权威值。
 *
 * @param repo - 仓库路径。
 * @param branch - 当前分支名；分离头指针或不分支时为 null。
 * @param upstreamRaw - `status` 给出的上游短名原文；无上游时为 null。
 * @returns 完整上游引用；无上游或读不到时为 null。
 */
async function upstreamRefOf(repo: string, branch: string | null, upstreamRaw: string | null): Promise<string | null> {
	if (branch === null || branch === '' || upstreamRaw === null) return null;
	const candidates = upstreamCandidatesOf(upstreamRaw);
	const existing = await refHashesOf(repo, candidates);
	const found = candidates.filter((name) => existing.has(name));
	if (found.length === 1) return found[0] ?? null;
	/*
	 * 零个或多个命中都退回权威查询：零个说明短名与任何候选都对不上（引用被删、名字带本层没料到的
	 * 前缀），此时按 `null` 返回会让自动筛选丢掉上游起点。
	 */
	const result = await runGit([
		'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`,
	], repo);
	if (result.code !== 0) return null;
	const value = result.stdout.trim();
	return value === '' ? null : value;
}

/**
 * 读取工作区快照：变更条目与当前分支的上游关系。
 *
 * 两条信息来自同一次 `git status --porcelain=v2 --branch -z -uall`：面板进入仓库与写操作后的
 * 对账都同时需要它们，分两次读会各起一个子进程，且两次输出之间工作区可能已经变化。
 *
 * 合并状态另起一次 `rev-parse --verify MERGE_HEAD`：它不在 status 输出里，且无法由 unmerged
 * 记录完整判定（`--no-commit` 的无冲突合并没有 unmerged 记录）。
 *
 * @param repo - 仓库路径。
 * @returns 快照；读取失败时条目为空、分支为 null 且 `error` 为错误文本。
 */
export async function getWorkingTreeSnapshot(repo: string): Promise<WorkingTreeSnapshotData> {
	try {
		const [stdout, operation] = await Promise.all([
			gitOrThrow(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], repo),
			operationInProgress(repo),
		]);
		const snapshot = parseStatusSnapshot(stdout);
		// 完整引用另起一次权威查询：status 只给短名，判定不出上游是本地还是远程分支。
		const upstreamRef = await upstreamRefOf(repo, snapshot.branch, snapshot.upstreamRaw);
		return {
			entries: snapshot.entries.sort((left, right) => left.path.localeCompare(right.path)),
			head: snapshot.head,
			branch: snapshot.branch,
			upstream: snapshot.upstream,
			upstreamRaw: snapshot.upstreamRaw,
			upstreamRef,
			ahead: snapshot.ahead,
			behind: snapshot.behind,
			operation,
			truncated: snapshot.truncated,
			error: null,
		};
	} catch (error) {
		return emptySnapshot(errorText(error));
	}
}

/**
 * 读取包含指定路径的仓库根目录。
 *
 * 路径不存在或不在仓库内时返回 null；子进程本身无法启动（如路径不存在）同样返回 null。
 *
 * @param pathOfPotentialRepo - 可能是仓库或仓库内子目录的路径。
 * @returns 仓库根目录的绝对路径；该路径不在仓库内时为 null。
 */
export async function repoRoot(pathOfPotentialRepo: string): Promise<string | null> {
	try {
		const result = await runGit(['rev-parse', '--show-toplevel'], pathOfPotentialRepo);
		if (result.code !== 0) return null;
		const root = result.stdout.trim();
		return root === '' ? null : root;
	} catch {
		return null;
	}
}

/**
 * 一次读取仓库配置，并按来源拆成合并表、本地表与全局表。
 *
 * 分三次读（合并、`--local`、`--global`）要跑三个子进程，`--show-scope` 一次即可给出
 * 每条记录的作用域，按作用域分流与分次读取等价。
 *
 * 仓库路径为空时以用户主目录为工作目录读取全局配置，不依赖任何仓库；读取绕过短时只读缓存，
 * 全局配置写入后立即读到当前值。
 *
 * @param repo - 仓库路径；空串表示只读全局配置。
 * @returns 三种视图；配置文件不存在时三者都为空对象。
 */
async function readConfigScoped(repo: string): Promise<ScopedConfigs> {
	const globalOnly = repo === '';
	const result = await runGit(
		['config', '--list', '-z', '--includes', '--show-scope'],
		globalOnly ? homedir() : repo,
		globalOnly ? { noCache: true, globalConfigWrite: true } : { noCache: true },
	);
	if (result.code !== 0) {
		/* 配置文件缺失时 git 报 `unable to read config file`。 */
		if (result.stderr.includes('unable to read config file')) return { merged: {}, local: {}, global: {} };
		throw new Error(result.stderr.trim() || result.stdout.trim() || 'git config 执行失败');
	}
	const parsed = parseScopedConfigList(result.stdout);
	if (!globalOnly) return parsed;
	return { merged: parsed.global, local: {}, global: parsed.global };
}

/**
 * 构造引用枚举的公共参数。
 *
 * 引用集合与分支列表读的是同一批引用，起点固定为 `refs/heads` 与 `refs/tags`，远程分支按开关追加。
 *
 * @param format - `--format` 的格式串。
 * @param showRemoteBranches - 是否包含远程分支。
 * @returns git 参数数组。
 */
function forEachRefArgs(format: string, showRemoteBranches: boolean): string[] {
	const args = ['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/tags'];
	if (showRemoteBranches) args.push('refs/remotes');
	return args;
}

/**
 * 一次枚举取回引用原始输出与 `HEAD` 文件内容。
 *
 * 两者互不依赖，同批发出；`head` 由 `HEAD` 文件解析得到，不起 `git rev-parse`。
 *
 * @param args - git 参数数组。
 * @param repo - 仓库路径。
 * @returns 引用枚举的标准输出与 `HEAD` 的解析结果。
 */
async function readRefsRaw(args: readonly string[], repo: string): Promise<{ stdout: string; headRef: HeadRef | null }> {
	const [stdout, headRef] = await Promise.all([
		gitOrThrow(args, repo),
		readHeadRef(repo),
	]);
	return { stdout, headRef };
}

/**
 * 一次枚举读取引用集合与分支列表。
 *
 * 提交图与仓库信息读的是同一批引用，只是取值不同；一次 `for-each-ref` 同时得到两者，首屏因此
 * 少起一个子进程。`head` 不在这份输出里，由 `HEAD` 文件补入，不起 `git rev-parse`。
 *
 * @param repo - 仓库路径。
 * @param showRemoteBranches - 是否包含远程分支。
 * @param hideRemotes - 要隐藏的远程名。
 * @returns 引用集合（`head` 已补入）、分支名列表与当前分支名。
 */
export async function getRefsAndBranches(repo: string, showRemoteBranches: boolean, hideRemotes: readonly string[]): Promise<RefsAndBranches> {
	const { stdout, headRef } = await readRefsRaw(forEachRefArgs(REF_BRANCH_FORMAT, showRemoteBranches), repo);
	const parsed = parseRefsAndBranches(stdout, hideRemotes);
	return { ...parsed, refs: { ...parsed.refs, head: resolveHeadHash(parsed.refs, headRef) } };
}

/**
 * 读取远程名列表。
 *
 * @param repo - 仓库路径。
 * @returns 远程名列表。
 */
export async function getRemoteNames(repo: string): Promise<string[]> {
	return trimmedLinesOf(await gitOrThrow(['remote'], repo));
}

/**
 * 读取原始提交记录。
 *
 * @param repo - 仓库路径。
 * @param query - 取数参数。
 * @returns 提交记录。
 */
async function getLog(repo: string, query: LogQuery): Promise<LogRecord[]> {
	const { branches, num, includeTags, includeRemotes, hideRemotes, remotes, stashes, skip, ordering } = query;
	// `--decorate=full` 让 `%D` 给出完整引用名；提交图的引用标记据此装配。
	const args = ['-c', 'log.showSignature=false', 'log', '-z', '--decorate=full', `--max-count=${num}`, `--format=${LOG_FORMAT}`, `--${ordering}-order`];
	if (query.onlyFollowFirstParent) args.push('--first-parent');
	// 偏移分页：跳过前 skip 条再输出本页；正反向都用它，因此上下滚动都能取。
	if (skip > 0) args.push(`--skip=${skip}`);

	if (branches !== null) {
		args.push(...branches);
	} else {
		args.push('--branches');
		if (includeTags) args.push('--tags');
		if (query.includeCommitsMentionedByReflogs) args.push('--reflog');
		if (includeRemotes) {
			if (hideRemotes.length === 0) {
				// 不隐藏任何远程时不需要远程名，日志因此不必等仓库信息。
				args.push('--remotes');
			} else {
				const names = await remotes;
				names.filter((remote) => !hideRemotes.includes(remote)).forEach((remote) => args.push(`--glob=refs/remotes/${remote}`));
			}
		}
		/* 仅被贮藏引用的提交也要出现在图中，因此把贮藏基提交作为起点。 */
		const baseHashes = [...new Set(stashes.map((stash) => stash.baseHash))];
		args.push(...baseHashes);
		args.push('HEAD');
	}
	args.push('--');

	return parseLog(await gitOrThrow(args, repo));
}

/**
 * 由引用集合与 `HEAD` 文件内容得出 HEAD 指向的提交哈希。
 *
 * `HEAD` 指向分支时该分支必然出现在这份引用集合里；取不到时返回 null，与读不到 HEAD 同一处理。
 *
 * @param refs - 读到的引用集合。
 * @param headRef - `HEAD` 文件的解析结果；读不到时为 null。
 * @returns 提交哈希；无法确定时为 null。
 */
function resolveHeadHash(refs: RefData, headRef: HeadRef | null): string | null {
	if (headRef === null) return null;
	if (headRef.hash !== null) return headRef.hash;
	if (headRef.branch === null) return null;
	return refs.heads.find((head) => head.name === headRef.branch)?.hash ?? null;
}

/**
 * 读取一次提交的详情字段与改动记录。
 *
 * 一次 `git log` 同时给出提交字段与 `--raw` / `--numstat` 记录，三次往返因此并为一次。
 * 改动以第一个父提交为基准（`-m --first-parent`），根提交取 `--root` 自身的全量新增；
 * 合并提交因此只列第一父提交一侧的改动。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希。
 * @returns 详情字段与改动记录；输出无法解析时为 null。
 */
async function getLogWithChanges(repo: string, commitHash: string): Promise<LogWithChanges | null> {
	const args = [
		'log', '-1', '-z', `--format=${DETAILS_FORMAT}`, '--raw', '--numstat',
		'--find-renames', `--diff-filter=${DIFF_FILTER}`, '--root', '-m', '--first-parent', commitHash, '--',
	];
	return parseLogWithChanges(await gitOrThrow(args, repo));
}

/**
 * 读取差异的 `--name-status` 记录。
 *
 * @param repo - 仓库路径。
 * @param fromHash - 基准修订。
 * @param toHash - 目标修订；空串表示工作区。
 * @returns 改动记录。
 */
async function getDiffNameStatus(repo: string, fromHash: string, toHash: string): Promise<DiffNameStatusRecord[]> {
	// 全部解析后再按完整深度截断：上限要按层决定保留哪一段，边解析边截会把某一层切开。
	return parseNameStatus(await execDiff(repo, fromHash, toHash, '--name-status'));
}

/**
 * 读取差异的 `--numstat` 记录。
 *
 * @param repo - 仓库路径。
 * @param fromHash - 基准修订。
 * @param toHash - 目标修订；空串表示工作区。
 * @returns 增删统计记录。
 */
async function getDiffNumStat(repo: string, fromHash: string, toHash: string): Promise<DiffNumStatRecord[]> {
	return parseNumStat(await execDiff(repo, fromHash, toHash, '--numstat'));
}

/**
 * 执行一次差异命令。
 *
 * 两端相同时用 `diff-tree --root` 取该提交自身的改动，否则用 `diff`；输出交给
 * `parseNameStatus` 或 `parseNumStat` 解析。
 *
 * @param repo - 仓库路径。
 * @param fromHash - 基准修订。
 * @param toHash - 目标修订；空串表示工作区。
 * @param arg - `--name-status` 或 `--numstat`。
 * @returns 去掉记录分隔首字段后的输出。
 */
async function execDiff(repo: string, fromHash: string, toHash: string, arg: '--name-status' | '--numstat'): Promise<string> {
	let args: string[];
	if (fromHash === toHash) {
		args = ['diff-tree', arg, '-r', '--root', '--find-renames', `--diff-filter=${DIFF_FILTER}`, '-z', fromHash];
	} else {
		args = ['diff', arg, '--find-renames', `--diff-filter=${DIFF_FILTER}`, '-z', fromHash];
		if (toHash !== '') args.push(toHash);
	}

	const stdout = await gitOrThrow(args, repo);
	if (fromHash !== toHash) return stdout;
	/* diff-tree 的输出以提交哈希作为首个字段。 */
	const separator = stdout.indexOf('\0');
	return separator === -1 ? '' : stdout.slice(separator + 1);
}

/** 分叉来源解析用的引用格式：全名、短名、上游短名、上游跟踪状态、上游完整引用。 */
const BASE_REF_FORMAT = ['%(refname)', '%(refname:short)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(upstream)'].join('%00');

/**
 * 读取仓库的全部引用，供引用筛选列表与手选校验使用。
 *
 * 与提交图取数分离：只有打开筛选弹窗或需要校验手选引用时才读，刷新路径不起 `for-each-ref`。
 *
 * @param repo - 仓库路径。
 * @param showRemoteBranches - 是否包含远程分支。
 * @returns 分支、远程分支与标签；读取失败时抛错，由路由回投错误文本。
 */
export async function getRefSummaries(repo: string, showRemoteBranches: boolean): Promise<RefSummary[]> {
	const parsed = await getRefsAndBranches(repo, showRemoteBranches, []);
	const refs: RefSummary[] = [];
	for (const head of parsed.refs.heads) refs.push({ id: `refs/heads/${head.name}`, name: head.name, hash: head.hash, type: 'branch' });
	for (const tag of parsed.refs.tags) refs.push({ id: `refs/tags/${tag.name}`, name: tag.name, hash: tag.hash, type: 'tag' });
	for (const remote of parsed.refs.remotes) refs.push({ id: `refs/remotes/${remote.name}`, name: remote.name, hash: remote.hash, type: 'remote' });
	return refs;
}

/**
 * 转义正则元字符，供 `--grep-reflog` 拼接分支名。
 *
 * @param value - 原文。
 * @returns 转义后的文本。
 */
function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 读某个 reflog 里匹配条件条目的主题。
 *
 * @param repo - 仓库路径。
 * @param ref - reflog 的引用名，如 `refs/heads/main` 或 `HEAD`。
 * @param pattern - `--grep-reflog` 的正则。
 * @returns 匹配条目的主题，按 reflog 顺序；读取失败时为空数组。
 */
async function reflogSubjects(repo: string, ref: string, pattern: string): Promise<string[]> {
	const result = await runGit(['reflog', ref, '--format=%gs', `--grep-reflog=${pattern}`], repo);
	if (result.code !== 0) return [];
	return trimmedLinesOf(result.stdout);
}

/**
 * 从 reflog 推断分支的创建来源。
 *
 * 分支 reflog 记录 `branch: Created from <来源>`；来源为 `HEAD` 时再查 `HEAD` 的 reflog，
 * 取检出到该分支前所在的分支。与 VS Code 的 `getBranchBaseFromReflog` 同一判据。
 *
 * @param repo - 仓库路径。
 * @param branch - 当前分支短名。
 * @returns 来源引用短名；无法确定时为 null。
 */
async function reflogCreatedFrom(repo: string, branch: string): Promise<string | null> {
	const created = await reflogSubjects(repo, `refs/heads/${branch}`, 'branch: Created from *.')
		.then((subjects) => subjects, () => []);
	if (created.length !== 1) return null;
	const from = /^branch: Created from (.*)$/.exec(created[0])?.[1]?.trim() ?? '';
	if (from === '') return null;
	if (from !== 'HEAD') return from;
	const moved = await reflogSubjects(repo, 'HEAD', `checkout: moving from .* to ${escapeRegExp(branch)}`);
	const last = moved.at(-1);
	if (last === undefined) return null;
	return /^checkout: moving from (\S+) /.exec(last)?.[1] ?? null;
}

/**
 * 把一个候选引用名解析成可用于 `git log` 起点的短名。
 *
 * 候选既可以是 `refs/heads/x`、`refs/remotes/origin/x` 这样的全名，也可以是 `main`、
 * `origin/main` 这样的短名。远程分支优先；本地分支取它的上游（上游已消失时退回本地分支名）。
 *
 * @param repo - 仓库路径。
 * @param candidate - 候选引用名。
 * @returns 引用短名；候选解析不到时为 null。
 */
async function resolveRefName(repo: string, candidate: string): Promise<{ short: string; ref: string } | null> {
	const name = candidate.trim();
	if (name === '') return null;
	const patterns = name.startsWith('refs/') ? [name] : [`refs/heads/${name}`, `refs/remotes/${name}`];
	const result = await runGit(['for-each-ref', `--format=${BASE_REF_FORMAT}`, ...patterns], repo);
	if (result.code !== 0) return null;
	let local: { short: string; ref: string } | null = null;
	let upstream: { short: string; ref: string } | null = null;
	let gone = false;
	let remote: { short: string; ref: string } | null = null;
	for (const line of result.stdout.split('\n')) {
		if (line === '') continue;
		const [refname, short, upstreamName, upstreamTrack, upstreamRef] = line.split('\0');
		if (refname.startsWith('refs/heads/')) {
			local = { short, ref: refname };
			// 上游已消失时退回本地分支；上游的完整引用由 git 给出，不按短名拼。
			gone = upstreamTrack.trim() === 'gone';
			// 无上游时上游短名与完整引用都为空串。
			upstream = upstreamName === '' || upstreamRef === '' ? null : { short: upstreamName, ref: upstreamRef };
		} else if (refname.startsWith('refs/remotes/') && !short.endsWith('/HEAD')) {
			remote = { short, ref: refname };
		}
	}
	if (remote !== null) return remote;
	if (local === null) return null;
	if (!gone && upstream !== null) return upstream;
	return local;
}

/**
 * 读默认远程的默认分支。
 *
 * 取第一个远程，按 `refs/remotes/<远程>/HEAD` 解析；该符号引用多数仓库未建立，读不到即可。
 *
 * @param repo - 仓库路径。
 * @returns 引用短名与完整引用；无法确定时为 null。
 */
async function defaultRemoteBranch(repo: string): Promise<{ short: string; ref: string } | null> {
	let remotes: string[];
	try {
		remotes = await getRemoteNames(repo);
	} catch {
		return null;
	}
	if (remotes.length === 0) return null;
	const result = await runGit(['symbolic-ref', '--short', `refs/remotes/${remotes[0]}/HEAD`], repo);
	if (result.code !== 0) return null;
	const name = result.stdout.trim();
	return name === '' ? null : await resolveRefName(repo, name);
}

/**
 * 把候选来源名解析成分叉来源。
 *
 * 名字为空、或解析不到对应引用时返回 null，由调用方继续试下一个候选。
 *
 * @param repo - 仓库路径。
 * @param branch - 当前分支名。
 * @param name - 候选来源的引用名；空串表示该候选不存在。
 * @returns 分叉来源；候选不可用时为 null。
 */
async function baseOfName(repo: string, branch: string, name: string | null): Promise<BranchBase | null> {
	if (name === null || name === '') return null;
	const resolved = await resolveRefName(repo, name);
	return resolved === null ? null : { branch, base: resolved.short, baseRef: resolved.ref };
}

/**
 * 读取当前分支的分叉来源分支（VS Code 图形视图的 base 引用）。
 *
 * 取值顺序：`branch.<name>.vscode-merge-base` 配置、分支 reflog 的创建来源、默认远程的默认分支。
 * 只读，不把推断结果写回仓库配置。
 *
 * @param repo - 仓库路径。
 * @returns 当前分支与分叉来源的引用短名；分离头指针时两者皆为 null。
 */
export async function getBranchBase(repo: string): Promise<BranchBase> {
	const head = await repoHead(repo);
	const branch = head?.branch ?? null;
	if (branch === null) return { branch: null, base: null, baseRef: null };

	const configured = await runGit(['config', '--get', `branch.${branch}.vscode-merge-base`], repo);
	const configuredName = configured.code === 0 ? configured.stdout.trim() : '';
	const fromConfigured = await baseOfName(repo, branch, configuredName);
	if (fromConfigured !== null) return fromConfigured;

	const fromReflog = await baseOfName(repo, branch, await reflogCreatedFrom(repo, branch));

	if (fromReflog !== null) return fromReflog;

	const fallback = await defaultRemoteBranch(repo);
	return { branch, base: fallback?.short ?? null, baseRef: fallback?.ref ?? null };
}
