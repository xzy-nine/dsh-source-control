/**
 * 工作区相关命令：变更列表、快照、暂存、提交、丢弃、忽略规则、工作树与子模块、钩子探测、包含分支查询。
 */
import { commitStaged, stagePaths, unstagePaths } from '../git/worktree-ops.js';
import { discardPaths } from '../git/discard.js';
import { removeWorktree } from '../git/worktree-remove.js';
import { initSubmodule } from '../git/submodule-ops.js';
import { detectHooks } from '../git/hooks.js';
import { addToGitignore, addToLocalExclude, localExcludeState } from '../git/ignore.js';
import { invalidateRepo, readHooksPath, readSnapshot, writeHooksPath, writeSnapshot } from '../git/host-cache.js';
import { emptySnapshot, getWorkingTreeSnapshot } from '../git/git-query.js';
import { workingTreeStamp } from '../git/worktree-stamp.js';
import type { WorkingTreeSnapshot } from '../git/status-parse.js';
import { branchesOfOtherWorktrees } from '../repo/repo-discovery.js';
import { gitOrThrow, runGit, whenLocalSettled } from '../git-exec.js';
import { CONTAINS_REF_FORMAT, parseContainingRefs } from '../git/git-parse.js';
import { repoHeadHash } from '../git/repo-facts.js';
import { setActiveWorkspaces } from '../repo/repo-watch-registry.js';
import { clearUnsafeRepositories } from '../git/unsafe-repos.js';
import { logDebug, logInfo } from '../log/logger.js';
import type { ApiContext } from './context.js';

/**
 * 一条按路径集合改动的日志文本。
 *
 * 空集合表示「全部」：暂存与取消暂存都以空 pathspec 表示整批，因此这一句由两者共用。
 *
 * @param verb - 动作名，如「已暂存」。
 * @param repo - 仓库路径。
 * @param paths - 涉及的路径。
 * @returns 日志文本。
 */
function pathChangeLog(verb: string, repo: string, paths: readonly string[]): string {
	if (paths.length === 0) return `${verb}全部变更：${repo}`;
	const head = paths.slice(0, 5).join('、');
	return `${verb} ${String(paths.length)} 个路径：${head}${paths.length > 5 ? ' 等' : ''}`;
}

/** 在途的工作区快照读取：同仓库并发请求共享一次 git status，避免多面板各起一遍。 */
const inFlightSnapshots = new Map<string, Promise<WorkingTreeSnapshot>>();

/**
 * 取一次工作区快照；同仓库已有在途读取时复用其结果。
 *
 * @param repo - 仓库路径。
 * @param stamp - 本次取数时的工作区指纹。
 * @returns 快照。
 */
async function obtainSnapshot(repo: string, stamp: string | null): Promise<WorkingTreeSnapshot> {
	const existing = inFlightSnapshots.get(repo);
	if (existing !== undefined) return existing;
	const promise = getWorkingTreeSnapshot(repo).then((snapshot) => {
		writeSnapshot(repo, snapshot, stamp);
		return snapshot;
	}).finally(() => { inFlightSnapshots.delete(repo); });
	inFlightSnapshots.set(repo, promise);
	return promise;
}

/**
 * 处理工作区域的一条命令。
 *
 * @param ctx - 命令上下文。
 * @returns 是否已处理；未识别的命令返回 false。
 */
export async function handleWorkspaceCommand(ctx: ApiContext): Promise<boolean> {
	const { msg, repo, str, bool, num, arr, isRepoPath, respond, respondResult, sendBadRequest } = ctx;
	void msg; void sendBadRequest;
	switch (ctx.command) {
		case 'loadWorkingTreeSnapshot': {
			// 结果自带 error 字段，因此不经 respondResult —— 它会在展开后再写一次 error: null。
			// 只读工作区：抓取期间照常读，不必等它结束。
			await whenLocalSettled(repo);
			// 显式刷新重探一次：清掉所有权登记，让这一轮真的读一次当前值。
			if (bool('fresh')) clearUnsafeRepositories(repo);
			/*
			 * 非仓库路径直接回空快照，不起子进程：工作区根常常只是一层目录，对它取数会让
			 * 每条 git 命令都以 `not a git repository` 失败。
			 */
			if (!(await isRepoPath(repo))) {
				logDebug('repo', `目标路径不是 git 仓库，按空工作区返回：${repo}`);
				respond({ command: 'loadWorkingTreeSnapshot', repo, ...emptySnapshot(null) });
				break;
			}
			/*
			 * 快照键含 HEAD：外部进程的提交不产生写事件，缓存无从主动作废；带上 HEAD 后
			 * 那次提交不会命中提交前的条目。HEAD 由文件与分支引用解析，不起子进程。
			 *
			 * 工作区指纹覆盖索引与 HEAD 等元数据文件：`noCache` 轮询跳过 500ms 的短时缓存，
			 * 但指纹未变时不重起 `git status`；外部写入改变指纹后仍会读到当前值。写操作已失效
			 * 快照缓存与指纹，写后重读不受本开关影响。
			 */
			const stamp = await workingTreeStamp(repo);
			const cachedSnapshot = bool('noCache')
				? readSnapshot(repo, await repoHeadHash(repo), stamp)
				: readSnapshot(repo, await repoHeadHash(repo));
			if (cachedSnapshot !== undefined) {
				logDebug('cache', `工作区快照命中缓存：${repo}`);
				respond({ command: 'loadWorkingTreeSnapshot', repo, ...cachedSnapshot });
				break;
			}
			const snapshot = await obtainSnapshot(repo, stamp);
			respond({ command: 'loadWorkingTreeSnapshot', repo, ...snapshot });
			break;
		}
		case 'stagePaths':
			await respondResult('stagePaths', async () => {
				const paths = arr<string>('paths');
				await stagePaths(repo, paths);
				// 空路径表示暂存全部：宿主走 `git add --all`，不为条目逐个下 pathspec。
				logInfo('repo', pathChangeLog('已暂存', repo, paths));
				return { repo };
			});
			break;
		case 'unstagePaths':
			await respondResult('unstagePaths', async () => {
				const paths = arr<string>('paths');
				await unstagePaths(repo, paths);
				// 空路径表示取消全部：git restore 没有 --all，宿主持有 pathspec `.` 的写法。
				logInfo('repo', pathChangeLog('已取消暂存', repo, paths));
				return { repo };
			});
			break;
		case 'discardPaths':
			await respondResult('discardPaths', async () => {
				const paths = arr<string>('paths');
				const untracked = bool('untracked');
				const outcome = await discardPaths(repo, paths, untracked);
				// 子模块条目不经过父仓库的 git restore，父仓库收不到写事件；显式作废快照缓存。
				invalidateRepo(repo);
				logInfo('repo', `已丢弃 ${String(paths.length)} 个${untracked ? '未跟踪' : '已跟踪'}路径的改动`);
				return { repo, ...outcome };
			});
			break;
		case 'commitStaged':
			await respondResult('commitStaged', async () => {
				const amend = bool('amend');
				const skipHooks = bool('skipHooks');
				const hash = await commitStaged(repo, str('message'), amend, skipHooks);
				logInfo('repo', `提交成功${amend ? '（修补上一次提交）' : ''}${skipHooks ? '（已跳过钩子）' : ''}：${hash}`);
				return { repo, hash };
			});
			break;
		case 'addToGitignore':
			await respondResult('addToGitignore', async () => ({ result: await addToGitignore(repo, str('path')) }));
			break;
		case 'addToLocalExclude':
			await respondResult('addToLocalExclude', async () => ({ state: await addToLocalExclude(repo, str('path')) }));
			break;
		case 'localExcludeState':
			await respondResult('localExcludeState', async () => {
				// 非仓库路径没有本地排除文件：直接回空，不起 git rev-parse。
				if (!(await isRepoPath(repo))) return { state: null };
				return { state: await localExcludeState(repo) };
			});
			break;
		case 'removeWorktree':
			await respondResult('removeWorktree', async () => {
				const worktreePath = str('worktreePath');
				const force = bool('force');
				await removeWorktree(repo, worktreePath, force);
				logInfo('repo', `已移除工作树${force ? '（强制）' : ''}：${worktreePath}`);
				return { repo, worktreePath };
			});
			break;
		case 'initSubmodule':
			await respondResult('initSubmodule', async () => {
				const submodulePath = str('submodulePath');
				await initSubmodule(repo, submodulePath);
				logInfo('repo', `已初始化子模块：${submodulePath}`);
				return { repo, submodulePath };
			});
			break;
		case 'setActiveWorkspaces': {
			// 会话显示集合由客户端声明：宿主据此只对看得见的工作区做后台扫描。
			const roots = arr<string>('roots').filter((root) => typeof root === 'string');
			const inactive = setActiveWorkspaces(roots, { owner: str('owner'), sequence: num('declaration') });
			logDebug('watcher', `会话显示的工作区：${String(roots.length)} 个；退出后台扫描：${String(inactive.length)} 个`);
			respond({ command: 'setActiveWorkspaces', repo, removed: inactive, error: null });
			break;
		}
		case 'hooksState':
			await respondResult('hooksState', async () => {
				// 非仓库路径没有钩子目录：直接回空，不起 git config 与文件系统探测。
				if (!(await isRepoPath(repo))) return { repo, commit: false, push: false, directory: null };
				/*
				 * `core.hooksPath` 由 git 解析（含 includeIf 等条件），因此读它的取值而不是只看
				 * `.git/hooks`；读取失败时按未配置处理，退回默认钩子目录。
				 *
				 * 取值缓存 60s：同一仓库反复切换不必每次起一个 `git config`。钩子文件是否存在仍现读，
				 * 因此增删钩子文件立刻可见；配置本身的变化不走写事件，由 `invalidateCache` 作废。
				 */
				let hooksPath = readHooksPath(repo);
				if (hooksPath === undefined) {
					const configured = await runGit(['config', '--get', 'core.hooksPath'], repo);
					hooksPath = configured.code === 0 ? configured.stdout.trim() : '';
					writeHooksPath(repo, hooksPath);
				}
				const state = await detectHooks(repo, hooksPath);
				// 钩子决定提交与推送是否要带 --no-verify，判定结果值得留一条记录。
				logInfo('hooks', `钩子探测：${repo} 提交钩子=${state.commit ? '有' : '无'}、推送钩子=${state.push ? '有' : '无'}，目录 ${state.directory ?? '（无法定位）'}`);
				return { repo, commit: state.commit, push: state.push, directory: state.directory };
			});
			break;
		case 'branchesContaining':
			// 分支只由尖端提交标识，中间提交的 heads 为空；按包含关系查询才能列出所属分支。
			await respondResult('branchesContaining', async () => {
				const hash = str('commitHash');
				// 别的工作树占用的分支不可删除，不作为删除候选；`foreign` 另行回投，供调用方禁用相关操作。
				const [listed, foreign] = await Promise.all([
					gitOrThrow(['for-each-ref', '--contains', hash, `--format=${CONTAINS_REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], repo),
					branchesOfOtherWorktrees(repo),
				]);
				const containing = parseContainingRefs(listed);
				return {
					repo,
					local: containing.local.filter((name) => !foreign.has(name)),
					remote: containing.remote,
					foreign: [...foreign],
				};
			});
			break;
		default:
			return false;
	}
	return true;
}
