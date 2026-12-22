/**
 * 仓库变化监视：工具调用节流扫描与会话空闲全局刷新。
 *
 * 三个触发源：
 * - 工具调用结算：节流窗口内只排一次仓库树浅层重取。
 * - 会话空闲：回合结束边界之后静默一段时间，做一次全局刷新。
 * - 手动刷新：面板的重扫与主动刷新直接取数，不经过本模块。
 *
 * 扫描只核对已知仓库位置：每个仓库一次 `.git` 探测，不列目录，成本随仓库数增长而不随目录树
 * 规模增长。距上次完整扫描超过 `FULL_SCAN_INTERVAL_MS`、已知位置为空或调用方要求完整扫描时，
 * 枚举目录以发现新建的仓库。
 *
 * 顶层仓库路径不变的仓库另核一次子节点结构指纹：链接工作树与子模块的增删不改变顶层路径，
 * 只比路径发现不了它们。
 *
 * 扫描实现由调用方注入（`setRepositoryScan`），本模块因此不依赖发现层；登记表在
 * `repo-watch-registry.ts`，发现层与手动重扫都经它登记目标。两条依赖因此都是单向的。
 *
 * 不经本进程 agent 的改动（编辑器保存、终端里的 git 命令）没有事件来源，由面板的兜底轮询与
 * 手动刷新覆盖。
 */
import { errorText } from '../shared/error-text.js';
import { createListenerSet, subscribeIn } from '../shared/listener-set.js';
import { join } from 'node:path';
import { logDebug, logInfo } from './logger.js';
import type { DebugWorkspace } from '../shared/debug-info.js';
import { nodeId } from './repo-node.js';
import { listDirAt, statAt } from './host-runtime.js';
import { repoLayout } from './repo-facts.js';
import {
	clearRegistry, isWorkspaceActive, registeredRepositories, registeredWorkspaces,
	repositoryCount, repositoryOwningPath, workspaceCount,
} from './repo-watch-registry.js';

/** 工具调用触发的扫描初时间隔（毫秒）。 */
const TOOL_SCAN_THROTTLE_MS = 3000;

/** 连续无通知时扫描间隔的增长倍率。 */
const TOOL_SCAN_BACKOFF_FACTOR = 2;

/** 扫描间隔的后延上限（毫秒）：与兜底轮询的默认间隔一致。 */
const TOOL_SCAN_BACKOFF_MAX_MS = 120_000;

/** 会话空闲判定所需的静默时长（毫秒）。 */
const SESSION_IDLE_DELAY_MS = 5000;

/** 持续工作时的全局刷新保底间隔（毫秒）。 */
const SESSION_WORK_IDLE_MS = 30_000;

/** 两次完整扫描的最小间隔（毫秒）。 */
const FULL_SCAN_INTERVAL_MS = 600_000;

/** 定时器句柄。 */
type Timer = ReturnType<typeof setTimeout>;

/**
 * 工作区扫描的实现：给出工作区根与取数选项，返回顶层仓库路径。
 *
 * 返回 null 表示这一轮扫描失败，调用方保留上一份快照。
 */
export type WorkspaceScanner = (
	root: string,
	options: { readonly shallow: boolean; readonly fullScan: boolean; readonly knownRepos?: readonly string[] },
) => Promise<{ readonly nodes: ReadonlyArray<{ readonly kind: string; readonly path: string }> }>;

/** 一轮扫描的结果。 */
export interface ToolScanOutcome {
	/** 仓库集合发生变化的仓库路径。 */
	readonly changed: readonly string[];
	/** 是否发过结构或内容通知。 */
	readonly notified: boolean;
}

/**
 * 一个仓库的写入标记。
 *
 * 写入意图早于落盘，因此标记要活到「写入完成之后的那次结算扫描」：批次晚于结算点的标记保留，
 * 扫描期间新到的标记也保留。
 */
interface TouchMark {
	/** 记下标记时的批次。 */
	readonly epoch: number;
	/** 已发过内容通知，结算扫描清掉它。 */
	settled: boolean;
}

/** 仓库监视的运行期状态：每个监视实例一份。 */
export interface WatcherState {
	readonly worktreeListeners: ReturnType<typeof createListenerSet<(repo: string) => void>>;
	readonly treeListeners: ReturnType<typeof createListenerSet<(repo: string) => void>>;
	readonly workspaceSnapshots: Map<string, string[]>;
	readonly repoStructures: Map<string, string>;
	readonly repoPending: Map<string, Timer>;
	readonly lastScanned: Set<string>;
	readonly touchedRepos: Map<string, TouchMark>;
	touchEpoch: number;
	toolScanDelayMs: number;
	toolScanThrottleMs: number;
	sessionIdleDelayMs: number;
	sessionWorkIdleMs: number;
	scannerOverride: WorkspaceScanner | null;
	toolScanTimer: Timer | null;
	toolScanPending: boolean;
	idleTimer: Timer | null;
	idleDeadline: number | null;
	turnIdleDeadline: number | null;
	workIdleDeadline: number | null;
	activeScan: Promise<ToolScanOutcome> | null;
	scanAgain: boolean;
	lastFullScanAt: number;
	immediateScanTimer: Timer | null;
	repoCoalesceMs: number;
}

/** 造一份新的仓库监视状态。 */
export function createWatcherState(): WatcherState {
	return {
		worktreeListeners: createListenerSet<(repo: string) => void>(),
		treeListeners: createListenerSet<(repo: string) => void>(),
		workspaceSnapshots: new Map(),
		repoStructures: new Map(),
		repoPending: new Map(),
		lastScanned: new Set(),
		touchedRepos: new Map(),
		touchEpoch: 0,
		toolScanDelayMs: TOOL_SCAN_THROTTLE_MS,
		toolScanThrottleMs: TOOL_SCAN_THROTTLE_MS,
		sessionIdleDelayMs: SESSION_IDLE_DELAY_MS,
		sessionWorkIdleMs: SESSION_WORK_IDLE_MS,
		scannerOverride: null,
		toolScanTimer: null,
		toolScanPending: false,
		idleTimer: null,
		idleDeadline: null,
		turnIdleDeadline: null,
		workIdleDeadline: null,
		activeScan: null,
		scanAgain: false,
		lastFullScanAt: 0,
		immediateScanTimer: null,
		repoCoalesceMs: 250,
	};
}

/** 进程内默认的仓库监视状态；由插件入口在装载时替换为实例自己的那一份。 */
let defaultWatcherState: WatcherState | undefined;

/** 取当前默认的仓库监视状态；未显式设置时懒建一份。 */
export function defaultWatcher(): WatcherState {
	if (defaultWatcherState === undefined) defaultWatcherState = createWatcherState();
	return defaultWatcherState;
}

/** 替换默认的仓库监视状态；传 undefined 归还懒建的那一份。 */
export function setDefaultWatcher(state: WatcherState | undefined): void {
	defaultWatcherState = state;
}
/** 订阅仓库内容或引用的变化。 */
export function onRepositoryWorktreeChange(listener: (repo: string) => void): () => void { return onRepositoryWorktreeChangeIn(defaultWatcher(), listener); }
/** 订阅仓库结构变化。 */
export function onRepositoryTreeChange(listener: (repo: string) => void): () => void { return onRepositoryTreeChangeIn(defaultWatcher(), listener); }
/** 立即扫描全部已登记工作区。 */
export function scanRepositoriesNow(noCache = false): Promise<ToolScanOutcome> { return scanRepositoriesNowIn(defaultWatcher(), noCache); }
/** 记一次工具调用结算。 */
export function noteToolActivity(): void { noteToolActivityIn(defaultWatcher()); }
/** 把工具调用扫描的间隔复位到初值。 */
export function resetToolScanBackoff(): void { resetToolScanBackoffIn(defaultWatcher()); }
/** 记一次文件写入。 */
export function noteFileWrite(path: string): void { noteFileWriteIn(defaultWatcher(), path); }
/** 工具结算后补一轮立即扫描。 */
export function noteToolSettled(): void { noteToolSettledIn(defaultWatcher()); }
/** 排一次会话空闲判定。 */
export function noteSessionIdleSoon(): void { noteSessionIdleSoonIn(defaultWatcher()); }
/** 执行一次全局刷新。 */
export async function noteSessionIdle(): Promise<void> { await noteSessionIdleIn(defaultWatcher()); }
/** 按已解析的目标路径标记一个仓库内容已变。 */
export function noteContextTouch(path: string): void { noteContextTouchIn(defaultWatcher(), path); }
/** 读取当前被监视的工作区。 */
export function workspaceRuntimeInfo(): DebugWorkspace[] { return workspaceRuntimeInfoIn(defaultWatcher()); }
/** 清空全部登记、快照与定时器，并注销订阅者。 */
export function closeRepositoryWatchers(): void { closeRepositoryWatchersIn(defaultWatcher()); }
/** 注入工作区扫描的实现。 */
export function setRepositoryScan(scan: WorkspaceScanner | null): void { setRepositoryScanIn(defaultWatcher(), scan); }
/** 设置工具调用扫描的初时间隔。 */
export function setToolScanThrottleForTest(ms: number): void { setToolScanThrottleForTestIn(defaultWatcher(), ms); }
/** 设置仓库内容变化的合并窗口。 */
export function setRepoCoalesceForTest(ms: number): void { setRepoCoalesceForTestIn(defaultWatcher(), ms); }
/** 设置会话空闲判定的静默时长。 */
export function setSessionIdleDelayForTest(ms: number): void { setSessionIdleDelayForTestIn(defaultWatcher(), ms); }
/** 设置持续工作时的全局刷新保底间隔。 */
export function setSessionWorkIdleForTest(ms: number): void { setSessionWorkIdleForTestIn(defaultWatcher(), ms); }
/** 当前工具调用扫描的间隔。 */
export function toolScanDelayForTest(): number { return toolScanDelayForTestIn(defaultWatcher()); }
/** 替换工作区扫描的实现。 */
export function setRepositoryScanForTest(scan: WorkspaceScanner | null): void { setRepositoryScanForTestIn(defaultWatcher(), scan); }
/**
 * 订阅仓库内容或引用的变化。
 *
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
function onRepositoryWorktreeChangeIn(state: WatcherState, listener: (repo: string) => void): () => void {
	return subscribeIn(state.worktreeListeners, listener);
}

/**
 * 订阅仓库结构变化（工作树与子模块的增删）。
 *
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
function onRepositoryTreeChangeIn(state: WatcherState, listener: (repo: string) => void): () => void {
	return subscribeIn(state.treeListeners, listener);
}

/**
 * 重排一个延迟定时器，并让它不阻止进程退出。
 *
 * @param current - 当前定时器；为 null 时没有要撤销的。
 * @param delayMs - 延迟毫秒数。
 * @param run - 到期动作。
 * @returns 新的定时器。
 */
function rearm(state: WatcherState, current: Timer | null, delayMs: number, run: () => void): Timer {
	if (current !== null) clearTimeout(current);
	const timer = setTimeout(run, delayMs);
	if (typeof timer.unref === 'function') timer.unref();
	return timer;
}

/**
 * 撤销一个定时器。
 *
 * @param timer - 当前定时器；为 null 时没有要撤销的。
 * @returns null，供调用方直接写回字段。
 */
function cancel(state: WatcherState, timer: Timer | null): null {
	if (timer !== null) clearTimeout(timer);
	return null;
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
function dispatch(state: WatcherState, listeners: { snapshot(): Array<(repo: string) => void> }, repo: string): void {
	for (const listener of listeners.snapshot()) {
		try {
			listener(repo);
		} catch {
			/* 单个订阅者异常不影响其它订阅者 */
		}
	}
}

/**
 * 撤掉一个仓库合并中的内容变化通知。
 *
 * @param key - 仓库标识。
 * @returns 无。
 */
function clearRepoPending(state: WatcherState, key: string): void {
	const timer = state.repoPending.get(key);
	if (timer === undefined) return;
	clearTimeout(timer);
	state.repoPending.delete(key);
}

/**
 * 按已解析的路径找出所属仓库，找到时交给回调。
 *
 * @param path - 任意路径。
 * @param use - 找到时调用，参数为仓库路径。
 * @returns 无。
 */
function repoOwningOrNull(state: WatcherState, path: string, use: (repo: string) => void): void {
	const repo = repositoryOwningPath(path);
	if (repo !== null) use(repo);
}

/**
 * 排一次仓库内容变化通知。
 *
 * @param key - 仓库标识。
 * @param repo - 仓库路径。
 * @returns 无。
 */
function scheduleRepo(state: WatcherState, key: string, repo: string): void {
	state.repoPending.set(key, rearm(state, state.repoPending.get(key) ?? null, state.repoCoalesceMs, () => {
		state.repoPending.delete(key);
		dispatch(state, state.worktreeListeners, repo);
	}));
}

/**
 * 扫描一个工作区并比对仓库集合。
 *
 * 已知位置取上次扫描的顶层仓库；没有快照时交给 `discoverWorkspace` 按持久化的仓库位置取树，
 * 它在那份位置为空时自己退回完整扫描，并由发现层的 60 秒缓存吸收重复。
 *
 * 扫描失败时保留上一份快照并返回 `null`：失败不等于「这个工作区没有仓库」，写进快照会让下一轮
 * 失去已知位置，退化成每次完整扫描。
 *
 * 首轮快照只记基线，不按「仓库集合变化」通知：登记时磁盘上就有的仓库不是变化。登记表里没有的
 * 仓库说明面板的树比基线旧（登记之后、首次扫描之前新建），对它补一次结构通知，让面板重取树。
 *
 * @param key - 工作区标识。
 * @param root - 工作区根路径。
 * @param fullScan - 本轮枚举目录而不是只核对已知位置。
 * @returns 扫描结果；失败时为 null。
 */
async function scanWorkspace(state: WatcherState, 
	key: string,
	root: string,
	fullScan: boolean,
): Promise<{ readonly repos: string[]; readonly changed: string[]; readonly announced: boolean } | null> {
	const previous = state.workspaceSnapshots.get(key);
	const known = previous === undefined || previous.length === 0 ? undefined : previous;
	const scan = state.scannerOverride;
	if (scan === null) return null;
	let repos: string[];
	try {
		const result = await scan(root, known === undefined
			? { shallow: true, fullScan }
			: { shallow: true, fullScan, knownRepos: known });
		repos = result.nodes.filter((node) => node.kind === 'repo').map((node) => node.path);
	} catch (error) {
		logDebug('watcher', `扫描工作区失败，跳过该工作区：${root}：${errorText(error)}`);
		return null;
	}
	state.workspaceSnapshots.set(key, repos);
	if (previous === undefined) {
		const announced = repos.some((path) => repositoryOwningPath(path) !== path);
		if (announced) dispatch(state, state.treeListeners, root);
		return { repos, changed: [], announced };
	}
	const before = new Set(previous.map((path) => nodeId(path)));
	const after = new Set(repos.map((path) => nodeId(path)));
	const changed = [
		...repos.filter((path) => !before.has(nodeId(path))),
		...previous.filter((path) => !after.has(nodeId(path))),
	];
	if (changed.length > 0) dispatch(state, state.treeListeners, root);
	return { repos, changed, announced: changed.length > 0 };
}

/**
 * 取一个仓库子节点结构的指纹。
 *
 * 两处来源：git 公共目录的 `worktrees`（链接工作树登记，读目录项名）与仓库根的 `.gitmodules`
 * （子模块声明，取新鲜度令牌）。子模块的 git 目录由声明驱动，声明不变时它不单独出现或消失。
 *
 * @param repo - 仓库路径。
 * @returns 指纹；公共目录不可解析时为空串。
 */
async function structureStampOf(state: WatcherState, repo: string): Promise<string> {
	const commonDir = (await repoLayout(repo))?.commonDir ?? null;
	if (commonDir === null) return '';
	const [worktrees, gitmodules] = await Promise.all([
		worktreeStampOf(state, join(commonDir, 'worktrees')),
		stampOf(state, join(repo, '.gitmodules')),
	]);
	return `${worktrees}|${gitmodules}`;
}

/**
 * 取链接工作树登记的指纹。
 *
 * @param directory - 公共目录下的 `worktrees` 目录。
 * @returns 目录项名排序后的拼接；目录不存在或不可读时为 `absent`。
 */
async function worktreeStampOf(state: WatcherState, directory: string): Promise<string> {
	try {
		const entries = await listDirAt(directory);
		return entries.map((entry) => entry.name).sort().join(',');
	} catch {
		return 'absent';
	}
}

/**
 * 取一个路径的存在形态与新鲜度令牌。
 *
 * 令牌按宿主给的原样编码：它声明在内容或元数据变化时改变，用体积代替会让同体积的改写得到
 * 相同指纹。只有宿主没给令牌时才退回体积。
 *
 * @param path - 绝对路径。
 * @returns 类型与令牌；不存在时为 `absent`。
 */
async function stampOf(state: WatcherState, path: string): Promise<string> {
	const info = await statAt(path);
	if (info === undefined) return 'absent';
	const token = info.version === undefined ? `size:${String(info.size ?? '')}` : JSON.stringify(info.version);
	return `${info.type}:${token}`;
}

/**
 * 核对一个仓库的子节点结构是否变了，并记下新指纹。
 *
 * 首次核对只记基线：登记时磁盘上已有的工作树与子模块不是变化。
 *
 * @param repo - 仓库路径。
 * @returns 结构变了时为 true。
 */
async function structureChanged(state: WatcherState, repo: string): Promise<boolean> {
	const key = nodeId(repo);
	const stamp = await structureStampOf(state, repo);
	if (stamp === '') return false;
	const previous = state.repoStructures.get(key);
	state.repoStructures.set(key, stamp);
	return previous !== undefined && previous !== stamp;
}

/**
 * 扫描全部已登记工作区。
 *
 * 集合有变的仓库由结构事件覆盖。集合未变的仓库另核子节点结构指纹，变了按工作区根发结构事件：
 * 链接工作树与子模块的增删不改变顶层仓库路径，只比顶层路径发现不了。
 *
 * 其余仓库只在收到过写入标记时发内容变化通知：浅层扫描看不到工作区内容，写入标记是唯一的判据。
 * 没有写入的扫描不产生任何通知，{@link ToolScanOutcome.notified} 为 false，工具调用扫描据此
 * 退避。
 *
 * @param noCache - 强制完整扫描。
 * @returns 本轮扫描的仓库集合变化与是否发过通知。
 */
async function scanWorkspaces(state: WatcherState, noCache: boolean): Promise<ToolScanOutcome> {
	const fullScan = noCache || Date.now() - state.lastFullScanAt >= FULL_SCAN_INTERVAL_MS;
	if (fullScan) state.lastFullScanAt = Date.now();
	const changed: string[] = [];
	let notified = false;
	// 扫描开始时已有的标记；扫描期间新到的批次更晚，不在此列。
	const startEpoch = state.touchEpoch;
	const seen = new Set<string>();
	let scanFailed = false;
	state.lastScanned.clear();
	// 快照只对已登记的工作区有意义：登记表按上限淘汰最早的条目，这里同步跟上。
	const live = new Set<string>();
	for (const [key, root] of registeredWorkspaces()) {
		/*
		 * 只扫当前被会话显示的工作区：切走的会话不参与后台扫描。
		 *
		 * 快照与比较基线必须留着：删掉它会让回到前台的那一轮按首轮处理，首轮不发结构通知，
		 * 离开期间被删掉的仓库因此会一直留在树上。
		 */
		live.add(key);
		if (!isWorkspaceActive(root)) continue;
		const result = await scanWorkspace(state, key, root, fullScan);
		if (result === null) {
			scanFailed = true;
			continue;
		}
		changed.push(...result.changed);
		if (result.announced) notified = true;
		const changedIds = new Set(result.changed.map((path) => nodeId(path)));
		for (const repo of result.repos) {
			const id = nodeId(repo);
			seen.add(id);
			state.lastScanned.add(id);
			if (changedIds.has(id)) continue;
			if (await structureChanged(state, repo)) {
				notified = true;
				dispatch(state, state.treeListeners, root);
				continue;
			}
			// 浅层扫描看不到工作区内容：只有收到过写入标记的仓库才可能真的变了。
			if (notifyIfMarked(state, id, repo, startEpoch)) notified = true;
		}
	}
	// 已登记但不是顶层仓库的条目（工作树、子模块）同样要按标记通知。有工作区扫描失败时整轮跳过：
	// 那时看不出某个标记属于「非顶层条目」还是「扫描失败的工作区」，标记要留给重试。
	for (const [id, repo] of scanFailed ? [] : registeredRepositories()) {
		if (seen.has(id)) continue;
		if (notifyIfMarked(state, id, repo, startEpoch)) notified = true;
	}
	for (const key of [...state.workspaceSnapshots.keys()]) {
		if (!live.has(key)) state.workspaceSnapshots.delete(key);
	}
	return { changed, notified };
}

/**
 * 按未结算的写入标记发一次内容变化通知，并把它记为已结算。
 *
 * @param id - 仓库标识。
 * @param repo - 仓库路径。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 发过通知时为 true。
 */
function notifyIfMarked(state: WatcherState, id: string, repo: string, startEpoch: number): boolean {
	if (!markedSince(state, id, startEpoch)) return false;
	dispatch(state, state.worktreeListeners, repo);
	settleMark(state, id, startEpoch);
	return true;
}

/**
 * 判定一个仓库在扫描开始时是否已有未结算的写入标记。
 *
 * @param id - 仓库标识。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 有标记时为 true。
 */
function markedSince(state: WatcherState, id: string, startEpoch: number): boolean {
	const mark = state.touchedRepos.get(id);
	return mark !== undefined && mark.epoch <= startEpoch && !mark.settled;
}

/**
 * 记下一条标记已发过通知，等结算扫描清掉它。
 *
 * @param id - 仓库标识。
 * @param startEpoch - 扫描开始时的批次。
 * @returns 无。
 */
function settleMark(state: WatcherState, id: string, startEpoch: number): void {
	const mark = state.touchedRepos.get(id);
	if (mark === undefined || mark.epoch > startEpoch) return;
	mark.settled = true;
}

/**
 * 立即扫描全部已登记工作区。
 *
 * 扫描进行中的重复调用共享那一轮的结果，并在其结束后补跑一次：一次触发只按最新状态收尾。
 *
 * @param noCache - 强制完整扫描，跳过已知仓库位置与发现缓存。
 * @returns 本轮扫描的仓库集合变化与是否发过通知。
 */
function scanRepositoriesNowIn(state: WatcherState, noCache = false): Promise<ToolScanOutcome> {
	if (state.activeScan !== null) {
		state.scanAgain = true;
		return state.activeScan;
	}
	const run = scanWorkspaces(state, noCache);
	state.activeScan = run;
	/** 收尾：放开在跑标记，并把扫描期间收到的触发补跑一次。 */
	const settle = (): void => {
		if (state.activeScan === run) state.activeScan = null;
		if (!state.scanAgain) return;
		state.scanAgain = false;
		void scanRepositoriesNowIn(state);
	};
	void run.then(settle, settle);
	return run;
}

/**
 * 取两个截止时刻里较早的那一个。
 *
 * @param a - 第一个截止时刻；null 表示不存在。
 * @param b - 第二个截止时刻；null 表示不存在。
 * @returns 较早的截止时刻；两者都不存在时为 null。
 */
function earliest(state: WatcherState, a: number | null, b: number | null): number | null {
	if (a === null) return b;
	if (b === null) return a;
	return Math.min(a, b);
}

/**
 * 让唯一的空闲定时器指向两个截止时刻里较早的那一个。
 *
 * 只在生效截止时刻变化时重排：两个候选都没变时保留原定时器，避免一次工具调用重复清建句柄。
 *
 * @returns 无。
 */
function syncIdleTimer(state: WatcherState): void {
	const next = earliest(state, state.turnIdleDeadline, state.workIdleDeadline);
	if (next === state.idleDeadline) return;
	state.idleDeadline = next;
	state.idleTimer = cancel(state, state.idleTimer);
	if (next === null) return;
	state.idleTimer = rearm(state, null, Math.max(0, next - Date.now()), () => { onIdleDue(state); });
}

/**
 * 记一次工具调用结算：当前间隔到期后触发一次扫描。
 *
 * 窗口内的重复调用只置「有待处理」标志，不排新的扫描。工具活动不推迟空闲判定，只设定一次
 * 持续工作的保底截止时刻，因此工作再密集也会到期刷新。
 *
 * 扫描没有造成任何通知时按倍率后延下一次间隔，直到 {@link TOOL_SCAN_BACKOFF_MAX_MS}；
 * 收到文件写入标记或用户手动刷新时复位。非编辑类工具大多不改仓库，固定 3 秒扫一次会让稳态
 * 付出可避免的成本。
 *
 * @returns 无。
 */
function noteToolActivityIn(state: WatcherState): void {
	state.toolScanPending = true;
	if (state.workIdleDeadline === null) state.workIdleDeadline = Date.now() + state.sessionWorkIdleMs;
	syncIdleTimer(state);
	if (state.toolScanTimer !== null) return;
	scheduleToolScan(state);
}

/**
 * 按当前间隔排一次工具调用扫描。
 *
 * @returns 无。
 */
function scheduleToolScan(state: WatcherState): void {
	state.toolScanTimer = rearm(state, null, state.toolScanDelayMs, () => {
		state.toolScanTimer = null;
		if (!state.toolScanPending) return;
		state.toolScanPending = false;
		void scanRepositoriesNowIn(state).then((outcome) => {
			state.toolScanDelayMs = nextToolScanDelay(state.toolScanDelayMs, outcome.notified, state.toolScanThrottleMs);
		}, () => { /* 扫描失败按无更新处理，下一轮仍按当前间隔 */ });
	});
}

/**
 * 算出下一次工具调用扫描的间隔。
 *
 * 有通知即回到初值；没有通知按倍率后延，不超过 {@link TOOL_SCAN_BACKOFF_MAX_MS}。
 *
 * @param current - 当前间隔毫秒数。
 * @param notified - 本轮是否发过通知。
 * @param initial - 初时间隔毫秒数。
 * @returns 下一次的间隔毫秒数。
 */
export function nextToolScanDelay(current: number, notified: boolean, initial: number): number {
	if (notified) return initial;
	return Math.min(TOOL_SCAN_BACKOFF_MAX_MS, current * TOOL_SCAN_BACKOFF_FACTOR);
}

/**
 * 把工具调用扫描的间隔复位到初值。
 *
 * 用户手动刷新时调用：那一轮取数由面板直接发起，不经过本模块，退避状态只能由调用方复位。
 *
 * @returns 无。
 */
function resetToolScanBackoffIn(state: WatcherState): void {
	state.toolScanDelayMs = state.toolScanThrottleMs;
	// 已排定的扫描按旧间隔在等：有待处理结算时按新间隔重排，没有时不新增扫描。
	if (state.toolScanTimer === null || !state.toolScanPending) return;
	state.toolScanTimer = cancel(state, state.toolScanTimer);
	scheduleToolScan(state);
}

/**
 * 记一次文件写入：该仓库可能已变，立即扫描并复位退避。
 *
 * 写入事件本身就证明内容变了，因此不等节流窗口；{@link touchedRepos} 让扫描知道该通知哪个仓库。
 * 同一仓库的连续写入按 {@link repoCoalesceMs} 合并，避免一次多文件写入排出多轮扫描。
 *
 * @param path - 被写入、编辑或删除的路径。
 * @returns 无。
 */
function noteFileWriteIn(state: WatcherState, path: string): void {
	repoOwningOrNull(state, path, (repo) => {
		// 每次写入推进批次：扫描期间新到的标记因此晚于那一轮的起点，留给下一轮。
		state.touchEpoch += 1;
		state.touchedRepos.set(nodeId(repo), { epoch: state.touchEpoch, settled: false });
		state.toolScanDelayMs = state.toolScanThrottleMs;
		state.toolScanTimer = cancel(state, state.toolScanTimer);
		scheduleImmediateScan(state);
	});
}

/**
 * 工具结算后补一轮立即扫描。
 *
 * 写入意图发生在落盘之前，那次扫描可能读不到刚写的内容；结算时写已经落地，因此推进批次、
 * 让这一轮重新读到标记，并在它完成后清掉已结算的标记。
 *
 * @returns 无。
 */
function noteToolSettledIn(state: WatcherState): void {
	state.touchEpoch += 1;
	if (state.touchedRepos.size === 0) return;
	scheduleImmediateScan(state);
	scheduleSettleMarks(state);
}

/**
 * 在立即扫描之后清掉已结算的标记。
 *
 * 结算扫描完成后标记才失效：它保证了「落盘后至少再通知一次」，而清早了会让那次通知落空。
 *
 * @returns 无。
 */
function scheduleSettleMarks(state: WatcherState): void {
	rearm(state, null, state.repoCoalesceMs * 2, () => {
		for (const [id, mark] of state.touchedRepos) {
			if (mark.settled && mark.epoch < state.touchEpoch) state.touchedRepos.delete(id);
		}
	});
}

/**
 * 排一轮立即扫描，并把它合并到当前节流窗口之外。
 *
 * @returns 无。
 */
function scheduleImmediateScan(state: WatcherState): void {
	if (state.immediateScanTimer !== null) return;
	state.immediateScanTimer = rearm(state, null, state.repoCoalesceMs, () => {
		state.immediateScanTimer = null;
		void scanRepositoriesNowIn(state);
	});
}

/**
 * 排一次会话空闲判定：静默 `sessionIdleDelayMs` 之后做全局刷新。
 *
 * 重复调用重置该截止时刻；工具活动不重置它。
 *
 * @returns 无。
 */
function noteSessionIdleSoonIn(state: WatcherState): void {
	state.turnIdleDeadline = Date.now() + state.sessionIdleDelayMs;
	syncIdleTimer(state);
}

/**
 * 空闲判定的到期动作。
 *
 * 单个定时器到期即消费两个候选，因此不会连续刷新两次。
 *
 * @returns 无。
 */
function resetIdleDeadlines(state: WatcherState): void {
	state.idleTimer = null;
	state.idleDeadline = null;
	state.turnIdleDeadline = null;
	state.workIdleDeadline = null;
}

function onIdleDue(state: WatcherState): void {
	resetIdleDeadlines(state);
	void noteSessionIdleIn(state);
}

/**
 * 执行一次全局刷新：扫描仓库树，并对每个已登记仓库发一次内容变化通知。
 *
 * 与工具调用扫描不同，这里不看写入标记：回合结束时只改引用的操作（`git tag`、`git branch -f`、
 * 手动 `git fetch`）没有写入事件，兜底轮询的两条判据（工作区签名与 HEAD）也命中不了，无条件
 * 通知是它们唯一的事件来源。代价是每个回合重取一次。
 *
 * @returns 刷新完成后的 Promise。
 */
async function noteSessionIdleIn(state: WatcherState): Promise<void> {
	await scanRepositoriesNowIn(state);
	for (const [, repo] of registeredRepositories()) dispatch(state, state.worktreeListeners, repo);
}

/**
 * 按已解析的目标路径标记一个仓库内容已变。
 *
 * 判定只做前缀比较，不读文件系统。
 *
 * @param path - 被写入或删除的路径。
 * @returns 无。
 */
function noteContextTouchIn(state: WatcherState, path: string): void {
	repoOwningOrNull(state, path, (repo) => { scheduleRepo(state, nodeId(repo), repo); });
}


/**
 * 读取当前被监视的工作区。
 *
 * @returns 每个工作区根的活跃状态与上次扫描到的仓库。
 */
function workspaceRuntimeInfoIn(state: WatcherState): DebugWorkspace[] {
	const out: DebugWorkspace[] = [];
	for (const [key, root] of registeredWorkspaces()) {
		out.push({ root, active: isWorkspaceActive(root), repos: state.workspaceSnapshots.get(key) ?? [] });
	}
	return out;
}

/**
 * 清空全部登记、快照与定时器，并注销订阅者。
 *
 * @returns 无。
 */
function closeRepositoryWatchersIn(state: WatcherState): void {
	logInfo('watcher', `关闭全部仓库监视登记：${String(repositoryCount())} 个仓库、${String(workspaceCount())} 个工作区`);
	clearRegistry();
	state.workspaceSnapshots.clear();
	state.repoStructures.clear();
	for (const key of [...state.repoPending.keys()]) clearRepoPending(state, key);
	state.toolScanTimer = cancel(state, state.toolScanTimer);
	state.idleTimer = cancel(state, state.idleTimer);
	state.immediateScanTimer = cancel(state, state.immediateScanTimer);
	state.touchedRepos.clear();
	state.toolScanDelayMs = state.toolScanThrottleMs;
	state.touchEpoch = 0;
	resetIdleDeadlines(state);
	state.toolScanPending = false;
	state.scanAgain = false;
	state.worktreeListeners.clear();
	state.treeListeners.clear();
}

/**
 * 注入工作区扫描的实现。
 *
 * 由宿主入口在装载时注入发现层的 `discoverWorkspace`：本模块不导入发现层，两边因此没有循环依赖。
 *
 * @param scan - 扫描函数；传 null 关闭扫描。
 * @returns 无。
 */
function setRepositoryScanIn(state: WatcherState, scan: WorkspaceScanner | null): void {
	state.scannerOverride = scan;
}

/**
 * 设置工具调用扫描的初时间隔。
 *
 * @param ms - 初时间隔毫秒数。
 * @returns 无。
 */
function setToolScanThrottleForTestIn(state: WatcherState, ms: number): void {
	state.toolScanThrottleMs = ms;
	state.toolScanDelayMs = ms;
}

/**
 * 设置仓库内容变化的合并窗口。
 *
 * @param ms - 合并窗口毫秒数。
 * @returns 无。
 */
function setRepoCoalesceForTestIn(state: WatcherState, ms: number): void {
	state.repoCoalesceMs = ms;
}

/**
 * 设置会话空闲判定的静默时长。
 *
 * @param ms - 静默时长毫秒数。
 * @returns 无。
 */
function setSessionIdleDelayForTestIn(state: WatcherState, ms: number): void {
	state.sessionIdleDelayMs = ms;
}

/**
 * 设置持续工作时的全局刷新保底间隔。
 *
 * @param ms - 保底间隔毫秒数。
 * @returns 无。
 */
function setSessionWorkIdleForTestIn(state: WatcherState, ms: number): void {
	state.sessionWorkIdleMs = ms;
}

/**
 * 当前工具调用扫描的间隔。
 *
 * @returns 间隔毫秒数。
 */
function toolScanDelayForTestIn(state: WatcherState): number {
	return state.toolScanDelayMs;
}

/**
 * 替换工作区扫描的实现。
 *
 * @param scan - 扫描函数；传 null 关闭扫描。
 * @returns 无。
 */
function setRepositoryScanForTestIn(state: WatcherState, scan: WorkspaceScanner | null): void {
	setRepositoryScanIn(state, scan);
}
