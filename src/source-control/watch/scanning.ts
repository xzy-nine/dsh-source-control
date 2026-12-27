/**
 * 已登记工作区的扫描与结构比对。
 */
import { join } from 'node:path';
import { errorText } from '../../shared/error-text.js';
import { logDebug } from '../log/logger.js';
import { nodeId } from '../repo/repo-node.js';
import { listDirAt, statAt } from '../runtime/host-runtime.js';
import { repoLayout } from '../git/repo-facts.js';
import { repoPathsOf } from '../../shared/repo-node.js';
import {
	isWorkspaceActive, registeredRepositories, registeredWorkspaces, repositoryOwningPath,
} from '../repo/repo-watch-registry.js';
import type { ToolScanOutcome, WatcherState } from './state.js';
import { dispatch, notifyIfMarked } from './notify.js';
import { notifyDebugChanged } from '../runtime/debug-events.js';

/** 两次完整扫描的最小间隔（毫秒）。 */
const FULL_SCAN_INTERVAL_MS = 600_000;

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
 * @param state - 监视状态。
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
		repos = repoPathsOf(result.nodes);
	} catch (error) {
		logDebug('watcher', `扫描工作区失败，跳过该工作区：${root}：${errorText(error)}`);
		return null;
	}
	const reposChanged = previous === undefined || previous.length !== repos.length || previous.some((path, index) => path !== repos[index]);
	state.workspaceSnapshots.set(key, repos);
	if (reposChanged) notifyDebugChanged();
	if (previous === undefined) {
		const announced = repos.some((path) => repositoryOwningPath(path) !== path);
		if (announced) dispatch(state.treeListeners, root);
		return { repos, changed: [], announced };
	}
	const before = new Set(previous.map((path) => nodeId(path)));
	const after = new Set(repos.map((path) => nodeId(path)));
	const changed = [
		...repos.filter((path) => !before.has(nodeId(path))),
		...previous.filter((path) => !after.has(nodeId(path))),
	];
	if (changed.length > 0) dispatch(state.treeListeners, root);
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
async function structureStampOf(repo: string): Promise<string> {
	const commonDir = (await repoLayout(repo))?.commonDir ?? null;
	if (commonDir === null) return '';
	const [worktrees, gitmodules] = await Promise.all([
		worktreeStampOf(join(commonDir, 'worktrees')),
		stampOf(join(repo, '.gitmodules')),
	]);
	return `${worktrees}|${gitmodules}`;
}

/**
 * 取链接工作树登记的指纹。
 *
 * @param directory - 公共目录下的 `worktrees` 目录。
 * @returns 目录项名排序后的拼接；目录不存在或不可读时为 `absent`。
 */
async function worktreeStampOf(directory: string): Promise<string> {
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
async function stampOf(path: string): Promise<string> {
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
 * @param state - 监视状态。
 * @param repo - 仓库路径。
 * @returns 结构变了时为 true。
 */
async function structureChanged(state: WatcherState, repo: string): Promise<boolean> {
	const key = nodeId(repo);
	const stamp = await structureStampOf(repo);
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
 * @param state - 监视状态。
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
				dispatch(state.treeListeners, root);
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
		if (!live.has(key)) { state.workspaceSnapshots.delete(key); notifyDebugChanged(); }
	}
	return { changed, notified };
}

/**
 * 立即扫描全部已登记工作区。
 *
 * 扫描进行中的重复调用共享那一轮的结果，并在其结束后补跑一次：一次触发只按最新状态收尾。
 *
 * @param state - 监视状态。
 * @param noCache - 强制完整扫描，跳过已知仓库位置与发现缓存。
 * @returns 本轮扫描的仓库集合变化与是否发过通知。
 */
export function scanRepositoriesNowIn(state: WatcherState, noCache = false): Promise<ToolScanOutcome> {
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
