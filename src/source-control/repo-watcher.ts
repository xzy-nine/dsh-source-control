/**
 * 仓库变化监视：上下文事件为主，目录句柄为辅。
 *
 * 三个来源，按代价从低到高：
 * - 上下文事件（`fs/write-intent` 等，由 `routes.ts` 转发进来）：已解析的目标路径，零文件系统读，
 *   覆盖 agent 自身经 `ctx.fs` 的全部写入。
 * - 仓库级句柄：每个仓库只挂 git 目录一层（链接工作树再挂一个公共目录）。直下文件覆盖暂存、
 *   提交、检出、抓取、重置、合并、变基与 `pack-refs`。
 * - 工作区级句柄：只挂工作区根一层，只在直接子项增删时探测它是不是仓库。
 *
 * 句柄总数因此是「仓库数 + 工作区数」，不随目录树规模增长。代价是只改子目录内引用文件的操作
 * （`git tag`、`git branch -f`）与更深层新建的仓库不被即时发现，由兜底轮询覆盖。
 */
import { join } from 'node:path';
import { errorText } from '../shared/error-text.js';
import { nodeId, shouldPruneDirectory } from './repo-node.js';
import { listDirAt, probePathAt, watchDirAt, type DirChangeListener } from './host-runtime.js';
import { gitCommonDirOf, gitDirAt } from './worktree-branches.js';
import { logDebug, logInfo, logWarn } from './logger.js';
import { createListenerSet, subscribeIn } from '../shared/listener-set.js';

/** 一次仓库变化的合并窗口（毫秒）：一次 git 操作会连续产生多次目录事件。 */
const REPO_COALESCE_MS = 250;

/** 工作区级监视的事件合并窗口（毫秒）。 */
const WORKSPACE_COALESCE_MS = 400;

/** 监视句柄出错后重新挂载的延迟（毫秒）。 */
const REARM_MS = 1000;

/** 同时监视的仓库数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_REPOS = 32;

/** 同时监视的工作区数上限；超出按登记顺序淘汰最早的。 */
const MAX_WATCHED_WORKSPACES = 8;

/**
 * 工作区核对的探测层数。
 *
 * 句柄只给「这个目录变了」而不给名字，因此目录内再建的仓库需要下探一层才能看到。
 * 更深的层需要手动重扫。
 */
const WORKSPACE_PROBE_DEPTH = 2;

/**
 * 自触发静音的恢复延迟（毫秒）。
 *
 * 插件自己执行写命令时产生的目录事件不该再触发一轮刷新：写命令的调用方已经在收尾后作废缓存
 * 并重载。命令结束后再静音一小段时间，覆盖文件系统事件的滞后投递。
 */
const SELF_WRITE_GRACE_MS = 1500;

/** 仓库变化订阅者：参数为仓库路径。 */
const worktreeListeners = createListenerSet<(repo: string) => void>();

/** 结构变化订阅者：仓库树里可能多出或少掉节点。 */
const treeListeners = createListenerSet<(repo: string) => void>();

/** 一个已挂的目录监视：关闭函数。 */
type WatchCloser = () => Promise<void>;

/** 一个仓库的监视状态。 */
interface RepoWatch {
	/** 仓库路径，保持登记时的写法。 */
	readonly repo: string;
	/** git 公共目录：结构标记按它探测。 */
	readonly commonDir: string;
	/** 目录 -> 关闭函数；通常只有 git 目录一个。 */
	readonly closers: Map<string, WatchCloser>;
	/** 上次核对到的结构标记：`worktrees` 与 `modules` 是否存在。 */
	structure: string;
	/** 上次核对到仓库根下是否有 `.gitmodules`。 */
	gitmodules: boolean;
}

/** 仓库标识 -> 监视状态。 */
const watchedRepos = new Map<string, RepoWatch>();

/** 仓库标识 -> 合并定时器。 */
const repoPending = new Map<string, ReturnType<typeof setTimeout>>();

/** 一个工作区的监视状态。 */
interface WorkspaceWatch {
	/** 工作区根路径，保持登记时的写法。 */
	readonly root: string;
	/** 根目录句柄；挂载完成前为 null。 */
	handle: WatchCloser | null;
	/** 直接子目录句柄：目录 -> 关闭函数；已是仓库的子目录不在此列（它们有自己的句柄）。 */
	readonly children: Map<string, WatchCloser>;
	/** 合并定时器。 */
	timer: ReturnType<typeof setTimeout> | null;
	/** 上次核对到的仓库集合快照。 */
	repos: string;
	/** 是否已建立基线；首次核对只记基线，不通知。 */
	initialized: boolean;
	/** 是否有核对在跑：目录树的一次改动会同时触发根与多个子目录的句柄。 */
	checking: boolean;
	/** 核对期间又收到的事件：结束后补跑一次。 */
	pendingCheck: boolean;
}

/** 工作区标识 -> 监视状态。 */
const watchedWorkspaces = new Map<string, WorkspaceWatch>();

/** 正在自触发静音的仓库标识；静音到期时刻。 */
const mutedUntil = new Map<string, number>();

/**
 * 订阅仓库内容或引用的变化。
 *
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
export function onRepositoryWorktreeChange(listener: (repo: string) => void): () => void {
	return subscribeIn(worktreeListeners, listener);
}

/**
 * 订阅仓库结构变化（工作树与子模块的增删）。
 *
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
export function onRepositoryTreeChange(listener: (repo: string) => void): () => void {
	return subscribeIn(treeListeners, listener);
}

/**
 * 进入自触发静音：插件自己执行写命令期间及其结束后一小段时间内，目录事件不触发刷新。
 *
 * @param repo - 发生写入的仓库路径。
 * @returns 无。
 */
export function muteRepositoryEvents(repo: string): void {
	mutedUntil.set(nodeId(repo), Date.now() + SELF_WRITE_GRACE_MS);
}

/**
 * 判定一个仓库当前是否处于自触发静音。
 *
 * @param key - 仓库标识。
 * @returns 仍在静音期内时为 true。
 */
function isMuted(key: string): boolean {
	const until = mutedUntil.get(key);
	if (until === undefined) return false;
	if (Date.now() < until) return true;
	mutedUntil.delete(key);
	return false;
}

/**
 * 取 git 目录里 `worktrees` 与 `modules` 的存在形态。
 *
 * 只探测这两个名字，不列目录：它们是「仓库树里多出或少掉节点」的唯一信号，而一次 git 操作
 * 会在这个目录产生大量事件，逐次列目录会把一次 `status` 放大成几十次读盘。
 *
 * @param commonDir - git 公共目录。
 * @returns 可比较的短文本。
 */
async function structureStampOf(commonDir: string): Promise<string> {
	const [worktrees, modules] = await Promise.all([
		probePathAt(join(commonDir, 'worktrees')),
		probePathAt(join(commonDir, 'modules')),
	]);
	return `${worktrees ?? 'absent'}|${modules ?? 'absent'}`;
}

/**
 * 向一组订阅者分发一次通知。
 *
 * 单个订阅者抛错不影响其它订阅者：一处面板渲染失败不该让另一处也收不到。
 *
 * @param listeners - 订阅者集合。
 * @param repo - 仓库或工作区路径。
 * @returns 无。
 */
function dispatch(listeners: { snapshot(): Array<(repo: string) => void> }, repo: string): void {
	for (const listener of listeners.snapshot()) {
		try {
			listener(repo);
		} catch {
			/* 单个订阅者异常不影响其它订阅者 */
		}
	}
}

/**
 * 构造一个「报错即收尾、否则转交变化」的目录监听器。
 *
 * 两处监视的错误处理相同：记一条警告并调用自己的收尾函数；正常事件交给 `onChange`。
 *
 * @param label - 报错文案前缀。
 * @param onError - 句柄报错时的收尾动作。
 * @param onChange - 正常变化的处理。
 * @returns 目录变化监听器。
 */
function changeListener(
	label: (message: string) => string,
	onError: () => void,
	onChange: () => void,
): DirChangeListener {
	return (error) => {
		if (error !== undefined) {
			logWarn('watcher', label(error.message));
			onError();
			return;
		}
		onChange();
	};
}

/**
 * 排一次仓库变化通知。
 *
 * @param key - 仓库标识。
 * @param repo - 仓库路径。
 * @returns 无。
 */
function scheduleRepo(key: string, repo: string): void {
	if (isMuted(key)) return;
	const existing = repoPending.get(key);
	if (existing !== undefined) clearTimeout(existing);
	const timer = setTimeout(() => {
		repoPending.delete(key);
		if (isMuted(key)) return;
		dispatch(worktreeListeners, repo);
	}, REPO_COALESCE_MS);
	if (typeof timer.unref === 'function') timer.unref();
	repoPending.set(key, timer);
}

/**
 * 处理一个仓库目录的事件。
 *
 * 只有 git 目录（或公共目录）的变化才值得探测结构：`worktrees` 与 `modules` 只会在那里出现。
 * 仓库根的变化一律按内容变化处理，因此普通文件写入不会带来两次额外的 `stat`。
 *
 * @param key - 仓库标识。
 * @param watch - 监视状态。
 * @param directory - 触发事件的目录。
 * @returns 无。
 */
function noteRepoChange(key: string, watch: RepoWatch, directory: string): void {
	if (isMuted(key)) return;
	scheduleRepo(key, watch.repo);
	/*
	 * 仓库根的变化一律按内容变化处理，只有 `.gitmodules` 是例外：它的增删决定子模块节点是否
	 * 存在，属于结构变化。句柄不给文件名，因此只能按「这个文件现在在不在」判断 —— 一次 `stat`，
	 * 且只在仓库根的事件上做。
	 */
	if (nodeId(directory) === nodeId(watch.repo)) {
		void hasGitmodules(watch.repo).then((present) => {
			if (present === watch.gitmodules) return;
			watch.gitmodules = present;
			notifyTree(watch.repo);
		}).catch(() => { /* 探测失败按未变处理 */ });
		return;
	}
	// git 目录与公共目录：`worktrees` 与 `modules` 只会在那里出现。
	void structureStampOf(watch.commonDir)
		.then((stamp) => {
			if (stamp === watch.structure) return;
			watch.structure = stamp;
			notifyTree(watch.repo);
		})
		.catch(() => { /* 结构探测失败按「未变」处理，内容事件已发出 */ });
}

/**
 * 通知一次结构变化。
 *
 * @param repo - 仓库路径。
 * @returns 无。
 */
function notifyTree(repo: string): void {
	dispatch(treeListeners, repo);
}

/**
 * 判定仓库根下是否有 `.gitmodules`。
 *
 * @param repo - 仓库路径。
 * @returns 存在时为 true。
 */
async function hasGitmodules(repo: string): Promise<boolean> {
	return (await probePathAt(join(repo, '.gitmodules'))) !== null;
}

/**
 * 在一个目录上挂句柄，返回取消挂载的控制器。
 *
 * 两处监视（仓库目录、工作区根）都要「建控制器 + 交给 watchDirAt」，这里统一。
 *
 * @param directory - 被监视的目录。
 * @param onChange - 目录变化回调。
 * @returns 控制器与挂载结果的承诺；承诺兑现为关闭函数。
 */
function openWatch(
	directory: string,
	onChange: DirChangeListener,
): { readonly controller: AbortController; readonly opening: Promise<WatchCloser> } {
	const controller = new AbortController();
	return { controller, opening: watchDirAt(directory, onChange, controller.signal) };
}

/**
 * 挂一个句柄并返回关闭函数。
 *
 * 三处监视（仓库目录、工作区根、工作区直接子目录）的骨架相同：开句柄、记下关闭函数、返回一个
 * 「中止 + 关闭」的收尾。挂载失败只记一条调试日志，不抛错 —— 目录尚不存在时由后续事件再挂。
 *
 * @param directory - 被监视的目录。
 * @param onChange - 目录变化回调。
 * @param label - 失败日志的文案。
 * @param onFailed - 挂载失败时的收尾；省略时不做。
 * @returns 关闭函数。
 */
function attachWatch(
	directory: string,
	onChange: DirChangeListener,
	label: string,
	onFailed?: () => void,
): WatchCloser {
	const opened = openWatch(directory, onChange);
	let closer: WatchCloser | null = null;
	void opened.opening.then((close) => {
		closer = close;
	}).catch((error: unknown) => {
		logDebug('watcher', `${label}：${directory}：${errorText(error)}`);
		onFailed?.();
	});
	return async () => {
		opened.controller.abort();
		if (closer !== null) await closer();
	};
}

/**
 * 在一个目录上挂句柄。
 *
 * @param key - 仓库标识。
 * @param watch - 监视状态。
 * @param directory - 被监视的目录。
 * @returns 无。
 */
function attachDirectory(key: string, watch: RepoWatch, directory: string): void {
	if (watch.closers.has(directory)) return;
	/** 重新挂载：句柄报错后隔一小段时间再挂一次，目录被移走再移回时由此恢复。 */
	const rearm = (): void => {
		watch.closers.delete(directory);
		const timer = setTimeout(() => { attachDirectory(key, watch, directory); }, REARM_MS);
		if (typeof timer.unref === 'function') timer.unref();
	};
	const close = attachWatch(directory, changeListener(
		(message) => `监视句柄报错，${String(REARM_MS)} ms 后重挂：${directory}：${message}`,
		rearm,
		() => { noteRepoChange(key, watch, directory); },
	), '暂时无法监视，等待后续事件再挂');
	watch.closers.set(directory, close);
}

/**
 * 关闭一个仓库的全部句柄。
 *
 * @param key - 仓库标识。
 * @returns 无。
 */
function closeRepo(key: string): void {
	const watch = watchedRepos.get(key);
	watchedRepos.delete(key);
	mutedUntil.delete(key);
	const timer = repoPending.get(key);
	if (timer !== undefined) {
		clearTimeout(timer);
		repoPending.delete(key);
	}
	if (watch === undefined) return;
	for (const close of watch.closers.values()) {
		void close().catch(() => { /* 句柄已关闭 */ });
	}
	watch.closers.clear();
}

/**
 * 登记一组仓库的监视；已登记时跳过。
 *
 * @param repos - 仓库路径。
 * @returns 无。
 */
export function watchRepositories(repos: readonly string[]): void {
	for (const repo of repos) {
		if (repo === '') continue;
		const key = nodeId(repo);
		if (watchedRepos.has(key)) continue;
		void armRepo(repo, key);
	}
	while (watchedRepos.size > MAX_WATCHED_REPOS) {
		const oldest = watchedRepos.keys().next();
		if (oldest.done === true) break;
		closeRepo(oldest.value);
	}
	logDebug('watcher', `登记仓库监视：本次 ${String(repos.length)} 个路径，当前监视 ${String(watchedRepos.size)} 个仓库`);
}

/**
 * 解析一个仓库的 git 目录并挂句柄。
 *
 * @param repo - 仓库路径。
 * @param key - 仓库标识。
 * @returns 无。
 */
async function armRepo(repo: string, key: string): Promise<void> {
	try {
		const gitDir = await gitDirAt(repo);
		if (gitDir === null) return;
		const commonDir = await gitCommonDirOf(gitDir);
		if (watchedRepos.has(key)) return;
		const watch: RepoWatch = {
			repo,
			commonDir,
			closers: new Map(),
			structure: await structureStampOf(commonDir),
			gitmodules: await hasGitmodules(repo),
		};
		watchedRepos.set(key, watch);
		attachDirectory(key, watch, gitDir);
		// 仓库根也挂一个：`.gitmodules` 的增删在那里，而 git 目录收不到它。链接工作树与主工作树
		// 的 git 目录不同时，公共目录再挂一个，才能看到新工作树的登记。
		attachDirectory(key, watch, repo);
		if (nodeId(gitDir) !== nodeId(commonDir)) attachDirectory(key, watch, commonDir);
	} catch (error) {
		logDebug('watcher', `登记仓库监视失败，该仓库不会被即时发现：${repo}：${errorText(error)}`);
	}
}

/**
 * 按路径找出它所属的已监视仓库。
 *
 * @param path - 任意路径。
 * @returns 所属仓库路径；不在任何已监视仓库内时为 null。
 */
export function repositoryOwningPath(path: string): string | null {
	if (path === '') return null;
	const target = nodeId(path);
	let best: RepoWatch | null = null;
	let bestLength = -1;
	for (const [key, watch] of watchedRepos) {
		if (target !== key && !target.startsWith(`${key}/`)) continue;
		if (key.length <= bestLength) continue;
		best = watch;
		bestLength = key.length;
	}
	return best === null ? null : best.repo;
}

/**
 * 按上下文事件的目标路径标记一个仓库已变。
 *
 * 上下文事件（`fs/write-intent` 等）给出已解析的路径，不需要任何文件系统读；这是 agent 自身
 * 写入的主要发现路径。
 *
 * @param path - 被写入或删除的路径。
 * @returns 无。
 */
export function noteContextTouch(path: string): void {
	const repo = repositoryOwningPath(path);
	if (repo === null) return;
	const key = nodeId(repo);
	scheduleRepo(key, repo);
}

/**
 * 排一次工作区变化通知。
 *
 * @param watch - 监视状态。
 * @returns 无。
 */
function scheduleWorkspace(watch: WorkspaceWatch): void {
	if (watch.timer !== null) clearTimeout(watch.timer);
	watch.timer = setTimeout(() => {
		watch.timer = null;
		dispatch(treeListeners, watch.root);
	}, WORKSPACE_COALESCE_MS);
	if (typeof watch.timer.unref === 'function') watch.timer.unref();
}

/**
 * 排一次工作区核对。
 *
 * 一次目录树改动会同时触发根句柄与多个子目录句柄；核对本身要读目录，重入会重复付出同一份代价，
 * 且两次核对的快照可能交错、把「未变」误判成「变了」。在跑时只置位，结束后补跑一次。
 *
 * @param watch - 监视状态。
 * @returns 无。
 */
function scheduleCheck(watch: WorkspaceWatch): void {
	if (watch.checking) {
		watch.pendingCheck = true;
		return;
	}
	watch.checking = true;
	void noteWorkspaceChange(watch).finally(() => {
		watch.checking = false;
		if (!watch.pendingCheck) return;
		watch.pendingCheck = false;
		scheduleCheck(watch);
	});
}

/**
 * 核对一个工作区的仓库集合，并按结果给需要下探的直接子目录补挂句柄。
 *
 * 两层来源：
 * - 工作区根句柄：只报「根目录变了」，覆盖直接子项的新增与删除。
 * - 直接子目录句柄：覆盖「子目录已存在、随后在其中新建仓库」。目录句柄不递归，Linux 的
 *   inotify 句柄收不到子目录内部的变化，因此这一层不能省。
 *
 * 已是仓库的直接子目录不挂这一层：它们有自己的仓库级句柄。
 *
 * 基线核对只记录快照、不发通知：句柄挂载时目录内容尚未变化。
 *
 * @param watch - 监视状态。
 * @returns 无。
 */
async function noteWorkspaceChange(watch: WorkspaceWatch): Promise<void> {
	const names: string[] = [];
	/** 需要下探句柄的直接子目录。 */
	const wanted = new Set<string>();
	/** 收集一层里的仓库：自身是仓库即记名，否则记下需要下探。 */
	const collect = async (dir: string, depth: number): Promise<void> => {
		if (await gitDirAt(dir) !== null) {
			names.push(nodeId(dir));
			return;
		}
		if (depth <= 0) return;
		let children;
		try {
			children = await listDirAt(dir);
		} catch {
			return;
		}
		for (const child of children) {
			if (child.type !== 'directory') continue;
			if (shouldPruneDirectory(child.name)) continue;
			const path = join(dir, child.name);
			if (await gitDirAt(path) !== null) {
				names.push(nodeId(path));
				continue;
			}
			// 工作区根的直接子目录且不是仓库：补一个句柄，覆盖它内部新建仓库的情形。
			if (depth === WORKSPACE_PROBE_DEPTH) wanted.add(path);
			if (depth > 1) await collect(path, depth - 1);
		}
	};
	try {
		await listDirAt(watch.root);
	} catch {
		// 工作区根消失：与「空集合」比较，消失前有仓库即算变化。
		const changed = watch.initialized && watch.repos !== '';
		watch.repos = '';
		watch.initialized = true;
		syncChildWatches(watch, new Set());
		if (changed) scheduleWorkspace(watch);
		return;
	}
	await collect(watch.root, WORKSPACE_PROBE_DEPTH);
	syncChildWatches(watch, wanted);
	const snapshot = names.sort().join(',');
	const first = !watch.initialized;
	watch.initialized = true;
	if (snapshot === watch.repos) return;
	watch.repos = snapshot;
	if (first) return;
	scheduleWorkspace(watch);
}

/**
 * 让直接子目录句柄集合与期望集合一致。
 *
 * 新增的挂上，已不需要的摘掉：子目录变成仓库后由仓库级句柄接管，消失的子目录不能再留句柄。
 *
 * @param watch - 监视状态。
 * @param wanted - 期望挂句柄的目录。
 * @returns 无。
 */
function syncChildWatches(watch: WorkspaceWatch, wanted: ReadonlySet<string>): void {
	for (const directory of [...watch.children.keys()]) {
		if (!wanted.has(directory)) detachWorkspaceChild(watch, directory);
	}
	for (const directory of wanted) {
		if (watch.children.has(directory)) continue;
		watch.children.set(directory, attachWorkspaceChild(watch, directory));
	}
}

/**
 * 给一个直接子目录挂句柄。
 *
 * 变化时只重算仓库集合，不直接发通知：新建的目录可能不是仓库，由集合比较决定是否通知。
 *
 * @param watch - 监视状态。
 * @param directory - 子目录。
 * @returns 关闭函数。
 */
function attachWorkspaceChild(watch: WorkspaceWatch, directory: string): WatchCloser {
	return attachWatch(directory, changeListener(
		(message) => `工作区子目录监视句柄报错，已停止该句柄：${directory}：${message}`,
		() => { detachWorkspaceChild(watch, directory); },
		() => { scheduleCheck(watch); },
	), '暂时无法监视子目录，等待后续事件再挂', () => { detachWorkspaceChild(watch, directory); });
}

/**
 * 摘掉一个直接子目录句柄。
 *
 * @param watch - 监视状态。
 * @param directory - 子目录。
 * @returns 无。
 */
function detachWorkspaceChild(watch: WorkspaceWatch, directory: string): void {
	const close = watch.children.get(directory);
	if (close === undefined) return;
	watch.children.delete(directory);
	void close().catch(() => { /* 句柄已关闭 */ });
}

/**
 * 监视一个工作区的仓库集合变化。
 *
 * 只挂工作区根一个句柄，只在直接子项增删时探测它是不是仓库。同一工作区只挂一套句柄：调用方
 * 可能给出同一路径的不同写法，去重按规范化后的标识。
 *
 * @param root - 工作区根路径。
 * @returns 无。
 */
export function watchWorkspace(root: string): void {
	if (root === '') return;
	const key = nodeId(root);
	if (watchedWorkspaces.has(key)) return;
	// 先占位：挂载是异步的，同步段里重复调用不能挂两套句柄。
	const watch: WorkspaceWatch = {
		root, handle: null, children: new Map(), timer: null, repos: '', initialized: false,
		checking: false, pendingCheck: false,
	};
	watchedWorkspaces.set(key, watch);
	/*
	 * 工作区根句柄要等挂载完成才记基线：句柄挂上之前的目录内容不产生事件，先算基线会把
	 * 挂载期间的变化当成「本来就这样」。因此这里用 openWatch 拿挂载结果，不用 attachWatch。
	 */
	const opened = openWatch(root, changeListener(
		(message) => `工作区监视句柄报错，已停止监视：${root}：${message}`,
		() => { closeWorkspace(key); },
		() => { scheduleCheck(watch); },
	));
	void opened.opening.then(async (close) => {
		const current = watchedWorkspaces.get(key);
		if (current === undefined) {
			await close().catch(() => undefined);
			return;
		}
		current.handle = close;
		// 先记基线：此后「目录变了」的事件才能据此判断仓库集合是否真的变了。
		await noteWorkspaceChange(current);
		logInfo('watcher', `已开始监视工作区：${root}`);
	}).catch((error: unknown) => {
		closeWorkspace(key);
		logWarn('watcher', `工作区无法监视，仓库集合变化将不会被自动发现：${root}：${errorText(error)}`);
	}).finally(() => {
		while (watchedWorkspaces.size > MAX_WATCHED_WORKSPACES) {
			const oldest = watchedWorkspaces.keys().next();
			if (oldest.done === true) break;
			closeWorkspace(oldest.value);
		}
	});
}

/**
 * 关闭一个工作区的监视。
 *
 * @param key - 工作区标识。
 * @returns 无。
 */
function closeWorkspace(key: string): void {
	const watch = watchedWorkspaces.get(key);
	watchedWorkspaces.delete(key);
	if (watch === undefined) return;
	if (watch.timer !== null) clearTimeout(watch.timer);
	for (const close of watch.children.values()) void close().catch(() => { /* 句柄已关闭 */ });
	watch.children.clear();
	void watch.handle?.().catch(() => { /* 句柄已关闭 */ });
}

/**
 * 关闭全部监视句柄与订阅者。
 *
 * @returns 无。
 */
export function closeRepositoryWatchers(): void {
	logInfo('watcher', `关闭全部监视：${String(watchedRepos.size)} 个仓库、${String(watchedWorkspaces.size)} 个工作区`);
	for (const key of [...watchedRepos.keys()]) closeRepo(key);
	for (const key of [...watchedWorkspaces.keys()]) closeWorkspace(key);
	repoPending.clear();
	mutedUntil.clear();
	worktreeListeners.clear();
	treeListeners.clear();
}
