/**
 * 仓库树批量领先/落后取数：每个仓库一次 `for-each-ref`，入队限流。
 */
import { BRANCH_SYNC_FORMAT, parseBranchSync } from '../git/git-parse.js';
import { errorText } from '../../shared/error-text.js';
import { createLimiter } from '../runtime/limiter.js';
import { logDebug } from '../log/logger.js';
import { runGit } from '../git-exec.js';
import { isRepoRoot } from '../git/worktree-branches.js';

/** 一个仓库相对其上游的同步状态。 */
export interface RepoSyncFields {
	readonly branch: string | null;
	readonly upstream: string | null;
	readonly upstreamRef: string | null;
	readonly upstreamRemote: string | null;
	readonly ahead: number;
	readonly behind: number;
}

/** 无法读出自身仓库的节点的同步状态：分支、上游与领先/落后都为空。 */
const EMPTY_SYNC: RepoSyncFields = { branch: null, upstream: null, upstreamRef: null, upstreamRemote: null, ahead: 0, behind: 0 };

/** 仓库树批量领先/落后取数的并发上限。 */
const SYNC_CONCURRENCY = 5;

/**
 * 仓库树批量取数的限流器。
 *
 * 作用域仅限 {@link loadReposSync}：面板的单仓库命令不入队，宿主不串行化命令。
 */
const syncLimiter = createLimiter(SYNC_CONCURRENCY);

/**
 * 读取一个仓库相对其上游的领先/落后提交数。
 *
 * 常见路径一次 `for-each-ref` 取回全部分支与当前分支的上游跟踪信息；无提交的仓库
 * （`refs/heads` 为空）回退一次 `symbolic-ref`，此时只给出分支名。
 *
 * 目标路径自身不是仓库根时回空状态：未初始化的子模块目录里没有 `.git`，对它跑 git 会命中
 * 外层仓库，把外层仓库的分支与领先/落后当成这个节点的事实。
 *
 * @param repo - 仓库路径。
 * @param noCache - 是否跳过只读结果缓存（用户主动重扫时用）。
 * @returns 分支、上游名与领先/落后数；无上游时两者为 0。
 */
export async function loadRepoSync(repo: string, noCache = false): Promise<RepoSyncFields> {
	if (!(await isRepoRoot(repo))) return EMPTY_SYNC;
	const options = noCache ? { noCache: true } : {};
	const refs = await runGit(['for-each-ref', '--format=' + BRANCH_SYNC_FORMAT, 'refs/heads'], repo, options);
	const sync = parseBranchSync(refs.stdout);
	if (sync.branch !== null) return sync;
	const head = await runGit(['symbolic-ref', '--short', '-q', 'HEAD'], repo, options);
	const branch = head.code === 0 ? head.stdout.trim() : '';
	if (branch === '') return EMPTY_SYNC;
	return { ...EMPTY_SYNC, branch };
}

/**
 * 批量读取多个仓库的分支同步状态。
 *
 * 入参按首次出现顺序去重，`path` 原样回显；单个仓库失败时以空状态兜底，不抛错。
 *
 * @param repos - 仓库路径。
 * @param noCache - 是否跳过只读结果缓存（用户主动重扫时用）。
 * @returns 每个入参仓库的同步状态，顺序与去重后的入参一致。
 */
export async function loadReposSync(
	repos: readonly string[],
	noCache = false,
): Promise<Array<RepoSyncFields & { readonly path: string }>> {
	const unique: string[] = [];
	const seen = new Set<string>();
	for (const repo of repos) {
		if (seen.has(repo)) continue;
		seen.add(repo);
		unique.push(repo);
	}
	return Promise.all(unique.map((path) => syncLimiter(async () => {
		try {
			return { path, ...(await loadRepoSync(path, noCache)) };
		} catch (error) {
			logDebug('repo', `读取仓库同步状态失败，按无上游处理：${path}：${errorText(error)}`);
			return { path, ...EMPTY_SYNC };
		}
	})));
}
