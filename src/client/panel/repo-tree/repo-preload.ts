/**
 * 仓库树预加载：按工作区范围取回仓库树、工作树/子模块与领先/落后并发布快照。
 *
 * 一个工作区范围包含一个或多个文件夹；每个文件夹分别发现、补齐与同步，快照按文件夹分组
 * 发布，同时保留合并去重后的顶层节点。单目录范围（旧宿主或未归属工作区的会话）只有一个文件夹。
 *
 * 预加载状态放在模块级映射里，因此多个面板实例（同一工作区的多个会话）共用一份结果。
 */
import { discoverRepositories, enrichRepositories, loadReposSync } from '../../api/index.ts';
import { errorText } from '../../../shared/error-text.ts';
import { normalizePath } from '../../shared/path-key.ts';
import { createEnrichClaims, ENRICH_FAILURE_LIMIT, type EnrichClaims } from './enrich-claims.ts';
import { runEnrichBatch } from './enrich-run.ts';
import { attachChildren } from './repo-tree.ts';
import { walkRepoNodes } from '../../../shared/repo-node-walk.ts';
import type { RepoNode, RepoSync } from '../../shared/types.ts';

/** 工作区范围：持久化键、工作区 id 与全部文件夹（第一个是主目录）。 */
export interface WorkspaceScopeLike {
	readonly key: string;
	readonly workspaceId?: string | null;
	readonly folders: readonly string[];
	readonly mainFolder?: string;
}

/** 一个文件夹的仓库分组。 */
export interface RepoFolderGroup {
	/** 文件夹绝对路径。 */
	readonly folder: string;
	/** 该文件夹下发现的顶层仓库节点。 */
	readonly nodes: RepoNode[];
	/** 该文件夹发现失败时的原因；成功时为 null。 */
	readonly error: string | null;
}

/** 一个工作区的仓库树快照。 */
export interface WorkspaceSnapshot {
	/** 工作区键：有工作区 id 时为 workspaceId，否则为规范化后的主目录路径。 */
	readonly key: string;
	/** 工作区 id；旧宿主或不属于工作区的会话为 null。 */
	readonly workspaceId: string | null;
	/** 主目录路径，保持首次登记时的写法。 */
	readonly root: string;
	/** 工作区环境的全部文件夹，顺序与主目录在前。 */
	readonly folders: readonly string[];
	/** 按文件夹分组的顶层仓库节点。 */
	readonly groups: readonly RepoFolderGroup[];
	/** 合并去重后的顶层仓库节点（含已挂好的工作树与子模块）。 */
	readonly nodes: RepoNode[];
	/** 是否因目录数上限提前结束。 */
	readonly truncated: boolean;
	/** 宿主是否按持久化位置取树，未逐层扫描。 */
	readonly usedCache: boolean;
	/** 取数状态。 */
	readonly status: 'loading' | 'ready' | 'error';
	/** 失败文本；无错误为 null。 */
	readonly error: string | null;
	/** 发现代次：每次浅层发现或位置纠正递增。 */
	readonly discoveryRevision: number;
	/** 节点 id -> 领先/落后。 */
	readonly syncById: ReadonlyMap<string, RepoSync>;
	/** 是否有一轮取数在途；界面据此显示刷新指示。 */
	readonly refreshing: boolean;
}

/** 预加载选项。 */
export interface PreloadOptions {
	/** 已有在途取数时中止并重取；缺省时在途即复用。 */
	readonly force?: boolean;
}

/**
 * 一次重取的最短间隔（毫秒）。
 *
 * 同一工作区可能同时挂着多个会话面板，各自挂载时都会请求一次；没有这个下限时每个面板
 * 都会中止上一份在途取数重来一遍，而重取包含一次全目录扫描，多个面板叠加即把宿主拖住。
 */
const REFRESH_COOLDOWN_MS = 30_000;

/**
 * 两次完整目录扫描之间的最短间隔（毫秒）。
 *
 * 持久化位置命中时只需核对已知路径，但位置本身可能过期（仓库被移动、删除或新增）。
 * 按此间隔跟一次完整扫描即可纠正，不必每次重取都扫。
 */
const FULL_SCAN_INTERVAL_MS = 10 * 60_000;

/** 一个文件夹的发现与补齐状态。 */
interface FolderState {
	readonly folder: string;
	/** 最近一次发现得到的节点（未挂 children）。 */
	baseNodes: RepoNode[];
	/** 仓库路径 -> 已补齐的 children。 */
	childrenByPath: Map<string, RepoNode[]>;
	/** 补齐占用登记。 */
	readonly claims: EnrichClaims;
	/** 该文件夹发现失败时的原因；成功时为 null。 */
	error: string | null;
	/** 该文件夹的发现是否因目录数上限提前结束。 */
	truncated?: boolean;
	/** 该文件夹的发现是否走了持久化位置快路径。 */
	usedCache?: boolean;
}

/** 新建一个文件夹的发现状态。 */
function newFolderState(folder: string): FolderState {
	return { folder, baseNodes: [], childrenByPath: new Map(), claims: createEnrichClaims(), error: null };
}

/** 一个工作区的预加载状态。 */
interface WorkspaceEntry {
	readonly key: string;
	workspaceId: string | null;
	root: string;
	folders: readonly string[];
	/** 文件夹规范化键 -> 发现状态。 */
	folderStates: Map<string, FolderState>;
	snapshot: WorkspaceSnapshot;
	readonly listeners: Set<() => void>;
	/** 在途取数；无在途时为 null。 */
	running: Promise<void> | null;
	/** 在途取数的取消控制器。 */
	controller: AbortController | null;
	/** 代次：每次重新取数递增，旧代次的结果不写回。 */
	generation: number;
	/** 最近一次取数完成或开始的时刻；用于重取冷却。 */
	refreshedAt: number;
	/** 最近一次完整目录扫描的时刻；用于完整扫描的节流。 */
	lastFullScanAt: number;
	/**
	 * 最近一次取过领先/落后的节点 id 集合。
	 *
	 * 结构事件后的重取会重跑整棵树的取数，但节点集合通常没变；记下这一集合，使
	 * `syncAll` 只为新增节点取数，不必对每个仓库再各起一次 `for-each-ref`。
	 */
	syncedIds: Set<string>;
	/**
	 * 上一轮各节点在磁盘上是否存在。
	 *
	 * 子模块从「未检出」变成「已检出」时它的领先/落后要重取：未检出的空状态只对未检出的目录
	 * 成立，而节点 id 没变，只按 id 判「已取过」会一直沿用空值。
	 */
	availabilityById: Map<string, boolean>;
	/**
	 * 取数进行期间到达的结构重取请求。
	 *
	 * 合并连续请求，不丢弃：丢弃会让「创建后立刻移除」这类紧随其后的结构变化永久
	 * 不反映，节点留在指向已不存在目录的状态。
	 */
	pendingRefresh: boolean;
	/**
	 * 下一次取数是否绕开持久化的仓库位置。
	 *
	 * 用户主动刷新时置位：持久化位置可能已过期（仓库被移动、删除或改过名），只有完整扫描能
	 * 纠正它。事件驱动的重取不置位，避免每次结构变化都扫一遍目录。
	 */
	nextFullScan: boolean;
}

/** 取范围的主目录：优先显式主目录，否则取文件夹列表第一项。 */
function mainFolderOf(scope: { readonly mainFolder?: string | undefined; readonly folders?: readonly string[] | undefined }): string {
	if (typeof scope.mainFolder === 'string' && scope.mainFolder !== '') return scope.mainFolder;
	return scope.folders?.[0] ?? '';
}

/** 工作区键 -> 预加载状态。 */
const entries = new Map<string, WorkspaceEntry>();

/**
 * 取范围键：范围对象用它的 key，字符串按路径规范化。
 *
 * @param scope - 工作区范围或工作区根路径。
 * @returns 归一化键。
 */
function entryKeyOf(scope: string | WorkspaceScopeLike): string {
	if (typeof scope === 'string') return normalizePath(scope);
	const key = normalizePath(scope.key);
	if (key !== '') return key;
	return normalizePath(typeof scope.mainFolder === 'string' && scope.mainFolder !== '' ? scope.mainFolder : (scope.folders[0] ?? ''));
}

/** 把一个入参规范为范围。 */
function scopeOf(scope: string | WorkspaceScopeLike): WorkspaceScopeLike {
	if (typeof scope === 'string') {
		return { key: normalizePath(scope), workspaceId: null, folders: scope === '' ? [] : [scope], mainFolder: scope };
	}
	const folders = scope.folders.filter((folder) => typeof folder === 'string' && folder !== '');
	const mainFolder = typeof scope.mainFolder === 'string' && scope.mainFolder !== '' ? scope.mainFolder : (folders[0] ?? '');
	return { key: entryKeyOf(scope), workspaceId: scope.workspaceId ?? null, folders: folders.length > 0 ? folders : (mainFolder === '' ? [] : [mainFolder]), mainFolder };
}

/** 按路径或工作区键查找条目：直接命中键，或命中包含该路径的文件夹。 */
function entryOf(scope: string | WorkspaceScopeLike): WorkspaceEntry | null {
	const key = entryKeyOf(scope);
	const direct = entries.get(key);
	if (direct !== undefined) return direct;
	const target = normalizePath(typeof scope === 'string' ? scope : mainFolderOf(scope));
	if (target === '') return null;
	for (const entry of entries.values()) {
		if (entry.folders.some((folder) => normalizePath(folder) === target)) return entry;
	}
	return null;
}

/**
 * 一个会话的保留信息里与显示判定有关的部分。
 *
 * 形状取官方会话保留信息（`SessionRetainInfo`）：按引用来源记的计数。
 */
export interface SessionRetain {
	/** 按引用来源记的计数；主视图持有该会话时 `mainView` 大于 0。 */
	readonly retainedBy: { readonly mainView?: number } | null | undefined;
}

/** 判定活跃会话所需的一个会话的信息。 */
export interface SessionInfo {
	/** 会话 id。 */
	readonly id: string;
	/** 会话工作目录；缺失的会话不产生工作区。 */
	readonly cwd?: string | undefined;
	/** 会话当前工作目录投影（`workingDirectory`）；优先于 cwd。 */
	readonly workingDirectory?: string | undefined;
	/** 会话来源；子代理会话为 `subagent`。 */
	readonly origin?: string | undefined;
	/** 官方保留信息；来源不可用时为 undefined。 */
	readonly retain?: SessionRetain | undefined;
}

/**
 * 判断一个会话是否正被主视图显示。
 *
 * 判据是官方保留信息里的 `retainedBy.mainView` —— 它是**引用计数**（数字），大于 0 即表示
 * 主视图持有该会话。
 *
 * @param retain - 该会话的保留信息；来源不可用时为 undefined。
 * @returns 该会话正被显示时为 true。
 */
export function isSessionDisplayed(retain: SessionRetain | undefined): boolean {
	const count = retain?.retainedBy?.mainView;
	return typeof count === 'number' && count > 0;
}

/**
 * 取主视图当前会话的工作区。
 *
 * 主视图持有引用的会话即正在显示的会话，与任何插件页是否打开无关。子代理会话沿用父会话的
 * 工作区，不作为活跃会话。按传入顺序取第一个满足条件的会话。
 *
 * @param sessions - 会话信息列表，顺序即候选顺序；缺失时为 null。
 * @returns 会话 id 与其工作区根；没有正在显示的会话时为 null。
 */
/** 取第一个被主视图持有、非子代理的会话。 */
function displayedSessionOf(sessions: readonly SessionInfo[] | null, requireFolder: boolean): SessionInfo | null {
	if (!Array.isArray(sessions)) return null;
	for (const session of sessions as readonly unknown[]) {
		if (session === null || typeof session !== 'object') continue;
		const entry = session as SessionInfo;
		if (!isSessionDisplayed(entry.retain)) continue;
		if (entry.origin === 'subagent') continue;
		if (requireFolder && typeof entry.workingDirectory !== 'string' && typeof entry.cwd !== 'string') continue;
		return entry;
	}
	return null;
}

export function activeWorkspaceOf(
	sessions: readonly SessionInfo[] | null,
): { readonly sessionId: string; readonly cwd: string } | null {
	const entry = displayedSessionOf(sessions, true);
	if (entry === null) return null;
	const directory = typeof entry.workingDirectory === 'string' && entry.workingDirectory !== '' ? entry.workingDirectory : entry.cwd;
	if (typeof directory !== 'string' || directory === '') return null;
	return { sessionId: entry.id, cwd: directory };
}

export function activeSessionOf(sessions: readonly SessionInfo[] | null): string | null {
	return displayedSessionOf(sessions, false)?.id ?? null;
}

/**
 * 取一个工作区已发布的快照。
 *
 * @param root - 工作区键、主目录路径或任一文件夹路径。
 * @returns 快照；尚未预加载时为 null。
 */
export function getWorkspaceSnapshot(root: string | WorkspaceScopeLike): WorkspaceSnapshot | null {
	return entryOf(root)?.snapshot ?? null;
}

/**
 * 订阅一个工作区的快照变化。
 *
 * @param root - 工作区键、主目录路径或任一文件夹路径。
 * @param listener - 快照变化时调用。
 * @returns 取消订阅。
 */
export function subscribeWorkspace(root: string | WorkspaceScopeLike, listener: () => void): () => void {
	const entry = entryOf(root);
	if (entry === null) return () => {};
	entry.listeners.add(listener);
	return () => { entry.listeners.delete(listener); };
}

/** 取一个文件夹的发现状态。 */
function folderStateOf(entry: WorkspaceEntry, folder: string): FolderState | undefined {
	return entry.folderStates.get(normalizePath(folder));
}

/** 按文件夹列表创建或补齐每个文件夹的发现状态。 */
function syncFolderStates(entry: WorkspaceEntry, folders: readonly string[]): void {
	const next = new Map<string, FolderState>();
	for (const folder of folders) {
		const key = normalizePath(folder);
		const existing = entry.folderStates.get(key);
		next.set(key, existing ?? newFolderState(folder));
	}
	entry.folderStates = next;
}

/** 创建一个工作区的预加载状态。 */
function createEntry(scope: WorkspaceScopeLike): WorkspaceEntry {
	const folders = scope.folders.length > 0 ? scope.folders : [];
	const mainFolder = mainFolderOf(scope);
	const key = entryKeyOf(scope);
	const entry: WorkspaceEntry = {
		key,
		workspaceId: scope.workspaceId ?? null,
		root: mainFolder,
		folders,
		folderStates: new Map(),
		snapshot: {
			key, workspaceId: scope.workspaceId ?? null, root: mainFolder, folders, groups: [], nodes: [],
			truncated: false, usedCache: false, status: 'loading', error: null, discoveryRevision: 0,
			syncById: new Map(), refreshing: false,
		},
		listeners: new Set(),
		running: null,
		controller: null,
		generation: 0,
		refreshedAt: 0,
		lastFullScanAt: 0,
		syncedIds: new Set(),
		availabilityById: new Map(),
		pendingRefresh: false,
		nextFullScan: false,
	};
	syncFolderStates(entry, folders);
	return entry;
}

/** 发布一份快照并通知订阅者。 */
function publish(entry: WorkspaceEntry, patch: Partial<WorkspaceSnapshot>): void {
	entry.snapshot = { ...entry.snapshot, ...patch, key: entry.key, workspaceId: entry.workspaceId, root: entry.root, folders: entry.folders };
	for (const listener of [...entry.listeners]) {
		try {
			listener();
		} catch {
			/* 单个订阅者异常不影响其它订阅者 */
		}
	}
}

/** 发布按文件夹重建后的分组与合并节点。 */
function publishRebuild(entry: WorkspaceEntry, extra: Partial<WorkspaceSnapshot> = {}): void {
	const rebuilt = rebuildGroups(entry);
	publish(entry, {
		groups: rebuilt.groups, nodes: rebuilt.nodes, truncated: rebuilt.truncated, usedCache: rebuilt.usedCache, ...extra,
	});
}

/** 合并去重顶层节点，保持文件夹顺序与组内顺序。 */
function mergeNodes(groups: readonly RepoFolderGroup[]): RepoNode[] {
	const byId = new Map<string, RepoNode>();
	for (const group of groups) {
		for (const node of group.nodes) {
			if (!byId.has(node.id)) byId.set(node.id, node);
		}
	}
	return [...byId.values()];
}

/** 按当前发现与补齐记录重建文件夹分组与合并节点。 */
function rebuildGroups(entry: WorkspaceEntry): { groups: RepoFolderGroup[]; nodes: RepoNode[]; truncated: boolean; usedCache: boolean } {
	const groups: RepoFolderGroup[] = [];
	let truncated = false;
	let usedCache = false;
	for (const folder of entry.folders) {
		const state = folderStateOf(entry, folder);
		if (state === undefined) {
			groups.push({ folder, nodes: [], error: null });
			continue;
		}
		if (state.truncated === true) truncated = true;
		if (state.usedCache === true) usedCache = true;
		groups.push({ folder, nodes: attachChildren(state.baseNodes, state.childrenByPath), error: state.error });
	}
	return { groups, nodes: mergeNodes(groups), truncated, usedCache };
}

/** 应用一个文件夹的一次发现结果。 */
function applyFolderDiscovery(
	entry: WorkspaceEntry,
	folder: string,
	result: { readonly nodes: RepoNode[]; readonly truncated: boolean; readonly usedCache: boolean },
): void {
	const state = folderStateOf(entry, folder);
	if (state === undefined) { return; }
	state.baseNodes = result.nodes;
	state.error = null;
	state.truncated = result.truncated;
	state.usedCache = result.usedCache;
	// 消失的仓库作废补齐记录与占用登记：位置再次出现时重新补齐。
	const paths = new Set(result.nodes.filter((node) => node.kind === 'repo').map((node) => node.path));
	if (state.childrenByPath.size > 0) {
		const next = new Map<string, RepoNode[]>();
		for (const [path, children] of state.childrenByPath) if (paths.has(path)) next.set(path, children);
		state.childrenByPath = next;
	}
	const stale = state.claims.keys().filter((path) => !paths.has(path));
	if (stale.length > 0) state.claims.forget(stale);
	publishRebuild(entry, { status: 'ready', error: null, discoveryRevision: entry.snapshot.discoveryRevision + 1 });
}

/** 写入一个文件夹的一批补齐结果。 */
function applyFolderEnriched(entry: WorkspaceEntry, folder: string, batch: readonly string[], enriched: readonly RepoNode[]): void {
	const state = folderStateOf(entry, folder);
	if (state == null) return;
	const byPath = new Map(enriched.map((node) => [node.path, node.children]));
	state.childrenByPath = new Map([...state.childrenByPath, ...batch.map((path) => [path, byPath.get(path) ?? []] as const)]);
	publishRebuild(entry);
}

/** 一次补齐请求携带的仓库数上限。 */
const ENRICH_BATCH_SIZE = 8;

/** 补齐重试的退避基数与上限（毫秒）。 */
const RETRY_BACKOFF_BASE_MS = 200;
const RETRY_BACKOFF_CAP_MS = 5000;

/** 退避等待的实现。 */
const delayRef: { current: (ms: number) => Promise<void> } = {
	current: (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); }),
};

/**
 * 替换退避等待的实现。
 *
 * @param delay - 等待函数。
 * @returns 被替换掉的等待函数，供调用方还原。
 */
export function setRetryDelay(delay: (ms: number) => Promise<void>): (ms: number) => Promise<void> {
	const previous = delayRef.current;
	delayRef.current = delay;
	return previous;
}

/**
 * 把一组路径切成每批不超过给定大小的批次。
 *
 * @param paths - 全部路径。
 * @param size - 每批上限；小于 1 时按 1 处理。
 * @returns 批次列表。
 */
export function chunkPaths(paths: readonly string[], size: number): string[][] {
	const limit = Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 1;
	const batches: string[][] = [];
	for (let index = 0; index < paths.length; index += limit) {
		batches.push(paths.slice(index, index + limit));
	}
	return batches;
}

/**
 * 补齐一个文件夹里全部顶层仓库的工作树与子模块。
 *
 * 按 {@link ENRICH_BATCH_SIZE} 分批下发，每批完成即发布一次快照。空结果与失败按路径累计
 * 次数重试，到上限后按「没有工作树与子模块」处理。
 */
async function enrichFolder(entry: WorkspaceEntry, folder: string, controller: AbortController): Promise<void> {
	const state = folderStateOf(entry, folder);
	if (!state) return;
	const all = state.baseNodes.filter((node) => node.kind === 'repo').map((node) => node.path);
	const cancelled = (): boolean => controller.signal.aborted;
	for (let attempt = 0; attempt <= ENRICH_FAILURE_LIMIT; attempt += 1) {
		if (cancelled()) return;
		const pending = all.filter((path) => !state.claims.has(path));
		if (pending.length === 0) return;
		const flag = { retry: false };
		for (const batch of chunkPaths(pending, ENRICH_BATCH_SIZE)) {
			if (cancelled()) return;
			await runEnrichBatch(batch, {
				claims: state.claims,
				isCancelled: cancelled,
				fetchEnriched: (paths) => enrichRepositories(folder, paths, controller.signal),
				requestRetry: () => { flag.retry = true; },
				write: (paths, enriched) => { applyFolderEnriched(entry, folder, paths, enriched); },
			});
		}
		if (!flag.retry || cancelled()) return;
		if (cancelled()) return;
		await delayRef.current(retryDelayMs(attempt));
		if (cancelled()) return;
	}
}

/** 第几轮重试前的等待毫秒数。 */
export function retryDelayMs(attempt: number): number {
	const step = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
	return Math.min(RETRY_BACKOFF_CAP_MS, RETRY_BACKOFF_BASE_MS * (2 ** step));
}

/** 读取节点的领先/落后并写回快照。 */
async function syncAll(entry: WorkspaceEntry, controller: AbortController, fresh = false): Promise<void> {
	const idsByPath = new Map<string, string[]>();
	const availability = new Map<string, boolean>();
	walkRepoNodes(entry.snapshot.nodes, (node) => {
		if (entry.availabilityById.get(node.id) === false && node.available) entry.syncedIds.delete(node.id);
		availability.set(node.id, node.available);
	});
	entry.availabilityById = availability;
	walkRepoNodes(entry.snapshot.nodes, (node) => {
		if (entry.syncedIds.has(node.id) && entry.snapshot.syncById.has(node.id)) return;
		const ids = idsByPath.get(node.path);
		if (ids === undefined) idsByPath.set(node.path, [node.id]);
		else ids.push(node.id);
	});
	const paths = [...idsByPath.keys()];
	if (paths.length === 0) return;
	const results = await loadReposSync(entry.root, paths, controller.signal, fresh);
	if (controller.signal.aborted) return;
	applySyncResults(entry, results, (path) => idsByPath.get(path) ?? []);
}

/** 作废一个仓库的领先/落后并立即重取。 */
export function refreshRepoSync(root: string | WorkspaceScopeLike, repoPath: string): void {
	if (repoPath === '') return;
	const entry = entryOf(root);
	if (entry === null) return;
	const ids = idsAtPath(entry.snapshot.nodes, repoPath);
	if (ids.length === 0) return;
	for (const id of ids) entry.syncedIds.delete(id);
	void syncPath(entry, repoPath, ids);
}

/** 事件流重连后的仓库状态对账：保留已显示的树，清掉领先/落后取数标记并重新同步全部仓库。 */
export function resyncWorkspace(root: string | WorkspaceScopeLike): void {
	const entry = existingEntryOf(root);
	if (entry === null) return;
	entry.syncedIds = new Set();
	refreshWorkspace(root);
}

/** 收集一个路径上的全部节点 id。 */
function idsAtPath(nodes: readonly RepoNode[], path: string): string[] {
	const target = normalizePath(path);
	const ids: string[] = [];
	walkRepoNodes(nodes, (node) => { if (normalizePath(node.path) === target) ids.push(node.id); });
	return ids;
}

/** 批量取数结果里仓库节点要的同步字段。 */
function repoNodeSync(result: Awaited<ReturnType<typeof loadReposSync>>[number]): RepoSync {
	return {
		branch: result.branch, upstream: result.upstream,
		upstreamRef: result.upstreamRef ?? null, ahead: result.ahead, behind: result.behind,
	};
}

/** 取一个路径的领先/落后并写回快照。 */
/** 把一批仓库的同步结果写回快照。 */
function applySyncResults(entry: WorkspaceEntry, results: readonly { readonly path: string }[], idsOf: (path: string) => readonly string[]): void {
	const next = new Map(entry.snapshot.syncById);
	for (const result of results) {
		const sync = repoNodeSync(result as Awaited<ReturnType<typeof loadReposSync>>[number]);
		for (const id of idsOf(result.path)) {
			next.set(id, sync);
			entry.syncedIds.add(id);
		}
	}
	publish(entry, { syncById: next });
}

async function syncPath(entry: WorkspaceEntry, path: string, ids: readonly string[]): Promise<void> {
	const results = await loadReposSync(entry.root, [path]);
	if (results.length === 0) return;
	applySyncResults(entry, results, () => ids);
}

/** 启动一个工作区的取数：逐文件夹发现、纠正、补齐，再统一同步。 */
function start(entry: WorkspaceEntry): void {
	entry.controller?.abort();
	const controller = new AbortController();
	entry.controller = controller;
	entry.generation += 1;
	entry.refreshedAt = Date.now();
	const generation = entry.generation;
	const cancelled = (): boolean => controller.signal.aborted || entry.generation !== generation;
	publish(entry, { status: entry.snapshot.nodes.length > 0 ? 'ready' : 'loading', error: null, refreshing: true });
	const run = (async (): Promise<void> => {
		try {
			const forced = entry.nextFullScan;
			entry.nextFullScan = false;
			let anyError: string | null = null;
			let anyReady = false;
			for (const folder of entry.folders) {
				try {
					const result = forced
						? await discoverRepositories(folder, { shallow: true, fullScan: true }, controller.signal)
						: await discoverRepositories(folder, { shallow: true }, controller.signal);
					if (cancelled()) return;
					applyFolderDiscovery(entry, folder, result);
					anyReady = true;
					if (forced) entry.lastFullScanAt = Date.now();
					const now = Date.now();
					const stale = now - entry.lastFullScanAt >= FULL_SCAN_INTERVAL_MS;
					if (result.usedCache && (result.nodes.length === 0 || stale)) {
						const corrected = await discoverRepositories(folder, { shallow: true, fullScan: true }, controller.signal);
						if (cancelled()) return;
						entry.lastFullScanAt = Date.now();
						applyFolderDiscovery(entry, folder, corrected);
					}
				} catch (error) {
					if (cancelled()) return;
					const state = folderStateOf(entry, folder);
					if (state !== undefined) state.error = errorText(error);
					anyError = errorText(error);
				}
			}
			if (!anyReady && anyError !== null) {
				publish(entry, { status: 'error', error: anyError });
				return;
			}
			for (const folder of entry.folders) {
				if (cancelled()) return;
				await enrichFolder(entry, folder, controller);
			}
			if (cancelled()) return;
			await syncAll(entry, controller, forced);
		} catch (error) {
			if (cancelled()) return;
			publish(entry, { status: 'error', error: errorText(error) });
		}
	})();
	entry.running = run;
	void run.finally(() => {
		entry.refreshedAt = Date.now();
		if (entry.running !== run) return;
		entry.running = null;
		entry.controller = null;
		publish(entry, { refreshing: false });
		if (entry.pendingRefresh) {
			clearPendingRefresh(entry);
			enrichAgain(entry);
		}
	});
}

/** 取一个工作区已有的预加载状态。 */
function existingEntryOf(scope: string | WorkspaceScopeLike): WorkspaceEntry | null {
	return entryOf(scope);
}

/** 取一个工作区的预加载状态；尚未登记时建一份并登记。 */
function entryOrNew(scope: string | WorkspaceScopeLike): WorkspaceEntry {
	const normalized = scopeOf(scope);
	const key = entryKeyOf(normalized);
	const existing = entries.get(key);
	if (existing !== undefined) return existing;
	const created = createEntry(normalized);
	entries.set(key, created);
	return created;
}

/** 更新已有条目的范围（工作区 id、文件夹列表），返回是否变化。 */
function applyScope(entry: WorkspaceEntry, scope: WorkspaceScopeLike): boolean {
	const foldersChanged = entry.folders.length !== scope.folders.length
		|| entry.folders.some((folder, index) => folder !== scope.folders[index]);
	const mainChanged = entry.root !== mainFolderOf(scope);
	const workspaceChanged = entry.workspaceId !== (scope.workspaceId ?? null);
	if (!foldersChanged && !mainChanged && !workspaceChanged) return false;
	if (foldersChanged) {
		entry.folders = scope.folders;
		syncFolderStates(entry, scope.folders);
	}
	entry.root = mainFolderOf(scope) !== '' ? mainFolderOf(scope) : entry.root;
	entry.workspaceId = scope.workspaceId ?? null;
	publishRebuild(entry, { workspaceId: entry.workspaceId, root: entry.root, folders: entry.folders });
	return true;
}

/**
 * 预加载一个工作区的仓库树。
 *
 * 同一工作区可能同时挂着多个会话面板：在途时一律复用，`force` 也受重取冷却约束，
 * 避免每个面板挂载都中止上一份取数、重新做一次全目录扫描。
 *
 * @param root - 工作区范围或工作区根路径。
 * @param options - 见 {@link PreloadOptions}。
 * @returns 无。
 */
export function preloadWorkspace(root: string | WorkspaceScopeLike, options: PreloadOptions = {}): void {
	const scope = scopeOf(root);
	if (scope.folders.length === 0) return;
	const key = entryKeyOf(scope);
	let entry = entries.get(key);
	if (entry === undefined) {
		entry = createEntry(scope);
		entries.set(key, entry);
	} else if (applyScope(entry, scope)) {
		if (entry.running !== null) {
			entry.pendingRefresh = true;
			entry.nextFullScan = true;
		} else {
			// 文件夹列表变化：重新取数，不受冷却约束（工作区编辑是用户动作）。
			entry.syncedIds = new Set();
			entry.nextFullScan = true;
			enrichAgain(entry);
		}
		return;
	}
	if (entry.running !== null) return;
	if (options.force === true && Date.now() - entry.refreshedAt < REFRESH_COOLDOWN_MS) return;
	start(entry);
}

/** 重置一个工作区的预加载状态。 */
export function dropWorkspace(root: string | WorkspaceScopeLike): void {
	const entry = entryOf(root);
	if (entry === null) return;
	clearPendingRefresh(entry);
	entry.generation += 1;
	entry.controller?.abort();
	entry.controller = null;
	entry.running = null;
	entry.refreshedAt = 0;
	for (const state of entry.folderStates.values()) {
		state.baseNodes = [];
		state.childrenByPath = new Map();
		state.claims.clear();
		state.error = null;
		state.truncated = false;
		state.usedCache = false;
	}
	entry.syncedIds = new Set();
	publish(entry, {
		groups: [], nodes: [], truncated: false, usedCache: false, status: 'loading', error: null,
		discoveryRevision: entry.snapshot.discoveryRevision + 1, syncById: new Map(), refreshing: false,
	});
}

/** 取消一个挂起的结构重取。 */
function clearPendingRefresh(entry: WorkspaceEntry): void {
	entry.pendingRefresh = false;
}

/** 按最新结构重取一个工作区的仓库树，不清空已发布的树。 */
export function refreshWorkspace(root: string | WorkspaceScopeLike): void {
	const target = entryOf(root);
	if (target === null) { rescanWorkspace(root); return; }
	if (target.running !== null) { target.pendingRefresh = true; return; }
	enrichAgain(target);
}

/** 用户主动刷新一个工作区的仓库树：完整扫描并按新结构重新枚举工作树与子模块。 */
export function rescanWorkspace(root: string | WorkspaceScopeLike): void {
	const entry = entryOrNew(root);
	if (entry.running !== null) { entry.pendingRefresh = true; entry.nextFullScan = true; return; }
	entry.nextFullScan = true;
	entry.syncedIds = new Set();
	enrichAgain(entry);
}

/** 作废补齐结果并重新取数。 */
function enrichAgain(entry: WorkspaceEntry): void {
	for (const state of entry.folderStates.values()) {
		state.childrenByPath = new Map();
		state.claims.clear();
	}
	start(entry);
}