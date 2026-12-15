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
/** 预取完成时的订阅者；预取完成后一次性! 一次性通知。 */
const readyListeners = new Set<() => void>();

/**
 * 路径未确定时暂存的类型化写入。
 *
 * 挂载早期（预取尚未开始）可能先发生写入，此时拿不到 cwd 参数；直接丢弃会让那次改动永久丢失，
 * 因此先记下来，路径确定后一并补写。
 */
const pendingWrites: Array<() => void> = [];

/** 持久化失败上报回调；由面板挂载时注册。 */
type StorageFailureReporter = (reason: string) => void;
let reportStorageFailure: StorageFailureReporter | undefined;
let failureNotified = false;

/**
 * 注册宿主状态写入失败的上报函数；面板卸载时传 undefined。
 *
 * @param reporter - 接收失败原因的上报函数。
 * @returns 无。
 */
export function setStorageFailureReporter(reporter: StorageFailureReporter | undefined): void {
	reportStorageFailure = reporter;
}

/**
 * 报告一次宿主状态写入失败；同一失败在成功写入前只上报一次。
 *
 * @param error - 写入抛出的值。
 * @returns 无。
 */
export function reportStorageWriteFailure(error: unknown): void {
	if (failureNotified) return;
	failureNotified = true;
	reportStorageFailure?.(errorText(error));
}

/**
 * 等待一次写入落定：成功时恢复失败上报，失败时经 {@link reportStorageWriteFailure} 上报。
 *
 * @param write - 写入 Promise。
 * @returns 无。
 */
function settleWrite(write: Promise<void>): void {
	void write.then(
		() => { failureNotified = false; },
		(error: unknown) => { reportStorageWriteFailure(error); },
	);
}

/**
 * 首次预取宿主状态快照到内存缓存。
 *
 * @param cwd - 会话工作区路径。
 * @returns 无。
 */
export async function primeStorage(cwd: string): Promise<void> {
	currentCwd = cwd;
	if (primed) return;
	if (priming !== null) return priming;
	priming = (async () => {
		try {
			cache = await readState(cwd);
			// 补写路径未定期间暂存的改动：预取刚读回的值以后写为准。
			for (const flush of pendingWrites) flush();
			pendingWrites.length = 0;
			primed = true;
			for (const listener of readyListeners) listener();
			readyListeners.clear();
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
 * 订阅预取完成。
 *
 * 已就绪时立即调用；否则等预取完成后调用一次。
 *
 * @param listener - 预取完成时调用。
 * @returns 取消订阅。
 */
export function subscribeStorage(listener: () => void): () => void {
	if (primed) { listener(); return () => { /* 已就绪，无需取消 */ }; }
	readyListeners.add(listener);
	return () => { readyListeners.delete(listener); };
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
			if (c !== null) settleWrite(flush(c));
		});
		return;
	}
	settleWrite(flush(cwd));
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

/**
 * 读取一个工作区的树状态。
 *
 * @param workspaceCwd - 工作区根路径。
 * @returns 选择与展开；无记录时 selectedRepo 为 null、expandedRepos 为空。
 */
export function getWorkspace(workspaceCwd: string): { selectedRepo: string | null; expandedRepos: readonly string[] } {
	const key = normalizePath(workspaceCwd);
	const ws = Object.prototype.hasOwnProperty.call(cache.workspaces, key) ? cache.workspaces[key] : undefined;
	return ws === undefined ? { selectedRepo: null, expandedRepos: [] } : ws;
}

/**
 * 写入一个工作区的部分树状态；合并到缓存中的工作区。
 *
 * @param workspaceCwd - 工作区根路径。
 * @param partial - 待合并的部分状态。
 * @returns 无。
 */
export function setWorkspace(workspaceCwd: string, partial: { selectedRepo?: string | null; expandedRepos?: string[] }): void {
	const key = normalizePath(workspaceCwd);
	if (key === '') return;
	dispatch(() => {
		const prev = Object.prototype.hasOwnProperty.call(cache.workspaces, key) ? cache.workspaces[key] : undefined;
		const selectedRepo = partial.selectedRepo !== undefined ? partial.selectedRepo : prev?.selectedRepo ?? null;
		const expandedRepos = partial.expandedRepos !== undefined ? partial.expandedRepos : prev?.expandedRepos ?? [];
		const repos = prev?.repos ?? [];
		const workspaces = { ...cache.workspaces };
		if (selectedRepo === null && expandedRepos.length === 0 && repos.length === 0) Reflect.deleteProperty(workspaces, key);
		else workspaces[key] = { selectedRepo, expandedRepos, repos, updatedAt: Date.now() };
		cache = { ...cache, workspaces };
	}, (cwd) => writeWorkspace(cwd, workspaceCwd, partial));
}

/**
 * 清掉缓存，使下次预取重新读取。
 *
 * 只涉及宿主持久化的内存镜像，不影响会话级存储。
 *
 * @returns 无。
 */
export function resetStorageCache(): void {
	cache = EMPTY_SNAPSHOT;
	primed = false;
	priming = null;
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
	settleWrite(writeDraftToHost(cwd, repoPath, draft));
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
 * 宿主写入失败时保留浏览器键，下次进入重试。
 *
 * @param cwd - 会话工作区路径。
 * @returns 无。
 */
export async function migrateLegacyDrafts(cwd: string): Promise<void> {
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
				await writeDraftToHost(cwd, repoPath, draft);
				try { store.removeItem(key); } catch { /* 删除失败时保留键 */ }
			} catch (error) {
				reportStorageWriteFailure(error);
			}
		}
	}
}
