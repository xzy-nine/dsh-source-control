/**
 * 宿主侧持久化：状态文档存进 DSH 的 storage domain（\`ctx.storageDomain\`）。
 *
 * 文档按类型分区（设置、布局、引用筛选、工作区、草稿）。持久化的归属维度是**工作区与仓库**，
 * 不是对话：\`workspaces[normCwd]\` 一个键承载该工作区根的选中仓库、展开集合、已知仓库位置与
 * 更新时刻，同一工作区下的多个会话共享同一份树状态。浏览器端不承担持久化。
 *
 * 内存文档是权威读面：域打开时由域载入，写入同时更新内存与域。域缺失或打开失败时装载失败，
 * 读写没有文件回退路径。
 *
 * v1（平铺 entries + 顶层 repos）与 v3（\`schemaVersion: 3\`）文件仅作导入来源，经同一分类器
 * 还原成当前文档后写进域，源文件不修改也不删除。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { errorText } from '../shared/error-text.js';
import { join } from 'node:path';
import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { pluginHome } from './dsh-home.js';
import { logInfo, logWarn } from './logger.js';
import { readSessionCwdMap, sessionHeaderReader } from './dsh-session-cwd.js';

/** 状态文档文件名。 */
const STATE_FILE = 'state.json';

/** 一个工作区的仓库位置缓存条目。 */
export interface CachedRepoLocation {
	readonly path: string;
	readonly name: string;
}

/** 面板布局：分区展开态与高度。 */
export interface PanelLayout {
	readonly repoOpen: boolean;
	readonly graphOpen: boolean;
	readonly graphHeight: number;
	readonly repoHeight: number;
}

/** 一个工作区根的聚合状态：选中仓库、展开集合、已知仓库位置与更新时刻。 */
export interface WorkspaceState {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly repos: readonly CachedRepoLocation[];
	readonly updatedAt: number;
}

/** 引用筛选持久化表：仓库键到「全部」或手选 id 列表；自动模式不落盘。 */
export type RefFilterMap = Record<string, 'all' | string[]>;

/** 文档的各分区内容。 */
interface DocumentParts {
	readonly settings: Record<string, unknown> | null;
	readonly layout: PanelLayout | null;
	readonly refFilters: RefFilterMap;
	readonly workspaces: Record<string, WorkspaceState>;
	readonly drafts: { readonly commitMessages: Record<string, string> } | null;
}

/** 落进 storage domain 的文档：分区内容加一个写入时刻。 */
interface StateDocument extends DocumentParts {
	/** 最后一次写入的时刻（毫秒）；导入时据此判断新旧。 */
	readonly writtenAt: number;
}

/** 迁移来源文件的结构版本；只用于识别导入来源。 */
const LEGACY_SCHEMA_VERSION = 3 as const;

/** storage domain 的单元名。 */
const DOMAIN_NAME = 'source_control';

/** 工作区清理：超过该毫秒数未更新的工作区视为过期。 */
const WORKSPACE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 工作区清理：保留的条数上限，超出按 updatedAt 升序删最旧。 */
const WORKSPACE_CAP = 200;

/** 布局缺省值，与客户端 use-panel-layout.ts 对齐。 */
const DEFAULT_LAYOUT: PanelLayout = { repoOpen: true, graphOpen: true, graphHeight: 320, repoHeight: 200 };

/** 域全局槽的 schema：与 {@link StateDocument} 一一对应。 */
const DocumentSchema = z.object({
	writtenAt: z.number().default(0),
	settings: z.record(z.string(), z.unknown()).nullable().default(null),
	layout: z.object({
		repoOpen: z.boolean().default(DEFAULT_LAYOUT.repoOpen),
		graphOpen: z.boolean().default(DEFAULT_LAYOUT.graphOpen),
		graphHeight: z.number().default(DEFAULT_LAYOUT.graphHeight),
		repoHeight: z.number().default(DEFAULT_LAYOUT.repoHeight),
	}).nullable().default(null),
	refFilters: z.record(z.string(), z.union([z.literal('all'), z.array(z.string())])).default({}),
	workspaces: z.record(z.string(), z.object({
		selectedRepo: z.string().nullable().default(null),
		expandedRepos: z.array(z.string()).default([]),
		repos: z.array(z.object({ path: z.string(), name: z.string() })).default([]),
		updatedAt: z.number().default(0),
	})).default({}),
	drafts: z.object({ commitMessages: z.record(z.string(), z.string()) }).nullable().default(null),
});

/** 域声明；版本随文档形状变化递增。 */
const DOMAIN_SPEC = defineDomain({
	name: DOMAIN_NAME,
	version: 1,
	global: { schema: DocumentSchema, initial: emptyDocument() },
	tables: {},
});

/** 一个已打开状态域的最小面。 */
interface DomainHandle {
	readonly global: unknown;
	close(): Promise<void>;
}

/** 已打开的域句柄；未打开时为 null。句柄归本插件所有，卸载时由 {@link closeStateStore} 关闭。 */
let domainHandle: DomainHandle | null = null;

/** 已打开的域全局句柄；未挂载 storage domain 时为 null。 */
let domainGlobal: { get(): StateDocument; set(value: StateDocument): Promise<void> } | null = null;

/** 域打开完成前到达的写请求：打开后按顺序补写。 */
let pendingWrites: Array<() => void> = [];

/** 域打开失败时的说明；未尝试或成功时为 null。 */
let domainFailure: string | null = null;

/**
 * 打开代次：每次开始打开与每次关闭各加一。
 *
 * 异步打开在每次等待后比对自己发起时的代次，不一致即说明有更新的打开或一次关闭已经发生，
 * 此时取得的一切都要丢弃，已取得的句柄立即关闭。
 */
let openGeneration = 0;

/** 内存态文档；首次读取时从域或旧文件载入。 */
let stateDoc: StateDocument | null = null;

/** 串行落盘队列；每个任务写入入队时的文档快照。 */
let persistChain: Promise<void> = Promise.resolve();

/** 迁移来源状态文档的绝对路径；只在导入时读。 */
let legacyPath: string | null = null;

/** 已存会话的工作区根表；接域时从会话持久化服务读一次，迁移按会话 id 查。 */
let sessionCwds: ReadonlyMap<string, string> = new Map();

/**
 * 路径键归一化：统一 \`/\` 分隔、去尾斜杠、盘符路径小写。
 *
 * 与客户端 \`src/client/shared/path-key.ts\` 的 normalizePath 等价，使同一仓库在不同来源下的
 * 写法（\`E:\\x\` / \`e:/x/\`）落到同一个键。Node 无 navigator，按平台与盘符前缀判定大小写。
 *
 * @param path - 任意路径。
 * @returns 规范化键。
 */
export function normalizePath(path: string | null | undefined): string {
	const normalized = (path ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
	const insensitive = process.platform === 'win32' || /^[a-zA-Z]:\//.test(normalized);
	return insensitive ? normalized.toLowerCase() : normalized;
}

/**
 * 迁移来源状态文档路径，只在导入时读。
 *
 * @returns 绝对路径。
 */
function legacyFilePath(): string {
	if (legacyPath === null) legacyPath = join(pluginHome(), STATE_FILE);
	return legacyPath;
}

/** 空文档。 */
function emptyDocument(): StateDocument {
	return { writtenAt: 0, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null };
}

/**
 * 打开 storage domain 并载入文档。
 *
 * 域是唯一持久化路径：服务缺失或打开失败即抛错让装载失败，不回退到本地文件。调用方在宿主
 * `apply` 里等待本函数，之后访问器即可同步读。
 *
 * @param storageDomain - `ctx.storageDomain`。
 * @param readSessionPersistence - 取 `ctx.sessionPersistence`；未装载时给 undefined。
 * @returns 打开完成。
 * @throws 域服务缺失或打开失败时。
 */
export async function openStateStore(storageDomain: unknown, readSessionPersistence?: () => unknown): Promise<void> {
	const generation = ++openGeneration;
	const facility = storageDomain as {
		open?: (spec: unknown) => Promise<DomainHandle>;
		get?: (name: string) => DomainHandle | undefined;
	} | undefined;
	const open = facility?.open;
	if (typeof open !== 'function') {
		domainFailure = '宿主未装载 storageDomain';
		throw new Error(`source-control 需要 ctx.storageDomain：状态文档没有回退路径（${domainFailure}）`);
	}
	try {
		/*
		 * 两个方法都以原 facility 为接收者调用：拆开单独传会丢 this，facility.get 内部要读
		 * 自己的表，丢 this 会得到 undefined。
		 */
		const domain = await openOrAdopt({
			open: (spec) => open.call(facility, spec),
			get: typeof facility?.get === 'function' ? (name) => facility.get?.call(facility, name) : undefined,
		});
		// 代次不符说明已有更新的打开或一次关闭：该句柄无人接管，关闭后退出。
		if (generation !== openGeneration) {
			await discardDomain(domain);
			return;
		}
		const global = domain.global as { get(): StateDocument; set(value: StateDocument): Promise<void> };
		const stored = coerceDocument(global.get());
		// 域里从未写入过（writtenAt 为 0）时导入迁移来源文件，接过来历次版本的数据。
		const sessionMap = stored.writtenAt === 0
			? await readSessionCwdMap(sessionHeaderReader(readSessionPersistence?.()))
			: null;
		// 代次不符时丢弃结果，不覆盖已关闭的状态。
		if (generation !== openGeneration) {
			await discardDomain(domain);
			return;
		}
		if (sessionMap !== null) sessionCwds = sessionMap;
		const imported = stored.writtenAt === 0 ? importLegacyFile() : null;
		// 此处之后没有等待点：句柄登记与状态发布要么同时生效，要么都不发生。
		domainHandle = domain;
		domainGlobal = global;
		stateDoc = imported ?? stored;
		domainFailure = null;
		// 补写域打开期间到达的改动，或把导入结果写进域。
		const queued = pendingWrites;
		pendingWrites = [];
		if (queued.length > 0 || imported !== null) {
			const failure = await enqueuePersist();
			if (failure !== null) logWarn('state', `初始状态写入 storage domain 失败：${failure}`);
		}
		logInfo('state', imported === null
			? `状态文档已接入 storage domain（单元 ${DOMAIN_NAME}）`
			: `旧版状态文档已导入 storage domain（单元 ${DOMAIN_NAME}）`);
	} catch (error) {
		domainFailure = errorText(error);
		throw new Error(`source-control 无法打开状态存储域（${DOMAIN_NAME}）：${domainFailure}`);
	}
}

/**
 * 丢弃一轮已经过期的打开所取得的句柄。
 *
 * 该句柄从未登记为当前句柄，因此只关闭，不动全局与文档状态，也不留失败说明。
 *
 * @param domain - 过期打开取得的句柄。
 * @returns 关闭完成。
 */
async function discardDomain(domain: DomainHandle): Promise<void> {
	try {
		await domain.close();
	} catch (error) {
		logWarn('state', `过期的状态存储域句柄关闭失败：${errorText(error)}`);
	}
}

/**
 * 打开状态域；同名的域仍开着时接管它。
 *
 * 装载期打开失败会留下已开的域（预扫在 `apply` 返回后异步跑，失败时插件已装好），下一次
 * 装载会撞 `already-open`。同名域只剩本插件会开，因此接管已有句柄比让整次装载失败更贴合
 * 实际：句柄内容与重新打开读到的是同一份域。
 *
 * @param facility - `ctx.storageDomain`。
 * @returns 域句柄。
 * @throws 域既打不开也没有可接管的句柄时，抛打开时的原错误。
 */
async function openOrAdopt(facility: { open: (spec: unknown) => Promise<DomainHandle>; get?: (name: string) => DomainHandle | undefined }): Promise<DomainHandle> {
	try {
		return await facility.open(DOMAIN_SPEC);
	} catch (error) {
		const existing = facility.get?.(DOMAIN_NAME);
		if (existing !== undefined) {
			logWarn('state', `状态存储域已被本插件的上一轮装载占用，接管该句柄：${errorText(error)}`);
			return existing;
		}
		throw error;
	}
}

/**
 * 关闭状态存储域。
 *
 * 句柄归本插件所有：宿主只在自己卸载时关闭仍开着的域，插件重载期间不关就会一直占着
 * `source_control` 这个名字，下一次装载拿到 `already-open`。关闭是幂等的。
 *
 * @returns 关闭完成。
 */
export async function closeStateStore(): Promise<void> {
	// 让尚未完成的打开失效：它们在每次等待后比对自己的代次。
	openGeneration += 1;
	const handle = domainHandle;
	// 关闭前等待已排队的写入完成，避免域关闭后仍有写入落在旧句柄上。
	await persistChain;
	domainHandle = null;
	domainGlobal = null;
	stateDoc = null;
	pendingWrites = [];
	persistChain = Promise.resolve();
	if (handle === null) return;
	try {
		await handle.close();
		logInfo('state', `状态存储域已关闭（单元 ${DOMAIN_NAME}）`);
	} catch (error) {
		logWarn('state', `状态存储域关闭失败：${errorText(error)}`);
	}
}

/**
 * 读文档：域已打开时读域，否则读迁移来源文件，都没有时给空文档。
 *
 * 域打开前的读取只有迁移来源文件与空文档两种来源；域就绪后统一以域为准。
 * v1/v2/v3 格式文件在此导入当前结构并写进域，源文件不改不删。
 *
 * @returns 文档。
 */
function load(): StateDocument {
	if (stateDoc !== null) return stateDoc;
	if (domainGlobal !== null) {
		stateDoc = coerceDocument(domainGlobal.get());
		return stateDoc;
	}
	stateDoc = importLegacyFile() ?? emptyDocument();
	return stateDoc;
}

/**
 * 从迁移来源文件导入文档。
 *
 * 支持三种来源：v1（平铺 entries + 顶层 repos）、v2（按会话分区）、v3（`schemaVersion: 3`）。
 * 文件缺失、JSON 非法或结构不符时给空文档。
 *
 * @returns 文档。
 */
function importLegacyFile(): StateDocument | null {
	const path = legacyFilePath();
	if (!existsSync(path)) return null;
	try {
		const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		const parts = raw.schemaVersion === LEGACY_SCHEMA_VERSION
			? coerceLegacyV3(raw)
			: raw.schemaVersion === 2
				? migrateV2ToV3(raw)
				: raw.version === 1 || raw.schemaVersion === undefined
					? migrateV1ToV3(raw, statSync(path).mtimeMs, resolveSessionCwd)
					: null;
		if (parts === null) {
			logWarn('state', `旧版状态文档结构版本不符（读到 ${String(raw.schemaVersion ?? raw.version)}），已忽略：${path}`);
			return null;
		}
		return makeDocument(parts);
	} catch (error) {
		logWarn('state', `旧版状态文档读取失败，已忽略：${path}：${errorText(error)}`);
		return null;
	}
}

/**
 * 把域的全局值收敛成文档。
 *
 * @param value - 域里的值。
 * @returns 文档。
 */
function coerceDocument(value: unknown): StateDocument {
	const parsed = DocumentSchema.safeParse(value);
	if (!parsed.success) {
		logWarn('state', `状态文档形状不符，已按空文档处理：${parsed.error.message}`);
		return emptyDocument();
	}
	return parsed.data;
}

/**
 * 把 v3 迁移来源文件（`schemaVersion: 3`）的各分区收敛成文档内容。
 *
 * @param raw - v3 迁移来源文件的原始对象。
 * @returns 分区内容。
 */
function coerceLegacyV3(raw: Record<string, unknown>): DocumentParts {
	return {
		settings: raw.settings !== null && typeof raw.settings === 'object' ? raw.settings as Record<string, unknown> : null,
		layout: coerceLayout(raw.layout),
		refFilters: coerceRefFilters(raw.refFilters),
		workspaces: coerceWorkspaces(raw.workspaces),
		drafts: coerceDrafts(raw.drafts),
	};
}

function coerceLayout(value: unknown): PanelLayout | null {
	if (value === null || typeof value !== 'object') return null;
	const v = value as Record<string, unknown>;
	return {
		repoOpen: typeof v.repoOpen === 'boolean' ? v.repoOpen : DEFAULT_LAYOUT.repoOpen,
		graphOpen: typeof v.graphOpen === 'boolean' ? v.graphOpen : DEFAULT_LAYOUT.graphOpen,
		graphHeight: typeof v.graphHeight === 'number' ? v.graphHeight : DEFAULT_LAYOUT.graphHeight,
		repoHeight: typeof v.repoHeight === 'number' ? v.repoHeight : DEFAULT_LAYOUT.repoHeight,
	};
}

export function coerceRefFilters(value: unknown): RefFilterMap {
	if (value === null || typeof value !== 'object') return {};
	const out: RefFilterMap = {};
	for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
		if (v === 'all') out[key] = 'all';
		else if (Array.isArray(v) && v.every((id) => typeof id === 'string')) out[key] = v;
	}
	return out;
}

/**
 * 把一个工作区的原始对象收敛成 WorkspaceState。
 *
 * @param value - 工作区原始值。
 * @returns 工作区状态；形状不可用时为 null。
 */
function coerceWorkspace(value: unknown): WorkspaceState | null {
	if (value === null || typeof value !== 'object') return null;
	const w = value as Record<string, unknown>;
	const expanded = Array.isArray(w.expandedRepos) ? w.expandedRepos.filter((x): x is string => typeof x === 'string') : [];
	return {
		selectedRepo: typeof w.selectedRepo === 'string' ? w.selectedRepo : null,
		expandedRepos: expanded,
		repos: coerceRepoLocations(w.repos),
		updatedAt: typeof w.updatedAt === 'number' ? w.updatedAt : Date.now(),
	};
}

function coerceWorkspaces(value: unknown): Record<string, WorkspaceState> {
	if (value === null || typeof value !== 'object') return {};
	const out: Record<string, WorkspaceState> = {};
	for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
		const ws = coerceWorkspace(v);
		if (ws !== null) out[key] = ws;
	}
	return out;
}

/**
 * 把一组仓库位置收敛成条目列表。
 *
 * @param value - 原始数组。
 * @returns 条目列表；非法项丢弃。
 */
function coerceRepoLocations(value: unknown): CachedRepoLocation[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
		.filter((item) => typeof item.path === 'string' && typeof item.name === 'string')
		.map((item) => ({ path: item.path as string, name: item.name as string }));
}

function coerceDrafts(value: unknown): { readonly commitMessages: Record<string, string> } | null {
	if (value === null || typeof value !== 'object') return null;
	const cm = (value as Record<string, unknown>).commitMessages;
	if (cm === null || typeof cm !== 'object') return null;
	const out: Record<string, string> = {};
	for (const [key, v] of Object.entries(cm as Record<string, unknown>)) {
		if (typeof v === 'string' && v !== '') out[key] = v;
	}
	return Object.keys(out).length > 0 ? { commitMessages: out } : null;
}

/**
 * 把字符串列表收敛成非空字符串数组。
 *
 * @param value - 待收敛的值。
 * @returns 非空字符串组成的数组。
 */
function idsOf(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((id): id is string => typeof id === 'string' && id !== '');
}

/**
 * 取一个引用短名在迁移来源里按名字保存下的完整 id。
 *
 * 与客户端 refs.ts 的 refIdOf 一致：含 \`/\` 推断为远程分支，否则本地分支。迁移来源不区分标签，
 * 导入后由手选校验丢弃或回退。
 *
 * @param name - 引用短名。
 * @returns 完整引用名。
 */
function refIdOf(name: string): string {
	if (name.startsWith('refs/')) return name;
	if (name.includes('/')) return `refs/remotes/${name}`;
	return `refs/heads/${name}`;
}

/**
 * 把迁移来源按仓库键的 \`{ mode, selected }\` 折合成持久化形态。
 *
 * @param value - 迁移来源里的持久化值。
 * @returns \`'all'\` 或手选 id 列表；自动模式或不可识别时为 null（不落盘）。
 */
function legacyRefFilterStored(value: unknown): 'all' | string[] | null {
	if (value === null || typeof value !== 'object') return null;
	const v = value as Record<string, unknown>;
	if (v.mode === 'all') return 'all';
	if (v.mode === 'auto') return null;
	if (v.mode !== 'manual') return null;
	const names = idsOf(v.selected);
	if (names.length === 0) return null;
	return names.map(refIdOf);
}

/**
 * 把 expanded 的两种历史形态统一成 string[]。
 *
 * @param value - 数组或字符串化的 JSON 数组。
 * @returns 节点 id 列表。
 */
function normalizeExpanded(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((x): x is string => typeof x === 'string');
	if (typeof value === 'string') {
		try {
			const parsed: unknown = JSON.parse(value);
			return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
		} catch {
			return [];
		}
	}
	return [];
}

/**
 * 解析 sessionId 到工作区根路径。
 *
 * @param sessionId - 会话 id。
 * @returns 工作区根路径；无法还原时为 null。
 */
export type SessionCwdResolver = (sessionId: string) => string | null;

/**
 * 从已存会话的 header 表取工作区根。
 *
 * 会话持久化服务缺失、会话不在表里时给 null——迁移按「无法还原则丢弃该会话」处理。
 *
 * @param sessionId - 会话 id。
 * @returns 工作区根路径；无法还原时为 null。
 */
function resolveSessionCwd(sessionId: string): string | null {
	const cwd = sessionCwds.get(sessionId);
	return cwd === undefined ? null : cwd;
}

/** 按会话键的选中与展开；迁移的中间形态。 */
interface SessionFold {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly updatedAt: number;
}

/** 一个工作区的树状态；迁移与合并的中间形态，不含仓库位置。 */
interface WorkspaceTree {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly updatedAt: number;
}

/**
 * 把按会话分区的选中/展开折合进按工作区键的树状态表。
 *
 * 一个会话只能还原出一个工作区；多个会话落到同一工作区时按 updatedAt 取最新一条——选中与展开
 * 是「上次离开这个地方时的样子」，取最近一次才符合预期，求并集会把用户从未在此展开过的节点带进来。
 *
 * @param trees - 就地合并的树状态表。
 * @param sessions - 按 sessionId 的选中与展开。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 无。
 */
function foldSessionsIntoWorkspaces(
	trees: Map<string, WorkspaceTree>,
	sessions: Record<string, SessionFold>,
	resolveCwd: SessionCwdResolver,
): void {
	for (const [sessionId, state] of Object.entries(sessions)) {
		if (state.selectedRepo === null && state.expandedRepos.length === 0) continue;
		const cwd = resolveCwd(sessionId);
		if (cwd === null) continue;
		const key = normalizePath(cwd);
		if (key === '') continue;
		const prev = trees.get(key);
		if (prev !== undefined && prev.updatedAt > state.updatedAt) continue;
		trees.set(key, { selectedRepo: state.selectedRepo, expandedRepos: state.expandedRepos, updatedAt: state.updatedAt });
	}
}

/**
 * 把树状态与仓库位置合成为工作区表。
 *
 * 两者是不同字段、不同来源，合并时不互相覆盖也不互相阻碍：仓库位置只有一个来源，树状态在会话之间
 * 按 updatedAt 竞争。updatedAt 取各来源的最大值；只有仓库位置、没有树状态的工作区用 stampedAt
 * （迁移时刻）作时间戳，否则该工作区会被立即判为过期。
 *
 * @param trees - 按工作区键的树状态。
 * @param reposByKey - 按工作区键的仓库位置。
 * @param existing - 现有工作区表；合并浏览器旧键时保留其中未被覆盖的字段与时间戳。
 * @param stampedAt - 仅仓库位置、无其它时间来源时的兜底时间戳。
 * @returns 工作区表。
 */
function assembleWorkspaces(
	trees: ReadonlyMap<string, WorkspaceTree>,
	reposByKey: Readonly<Record<string, readonly CachedRepoLocation[]>>,
	existing: Readonly<Record<string, WorkspaceState>>,
	stampedAt: number,
): Record<string, WorkspaceState> {
	const keys = new Set<string>([...trees.keys(), ...Object.keys(reposByKey), ...Object.keys(existing)]);
	const out: Record<string, WorkspaceState> = {};
	for (const key of keys) {
		const tree = trees.get(key);
		const prev = Object.prototype.hasOwnProperty.call(existing, key) ? existing[key] : undefined;
		const incoming = Object.prototype.hasOwnProperty.call(reposByKey, key) ? reposByKey[key] : undefined;
		const repos = incoming ?? prev?.repos ?? [];
		if (tree === undefined && repos.length === 0 && prev === undefined) continue;
		out[key] = {
			selectedRepo: tree !== undefined ? tree.selectedRepo : prev?.selectedRepo ?? null,
			expandedRepos: tree !== undefined ? tree.expandedRepos : prev?.expandedRepos ?? [],
			repos: [...repos],
			updatedAt: Math.max(prev?.updatedAt ?? 0, tree?.updatedAt ?? 0) || stampedAt,
		};
	}
	return out;
}

/** 迁移来源 entries 里的键前缀。 */
const V1_SELECTION_PREFIX = 'dsh-source-control-selection:';
const V1_EXPANDED_PREFIX = 'dsh-source-control-expanded:';
const V1_REF_FILTER_KEY = 'dsh-source-control-ref-filter';
const V1_REF_FILTER_PREFIX = 'dsh-source-control-ref-filter:';
const V1_SETTINGS_KEY = 'dsh-source-control-settings';
const V1_REPO_OPEN_KEY = 'dsh-source-control-repo-open';
const V1_GRAPH_OPEN_KEY = 'dsh-source-control-graph-open';
const V1_GRAPH_HEIGHT_KEY = 'dsh-source-control-graph-height';
const V1_REPO_HEIGHT_KEY = 'dsh-source-control-repo-height';
const V1_DRAFT_PREFIX = 'ggg-commit-msg:';

/** 基线与迁移共用的分类结果。 */
interface ClassifiedEntries {
	readonly settings: Record<string, unknown> | null;
	readonly layout: PanelLayout | null;
	readonly refFilters: RefFilterMap;
	readonly sessions: Record<string, SessionFold>;
	readonly drafts: { readonly commitMessages: Record<string, string> } | null;
}

/**
 * 把平铺 entries 按类型分类。
 *
 * 纯函数，供文档迁移与浏览器来源键合并共用。expanded 统一成 string[]（数组直接用、字符串
 * JSON.parse 失败给空）；ref-filter 全局表与旧按仓库键合并（全局表优先）；路径键过 normalizePath；
 * 草稿只留非空。layout 在 entries 无任何布局键时为 null。
 *
 * @param entries - 平铺 entries。
 * @param fallbackUpdatedAt - 会话 updatedAt 缺省时刻。
 * @returns 分类结果。
 */
function classifyEntries(entries: Record<string, unknown>, fallbackUpdatedAt: number): ClassifiedEntries {
	const settings = entries[V1_SETTINGS_KEY];
	const hasLayoutKey = V1_REPO_OPEN_KEY in entries || V1_GRAPH_OPEN_KEY in entries || V1_GRAPH_HEIGHT_KEY in entries || V1_REPO_HEIGHT_KEY in entries;
	const layout: PanelLayout | null = hasLayoutKey ? {
		repoOpen: typeof entries[V1_REPO_OPEN_KEY] === 'boolean' ? entries[V1_REPO_OPEN_KEY] : DEFAULT_LAYOUT.repoOpen,
		graphOpen: typeof entries[V1_GRAPH_OPEN_KEY] === 'boolean' ? entries[V1_GRAPH_OPEN_KEY] : DEFAULT_LAYOUT.graphOpen,
		graphHeight: typeof entries[V1_GRAPH_HEIGHT_KEY] === 'number' ? entries[V1_GRAPH_HEIGHT_KEY] : DEFAULT_LAYOUT.graphHeight,
		repoHeight: typeof entries[V1_REPO_HEIGHT_KEY] === 'number' ? entries[V1_REPO_HEIGHT_KEY] : DEFAULT_LAYOUT.repoHeight,
	} : null;

	// ref-filter：按仓库键折合取值，叠加全局表时以全局表优先。
	const refFilters: RefFilterMap = {};
	for (const [key, value] of Object.entries(entries)) {
		if (!key.startsWith(V1_REF_FILTER_PREFIX)) continue;
		const stored = legacyRefFilterStored(value);
		if (stored === null) continue;
		refFilters[normalizePath(key.slice(V1_REF_FILTER_PREFIX.length))] = stored;
	}
	const globalMap = entries[V1_REF_FILTER_KEY];
	if (globalMap !== null && typeof globalMap === 'object') {
		for (const [key, value] of Object.entries(globalMap as Record<string, unknown>)) {
			if (value === 'all') refFilters[normalizePath(key)] = 'all';
			else if (Array.isArray(value) && value.every((id) => typeof id === 'string')) refFilters[normalizePath(key)] = value;
		}
	}

	// 会话：selection 与 expanded 按 sessionId 配对。
	const selections = new Map<string, string>();
	const expandeds = new Map<string, string[]>();
	for (const [key, value] of Object.entries(entries)) {
		if (key.startsWith(V1_SELECTION_PREFIX)) {
			if (typeof value === 'string') selections.set(key.slice(V1_SELECTION_PREFIX.length), value);
		} else if (key.startsWith(V1_EXPANDED_PREFIX)) {
			expandeds.set(key.slice(V1_EXPANDED_PREFIX.length), normalizeExpanded(value));
		}
	}
	const sessions: Record<string, SessionFold> = {};
	const sessionIds = new Set<string>([...selections.keys(), ...expandeds.keys()]);
	for (const id of sessionIds) {
		const selected = selections.get(id) ?? null;
		const expanded = expandeds.get(id) ?? [];
		if (selected === null && expanded.length === 0) continue;
		sessions[id] = {
			selectedRepo: selected === null ? null : normalizePath(selected),
			expandedRepos: expanded.map(normalizePath),
			updatedAt: fallbackUpdatedAt,
		};
	}

	// 草稿：非空 ggg-commit-msg: 键。
	const commitMessages: Record<string, string> = {};
	for (const [key, value] of Object.entries(entries)) {
		if (!key.startsWith(V1_DRAFT_PREFIX)) continue;
		if (typeof value === 'string' && value !== '') commitMessages[normalizePath(key.slice(V1_DRAFT_PREFIX.length))] = value;
	}
	const drafts = Object.keys(commitMessages).length > 0 ? { commitMessages } : null;

	return {
		settings: settings !== null && typeof settings === 'object' ? settings as Record<string, unknown> : null,
		layout,
		refFilters,
		sessions,
		drafts,
	};
}

/**
 * 把顶层 repos 表折成按工作区键的仓库位置。
 *
 * @param repos - 顶层 repos 原始对象。
 * @returns 工作区键到仓库位置。
 */
function classifyRepos(repos: Record<string, unknown>): Record<string, CachedRepoLocation[]> {
	const out: Record<string, CachedRepoLocation[]> = {};
	for (const [key, value] of Object.entries(repos)) {
		const list = coerceRepoLocations(value);
		if (list.length > 0) out[normalizePath(key)] = list;
	}
	return out;
}

/**
 * 按当前结构组装文档。
 *
 * 写入时刻单点给出，各迁移与合并路径只提供分区内容。
 *
 * @param parts - 各分区内容。
 * @returns 文档。
 */
function makeDocument(parts: DocumentParts): StateDocument {
	return { writtenAt: Date.now(), ...parts };
}

/**
 * 把 v1 文档（平铺 entries + 顶层 repos）迁移到当前结构。
 *
 * 纯函数，单独可测。entries 分类复用 {@link classifyEntries}；仓库位置按工作区键归一；会话的
 * 选中与展开经 resolveCwd 折进工作区。同一工作区的多条会话按 updatedAt 取最新一条。
 *
 * @param raw - v1 原始对象。
 * @param fallbackUpdatedAt - 会话 updatedAt 缺省时刻（磁盘 mtime）。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 各分区内容。
 */
export function migrateV1ToV3(raw: Record<string, unknown>, fallbackUpdatedAt: number, resolveCwd: SessionCwdResolver): DocumentParts {
	const entries = (raw.entries !== null && typeof raw.entries === 'object' ? raw.entries : {}) as Record<string, unknown>;
	const repos = (raw.repos !== null && typeof raw.repos === 'object' ? raw.repos : {}) as Record<string, unknown>;
	const classified = classifyEntries(entries, fallbackUpdatedAt);

	const trees = new Map<string, WorkspaceTree>();
	foldSessionsIntoWorkspaces(trees, classified.sessions, resolveCwd);
	const workspaces = assembleWorkspaces(trees, classifyRepos(repos), {}, fallbackUpdatedAt);

	return {
		settings: classified.settings,
		layout: classified.layout,
		refFilters: classified.refFilters,
		workspaces,
		drafts: classified.drafts,
	};
}

/**
 * 把 v2 文档（按会话分区的 sessions + 独立的 repoLocations）迁移到当前结构。
 *
 * 纯函数，单独可测。会话的选中与展开经 resolveCwd 折进工作区；同一工作区的多条会话按
 * updatedAt 取最新一条。仓库位置按工作区键并入同一表。
 *
 * @param raw - v2 原始对象。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 各分区内容。
 */
export function migrateV2ToV3(raw: Record<string, unknown>, resolveCwd: SessionCwdResolver = resolveSessionCwd): DocumentParts {
	const locations = raw.repoLocations !== null && typeof raw.repoLocations === 'object' ? raw.repoLocations as Record<string, unknown> : {};
	const reposByKey: Record<string, CachedRepoLocation[]> = {};
	for (const [key, value] of Object.entries(locations)) {
		const list = coerceRepoLocations(value);
		if (list.length > 0) reposByKey[normalizePath(key)] = list;
	}

	const sessionsRaw = raw.sessions !== null && typeof raw.sessions === 'object' ? raw.sessions as Record<string, unknown> : {};
	const sessions: Record<string, SessionFold> = {};
	for (const [id, value] of Object.entries(sessionsRaw)) {
		const ws = coerceWorkspace(value);
		if (ws === null) continue;
		sessions[id] = { selectedRepo: ws.selectedRepo, expandedRepos: ws.expandedRepos, updatedAt: ws.updatedAt };
	}
	const trees = new Map<string, WorkspaceTree>();
	foldSessionsIntoWorkspaces(trees, sessions, resolveCwd);
	const workspaces = assembleWorkspaces(trees, reposByKey, {}, Date.now());

	return {
		settings: raw.settings !== null && typeof raw.settings === 'object' ? raw.settings as Record<string, unknown> : null,
		layout: coerceLayout(raw.layout),
		refFilters: coerceRefFilters(raw.refFilters),
		workspaces,
		drafts: coerceDrafts(raw.drafts),
	};
}

/**
 * 把一组平铺 entries 合并到当前文档。
 *
 * 浏览器来源键迁移用：客户端把 localStorage / sessionStorage 里的来源键原样收集后一次性发给宿主，
 * 由宿主分类并合并到对应分区。已有值保留，来源键分类出的值覆盖（浏览器是更近的数据源）。这些键里
 * 按会话的选中与展开经 resolveCwd 折进工作区；无法还原工作区的条目丢弃。
 *
 * @param entries - 平铺 entries。
 * @param resolveCwd - sessionId 到工作区根路径的解析器。
 * @returns 无。
 */
export function mergeLegacyEntries(entries: Record<string, unknown>, resolveCwd: SessionCwdResolver = resolveSessionCwd): Promise<string | null> {
	const current = load();
	const classified = classifyEntries(entries, Date.now());
	const trees = new Map<string, WorkspaceTree>();
	foldSessionsIntoWorkspaces(trees, classified.sessions, resolveCwd);
	const workspaces = assembleWorkspaces(trees, {}, current.workspaces, Date.now());
	const drafts = mergeDrafts(current.drafts, classified.drafts);
	return save({
		...current,
		settings: classified.settings ?? current.settings,
		layout: classified.layout ?? current.layout,
		refFilters: { ...current.refFilters, ...classified.refFilters },
		workspaces,
		drafts,
	});
}

/**
 * 合并两份草稿，后者覆盖前者。
 *
 * @param base - 基线草稿。
 * @param patch - 待合并草稿。
 * @returns 合并结果；都为 null 时为 null。
 */
function mergeDrafts(base: { readonly commitMessages: Record<string, string> } | null, patch: { readonly commitMessages: Record<string, string> } | null): { readonly commitMessages: Record<string, string> } | null {
	if (patch === null) return base;
	if (base === null) return patch;
	return { commitMessages: { ...base.commitMessages, ...patch.commitMessages } };
}

/**
 * 更新内存文档并交给 storage domain 落盘。内存态是权威读面：域写入失败时保留内存值，
 * 返回该次写入的失败原因；后台写入只记录日志。域打开前的写入进入队列，域就绪后统一落盘。
 *
 * @param next - 新文档。
 * @returns 本次写入的失败原因；成功为 null。
 */
function save(next: StateDocument): Promise<string | null> {
	stateDoc = { ...next, writtenAt: Date.now() };
	if (domainGlobal === null) {
		// 域尚未打开：写入进入队列，域就绪后统一落盘。
		if (pendingWrites.length === 0) pendingWrites.push(() => { void enqueuePersist(); });
		return Promise.resolve(null);
	}
	return enqueuePersist();
}

/**
 * 把当前内存文档排进串行落盘队列。
 *
 * 队列中的每个任务写入入队时的文档快照，并把失败原因返回给该任务的调用方；
 * 后续写入仍会继续执行，不会因前一项失败而停止。
 *
 * @returns 本次写入的失败原因；成功为 null。
 */
function enqueuePersist(): Promise<string | null> {
	const global = domainGlobal;
	const doc = stateDoc;
	if (global === null || doc === null) return Promise.resolve(null);
	let settle: (failure: string | null) => void = () => { /* 先占位 */ };
	const outcome = new Promise<string | null>((resolve) => { settle = resolve; });
	persistChain = persistChain.then(async () => {
		try {
			await global.set(doc);
			settle(null);
		} catch (error) {
			const message = errorText(error);
			settle(message);
			logWarn('state', `状态文档写入 storage domain 失败，改动保留在内存中：${message}`);
		}
	});
	return outcome;
}

/**
 * 等待调用时已排队的写入全部落定。
 *
 * @returns 无。
 */
export async function flushState(): Promise<void> {
	await persistChain;
}

/**
 * 域是否已接上。
 *
 * @returns 接上时为 true。
 */
export function stateDomainReady(): boolean {
	return domainGlobal !== null;
}

/**
 * 域打开失败的原因；未失败时为 null。
 *
 * @returns 说明文本。
 */
export function stateDomainFailure(): string | null {
	return domainFailure;
}

/**
 * 读取设置。
 *
 * @returns 设置对象；无时为 null。
 */
export function readSettings(): Record<string, unknown> | null {
	return load().settings;
}

/**
 * 写入设置。
 *
 * @param settings - 设置对象；null 清除。
 * @returns 无。
 */
export function writeSettings(settings: Record<string, unknown> | null): Promise<string | null> {
	return save({ ...load(), settings });
}

/**
 * 读取布局。
 *
 * @returns 布局；无时为 null。
 */
export function readLayout(): PanelLayout | null {
	return load().layout;
}

/**
 * 写入布局。
 *
 * @param layout - 布局对象；null 清除。
 * @returns 无。
 */
export function writeLayout(layout: PanelLayout | null): Promise<string | null> {
	return save({ ...load(), layout });
}

/**
 * 读取引用筛选表。
 *
 * @returns 筛选表。
 */
export function readRefFilters(): RefFilterMap {
	return { ...load().refFilters };
}

/**
 * 写入引用筛选表。
 *
 * @param refFilters - 筛选表。
 * @returns 无。
 */
export function writeRefFilters(refFilters: RefFilterMap): Promise<string | null> {
	return save({ ...load(), refFilters: coerceRefFilters(refFilters) });
}

/**
 * 读取一个工作区的聚合状态。
 *
 * @param cwd - 工作区根路径。
 * @returns 工作区状态；无时为 null。
 */
export function readWorkspace(cwd: string): WorkspaceState | null {
	const key = normalizePath(cwd);
	if (key === '') return null;
	return Object.prototype.hasOwnProperty.call(load().workspaces, key) ? load().workspaces[key] : null;
}

/**
 * 写入一个工作区的选中与展开；合并到既有条目并刷 updatedAt。
 *
 * selectedRepo 或 expandedRepos 未给时保留原值；仓库位置一并保留。两者都空且已有仓库位置时
 * 保留该工作区（位置缓存仍有效），否则删除。
 *
 * @param cwd - 工作区根路径。
 * @param partial - 待合并的部分状态。
 * @returns 无。
 */
export function writeWorkspace(cwd: string, partial: Partial<Pick<WorkspaceState, 'selectedRepo' | 'expandedRepos'>> & { readonly repos?: readonly CachedRepoLocation[] }): Promise<string | null> {
	const key = normalizePath(cwd);
	if (key === '') return Promise.resolve(null);
	const current = load();
	const prev = Object.prototype.hasOwnProperty.call(current.workspaces, key) ? current.workspaces[key] : undefined;
	const selectedRepo = partial.selectedRepo !== undefined ? (partial.selectedRepo === null ? null : normalizePath(partial.selectedRepo)) : prev?.selectedRepo ?? null;
	const expandedRepos = partial.expandedRepos !== undefined ? partial.expandedRepos.map(normalizePath) : prev?.expandedRepos ?? [];
	const repos = partial.repos !== undefined ? partial.repos.map((repo) => ({ path: repo.path, name: repo.name })) : prev?.repos ?? [];
	const workspaces = { ...current.workspaces };
	if (selectedRepo === null && expandedRepos.length === 0 && repos.length === 0) {
		Reflect.deleteProperty(workspaces, key);
	} else {
		workspaces[key] = { selectedRepo, expandedRepos, repos, updatedAt: Date.now() };
	}
	return save({ ...current, workspaces });
}

/**
 * 列出全部工作区键。
 *
 * @returns 归一化工作区键列表。
 */
export function listWorkspaces(): string[] {
	return Object.keys(load().workspaces);
}

/**
 * 清理过期与超量工作区。
 *
 * 删 updatedAt 早于 maxAgeMs 的工作区；剩余超过 cap 时按 updatedAt 升序删最旧至 cap。
 *
 * @param maxAgeMs - 工作区最大存活毫秒数。
 * @param cap - 保留条数上限。
 * @returns 无。
 */
export function pruneWorkspaces(maxAgeMs: number = WORKSPACE_MAX_AGE_MS, cap: number = WORKSPACE_CAP): Promise<string | null> {
	const current = load();
	const cutoff = Date.now() - maxAgeMs;
	const entries = Object.entries(current.workspaces)
		.filter(([, ws]) => ws.updatedAt >= cutoff);
	if (entries.length > cap) {
		entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
		entries.splice(0, entries.length - cap);
	}
	const workspaces: Record<string, WorkspaceState> = {};
	for (const [key, ws] of entries) workspaces[key] = ws;
	if (Object.keys(workspaces).length === Object.keys(current.workspaces).length) return Promise.resolve(null);
	return save({ ...current, workspaces });
}

/**
 * 读取一个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @returns 缓存的仓库位置；无缓存时为空数组。
 */
export function readRepoLocations(cwd: string): CachedRepoLocation[] {
	const ws = readWorkspace(cwd);
	return ws === null ? [] : [...ws.repos];
}

/**
 * 写入一个工作区的仓库位置缓存。
 *
 * @param cwd - 工作区根路径。
 * @param repos - 顶层仓库位置。
 * @returns 无。
 */
export function writeRepoLocations(cwd: string, repos: readonly CachedRepoLocation[]): Promise<string | null> {
	return writeWorkspace(cwd, { repos });
}

/**
 * 列出已缓存仓库位置的工作区根路径。
 *
 * @returns 归一化工作区键；无缓存时为空数组。
 */
export function listRepoLocationWorkspaces(): string[] {
	const out: string[] = [];
	for (const [key, ws] of Object.entries(load().workspaces)) {
		if (ws.repos.length > 0) out.push(key);
	}
	return out;
}

/**
 * 读取一个仓库的遗留提交信息草稿。
 *
 * @param repoPath - 仓库路径。
 * @returns 草稿文本；无时为 null。
 */
export function readDraft(repoPath: string): string | null {
	const drafts = load().drafts;
	if (drafts === null) return null;
	const value = drafts.commitMessages[normalizePath(repoPath)];
	return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * 写入或清除一个仓库的提交信息草稿。
 *
 * 文本为空串时删除该仓库的草稿条目；其余写入按归一化路径分键。
 *
 * @param repoPath - 仓库根路径。
 * @param text - 草稿文本；空串表示清除。
 * @returns 无。
 */
export function writeDraft(repoPath: string, text: string, ifAbsent = false): Promise<string | null> {
	const key = normalizePath(repoPath);
	if (key === '') return Promise.resolve(null);
	const current = load();
	const commitMessages: Record<string, string> = { ...(current.drafts?.commitMessages ?? {}) };
	if (ifAbsent && typeof commitMessages[key] === 'string' && commitMessages[key] !== '') return Promise.resolve(null);
	if (text === '') Reflect.deleteProperty(commitMessages, key);
	else commitMessages[key] = text;
	const drafts = Object.keys(commitMessages).length > 0 ? { commitMessages } : null;
	return save({ ...current, drafts });
}

/**
 * 删除一个仓库的遗留提交信息草稿。
 *
 * @param repoPath - 仓库路径。
 * @returns 无。
 */
export function clearDraft(repoPath: string): Promise<string | null> {
	const current = load();
	if (current.drafts === null) return Promise.resolve(null);
	const commitMessages = { ...current.drafts.commitMessages };
	Reflect.deleteProperty(commitMessages, normalizePath(repoPath));
	const drafts = Object.keys(commitMessages).length > 0 ? { commitMessages } : null;
	return save({ ...current, drafts });
}

/**
 * 读取完整状态快照供面板首屏一次取回。
 *
 * 含设置、布局、引用筛选与工作区；草稿按需经专用命令取回。
 *
 * @returns 快照。
 */
export function readSnapshot(): {
	readonly settings: Record<string, unknown> | null;
	readonly layout: PanelLayout | null;
	readonly refFilters: RefFilterMap;
	readonly workspaces: Record<string, WorkspaceState>;
} {
	const doc = load();
	return {
		settings: doc.settings,
		layout: doc.layout,
		refFilters: { ...doc.refFilters },
		workspaces: { ...doc.workspaces },
	};
}

/**
 * 清掉内存态与域句柄，使下次读取重新载入。
 *
 * 测试用：同一进程里换隔离目录后重新接域。
 *
 * @returns 无。
 */
export function resetStateCache(): void {
	stateDoc = null;
	legacyPath = null;
	domainHandle = null;
	domainGlobal = null;
	domainFailure = null;
	pendingWrites = [];
	sessionCwds = new Map();
	persistChain = Promise.resolve();
}
