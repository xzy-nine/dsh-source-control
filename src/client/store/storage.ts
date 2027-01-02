/**
 * 客户端存储：宿主侧类型化持久化 + 内存缓存，以及会话级存储。
 *
 * 宿主持久化：数据落在宿主的 storage domain，按类型分区。本模块只在首屏预取一次快照，之后读走
 * 内存缓存；写更新缓存并异步落盘。类型化读写用 getSettings/setSettings、getLayout/setLayout、
 * getRefFilters/setRefFilters、getWorkspace/setWorkspace；提交草稿经 {@link scheduleDraftSave}
 * 与 {@link flushDraftSave} 按仓库写入宿主。浏览器存储只作为遗留数据的迁移来源。
 *
 * 预取是异步的，而 `useState(() => get…())` 在挂载时同步执行，因此首次渲染读到的是回退值，
 * 且 useState 的初始值不会随预取完成而重算。调用方须在预取完成后把状态重新按真实值初始化。
 *
 * 本模块是客户端唯一的存储出口。
 */
import { normalizePath } from '../shared/path-key.ts';
import { errorText } from '../../shared/error-text.ts';
import { storageKeys } from '../shared/storage-keys.ts';
import {
	EMPTY_SNAPSHOT, readState, writeDraft as writeDraftToHost, writeLayout, writeRefFilters, writeWorkspace, writeSettings,
	type PanelLayoutSnapshot, type StateSnapshot,
} from '../api/index.ts';

/** 内存缓存：宿主状态快照的镜像。 */
let cache: StateSnapshot = EMPTY_SNAPSHOT;

/** 是否已完成首次预取。 */
let primed = false;

/** 预取进行中的 Promise；并发调用共享一次往返。 */
let priming: Promise<void> | null = null;

/** 当前工作区路径；写盘时作为 repo 参数。 */
let currentCwd: string | null = null;
/**
 * 路径未确定时暂存的类型化写入。
 *
 * 挂载早期（预取尚未开始）可能先发生写入，此时拿不到 cwd 参数；直接丢弃会让那次改动永久丢失，
 * 因此先记下来，路径确定后一并补写。
 */
const pendingWrites: Array<() => void> = [];

/** 持久化失败上报回调；由面板挂载时注册。 */
type StorageFailureReporter = (reason: string) => void;
const failureReporters: StorageFailureReporter[] = [];
let pendingFailure: string | null = null;
let failureNotified = false;
let notifiedReporter: StorageFailureReporter | null = null;

/** 当前接收失败提示的报告器：最近注册的仍存活实例。 */
function activeFailureReporter(): StorageFailureReporter | undefined {
	return failureReporters.length > 0 ? failureReporters[failureReporters.length - 1] : undefined;
}

/** 把待展示的失败交给当前报告器。 */
function deliverPendingFailure(): void {
	if (pendingFailure === null || failureNotified) return;
	const reporter = activeFailureReporter();
	if (reporter === undefined) return;
	failureNotified = true;
	notifiedReporter = reporter;
	const reason = pendingFailure;
	pendingFailure = null;
	reporter(reason);
}

/**
 * 注册宿主状态写入失败的上报函数；卸载时调用返回的清理函数，只移除自身。
 *
 * @param reporter - 接收失败原因的上报函数。
 * @returns 注销该报告器的函数。
 */
export function registerStorageFailureReporter(reporter: StorageFailureReporter): () => void {
	failureReporters.push(reporter);
	deliverPendingFailure();
	return () => {
		const index = failureReporters.indexOf(reporter);
		if (index !== -1) failureReporters.splice(index, 1);
		if (notifiedReporter === reporter) {
			notifiedReporter = null;
			failureNotified = false;
		}
	};
}

/**
 * 报告一次宿主状态写入失败；同一失败在成功写入前只上报一次。
 *
 * 没有已注册的报告器时保留待展示错误，报告器注册时再展示。
 *
 * @param error - 写入抛出的值。
 * @returns 无。
 */
export function reportStorageWriteFailure(error: unknown): void {
	pendingFailure = errorText(error);
	deliverPendingFailure();
}

/**
 * 记录一次成功写入：清掉待展示失败，后续失败重新上报。
 *
 * @returns 无。
 */
export function markStorageWriteSucceeded(): void {
	failureNotified = false;
	notifiedReporter = null;
	pendingFailure = null;
}

/**
 * 等待一次写入落定：成功时恢复失败上报，失败时经 {@link reportStorageWriteFailure} 上报。
 *
 * @param write - 写入 Promise。
 * @returns 无。
 */
export function settleStorageWrite(write: Promise<void>): void {
	void write.then(
		() => { markStorageWriteSucceeded(); },
		(error: unknown) => { reportStorageWriteFailure(error); },
	);
}

/**
 * 首次预取宿主状态快照到内存缓存。
 *
 * 空路径表示无工作区的全局作用域：已记录工作区路径时保留原路径，不把仓库级写入改投到全局。
 *
 * @param cwd - 会话工作区路径；空串表示只读写全局状态。
 * @returns 无。
 */
export async function primeStorage(cwd: string): Promise<void> {
	if (cwd !== '' || currentCwd === null) currentCwd = cwd;
	if (primed) return;
	if (priming !== null) return priming;
	priming = (async () => {
		try {
			cache = await readState(cwd);
			// 补写路径未定期间暂存的改动：预取刚读回的值以后写为准。
			for (const flush of pendingWrites) flush();
			pendingWrites.length = 0;
			primed = true;
		} catch {
			/* 预取失败时保持空缓存，读写退化为内存态 */
		} finally {
			priming = null;
		}
	})();
	return priming;
}

/**
 * 是否已完成预取。
 *
 * @returns 完成时为 true。
 */
export function storageReady(): boolean {
	return primed;
}

/**
 * 调度一次类型化写入：更新缓存并异步落盘，路径未定时暂存。
 *
 * @param mutateCache - 对缓存的就地更新。
 * @param flush - 落盘写入（cwd 已定时调用）。
 * @returns 无。
 */
function dispatch(mutateCache: () => void, flush: (cwd: string) => Promise<void>): void {
	mutateCache();
	const cwd = currentCwd;
	if (cwd === null) {
		pendingWrites.push(() => {
			const c = currentCwd;
			if (c !== null) settleStorageWrite(flush(c));
		});
		return;
	}
	settleStorageWrite(flush(cwd));
}

/**
 * 读取设置。
 *
 * @returns 设置对象；无时为 null。
 */
export function getSettings(): Record<string, unknown> | null {
	return cache.settings;
}

/**
 * 写入设置。
 *
 * @param settings - 设置对象；null 清除。
 * @returns 无。
 */
export function setSettings(settings: Record<string, unknown> | null): void {
	dispatch(() => { cache = { ...cache, settings }; }, (cwd) => writeSettings(cwd, settings));
}

/**
 * 读取布局。
 *
 * @returns 布局；无时为 null。
 */
export function getLayout(): PanelLayoutSnapshot | null {
	return cache.layout;
}

/**
 * 写入布局。
 *
 * @param layout - 布局对象；null 清除。
 * @returns 无。
 */
export function setLayout(layout: PanelLayoutSnapshot | null): void {
	dispatch(() => { cache = { ...cache, layout }; }, (cwd) => writeLayout(cwd, layout));
}

/**
 * 读取引用筛选表。
 *
 * @returns 筛选表。
 */
export function getRefFilters(): Record<string, 'all' | string[]> {
	return cache.refFilters;
}

/**
 * 写入引用筛选表。
 *
 * @param refFilters - 筛选表。
 * @returns 无。
 */
export function setRefFilters(refFilters: Record<string, 'all' | string[]>): void {
	dispatch(() => { cache = { ...cache, refFilters: { ...refFilters } }; }, (cwd) => writeRefFilters(cwd, refFilters));
}

/** 工作区树状态的持久化键：主键与可选的路径备用键。 */
export interface WorkspaceStateKeys {
	readonly primary: string;
	readonly legacy?: readonly string[];
}

/** 把字符串或键对象统一为键对象。 */
function keysOf(workspace: string | WorkspaceStateKeys): WorkspaceStateKeys {
	if (typeof workspace === 'string') return { primary: workspace };
	return workspace;
}

/**
 * 读取一个工作区的树状态。
 *
 * 先读主键；主键无记录时依次读取路径备用键。
 *
 * @param workspace - 工作区根路径或键对象。
 * @returns 选择与展开；无记录时 selectedRepo 为 null、expandedRepos 为空。
 */
export function getWorkspace(workspace: string | WorkspaceStateKeys): { selectedRepo: string | null; expandedRepos: readonly string[] } {
	const keys = keysOf(workspace);
	const candidates = [keys.primary, ...(keys.legacy ?? [])];
	for (const candidate of candidates) {
		const key = normalizePath(candidate);
		if (key === '') continue;
		const ws = Object.prototype.hasOwnProperty.call(cache.workspaces, key) ? cache.workspaces[key] : undefined;
		if (ws !== undefined) return ws;
	}
	return { selectedRepo: null, expandedRepos: [] };
}

/**
 * 写入一个工作区的部分树状态；合并到缓存中的工作区。
 *
 * 主键为工作区键，并同时写入路径备用键。
 *
 * @param workspace - 工作区根路径或键对象。
 * @param partial - 待合并的部分状态。
 * @returns 无。
 */
export function setWorkspace(workspace: string | WorkspaceStateKeys, partial: { selectedRepo?: string | null; expandedRepos?: string[] }): void {
	const keys = keysOf(workspace);
	const key = normalizePath(keys.primary);
	if (key === '') return;
	const mirrors = (keys.legacy ?? []).map(normalizePath).filter((item, index, list) => item !== '' && item !== key && list.indexOf(item) === index);
	dispatch(() => {
		const prev = Object.prototype.hasOwnProperty.call(cache.workspaces, key) ? cache.workspaces[key] : undefined;
		const legacyPrev = mirrors.map((mirror) => Object.prototype.hasOwnProperty.call(cache.workspaces, mirror) ? cache.workspaces[mirror] : undefined).find((item) => item !== undefined);
		const base = prev ?? legacyPrev;
		const selectedRepo = partial.selectedRepo !== undefined ? partial.selectedRepo : base?.selectedRepo ?? null;
		const expandedRepos = partial.expandedRepos !== undefined ? partial.expandedRepos : base?.expandedRepos ?? [];
		const repos = base?.repos ?? [];
		const workspaces = { ...cache.workspaces };
		const empty = selectedRepo === null && expandedRepos.length === 0 && repos.length === 0;
		if (empty) Reflect.deleteProperty(workspaces, key);
		else workspaces[key] = { selectedRepo, expandedRepos, repos, updatedAt: Date.now() };
		for (const mirror of mirrors) {
			if (empty) Reflect.deleteProperty(workspaces, mirror);
			else {
				const existing = Object.prototype.hasOwnProperty.call(cache.workspaces, mirror) ? cache.workspaces[mirror] : undefined;
				workspaces[mirror] = { selectedRepo, expandedRepos, repos: existing?.repos ?? [], updatedAt: Date.now() };
			}
		}
		cache = { ...cache, workspaces };
	}, (cwd) => {
		const writes = [keys.primary, ...(keys.legacy ?? [])].map(normalizePath).filter((item, index, list) => item !== '' && list.indexOf(item) === index);
		return Promise.all(writes.map((item) => writeWorkspace(cwd, item, partial))).then(() => undefined);
	});
}

/** 浏览器遗留草稿的键前缀；`localStorage` 与 `sessionStorage` 共用。 */
const DRAFT_KEY_PREFIX = 'ggg-commit-msg:';

/** 草稿写入防抖延迟（毫秒）。 */
const DRAFT_SAVE_DELAY_MS = 250;

/** 等待写入的草稿。 */
interface PendingDraftSave {
	readonly timer: ReturnType<typeof setTimeout>;
	readonly cwd: string;
	readonly draft: string;
}

/** 按仓库根路径挂起的草稿写入。 */
const pendingDraftSaves = new Map<string, PendingDraftSave>();

/** 在途的浏览器遗留草稿迁移；提交框读取草稿前等待它完成。 */
let pendingDraftMigration: Promise<void> | null = null;

/**
 * 按仓库根路径构造遗留草稿键。
 *
 * @param repoPath - 仓库根绝对路径。
 * @returns 键 `ggg-commit-msg:<repoPath>`。
 */
export function draftKeyOf(repoPath: string): string {
	return `${DRAFT_KEY_PREFIX}${repoPath}`;
}

/**
 * 判断一个键是否为遗留草稿键。
 *
 * @param key - 存储键。
 * @returns 是草稿键时为 true。
 */
function isDraftKey(key: string): boolean {
	return key.startsWith(DRAFT_KEY_PREFIX);
}

/**
 * 立即把草稿写入宿主；失败按持久化失败上报。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库根路径。
 * @param draft - 草稿文本；空串表示清除。
 * @returns 无。
 */
function writeDraftNow(cwd: string, repoPath: string, draft: string): void {
	settleStorageWrite(writeDraftToHost(cwd, repoPath, draft));
}

/**
 * 取出并取消某个仓库挂起的草稿写入。
 *
 * @param repoPath - 仓库根路径。
 * @returns 挂起的写入；没有时为 undefined。
 */
function takePendingDraft(repoPath: string): PendingDraftSave | undefined {
	const pending = pendingDraftSaves.get(repoPath);
	if (pending === undefined) return undefined;
	clearTimeout(pending.timer);
	pendingDraftSaves.delete(repoPath);
	return pending;
}

/**
 * 把取出的挂起草稿立即写入宿主。
 *
 * @param repoPath - 仓库根路径。
 * @param pending - 挂起的写入。
 * @returns 无。
 */
function flushPendingDraft(repoPath: string, pending: PendingDraftSave): void {
	writeDraftNow(pending.cwd, repoPath, pending.draft);
}

/**
 * 安排一次草稿写入；同一仓库的连续输入合并为最后一次。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库根路径。
 * @param draft - 草稿文本；空串表示清除。
 * @returns 无。
 */
export function scheduleDraftSave(cwd: string, repoPath: string, draft: string): void {
	if (repoPath === '') return;
	const existing = pendingDraftSaves.get(repoPath);
	if (existing !== undefined) clearTimeout(existing.timer);
	const timer = setTimeout(() => {
		const pending = takePendingDraft(repoPath);
		if (pending === undefined) return;
		flushPendingDraft(repoPath, pending);
	}, DRAFT_SAVE_DELAY_MS);
	pendingDraftSaves.set(repoPath, { timer, cwd, draft });
}

/**
 * 立即写入某个仓库挂起的草稿。
 *
 * @param repoPath - 仓库根路径。
 * @returns 无。
 */
export function flushDraftSave(repoPath: string): void {
	const pending = takePendingDraft(repoPath);
	if (pending !== undefined) flushPendingDraft(repoPath, pending);
}

/**
 * 清除某个仓库的草稿与挂起写入。
 *
 * @param cwd - 会话工作区路径。
 * @param repoPath - 仓库根路径。
 * @returns 无。
 */
export function clearDraftSave(cwd: string, repoPath: string): void {
	takePendingDraft(repoPath);
	writeDraftNow(cwd, repoPath, '');
}

/**
 * 把浏览器里的遗留提交信息草稿转入宿主并按仓库路径清除浏览器键。
 *
 * 键为 `ggg-commit-msg:<仓库根绝对路径>`，值按 JSON 字符串解析，解析失败时按原文写入。
 * 宿主按「目标不存在时迁入」写入；宿主写入失败时保留浏览器键，下次进入重试。
 *
 * @param cwd - 会话工作区路径。
 * @returns 无。
 */
export async function migrateLegacyDrafts(cwd: string): Promise<void> {
	if (pendingDraftMigration !== null) return pendingDraftMigration;
	const run = migrateLegacyDraftsRun(cwd);
	pendingDraftMigration = run;
	void run.finally(() => {
		if (pendingDraftMigration === run) pendingDraftMigration = null;
	}).catch(() => { /* 迁移自身已逐键上报失败 */ });
	return run;
}

/**
 * 等待在途的浏览器遗留草稿迁移完成；没有迁移时立即完成。
 *
 * @returns 迁移结束。
 */
export function whenLegacyDraftsMigrated(): Promise<void> {
	return pendingDraftMigration ?? Promise.resolve();
}

/**
 * 执行一次浏览器遗留草稿迁移。
 *
 * @param cwd - 会话工作区路径。
 * @returns 无。
 */
async function migrateLegacyDraftsRun(cwd: string): Promise<void> {
	const stores: Storage[] = [];
	try { if (typeof localStorage !== 'undefined') stores.push(localStorage); } catch { /* 浏览器存储不可用 */ }
	try { if (typeof sessionStorage !== 'undefined') stores.push(sessionStorage); } catch { /* 浏览器存储不可用 */ }
	for (const store of stores) {
		let keys: string[] = [];
		try { keys = storageKeys(store); } catch { continue; }
		for (const key of keys) {
			if (!isDraftKey(key)) continue;
			let raw: string | null = null;
			try { raw = store.getItem(key); } catch { continue; }
			if (raw === null) continue;
			let draft = raw;
			try {
				const parsed = JSON.parse(raw) as unknown;
				if (typeof parsed === 'string') draft = parsed;
			} catch {
				/* 原文写入 */
			}
			const repoPath = key.slice(DRAFT_KEY_PREFIX.length);
			if (repoPath === '') continue;
			try {
				await writeDraftToHost(cwd, repoPath, draft, true);
				markStorageWriteSucceeded();
				try { store.removeItem(key); } catch { /* 删除失败时保留键 */ }
			} catch (error) {
				reportStorageWriteFailure(error);
			}
		}
	}
}
