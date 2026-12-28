/**
 * 宿主侧数据缓存：提交图窗口、仓库信息与工作区快照。
 *
 * 缓存留在宿主进程内存里，不落盘：数据随仓库写入变化，跨进程重启后按需重取即可。
 * 写命令结束后按**仓库**作废（`onRepositoryWrite` → {@link invalidateOnWrite}）：该仓库
 * 及其祖先与后代的条目失效，共享同一 git 公共目录的链接工作树一并失效，其余仓库的缓存
 * 保留。非零退出的写命令同样作废 —— 冲突合并、拣选冲突与变基停下都以非零退出，但仓库
 * 已被改动。
 *
 * 分三类，各自的有效期与容量按读取成本与变化频率定：
 * - 提交图窗口：一次完整 `git log`，按「仓库 + 取数参数」区分；翻页与切回同一仓库都命中。
 * - 仓库信息：分支、远程、贮藏，变化频率低。
 * - 工作区快照：一次 `git status`，是三者中最慢的一条，有效期最短。
 */
import type { WorkingTreeSnapshot } from './status-parse.js';
import type { CommitNode, RepoInfo, WriteSurface } from './git-types.js';
import { LruMap, TRIM_RATIO } from '../../shared/lru-map.js';
import { logDebug } from '../log/logger.js';
import type { DebugCache } from '../../shared/debug-info.js';
import { notifyDebugChanged } from '../runtime/debug-events.js';

/** 缓存值：提交图窗口。 */
export interface CachedGraph {
	/** 提交列表（已按请求排序）。 */
	readonly commits: readonly CommitNode[];
	/** HEAD 指向的提交哈希。 */
	readonly head: string | null;
	/** 当前分支名；分离头指针时为 null。 */
	readonly branch: string | null;
	/** 出现过的标签名。 */
	readonly tags: readonly string[];
	/** 是否还有更多提交。 */
	readonly moreCommitsAvailable: boolean;
	/** 下一窗口的偏移量；按 `git log` 记录数计。 */
	readonly nextSkip: number;
	/** 本窗口的别的工作树占用分支。 */
	readonly foreignBranches: readonly string[];
}

/** 缓存值：工作区快照（含错误字段）。 */
export interface CachedSnapshot extends WorkingTreeSnapshot {
	readonly error: string | null;
}

/** 一条带过期时刻的缓存项。 */
export interface CacheEntry<T> {
	readonly value: T;
	readonly expiresAt: number;
}

/** 提交图窗口的存活毫秒数。 */
const GRAPH_TTL_MS = 30_000;

/**
 * 仓库信息的存活毫秒数。
 *
 * 分支、远程与贮藏的变化频率远低于十秒，而写操作会主动作废；有效期因此按分钟计，
 * 命中时不必重起一次 `for-each-ref` 与一次 `config --list`。
 */
const REPO_INFO_TTL_MS = 60_000;

/**
 * 工作区快照的存活毫秒数。
 *
 * 只用于合并同一轮刷新的并发读：`status` 的输出随工作区与索引变化，插件之外的写
 * （编辑器、外部命令）不产生写事件，有效期越长越容易读到旧值；超过有效期后由工作区
 * 指纹判定是否可复用，指纹未变时仍不必重起 `git status`。
 */
const SNAPSHOT_TTL_MS = 500;

/** 一条带工作区指纹的快照缓存项。 */
interface StampedSnapshot extends CacheEntry<CachedSnapshot> {
	readonly stamp: string | null;
}

/** 各类缓存的容量上限；超出按最久未用淘汰。 */
const GRAPH_LIMIT = 8;
const REPO_INFO_LIMIT = 32;
const SNAPSHOT_LIMIT = 32;
const HOOKS_PATH_LIMIT = 32;

/** 快照的工作区指纹；指纹为 null 时该项不参与指纹复用。 */
const snapshotStamps = new LruMap<string, StampedSnapshot>({ limit: SNAPSHOT_LIMIT, ratio: TRIM_RATIO });

/**
 * 提交图窗口缓存里允许保留的提交条数之和。
 *
 * 条目数上限挡不住单个条目过大：一仓库一条整窗本身可以到窗口上限的数千条。第二个上限按条数
 * 计，写入会让总条数越界时按最久未用淘汰整窗，仍越界则放弃该次写入 —— 缓存只加速，
 * 不承担内存增长。
 */
const GRAPH_COMMIT_BUDGET = 20_000;

/**
 * `core.hooksPath` 的存活毫秒数。
 *
 * 该取值只在仓库配置变化时改变，而配置变化不产生写事件；有效期因此按分钟计。
 */
const HOOKS_PATH_TTL_MS = 60_000;

/** 提交图窗口缓存：键含仓库与全部取数参数。 */
const graphs = new LruMap<string, CacheEntry<CachedGraph>>({ limit: GRAPH_LIMIT, ratio: TRIM_RATIO });
/** 仓库信息缓存：键为仓库与取数参数。 */
const repoInfos = new LruMap<string, CacheEntry<RepoInfo>>({ limit: REPO_INFO_LIMIT, ratio: TRIM_RATIO });
/** 工作区快照缓存：键为仓库与 HEAD；工作区指纹单独记在 `snapshotStamps`。 */
const snapshots = new LruMap<string, CacheEntry<CachedSnapshot>>({ limit: SNAPSHOT_LIMIT, ratio: TRIM_RATIO });
/** 钩子路径缓存：键为仓库。 */
const hooksPaths = new LruMap<string, CacheEntry<string>>({ limit: HOOKS_PATH_LIMIT, ratio: TRIM_RATIO });

/**
 * 已触到提交图窗口上限的仓库。
 *
 * 一次取数被夹到上限即记下：客户端据此把后续对账刷新收成只取工作区快照。写命令按仓库作废 ——
 * 写之后提交数可能已变，需要重新判断。
 */
const oversized = new Set<string>();

/**
 * 记下一个仓库已触到提交图窗口上限。
 *
 * @param repo - 仓库路径。
 * @returns 无。
 */
export function noteOversizedRepo(repo: string): void {
	const before = oversized.size;
	oversized.add(keyOf(repo));
	if (oversized.size !== before) notifyDebugChanged();
}

/**
 * 影响仓库信息的取数参数。
 *
 * 这三个参数都会改变 `getRepoInfo` 的结果：远程分支是否枚举、贮藏是否枚举、要隐藏的远程。
 * 它们必须进缓存键，否则先按一种参数取回的结果会被另一种参数命中原样回投。
 */
export interface RepoInfoParams {
	/** 是否枚举远程分支。 */
	readonly showRemoteBranches: boolean;
	/** 是否枚举贮藏。 */
	readonly showStashes: boolean;
	/** 要隐藏的远程名。 */
	readonly hideRemotes: readonly string[];
}


/**
 * 归一化仓库路径，作为缓存键。
 *
 * @param repo - 仓库路径。
 * @returns 去掉尾分隔符并小写后的路径。
 */
function keyOf(repo: string): string {
	return repo.replace(/[\\/]+$/, '').toLowerCase();
}

/**
 * 把字符串列表编码进缓存键。
 *
 * 用 JSON 保留列表边界：远程名、分支名与标签名都允许含逗号，用逗号拼接会让「一个含逗号的
 * 名字」与「多个名字」得到同一个键。null 表示调用方未指定该项，与空列表区分。
 *
 * @param values - 列表；null 表示未指定。
 * @returns 编码文本。
 */
function listKey(values: readonly string[] | null): string {
	return values === null ? '*' : JSON.stringify(values);
}

/**
 * 生成仓库信息的缓存键。
 *
 * @param repo - 仓库路径。
 * @param params - 影响仓库信息的取数参数。
 * @returns 缓存键。
 */
function repoInfoKey(repo: string, params: RepoInfoParams): string {
	return [
		keyOf(repo),
		params.showRemoteBranches ? 1 : 0,
		params.showStashes ? 1 : 0,
		listKey(params.hideRemotes),
	].join('\0');
}

/**
 * 写入一条缓存项；容量与淘汰顺序由缓存自己的上限决定。
 *
 * 仓库事实层（`repo-facts.ts`）复用本函数与其配对的 {@link getCached}，不另写淘汰逻辑。
 *
 * @param store - 目标缓存。
 * @param key - 缓存键。
 * @param value - 值。
 * @param ttlMs - 存活毫秒数；取 `Number.POSITIVE_INFINITY` 表示由其它守卫失效。
 * @returns 无。
 */
export function putCached<T>(store: LruMap<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
	const before = store.size;
	store.set(key, { value, expiresAt: Date.now() + ttlMs });
	if (store.size !== before) notifyDebugChanged();
}

/**
 * 读一条未过期的缓存项，命中即视为最近使用。
 *
 * 取值即把该项移到最新，淘汰因此落在最久未用的一项上：翻页回看时仍活跃的窗口不会
 * 因为「写入得早」被挤掉。
 *
 * @param store - 目标缓存。
 * @param key - 缓存键。
 * @returns 值；未命中或已过期时为 undefined。
 */
export function getCached<T>(store: LruMap<string, CacheEntry<T>>, key: string): T | undefined {
	const entry = store.get(key);
	if (entry === undefined) return undefined;
	if (Date.now() >= entry.expiresAt) {
		store.delete(key);
		notifyDebugChanged();
		return undefined;
	}
	return entry.value;
}

/**
 * 生成提交图窗口的缓存键。
 *
 * `head` 必须参与：提交集的起点含 `HEAD`，HEAD 移动后同一组参数会得到不同的一页。
 * 键里不含 HEAD 时，外部进程的提交（不经过本插件执行层、没有写事件）会让窗口继续命中旧数据，
 * 只能靠客户端察觉 HEAD 变化后主动请求作废来补救。
 *
 * 偏移不参与：只有从起点开始的整窗会被缓存（见 `api/graph.ts` 的写入条件），带偏移的
 * 增量页每次起点都不同，进键只会让每个偏移各占一个槽位。
 *
 * @param repo - 仓库路径。
 * @param params - 影响提交集的全部取数参数。
 * @returns 缓存键。
 */
export function graphKey(repo: string, params: {
	readonly maxCommits: number;
	readonly ordering: string;
	readonly showTags: boolean;
	readonly showRemoteBranches: boolean;
	readonly showStashes: boolean;
	readonly onlyFollowFirstParent: boolean;
	readonly includeCommitsMentionedByReflogs: boolean;
	readonly hideRemotes: readonly string[];
	readonly branches: readonly string[] | null;
	readonly remotes: readonly string[];
	readonly stashes: readonly string[];
	/** 取数时的 HEAD；未知时为 null。 */
	readonly head: string | null;
}): string {
	return [
		keyOf(repo), params.head ?? '*', params.maxCommits, params.ordering,
		params.showTags ? 1 : 0, params.showRemoteBranches ? 1 : 0, params.showStashes ? 1 : 0,
		params.onlyFollowFirstParent ? 1 : 0, params.includeCommitsMentionedByReflogs ? 1 : 0,
		listKey(params.hideRemotes), listKey(params.branches),
		listKey(params.remotes), listKey(params.stashes),
	].join('\0');
}

/**
 * 读一个提交图窗口。
 *
 * @param repo - 仓库路径。
 * @param params - 与 {@link graphKey} 相同的参数。
 * @returns 缓存的窗口；未命中时为 undefined。
 */
export function readGraph(repo: string, params: Parameters<typeof graphKey>[1]): CachedGraph | undefined {
	return getCached(graphs, graphKey(repo, params));
}

/**
 * 写入一个提交图窗口。
 *
 * 除了条目数上限，还按提交条数之和设第二重上限：单个窗口可以很大，条目数挡不住它。越界时
 * 按最久未用淘汰整窗；淘汰到只剩这一条仍越界，就放弃写入 —— 缓存只加速，不作为内存增长点。
 *
 * @param repo - 仓库路径。
 * @param params - 与 {@link graphKey} 相同的参数。
 * @param value - 窗口内容。
 * @returns 无。
 */
export function writeGraph(repo: string, params: Parameters<typeof graphKey>[1], value: CachedGraph): void {
	const key = graphKey(repo, params);
	/**
	 * 已缓存的提交条数之和，排除即将写入的那一条。
	 *
	 * @returns 条数之和。
	 */
	const othersTotal = (): number => {
		let total = 0;
		for (const [existing, entry] of graphs.entriesForBudget()) {
			if (existing !== key) total += entry.value.commits.length;
		}
		return total;
	};
	const own = value.commits.length;
	let total = own + othersTotal();
	// 越界时从最久未用的一端淘汰；淘汰后重新按剩余条目算，直到装得下或已无可淘汰。
	while (total > GRAPH_COMMIT_BUDGET && graphs.size > 0) {
		const oldest = graphs.keys().next();
		if (oldest.done === true) break;
		if (!graphs.delete(oldest.value)) break;
		total = own + othersTotal();
	}
	if (total > GRAPH_COMMIT_BUDGET) {
		logDebug('cache', `提交图窗口超出条数预算（${String(GRAPH_COMMIT_BUDGET)}），本次不缓存：${repo}`);
		return;
	}
	putCached(graphs, key, value, GRAPH_TTL_MS);
}

/**
 * 读仓库信息。
 *
 * @param repo - 仓库路径。
 * @param params - 影响仓库信息的取数参数。
 * @returns 仓库信息；未命中时为 undefined。
 */
export function readRepoInfo(repo: string, params: RepoInfoParams): RepoInfo | undefined {
	return getCached(repoInfos, repoInfoKey(repo, params));
}

/**
 * 写入仓库信息。
 *
 * @param repo - 仓库路径。
 * @param params - 影响仓库信息的取数参数。
 * @param value - 仓库信息。
 * @returns 无。
 */
export function writeRepoInfo(repo: string, params: RepoInfoParams, value: RepoInfo): void {
	putCached(repoInfos, repoInfoKey(repo, params), value, REPO_INFO_TTL_MS);
}

/**
 * 生成工作区快照的缓存键。
 *
 * @param repo - 仓库路径。
 * @param head - 读取该快照时的 HEAD。
 * @returns 缓存键。
 */
function snapshotKey(repo: string, head: string | null): string {
	return `${keyOf(repo)}\0${head ?? '*'}`;
}

/**
 * 读工作区快照。
 *
 * 键含快照读到的 HEAD：外部进程的提交不产生写事件，缓存无从主动作废，若只按仓库作键，
 * 那次提交之后的有效期内仍会回投提交前的条目。HEAD 由 `HEAD` 文件与分支引用解析，
 * 不起子进程。
 *
 * @param repo - 仓库路径。
 * @param head - 当前 HEAD；未知时传 null，此时按「与写入时一致」处理。
 * @param stamp - 当前工作区指纹；给定时即使 TTL 已过，指纹未变仍命中。
 * @returns 快照；未命中或 HEAD 已变时为 undefined。
 */
export function readSnapshot(repo: string, head: string | null = null, stamp: string | null = null): CachedSnapshot | undefined {
	const key = snapshotKey(repo, head);
	const stamped = snapshotStamps.get(key);
	const usableStamp = stamp !== null && stamp !== '';
	// 外部写入改变元数据指纹时，即使 TTL 未过也重新执行 git status。
	if (usableStamp && stamped !== undefined && stamped.stamp !== null && stamped.stamp !== stamp) {
		dropSnapshot(key);
		return undefined;
	}
	const entry = snapshots.get(key);
	if (entry === undefined) return undefined;
	const fresh = Date.now() < entry.expiresAt;
	if (fresh || (usableStamp && stamped?.stamp === stamp)) {
		// 指纹未变时延长有效期，消除下一次同样判据下的重复执行。
		if (!fresh) putCached(snapshots, key, entry.value, SNAPSHOT_TTL_MS);
		return entry.value;
	}
	dropSnapshot(key);
	return undefined;
}

/** 同时删除一个仓库 HEAD 对应的快照与指纹条目。 */
function dropSnapshot(key: string): void {
	snapshots.delete(key);
	snapshotStamps.delete(key);
	notifyDebugChanged();
}

/**
 * 写入工作区快照。
 *
 * @param repo - 仓库路径。
 * @param value - 快照。
 * @param stamp - 写入该快照时的工作区指纹。
 * @returns 无。
 */
export function writeSnapshot(repo: string, value: CachedSnapshot, stamp: string | null = null): void {
	const key = snapshotKey(repo, value.head);
	putCached(snapshots, key, value, SNAPSHOT_TTL_MS);
	snapshotStamps.set(key, { value, stamp, expiresAt: Date.now() + SNAPSHOT_TTL_MS });
	if (snapshotStamps.size > SNAPSHOT_LIMIT) {
		// 与主缓存同步淘汰，避免失效后释放出过期条目。
		for (const cachedKey of [...snapshotStamps.keys()]) {
			if (snapshotStamps.size <= SNAPSHOT_LIMIT) break;
			if (!snapshots.has(cachedKey)) snapshotStamps.delete(cachedKey);
		}
	}
}

/**
 * 读仓库的 `core.hooksPath`。
 *
 * @param repo - 仓库路径。
 * @returns 缓存的取值；未命中时为 undefined。
 */
export function readHooksPath(repo: string): string | undefined {
	return getCached(hooksPaths, keyOf(repo));
}

/**
 * 写入仓库的 `core.hooksPath`。
 *
 * @param repo - 仓库路径。
 * @param value - 取值；未配置时为空串。
 * @returns 无。
 */
export function writeHooksPath(repo: string, value: string): void {
	putCached(hooksPaths, keyOf(repo), value, HOOKS_PATH_TTL_MS);
}

/**
 * 删掉一个缓存里受目标仓库影响的条目。
 *
 * 键形如 `<仓库>\0<其余>`：取仓库部分与各祖先前缀比对；不含分隔符的键整体就是仓库路径。
 *
 * @param store - 目标缓存。
 * @param key - 目标仓库的规范化路径。
 * @returns 无。
 */
function dropAffected<T>(store: LruMap<string, CacheEntry<T>>, key: string): void {
	const before = store.size;
	for (const entryKey of store.keys()) {
		const separator = entryKey.indexOf('\0');
		const cached = separator === -1 ? entryKey : entryKey.slice(0, separator);
		if (affectedBy(cached, key)) store.delete(entryKey);
	}
	if (store.size !== before) notifyDebugChanged();
}

/**
 * 判定一条缓存键所属的仓库是否受目标仓库影响。
 *
 * 三类关系都要覆盖：同一路径；目标仓库的祖先（子模块的写会改变父仓库 `status` 的结果，
 * 父仓库把子模块的内部改动记成自身的一条条目）；目标仓库的后代（查看父仓库时父仓库的改动
 * 同样改变其工作树内的子仓库视图）。
 *
 * @param cachedRepo - 缓存键里的仓库路径。
 * @param key - 目标仓库的规范化路径。
 * @returns 受影响时为 true。
 */
function affectedBy(cachedRepo: string, key: string): boolean {
	return cachedRepo === key
		|| key.startsWith(`${cachedRepo}/`)
		|| cachedRepo.startsWith(`${key}/`);
}

/**
 * 作废一个仓库及其相关路径的全部缓存。
 *
 * 按前缀匹配键，因此该仓库的所有提交图窗口与仓库信息（不同参数）一并失效。
 *
 * @param repo - 仓库路径。
 * @returns 无。
 */
export function invalidateRepo(repo: string): void {
	const key = keyOf(repo);
	dropAffected(snapshots, key);
	dropAffected(snapshotStamps, key);
	dropAffected(repoInfos, key);
	dropAffected(graphs, key);
	dropAffected(hooksPaths, key);
	for (const cached of [...oversized]) {
		if (cached === key || key.startsWith(`${cached}/`) || cached.startsWith(`${key}/`)) oversized.delete(cached);
	}
}

/**
 * 读取各层缓存的占用。
 *
 * @returns 四个存储的条目数与上限，另附已判定为超大的仓库数。
 */
export function cacheUsage(): DebugCache {
	return {
		stores: [
			{ name: '提交图窗口', size: graphs.size, limit: graphs.limit },
			{ name: '仓库信息', size: repoInfos.size, limit: repoInfos.limit },
			{ name: '工作区快照', size: snapshots.size, limit: snapshots.limit },
			{ name: '钩子路径', size: hooksPaths.size, limit: hooksPaths.limit },
		],
		oversized: oversized.size,
	};
}

/**
 * 清空全部缓存。
 *
 * @returns 无。
 */
export function clearHostCache(): void {
	graphs.clear();
	repoInfos.clear();
	snapshots.clear();
	snapshotStamps.clear();
	hooksPaths.clear();
	commonDirByRepo.clear();
	oversized.clear();
	notifyDebugChanged();
}

/**
 * 已知仓库的 git 公共目录。
 *
 * 同一仓库的主工作树与链接工作树路径不同，但共享同一个公共目录；按路径作废只能覆盖一半。
 * 布局解析的调用方经 {@link noteRepoCommonDir} 登记，作废时据此找到另一半。
 */
const commonDirByRepo = new Map<string, string>();

/** 公共目录登记的条目上限；超限时整表重置。 */
const COMMON_DIR_LIMIT = 256;

/**
 * 登记一个仓库的公共目录。
 *
 * 由布局解析在成功后调用；同一仓库重复登记覆盖即可。
 *
 * @param repo - 仓库路径。
 * @param commonDir - git 公共目录。
 * @returns 无。
 */
export function noteRepoCommonDir(repo: string, commonDir: string): void {
	const key = keyOf(repo);
	// 同一仓库重复登记只覆盖同一键；键集合随工作区里出现过的仓库增长，超限时整表重置
	// （重置后只是失去「共享公共目录的其它工作树」这层失效覆盖，不影响正确性）。
	if (commonDirByRepo.size >= COMMON_DIR_LIMIT && !commonDirByRepo.has(key)) commonDirByRepo.clear();
	commonDirByRepo.set(key, keyOf(commonDir));
}

/**
 * 对一个仓库及与它共享 git 公共目录的其它工作树各执行一次操作。
 *
 * 主工作树与链接工作树是不同路径，公共目录把它们连在一起；仓库自身不在回调范围内。
 * 未登记公共目录的仓库只处理自身。
 *
 * @param repo - 仓库路径。
 * @param visit - 每个相关仓库的键。
 * @returns 无。
 */
function forEachSiblingWorktree(repo: string, visit: (key: string) => void): void {
	const key = keyOf(repo);
	visit(key);
	const commonDir = commonDirByRepo.get(key);
	if (commonDir === undefined) return;
	for (const [cachedRepo, cachedCommonDir] of commonDirByRepo) {
		if (cachedCommonDir === commonDir && cachedRepo !== key) visit(cachedRepo);
	}
}

/**
 * 作废一个仓库及其共享公共目录的其它工作树的工作区快照。
 *
 * 只索引或工作区的写不会移动 HEAD、不会改引用与贮藏，因此提交图窗口、仓库信息与钩子路径
 * 仍然有效；清掉它们会让后续全量刷新重跑一次 `git log` 与仓库信息批。
 *
 * @param repo - 发生写入的仓库路径。
 * @returns 无。
 */
function invalidateSnapshotsOnWrite(repo: string): void {
	forEachSiblingWorktree(repo, (sibling) => {
		dropAffected(snapshots, sibling);
		dropAffected(snapshotStamps, sibling);
	});
}

/**
 * 作废工作区指纹：工具写入意图发生在落盘之前，落盘后指纹可能尚未变化，
 * 因此先丢掉指纹判据，让下一轮读取重新执行 `git status`。
 *
 * @param repo - 发生写入的仓库路径。
 * @returns 无。
 */
export function invalidateSnapshotStamps(repo: string): void {
	forEachSiblingWorktree(repo, (sibling) => { dropAffected(snapshotStamps, sibling); });
}

/**
 * 作废一条写命令影响到的全部缓存。
 *
 * 影响面为 `history` 时覆盖三类影响：该仓库自身及其祖先与后代（子模块的写会改变父仓库
 * `status` 的结果），以及与它共享同一 git 公共目录的其它工作树（主工作树与链接工作树是
 * 不同路径）。影响面为 `index` 时只清工作区快照，范围同上。
 *
 * @param repo - 发生写入的仓库路径。
 * @param surface - 影响面；省略时按 `history` 处理。
 * @returns 无。
 */
export function invalidateOnWrite(repo: string, surface: WriteSurface = 'history'): void {
	if (surface === 'index') { invalidateSnapshotsOnWrite(repo); return; }
	invalidateRepo(repo);
	forEachSiblingWorktree(repo, invalidateRepo);
}

/**
 * 把写命令的作废监听挂到指定运行期。
 *
 * 监听器与 runGit 读同一份 writeListeners：运行期创建时由 createGitRuntime 挂载，
 * 写命令结束后通知到本模块，宿主缓存随写操作作废。
 *
 * @param runtime - 该插件实例的 git 运行期。
 * @returns 取消订阅。
 */
export function attachHostCacheInvalidation(runtime: { readonly onRepositoryWrite: (listener: (repo: string, surface: WriteSurface) => void) => () => void }): () => void {
	return runtime.onRepositoryWrite((repo, surface) => { invalidateOnWrite(repo, surface); });
}
