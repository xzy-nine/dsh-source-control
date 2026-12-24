/**
 * 仓库监视的运行期状态与扫描契约。
 */
import { createListenerSet } from '../../shared/listener-set.js';
import { TOOL_SCAN_THROTTLE_MS } from './backoff.js';

/** 会话空闲判定所需的静默时长（毫秒）。 */
export const SESSION_IDLE_DELAY_MS = 5000;

/** 持续工作时的全局刷新保底间隔（毫秒）。 */
export const SESSION_WORK_IDLE_MS = 30_000;

/** 定时器句柄。 */
export type Timer = ReturnType<typeof setTimeout>;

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
export interface TouchMark {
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
