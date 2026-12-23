/**
 * 状态文档的 storage domain 生命周期：打开、载入、串行落盘与关闭。
 *
 * 文档存在 DSH 的 storage domain 里，按类型分区（设置、布局、引用筛选、工作区、草稿）。内存文档
 * 是权威读面：域打开时由域载入，写入同时更新内存与域。域缺失或打开失败时装载失败，读写没有
 * 文件回退路径。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { defineDomain } from '@deepseek-ai/dsh-storage-domain';
import { errorText } from '../../shared/error-text.js';
import { pluginHome } from '../log/dsh-home.js';
import { logInfo, logWarn } from '../log/logger.js';
import { readSessionCwdMap, sessionHeaderReader } from './dsh-session-cwd.js';
import { DEFAULT_LAYOUT } from './shapes.js';
import type { StateDocument } from './shapes.js';
import { coerceLegacyV3, makeDocument, migrateV1ToV3, migrateV2ToV3 } from './migrate.js';
import { clearSessionCwds, resolveSessionCwd, setSessionCwds } from './session-cwd.js';

/** 状态文档文件名。 */
const STATE_FILE = 'state.json';

/** 迁移来源文件的结构版本；只用于识别导入来源。 */
const LEGACY_SCHEMA_VERSION = 3 as const;

/** storage domain 的单元名。 */
const DOMAIN_NAME = 'source_control';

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
		if (sessionMap !== null) setSessionCwds(sessionMap);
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
export function load(): StateDocument {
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
 * 更新内存文档并交给 storage domain 落盘。内存态是权威读面：域写入失败时保留内存值，
 * 返回该次写入的失败原因；后台写入只记录日志。域打开前的写入进入队列，域就绪后统一落盘。
 *
 * @param next - 新文档。
 * @returns 本次写入的失败原因；成功为 null。
 */
export function save(next: StateDocument): Promise<string | null> {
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
export function enqueuePersist(): Promise<string | null> {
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
	clearSessionCwds();
	persistChain = Promise.resolve();
}
