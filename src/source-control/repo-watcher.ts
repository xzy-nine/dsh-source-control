/**
 * 仓库变化监视的入口：默认状态归属与对外接口。
 *
 * 三个触发源的排程在 `watch/triggers.ts`，扫描与结构比对在 `watch/scanning.ts`，通知与写入标记
 * 在 `watch/notify.ts`，状态契约在 `watch/state.ts`。监视登记表在 `repo-watch-registry.ts`，
 * 发现层与手动重扫都经它登记目标，本模块不导入发现层。
 */
import { subscribeIn } from '../shared/listener-set.js';
import { createWatcherState } from './watch/state.js';
import type { ToolScanOutcome, WatcherState, WorkspaceScanner } from './watch/state.js';
import { scanRepositoriesNowIn } from './watch/scanning.js';
import {
	closeRepositoryWatchersIn, noteContextTouchIn, noteFileWriteIn, noteSessionIdleIn, noteSessionIdleSoonIn,
	noteToolActivityIn, noteToolSettledIn, resetToolScanBackoffIn, setRepoCoalesceForTestIn,
	setRepositoryScanForTestIn, setRepositoryScanIn, setSessionIdleDelayForTestIn, setSessionWorkIdleForTestIn,
	setToolScanThrottleForTestIn, toolScanDelayForTestIn, workspaceRuntimeInfoIn,
} from './watch/triggers.js';
import type { DebugWorkspace } from '../shared/debug-info.js';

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

/** 造一份新的仓库监视状态。 */
export { createWatcherState } from './watch/state.js';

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
 * @param state - 监视状态。
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
function onRepositoryWorktreeChangeIn(state: WatcherState, listener: (repo: string) => void): () => void {
	return subscribeIn(state.worktreeListeners, listener);
}

/**
 * 订阅仓库结构变化（工作树与子模块的增删）。
 *
 * @param state - 监视状态。
 * @param listener - 变化时调用，参数为仓库路径。
 * @returns 取消订阅。
 */
function onRepositoryTreeChangeIn(state: WatcherState, listener: (repo: string) => void): () => void {
	return subscribeIn(state.treeListeners, listener);
}
