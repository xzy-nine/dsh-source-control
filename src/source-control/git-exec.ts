/**
 * git 执行层：在指定仓库中以数组参数跑 git，无 shell。
 *
 * 子进程环境、子进程生命周期、空闲跟踪、调用频率告警、只读结果缓存与在途复用、
 * 仓库写事件都在本模块。上层的工作区操作与子模块操作共用这里的 {@link runGit}。
 */
import { cancellableKeys, runCollect, terminateAllChildren, terminateCancellable } from './host-runtime.js';
import { countSpawnInScope, currentAbortSignal } from './refresh-scope.js';
import { isBrokenSubmoduleFailure, withIgnoredSubmoduleDirt } from './submodule-failure.js';
import { createLimiter, type Limiter, type LimiterStats } from './limiter.js';
import type { DebugOperation } from '../shared/debug-info.js';
import { logDebug, logInfo, logTrace, logWarn } from './logger.js';
import { failureLogTail } from './log-format.js';
import { errorText } from '../shared/error-text.js';
import { unsafeRepositoryOf } from '../shared/safe-directory.js';
import { noteUnsafeRepository, unsafeFailureOf } from './unsafe-repos.js';

/** 一次 git 调用的结果。 */
export interface GitResult {
	/** 退出码；被信号终止时为 -1。 */
	readonly code: number;
	/** 标准输出（按 UTF-8 解码）。 */
	readonly stdout: string;
	/** 标准错误（按 UTF-8 解码）。 */
	readonly stderr: string;
}

/** 一次 git 调用的选项。 */
export interface GitOptions {
	/**
	 * 跳过只读结果缓存，强制读取当前值。
	 *
	 * 判定性读取用它：缓存按毫秒计有效期，期间插件之外的写（编辑器、外部命令）不会让缓存失效，
	 * 读到的可能是旧值。
	 */
	readonly noCache?: boolean;
	/**
	 * 不通知仓库写事件。
	 *
	 * 供「可能没改动任何东西」的写命令使用：抓取在远端没有新提交时不改变任何引用，通知会
	 * 让所有面板重取一遍。调用方在确认确有改动后经 {@link notifyRepositoryWriteIn} 补发。
	 */
	readonly quietWrite?: boolean;
	/**
	 * 可停止的登记键。
	 *
	 * 给出时该子进程登记到可停止集合，用户可据此手动停止；省略时不可单独停止。
	 */
	readonly cancelKey?: string | undefined;
	/**
	 * 送进标准输入的内容。
	 *
	 * 给出时该次调用不进结果缓存、不与在途调用复用：缓存键只含参数，同一批参数配不同输入
	 * 会互相顶替（`cat-file --batch` 的输入就是查询本身）。
	 */
	readonly input?: string | undefined;
	/**
	 * 跳过「目录属于其他用户」的登记短路。
	 *
	 * 只有写全局配置的那条命令用它：该命令不读写目标仓库，登记所代表的仓库级拒绝对它不成立。
	 * 其余调用一律保留短路。
	 */
	readonly globalConfigWrite?: boolean;
}

/**
 * 子进程环境：在父进程环境上禁用凭据交互与分页。
 *
 * `GIT_TERMINAL_PROMPT=0` 让缺凭据的远程操作直接失败，而不是挂在等待输入上；
 * `GIT_PAGER` 兜住 git 误判为交互终端的场合。
 *
 * `LANGUAGE` / `LC_ALL` / `LANG` 固定为英文：git 的提示文本参与失败归类（`git-messages.ts`
 * 按英文措辞匹配）与部分解析，随系统语言变化会让这两处行为不一致。父进程已显式给出这些
 * 键时保留用户取值。
 *
 * `GIT_OPTIONAL_LOCKS=0` 只加在只读命令上：它让 git 跳过「刷新索引」这类可选加锁，
 * 读操作因此不必等待写锁、也不会在仓库里留下锁文件。写命令不能设它，否则索引可能不落盘。
 *
 * @param readOnly - 命令是否只读。
 * @returns 传给子进程的环境变量。
 */
function gitEnvironmentIn(state: GitRuntimeState, readOnly = false): NodeJS.ProcessEnv {
	const key = [readOnly ? '1' : '0', process.env.LANGUAGE ?? '', process.env.LC_ALL ?? '', process.env.LANG ?? ''].join('\0');
	const cached = state.environmentCache.get(key);
	if (cached !== undefined) return cached;
	const env = buildGitEnvironment(readOnly);
	state.environmentCache.set(key, env);
	return env;
}

/**
 * 构造子进程环境，未命中缓存时调用一次。
 *
 * @param readOnly - 命令是否只读。
 * @returns 传给子进程的环境变量。
 */
function buildGitEnvironment(readOnly: boolean): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		GIT_TERMINAL_PROMPT: '0',
		GIT_PAGER: 'cat',
		GIT_EDITOR: 'true',
		// 远程操作挂在网络或凭据等待上时自行失败，而不是无限占住子进程。
		GIT_HTTP_LOW_SPEED_LIMIT: '1000',
		GIT_HTTP_LOW_SPEED_TIME: '30',
		GIT_ASKPASS: '',
		SSH_ASKPASS: '',
	};
	if (env.LANGUAGE === undefined) env.LANGUAGE = 'en';
	if (env.LC_ALL === undefined) env.LC_ALL = 'en_US.UTF-8';
	if (env.LANG === undefined) env.LANG = 'en_US.UTF-8';
	if (readOnly) env.GIT_OPTIONAL_LOCKS = '0';
	return env;
}

/** 一定访问远端的子命令。 */
const NETWORK_SUBCOMMANDS = new Set(['fetch', 'push', 'pull', 'clone', 'ls-remote']);

/**
 * 判断一条命令是否会访问远端。
 *
 * 不能只看子命令名：`git remote`（列远程）、`git remote add/set-url`（改配置）都是纯本地，
 * 只有 `remote prune/update` 才联网；`git submodule` 单独用是本地，带 update 才联网。
 *
 * 用途是操作类别判定（联网命令记为 `network`，参与面板的忙碌分级）。
 *
 * @param args - 完整参数数组。
 * @returns 会访问远端时为 true。
 */
function isNetworkCommand(args: readonly string[]): boolean {
	const subcommand = args[0] ?? '';
	if (NETWORK_SUBCOMMANDS.has(subcommand)) return true;
	if (subcommand === 'remote') return args.slice(1).some((arg) => arg === 'prune' || arg === 'update');
	if (subcommand === 'submodule') return args.includes('update');
	return false;
}

/**
 * 规范化仓库路径，作为闸门与缓存的键。
 *
 * 大小写与结尾分隔符在 Windows 上等价，不归一会被当成两个仓库，各自占用一份并发额度。
 *
 * @param cwd - 工作目录。
 * @returns 规范化后的路径。
 */
export function normalizeRepo(cwd: string): string {
	return cwd.replace(/[\\/]+$/, '').toLowerCase();
}

/**
 * 终止所有在跑的 git 子进程。
 *
 * Windows 上父进程退出不会连带结束子进程，遗留的 git.exe 会持有仓库句柄并占 CPU。
 * 终止按受管进程范围下发，整棵进程树一并结束。
 *
 * @returns 无。
 */
export function killRunningGit(): void {
	terminateAllChildren();
}

/**
 * 停止一次可停止的 git 操作。
 *
 * 用户手动停止的入口：整棵进程树被终止，等待该子进程的调用方因此立即得到失败结果，
 * 不会一直挂着。本地命令与联网命令都可停止，是否可停在发起侧决定。
 *
 * @param key - 停止键。
 * @returns 实际终止的子进程数；为 0 表示该操作已经结束。
 */
export function cancelGitOperation(key: string): number {
	return terminateCancellable(key);
}

/**
 * 当前在跑的可停止操作键。
 *
 * @returns 停止键列表。
 */
export function runningCancellableKeys(): string[] {
	return cancellableKeys();
}

/* 宿主退出与终止信号下都收尾；重复调用无副作用。 */
process.once('exit', killRunningGit);
process.once('SIGINT', killRunningGit);
process.once('SIGTERM', killRunningGit);
process.once('beforeExit', killRunningGit);

/** 一次操作的类别；只读操作之间自由并发，写操作参与 idle 判定。 */
export type GitOperationKind = 'status' | 'log' | 'refs' | 'config' | 'diff' | 'write' | 'network' | 'other';

/** 一条在跑的操作。 */
interface GitOperation {
	readonly kind: GitOperationKind;
	readonly readOnly: boolean;
	readonly repo: string;
}

/**
 * git 执行层的运行期状态：每个插件实例一份。
 *
 * 环境缓存、操作登记、调用率诊断、只读结果缓存、在途复用、只读闸门与写事件订阅全部挂在
 * 实例上；{@link createGitRuntime} 造出一份绑定到该状态的对象。
 */
interface GitRuntimeState {
	readonly environmentCache: Map<string, NodeJS.ProcessEnv>;
	readonly runningOperations: Map<string, Set<GitOperation>>;
	readonly idleListeners: Set<() => void>;
	callSample: number;
	readonly callTimestamps: Map<string, number[]>;
	readonly lastWarnAt: Map<string, number>;
	readonly resultCache: Map<string, { result: GitResult; expiresAt: number }>;
	readonly inFlightGit: Map<string, Promise<GitResult>>;
	readonly readGate: Limiter;
	readonly writeListeners: Set<(repo: string, surface: WriteSurface) => void>;
}

/** 造一份空的运行期状态。 */
function createGitRuntimeState(): GitRuntimeState {
	return {
		environmentCache: new Map(),
		runningOperations: new Map(),
		idleListeners: new Set(),
		callSample: 0,
		callTimestamps: new Map(),
		lastWarnAt: new Map(),
		resultCache: new Map(),
		inFlightGit: new Map(),
		readGate: createLimiter(8),
		writeListeners: new Set(),
	};
}

/** 操作类别中哪些属于只读；只读操作不参与 idle 判定，可自由并发。 */
const READ_ONLY_KINDS = new Set<GitOperationKind>(['status', 'log', 'refs', 'config', 'diff', 'other']);

/**
 * 登记一条操作开始。
 *
 * @param state - 运行期状态。
 * @param repo - 规范化后的仓库路径。
 * @param kind - 操作类别。
 * @returns 该操作的句柄，用于结束登记。
 */
function startOperation(state: GitRuntimeState, repo: string, kind: GitOperationKind): GitOperation {
	const operation: GitOperation = { kind, readOnly: READ_ONLY_KINDS.has(kind), repo };
	let set = state.runningOperations.get(repo);
	if (set === undefined) { set = new Set(); state.runningOperations.set(repo, set); }
	set.add(operation);
	return operation;
}

/**
 * 注销一条操作，并唤醒 idle 等待者。
 *
 * @param repo - 规范化后的仓库路径。
 * @param operation - 操作句柄。
 * @param state - 运行期状态。
 * @returns 无。
 */
function endOperation(state: GitRuntimeState, repo: string, operation: GitOperation): void {
	const set = state.runningOperations.get(repo);
	if (set === undefined) return;
	set.delete(operation);
	if (set.size === 0) state.runningOperations.delete(repo);
	for (const notify of state.idleListeners) notify();
}

/**
 * 是否没有在跑的写操作满足给定判据。
 *
 * 只读操作从不计入：两个空闲判据的差别只在是否把联网命令算作「在跑」，遍历与仓库过滤
 * 因此共用这一处。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param matches - 该写操作是否算作阻塞。
 * @returns 没有匹配合适的写操作在跑时为 true。
 */
function noOperationMatches(state: GitRuntimeState, repo: string | undefined, matches: (operation: GitOperation) => boolean): boolean {
	for (const [key, set] of state.runningOperations) {
		if (repo !== undefined && key !== normalizeRepo(repo)) continue;
		for (const operation of set) {
			if (!operation.readOnly && matches(operation)) return false;
		}
	}
	return true;
}

/**
 * 读取在跑操作的快照。
 *
 * @param state - 运行期状态。
 * @returns 每条在跑操作的类别、只读标记与仓库。
 */
function runningOperationInfosIn(state: GitRuntimeState): DebugOperation[] {
	const out: DebugOperation[] = [];
	for (const [repo, set] of state.runningOperations) {
		for (const operation of set) out.push({ kind: operation.kind, readOnly: operation.readOnly, repo });
	}
	return out;
}

/**
 * 是否没有写操作在跑（含联网命令）。
 *
 * 只读操作（status / log / diff / refs / config）不算忙：它们之间互不冲突，
 * 让它们参与判定会让刷新在只读查询期间一直等待。
 *
 * 读取视图不用它 —— 见 {@link isLocalSettledIn}：联网命令不改写本地状态，等它们会让两个分区
 * 在一次推送的整段时间里空白。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param state - 运行期状态。
 * @returns 没有写操作在跑时为 true。
 */
function isGitIdleIn(state: GitRuntimeState, repo?: string): boolean {
	return noOperationMatches(state, repo, () => true);
}

/**
 * 是否没有会改写本地状态的操作在跑。
 *
 * 本地状态指工作区、索引与引用。与 {@link isGitIdleIn} 的区别是联网命令不算阻塞：推送与抓取期间
 * 本地对象库与工作区都不被改写，引用由 git 逐个原子更新（写中间文件后重命名），读到的要么是
 * 命令前、要么是命令后的一致状态。一次推送可能挂几十秒到几分钟，等它会让变更列表与提交图整段空白。
 *
 * 写操作（提交、合并、检出、重置等）仍要等：它们会连续改写多个引用与索引，中途读到的组合不一致。
 *
 * @param repo - 限定仓库；省略时检查所有仓库。
 * @param state - 运行期状态。
 * @returns 没有会改写本地状态的操作在跑时为 true。
 */
function isLocalSettledIn(state: GitRuntimeState, repo?: string): boolean {
	return noOperationMatches(state, repo, (operation) => operation.kind !== 'network');
}

/**
 * 等到条件成立；每次有操作结束就重判一次。
 *
 * @param ready - 条件判据。
 * @param signal - 取消信号；已取消时立即返回。
 * @param state - 运行期状态。
 * @returns 无。
 */
async function waitUntil(state: GitRuntimeState, ready: () => boolean, signal?: AbortSignal): Promise<void> {
	while (!ready()) {
		if (signal?.aborted === true) return;
		await new Promise<void>((resolve) => {
			const notify = (): void => { state.idleListeners.delete(notify); resolve(); };
			state.idleListeners.add(notify);
		});
	}
}

/**
 * 等到没有写操作在跑（含联网命令）。
 *
 * 提交、合并这类会改写索引或工作区的操作，以及需要独占仓库的联网操作都用它。
 *
 * @param repo - 限定仓库；省略时等待所有仓库。
 * @param signal - 取消信号。
 * @param state - 运行期状态。
 * @returns 无。
 */
async function whenGitIdleIn(state: GitRuntimeState, repo?: string, signal?: AbortSignal): Promise<void> {
	await waitUntil(state, () => isGitIdleIn(state, repo), signal);
}

/**
 * 等到没有会改写本地状态的操作在跑（联网命令不算）。
 *
 * 读工作区与读提交图都用它：推送与抓取期间本地状态不被改写，等它们会让两个分区在整段网络
 * 操作里空白。
 *
 * @param repo - 限定仓库；省略时等待所有仓库。
 * @param signal - 取消信号。
 * @param state - 运行期状态。
 * @returns 无。
 */
async function whenLocalSettledIn(state: GitRuntimeState, repo?: string, signal?: AbortSignal): Promise<void> {
	await waitUntil(state, () => isLocalSettledIn(state, repo), signal);
}

/**
 * 按命令推断操作类别。
 *
 * @param args - 完整参数数组。
 * @returns 操作类别。
 */
function kindOf(args: readonly string[]): GitOperationKind {
	const subcommand = args[0] ?? '';
	if (subcommand === 'status') return 'status';
	if (subcommand === 'log' || subcommand === 'show' || subcommand === 'rev-list') return 'log';
	if (subcommand === 'for-each-ref' || subcommand === 'rev-parse' || subcommand === 'symbolic-ref' || subcommand === 'reflog') return 'refs';
	if (subcommand === 'config') return 'config';
	if (subcommand === 'diff') return 'diff';
	if (isNetworkCommand(args)) return 'network';
	if (!isReadOnly(args)) return 'write';
	return 'other';
}

/**
 * 诊断用限流器：只记录、不阻断。
 *
 * 按调用方分组统计每秒调用数，超过阈值时记一条日志。用途是发现「谁在刷屏调 git」，
 * 而不是限制正常使用 —— 硬限流会把多仓库并行刷新串行化。
 */
const CALL_WINDOW_MS = 1000;
const CALL_WARN_THRESHOLD = 100;
const CALL_WARN_COOLDOWN_MS = 10000;

/** 调用率诊断的采样间隔：每这么多次 git 调用才取一次调用栈。 */
const CALL_SAMPLE_EVERY = 20;

/**
 * 记一次调用；超阈值时按调用点输出一条告警。
 *
 * 这是诊断代码，不是热路径的职责：取调用栈要构造 `Error` 并切分字符串，按每次 git 调用执行
 * 会成为可观的开销。因此每 {@link CALL_SAMPLE_EVERY} 次才真正采样一次，计数按采样次数换算。
 *
 * @param args - 完整参数数组。
 * @param state - 运行期状态。
 * @returns 无。
 */
function checkCallRate(state: GitRuntimeState, args: readonly string[]): void {
	state.callSample += 1;
	if (state.callSample % CALL_SAMPLE_EVERY !== 0) return;
	const caller = new Error().stack?.split('\n')[3]?.trim() ?? 'unknown';
	const now = Date.now();
	const recent = (state.callTimestamps.get(caller) ?? []).filter((at) => now - at < CALL_WINDOW_MS);
	recent.push(now);
	// 调用点数有界（按源码里的调用点计），但长会话里仍可能积累到上百条：超限时整表重置。
	if (state.callTimestamps.size > 64 && !state.callTimestamps.has(caller)) state.callTimestamps.clear();
	state.callTimestamps.set(caller, recent);
	// 阈值按采样次数折算回真实调用数：采样间隔为 N 时，M 个样本对应 M×N 次调用。
	if (recent.length * CALL_SAMPLE_EVERY < CALL_WARN_THRESHOLD) return;
	const warnedAt = state.lastWarnAt.get(caller) ?? 0;
	if (now - warnedAt < CALL_WARN_COOLDOWN_MS) return;
	state.lastWarnAt.set(caller, now);
	logWarn('git', `git 调用过于频繁（1 秒内约 ${String(recent.length * CALL_SAMPLE_EVERY)} 次），调用点 ${caller}：git ${describeGitArgs(args)}`);
}

/**
 * 结果缓存的条数上限。
 *
 * 游标分页的每页 key 都不同（含起始 hash），且取回后不会再读第二次；不设上限时翻几百页就会
 * 把每页结果永久留在宿主内存里。上限按「同时活跃的查询数」定，够覆盖面板的重复读，又不随
 * 翻页数增长。
 */
const MAX_CACHE_ENTRIES = 64;

/**
 * 只读子命令的结果缓存时长。
 *
 * 面板在编辑期间会按节拍反复读同一份不变的数据；一次 git 约 70–90ms，若调用间隔大于
 * 执行时间，在途复用命不中，缓存按节拍命中即可避免整轮重复起进程。
 */
const CACHE_TTL_MS = 200;

/**
 * 输出取决于工作区或索引当前内容的只读子命令：它们不进结果缓存。
 *
 * 缓存的失效只覆盖插件自己执行的写命令，插件之外的写（编辑器、外部命令）无从感知，
 * 缓存期内读到的因此可能是旧值。子模块的内部改动更会改变父仓库 `status` 的结果，
 * 失效范围再宽也覆盖不到。因此这类命令一律现读现用。
 */
const WORKTREE_DEPENDENT_SUBCOMMANDS: ReadonlySet<string> = new Set(['status', 'diff', 'ls-files']);

/**
 * 写入一条只读结果，并维持缓存上限。
 *
 * 淘汰顺序：先删过期项，仍超上限时按插入序删最旧。Map 保持插入序，因此无需额外维护 LRU 链。
 *
 * @param key - 缓存键。
 * @param result - 结果。
 * @param state - 运行期状态。
 * @returns 无。
 */
function setCachedResult(state: GitRuntimeState, key: string, result: GitResult): void {
	const now = Date.now();
	state.resultCache.set(key, { result, expiresAt: now + CACHE_TTL_MS });
	if (state.resultCache.size <= MAX_CACHE_ENTRIES) return;
	for (const [existing, entry] of state.resultCache) {
		if (state.resultCache.size <= MAX_CACHE_ENTRIES) break;
		if (entry.expiresAt <= now) state.resultCache.delete(existing);
	}
	while (state.resultCache.size > MAX_CACHE_ENTRIES) {
		const oldest = state.resultCache.keys().next();
		if (oldest.done === true) break;
		state.resultCache.delete(oldest.value);
	}
}

/**
 * 只读命令的精确形态：子命令 + 允许出现的开关前缀。
 *
 * 不能只看第一个子命令名：`git remote`（读远程列表）与 `git remote add/remove/prune`（写）同首参，
 * `branch`/`tag`/`worktree`/`config` 也都如此；按名字放行会把写操作当只读缓存，写后读到旧值。
 * 因此这里逐一列出确认只读的形态，未列出的一律当作写操作（不缓存、并失效该仓库缓存）。
 */
const READ_ONLY_FORMS: ReadonlyArray<{ subcommand: string; allow?: readonly string[]; deny?: readonly string[] }> = [
	// 总是只读：这些子命令没有写形态。
	{ subcommand: 'status' },
	{ subcommand: 'diff' },
	{ subcommand: 'diff-tree' },
	{ subcommand: 'log' },
	{ subcommand: 'show' },
	{ subcommand: 'for-each-ref' },
	{ subcommand: 'rev-list' },
	{ subcommand: 'reflog' },
	{ subcommand: 'ls-files' },
	{ subcommand: 'cat-file' },
	{ subcommand: 'describe' },
	{ subcommand: 'symbolic-ref' },
	{ subcommand: 'rev-parse' },
	{ subcommand: 'remote', deny: ['add', 'remove', 'rm', 'rename', 'set-url', 'set-branches', 'set-head', 'prune', 'update'] },
	{ subcommand: 'branch', deny: ['-d', '-D', '-m', '-M', '-c', '-C', '--delete', '--move', '--copy', '--set-upstream-to', '--unset-upstream', '--edit-description'] },
	{ subcommand: 'tag', deny: ['-d', '-a', '-s', '-m', '-f', '--delete', '--annotate', '--force'] },
	{ subcommand: 'worktree', deny: ['add', 'remove', 'prune', 'move', 'lock', 'unlock', 'repair'] },
	{ subcommand: 'config', allow: ['--list', '-l', '--get', '--get-all', '--get-regexp', '--get-urlmatch'] },
];

/**
 * 取子命令在参数数组中的下标。
 *
 * git 允许全局选项出现在子命令前，本仓库传入的是 `-c key=value`（见 `git-query.ts` 的
 * `getLog`）。函数跳过已识别的全局选项，取第一个非选项参数作为子命令；未识别的全局选项
 * 不跳过，这类命令按写操作处理。
 *
 * @param args - 完整参数数组。
 * @returns 子命令的下标。
 */
function subcommandIndex(args: readonly string[]): number {
	let index = 0;
	while (args[index] === '-c' && index + 1 < args.length) index += 2;
	return index;
}

/**
 * 判断一条命令是否只读。
 *
 * @param args - 完整参数数组。
 * @returns 确认只读时为 true。
 */
function isReadOnly(args: readonly string[]): boolean {
	const start = subcommandIndex(args);
	const form = READ_ONLY_FORMS.find((entry) => entry.subcommand === (args[start] ?? ''));
	if (form === undefined) return false;
	const rest = args.slice(start + 1);
	if (form.deny !== undefined && rest.some((arg) => form.deny?.includes(arg))) return false;
	// 有 allow 清单的子命令必须命中其一，避免 `git config key value`（写）被放行。
	if (form.allow !== undefined && !rest.some((arg) => form.allow?.includes(arg))) return false;
	return true;
}

/**
 * 判断一条只读命令的输出是否随工作区或索引的当前内容变化。
 *
 * @param args - 完整参数数组。
 * @returns 依赖当前内容时为 true。
 */
function dependsOnWorktree(args: readonly string[]): boolean {
	return WORKTREE_DEPENDENT_SUBCOMMANDS.has(args[subcommandIndex(args)] ?? '');
}

/**
 * 清掉某个仓库的只读缓存。
 *
 * 失效范围含该路径的所有祖先：子模块的写会改变父仓库 `status` 的结果（父仓库把子模块的
 * 内部改动记成自身的一条条目），因此子模块目录下的写必须让父仓库的缓存一并失效。
 * 链接工作树与主仓库共用 git 公共目录，两者的状态互为镜像，同样由前缀关系覆盖。
 *
 * @param repo - 规范化后的仓库路径。
 * @param state - 运行期状态。
 * @returns 无。
 */
function invalidateRepo(state: GitRuntimeState, repo: string): void {
	for (const key of state.resultCache.keys()) {
		// 键形如 `<仓库>\0<参数>`：取仓库部分与各祖先前缀比对。
		const separator = key.indexOf('\u0000');
		if (separator === -1) continue;
		const cached = key.slice(0, separator);
		if (cached === repo || repo.startsWith(`${cached}/`) || cached.startsWith(`${repo}/`)) {
			state.resultCache.delete(key);
		}
	}
}

/**
 * 只读命令的全局并发上限。
 *
 * 发现、补齐与同步三处扇出会同时压上大量文件系统读与 git 子进程，而 libuv 线程池只有 4 个
 * 线程。上限取 8：够覆盖一次多仓库刷新，又不至于让等待队列长到用户可感知。写命令不入此闸门。
 */
const READ_CONCURRENCY = 8;

/**
 * 只读命令闸门的当前占用与上限。
 *
 * @param state - 运行期状态。
 * @returns 上限、已占额度与排队数。
 */
function readGateStatsIn(state: GitRuntimeState): LimiterStats & { readonly limit: number } {
	return { ...state.readGate.stats(), limit: READ_CONCURRENCY };
}

/**
 * 作废一个仓库的只读结果缓存。
 *
 * 供「按外部变化作废全部缓存」的调用方使用：写命令的失效在 {@link runGit} 里已经自动发生，
 * 但插件之外的写（别的进程、编辑器、外部命令）不经过执行层，只有显式调用才能让这一层跟上。
 *
 * @param repo - 仓库路径。
 * @param state - 运行期状态。
 * @returns 无。
 */
function invalidateReadCacheIn(state: GitRuntimeState, repo: string): void {
	invalidateRepo(state, normalizeRepo(repo));
}

/**
 * 仓库写操作的观察者：参数为仓库路径（调用方给出的原样写法）。
 *
 * 面板订阅它来即时反映别的会话、别的工作区或外部进程对同一仓库的改动 —— 那些改动不产生
 * 当前会话的事件，事件驱动的刷新看不到。通知不携带任何数据，由接收方自行重读。
 *
 * 判据是「写命令跑完了」，不是「退出码为 0」：冲突合并、拣选冲突与变基停下都以非零退出，
 * 但仓库已被改动（建立了待合并状态与未解决条目），此时仍必须通知。
 */
/**
 * 一次写操作的影响面。
 *
 * `index`：只动索引或工作区，不改变 HEAD、引用与贮藏 —— 提交图窗口与仓库信息因此仍然有效。
 * `history`：其余一切写操作，含未知子命令。
 */
export type WriteSurface = 'history' | 'index';

/** 只影响索引与工作区的写子命令；不在表内的一律按 `history`。 */
const INDEX_ONLY_WRITES: ReadonlySet<string> = new Set(['add', 'restore', 'clean', 'rm', 'update-index', 'mv', 'checkout-index']);

/**
 * 判定一条写命令的影响面。
 *
 * @param args - 完整参数数组。
 * @returns 影响面。
 */
function writeSurfaceOf(args: readonly string[]): WriteSurface {
	return INDEX_ONLY_WRITES.has(args[subcommandIndex(args)] ?? '') ? 'index' : 'history';
}

/**
 * 订阅仓库写操作。
 *
 * @param listener - 写命令结束后调用，参数为仓库路径与影响面。
 * @param state - 运行期状态。
 * @returns 取消订阅。
 */
function onRepositoryWriteIn(state: GitRuntimeState, listener: (repo: string, surface: WriteSurface) => void): () => void {
	state.writeListeners.add(listener);
	return () => { state.writeListeners.delete(listener); };
}

/**
 * 通知一次仓库写操作。
 *
 * @param cwd - 工作目录，调用方给出的原样写法。
 * @param surface - 影响面。
 * @param state - 运行期状态。
 * @returns 无。
 */
function notifyWrite(state: GitRuntimeState, cwd: string, surface: WriteSurface): void {
	for (const listener of state.writeListeners) {
		try {
			listener(cwd, surface);
		} catch {
			/* 观察者自身的异常不影响命令结果 */
		}
	}
}

/**
 * 通知一次仓库写入事件。
 *
 * 供以 {@link GitOptions.quietWrite} 执行、事后才确认确有改动的命令补发。补发者已确认改动了
 * 引用或历史，因此按 `history` 通知。
 *
 * @param repo - 仓库路径。
 * @returns 无。
 */
function notifyRepositoryWriteIn(state: GitRuntimeState, repo: string): void {
	notifyWrite(state, repo, 'history');
}

/**
 * 失败文本是「目录属于其他用户」时记下该仓库。
 *
 * 记下之后同一仓库的调用直接返回同一条失败而不起子进程，直到用户授权该目录或显式重试。
 *
 * @param stderr - git 的标准错误。
 * @param cwd - 该次调用的工作目录。
 * @returns 无。
 */
function noteUnsafeFrom(stderr: string, cwd: string): void {
	const unsafe = unsafeRepositoryOf(stderr);
	if (unsafe !== null) noteUnsafeRepository(cwd, unsafe.directory);
}

/**
 * 运行一次 git。
 *
 * 子进程无法启动（git 不在 PATH、工作目录不存在）时不抛错，而是以退出码 -1 与
 * stderr 为异常文本返回，使调用方的错误处理与 git 自身失败走同一条路径。
 *
 * 同一仓库上参数完全相同的并发调用共享一个子进程；只读命令另有短时结果缓存。
 * 不设超时：git 自身在远端不可达或凭据缺失时会结束进程，钩子是仓库自身的脚本。
 *
 * @param args - 参数数组，按原样传给 git（不经过 shell）。
 * @param cwd - 工作目录，必须是仓库或其子目录。
 * @param options - 见 {@link GitOptions}；省略时只读命令走缓存。
 * @returns 退出码与输出。
 */
async function runGitIn(state: GitRuntimeState, args: readonly string[], cwd: string, options: GitOptions = {}): Promise<GitResult> {
	const readOnly = isReadOnly(args);
	const repo = normalizeRepo(cwd);
	/*
	 * 目录所有权被 git 拒绝的仓库不起子进程：这类失败在用户显式授权该目录之前不可能恢复，
	 * 反复调用只会让后台扫描与轮询白白起进程。解除见 `unsafe-repos.ts`。
	 */
	const unsafeFailure = unsafeFailureOf(cwd);
	if (unsafeFailure !== null && options.globalConfigWrite !== true) return { code: -1, stdout: '', stderr: unsafeFailure };
	// 参数用 JSON 序列化：join(' ') 会让 ['a b'] 与 ['a','b'] 撞成同一个键。
	const key = `${repo}\u0000${JSON.stringify(args)}`;
	// 输出随工作区或索引当前内容变化的只读命令，以及自带标准输入的调用，都不进缓存。
	const cacheable = readOnly && !dependsOnWorktree(args) && options.noCache !== true && options.input === undefined;

	if (cacheable) {
		const cached = state.resultCache.get(key);
		if (cached !== undefined && cached.expiresAt > Date.now()) return cached.result;
	}
	/*
	 * 只读命令共享在途子进程，与结果缓存解耦：`status`、`diff`、`ls-files` 的输出随工作区与索引
	 * 当前内容变化，因此不进结果缓存，但仍可复用正在跑的那个进程。客户端中止后重发、刷新与只取
	 * 快照并发时因此只跑一次 git。写命令一律独立执行。
	 */
	if (readOnly && options.input === undefined) {
		const pending = state.inFlightGit.get(key);
		if (pending !== undefined) return pending;
	}

	// 只记录不阻断的调用率诊断：采样，见 checkCallRate。
	checkCallRate(state, args);
	const operation = startOperation(state, repo, kindOf(args));
	/*
	 * 只读命令的首次执行过全局闸门：发现、补齐与同步三处扇出会同时压上数百个 `stat` 与几十个
	 * git，而 libuv 线程池只有 4 个线程。在途复用命中时直接返回，不占额度。写命令不入队：
	 * 它们互不冲突，串行化会让多仓库刷新停摆。
	 */
	const run = async (): Promise<GitResult> => {
		try {
			return await spawnGit(state, args, cwd, options.cancelKey, options.input);
		} finally {
			endOperation(state, repo, operation);
		}
	};
	const task = readOnly ? state.readGate(run) : run();

	// 写操作先失效该仓库的只读缓存：否则「写 → 立刻读」的序列会命中写前缓存。
	// 所有 git 调用都经这里，因此无需在二十余处写操作里各自挂失效。
	if (!readOnly) invalidateRepo(state, repo);

	if (readOnly && options.input === undefined) state.inFlightGit.set(key, task);
	try {
		const result = await task;
		/*
		 * 只读命令按调试、写命令按信息、失败按警告记一条。
		 *
		 * 查询型只读命令的非零退出是正常答案（例如 `config --get` 未配置、`rev-parse --verify`
		 * 目标不存在），不记警告，否则日志里全是「失败」而看不出真正的错误。
		 */
		if (result.code !== 0) noteUnsafeFrom(result.stderr, cwd);
		if (result.code !== 0 && readOnly && isProbeCommand(args)) {
			logDebug('git', `只读查询无结果（退出码 ${String(result.code)}）：git ${describeGitArgs(args)}，仓库 ${repo}`);
		} else if (result.code !== 0) {
			logWarn('git', `git 命令失败（退出码 ${String(result.code)}）：git ${describeGitArgs(args)}，仓库 ${repo}${failureLogTail(result.stderr)}`);
		} else if (readOnly) {
			logTrace('git', `执行只读 git 命令：git ${describeGitArgs(args)}，仓库 ${repo}`);
		} else {
			logInfo('git', `执行写操作 git 命令：git ${describeGitArgs(args)}，仓库 ${repo}`);
		}
		// 只有成功且只读才缓存：失败结果缓存会让瞬时错误固化 200ms。
		// 跳过缓存的调用不写入，也不取用：它读的是当前值，入缓存会把该值再固化 200ms。
		if (cacheable && result.code === 0) setCachedResult(state, key, result);
		// 写命令跑完即通知：非零退出也可能是冲突合并这类已改动仓库的情形。
		// 负退出码表示子进程未能启动，仓库没有被改动，不通知。
		if (!readOnly && result.code >= 0 && options.quietWrite !== true) notifyWrite(state, cwd, writeSurfaceOf(args));
		return result;
	} finally {
		if (readOnly && options.input === undefined) state.inFlightGit.delete(key);
	}
}

/** 值属于自由文本的参数名：日志里屏蔽其取值，避免把提交信息等写进日志。 */
const MASKED_VALUE_ARGS: ReadonlySet<string> = new Set(['-m', '--message', '--body', '-b', '--author', '--committer', '--grep', '-S', '-G']);

/**
 * 带值参数的可读描述，屏蔽黑名单里的取值。
 *
 * 以 `名字=取值` 给出的参数整段换成 `名字=<已屏蔽>`；取值作为下一个参数给出时按 `keepValue`
 * 决定替换还是保留原文。
 *
 * @param args - 参数数组。
 * @param masked - 取值属于自由文本的参数名。
 * @param keepValue - 取值即使被屏蔽也保留原文的参数名，用于取值本身可读的参数。
 * @returns 描述文本。
 */
export function describeMaskedArgs(
	args: readonly string[],
	masked: ReadonlySet<string>,
	keepValue: ReadonlySet<string> = new Set<string>(),
): string {
	const parts: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		const name = arg.split('=')[0];
		const hit = masked.has(arg) || masked.has(name);
		parts.push(hit ? `${name}=<已屏蔽>` : arg);
		if (hit && !arg.includes('=') && index + 1 < args.length) {
			parts.push(keepValue.has(name) ? args[index + 1] : '<已屏蔽>');
			index += 1;
		}
	}
	return parts.join(' ');
}

/**
 * git 参数的可读描述，屏蔽自由文本取值。
 *
 * @param args - 参数数组。
 * @returns 描述文本。
 */
export function describeGitArgs(args: readonly string[]): string {
	return describeMaskedArgs(args, MASKED_VALUE_ARGS);
}

/**
 * 执行一条 git 命令，把失败折成可读文本而不抛错。
 *
 * 供一次尝试可失败、失败即结论的调用点使用（分段暂存、冲突解决）。需要区分
 * 「命令不存在」等查询型失败的调用方用 {@link isProbeCommand} 与原始结果。
 *
 * @param args - 参数数组。
 * @param repo - 仓库路径。
 * @returns 失败原因；成功为 null。
 */
async function runGitAttemptIn(state: GitRuntimeState, args: readonly string[], repo: string): Promise<string | null> {
	try {
		await gitOrThrowIn(state, args, repo);
		return null;
	} catch (error) {
		return errorText(error);
	}
}

/**
 * 查询型只读命令：非零退出表示「没有这个值」，不是错误。
 *
 * 覆盖 `config --get`、`rev-parse --verify`、`symbolic-ref`、`show-ref --quiet` 与
 * `check-ref-format` 这类用法 —— 它们的失败是调用方的正常分支之一。
 *
 * @param args - 完整参数数组。
 * @returns 属于查询型命令时为 true。
 */
export function isProbeCommand(args: readonly string[]): boolean {
	const command = args[0];
	const flags = args.slice(1);
	const quiet = flags.includes('--quiet') || flags.includes('-q');
	if (command === 'config') return flags.includes('--get');
	if (command === 'rev-parse') return flags.includes('--verify');
	if (command === 'symbolic-ref' || command === 'check-ref-format') return true;
	if (command === 'show-ref') return quiet;
	return false;
}


/**
 * 启动一个 git 子进程。
 *
 * 不设时长上限：钩子由仓库自身的脚本决定时长，联网命令等不到响应时也不该由插件替用户
 * 判定放弃。挂住的命令由用户手动停止，见 {@link cancelGitOperation}。
 *
 * 请求已中止时直接返回失败：已无人会读这一轮的输出。
 *
 * @param args - 参数数组。
 * @param cwd - 工作目录。
 * @param cancelKey - 可停止的登记键。
 * @param input - 送进标准输入的内容。
 * @returns 子进程结果。
 */
function spawnGit(state: GitRuntimeState, args: readonly string[], cwd: string, cancelKey?: string, input?: string): Promise<GitResult> {
	const signal = currentAbortSignal();
	if (signal?.aborted === true) return Promise.resolve({ code: -1, stdout: '', stderr: '请求已中止' });
	countSpawnInScope();
	return runCollect({
		command: 'git', args, cwd, env: gitEnvironmentIn(state, isReadOnly(args)),
		...(cancelKey === undefined ? {} : { cancelKey }),
		...(input === undefined ? {} : { input }),
		...(signal === undefined ? {} : { abortSignal: signal }),
	});
}

/**
 * 运行一次 git，非零退出码时抛出携带 stderr 的错误。
 *
 * @param args - 参数数组。
 * @param cwd - 工作目录。
 * @returns 标准输出。
 */
async function gitOrThrowIn(state: GitRuntimeState, args: readonly string[], cwd: string): Promise<string> {
	const result = await runGitIn(state, args, cwd);
	if (result.code !== 0) {
		/*
		 * 损坏的子模块登记会让整条 status / diff 失败，但仓库本身仍然可用：按忽略子模块
		 * 工作树内部改动的口径重跑一次，其余改动照常读。只在这一类失败上降级，正常仓库的
		 * 取数口径不变。
		 */
		if (isBrokenSubmoduleFailure(result.stderr)) {
			const retried = await runGitIn(state, withIgnoredSubmoduleDirt(args), cwd);
			if (retried.code === 0) {
				logWarn('git', `子模块的模块目录不可用，已按忽略其内部改动重跑：git ${describeGitArgs(args)}，仓库 ${normalizeRepo(cwd)}`);
				return retried.stdout;
			}
		}
		// 走查错误信息，git 的失败原因在 stderr；为空时退回 stdout。
		throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0] ?? ''} 执行失败`);
	}
	return result.stdout;
}

/**
 * 按字符预算切分路径参数。
 *
 * Windows 单个命令行上限 32767 字符，超出时 spawn 直接以 ENAMETOOLONG 失败；路径还要
 * 计入引号与分隔符，因此取上限的一半作预算。
 */
const PATH_BATCH_CHARS = 16000;

/**
 * 按字符预算切分路径参数。
 *
 * @param paths - 要传给 git 的路径。
 * @returns 逐批的路径；空输入时为空数组。
 */
export function pathBatches(paths: readonly string[]): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let size = 0;
	for (const path of paths) {
		// 每个参数按「内容 + 引号 + 分隔符」估算。
		const cost = path.length + 3;
		if (current.length > 0 && size + cost > PATH_BATCH_CHARS) {
			batches.push(current);
			current = [];
			size = 0;
		}
		current.push(path);
		size += cost;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

/**
 * 分批执行一条带路径参数的 git 命令，逐批串行。
 *
 * @param repo - 仓库路径。
 * @param argsOf - 由一批路径构造完整参数数组。
 * @param paths - 要传给 git 的路径。
 * @returns 各批标准输出拼接。
 */
async function gitInPathBatchesIn(
	state: GitRuntimeState,
	repo: string,
	argsOf: (batch: readonly string[]) => string[],
	paths: readonly string[],
): Promise<string> {
	let output = '';
	for (const batch of pathBatches(paths)) output += await gitOrThrowIn(state, argsOf(batch), repo);
	return output;
}

/** git 执行层对外能力面：一份运行期状态绑定出的全部操作。 */
export interface GitRuntime {
	readonly runGit: (args: readonly string[], cwd: string, options?: GitOptions) => Promise<GitResult>;
	readonly gitOrThrow: (args: readonly string[], cwd: string) => Promise<string>;
	readonly runGitAttempt: (args: readonly string[], repo: string) => Promise<string | null>;
	readonly gitInPathBatches: (repo: string, argsOf: (batch: readonly string[]) => string[], paths: readonly string[]) => Promise<string>;
	readonly whenGitIdle: (repo?: string, signal?: AbortSignal) => Promise<void>;
	readonly whenLocalSettled: (repo?: string, signal?: AbortSignal) => Promise<void>;
	readonly isGitIdle: (repo?: string) => boolean;
	readonly isLocalSettled: (repo?: string) => boolean;
	readonly onRepositoryWrite: (listener: (repo: string, surface: WriteSurface) => void) => () => void;
	readonly notifyRepositoryWrite: (repo: string) => void;
	readonly invalidateReadCache: (repo: string) => void;
	readonly runningOperationInfos: () => DebugOperation[];
	readonly readGateStats: () => LimiterStats & { readonly limit: number };
}

/** 造一份独立的 git 执行层运行期；每个插件实例一份。 */
export function createGitRuntime(): GitRuntime {
	const state = createGitRuntimeState();
	return {
		runGit: (args, cwd, options) => runGitIn(state, args, cwd, options),
		gitOrThrow: (args, cwd) => gitOrThrowIn(state, args, cwd),
		runGitAttempt: (args, repo) => runGitAttemptIn(state, args, repo),
		gitInPathBatches: (repo, argsOf, paths) => gitInPathBatchesIn(state, repo, argsOf, paths),
		whenGitIdle: (repo, signal) => whenGitIdleIn(state, repo, signal),
		whenLocalSettled: (repo, signal) => whenLocalSettledIn(state, repo, signal),
		isGitIdle: (repo) => isGitIdleIn(state, repo),
		isLocalSettled: (repo) => isLocalSettledIn(state, repo),
		onRepositoryWrite: (listener) => onRepositoryWriteIn(state, listener),
		notifyRepositoryWrite: (repo) => { notifyRepositoryWriteIn(state, repo); },
		invalidateReadCache: (repo) => { invalidateReadCacheIn(state, repo); },
		runningOperationInfos: () => runningOperationInfosIn(state),
		readGateStats: () => readGateStatsIn(state),
	};
}

/** 进程内默认的 git 运行期；由插件入口在装载时替换为实例自己的那一份。 */
let defaultGitRuntime: GitRuntime | undefined;

/** 取当前默认的 git 运行期；未显式设置时懒建一份。 */
export function defaultGit(): GitRuntime {
	if (defaultGitRuntime === undefined) defaultGitRuntime = createGitRuntime();
	return defaultGitRuntime;
}

/**
 * 替换默认的 git 运行期。
 *
 * @param runtime - 新的运行期；传 undefined 归还懒建的那一份。
 */
export function setDefaultGitRuntime(runtime: GitRuntime | undefined): void {
	defaultGitRuntime = runtime;
}

/** 运行一次 git。 */
export function runGit(args: readonly string[], cwd: string, options?: GitOptions): Promise<GitResult> {
	return defaultGit().runGit(args, cwd, options);
}

/** 运行一次 git，失败时抛出携带 stderr 的错误。 */
export function gitOrThrow(args: readonly string[], cwd: string): Promise<string> {
	return defaultGit().gitOrThrow(args, cwd);
}

/** 执行一条 git 命令，把失败折成可读文本而不抛错。 */
export function runGitAttempt(args: readonly string[], repo: string): Promise<string | null> {
	return defaultGit().runGitAttempt(args, repo);
}

/** 分批执行一条带路径参数的 git 命令，逐批串行。 */
export function gitInPathBatches(repo: string, argsOf: (batch: readonly string[]) => string[], paths: readonly string[]): Promise<string> {
	return defaultGit().gitInPathBatches(repo, argsOf, paths);
}

/** 等到没有写操作在跑。 */
export function whenGitIdle(repo?: string, signal?: AbortSignal): Promise<void> {
	return defaultGit().whenGitIdle(repo, signal);
}

/** 等到没有会改写本地状态的操作在跑。 */
export function whenLocalSettled(repo?: string, signal?: AbortSignal): Promise<void> {
	return defaultGit().whenLocalSettled(repo, signal);
}

/** 是否没有写操作在跑。 */
export function isGitIdle(repo?: string): boolean {
	return defaultGit().isGitIdle(repo);
}

/** 是否没有会改写本地状态的操作在跑。 */
export function isLocalSettled(repo?: string): boolean {
	return defaultGit().isLocalSettled(repo);
}

/** 订阅仓库写操作。 */
export function onRepositoryWrite(listener: (repo: string, surface: WriteSurface) => void): () => void {
	return defaultGit().onRepositoryWrite(listener);
}

/** 通知一次仓库写入事件。 */
export function notifyRepositoryWrite(repo: string): void {
	defaultGit().notifyRepositoryWrite(repo);
}

/** 作废一个仓库的只读结果缓存。 */
export function invalidateReadCache(repo: string): void {
	defaultGit().invalidateReadCache(repo);
}

/** 读取在跑操作的快照。 */
export function runningOperationInfos(): DebugOperation[] {
	return defaultGit().runningOperationInfos();
}

/** 只读命令闸门的当前占用与上限。 */
export function readGateStats(): LimiterStats & { readonly limit: number } {
	return defaultGit().readGateStats();
}

/** 子进程环境；默认运行期的那一份。 */
export function gitEnvironment(readOnly = false): NodeJS.ProcessEnv {
	return gitEnvironmentIn(createDefaultGitState(), readOnly);
}

let sharedGitState: GitRuntimeState | undefined;
function createDefaultGitState(): GitRuntimeState {
	if (sharedGitState === undefined) sharedGitState = createGitRuntimeState();
	return sharedGitState;
}
