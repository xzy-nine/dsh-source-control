/**
 * 宿主能力面：子进程、文件系统读取与目录监视。
 *
 * 三项能力均经宿主服务 `ctx.subprocess` 与 `ctx.fs` 提供：子进程进受管范围，读取与监视尊重
 * 后端的执行世界与沙箱。宿主未装载对应服务时装载期即报错，不做原生回退——回退会绕开受管
 * 范围与沙箱，使实际路径取决于部署。
 *
 * 插件自身的持久化与日志写在插件数据目录下，位于沙箱可写根之外，经 `ctx.fs` 会被
 * `FS_SANDBOX_DENIED` 拒绝，因此仍用 `node:fs`。
 */
import { logDebug } from '../log/logger.js';
import { errorText } from '../../shared/error-text.js';
import type { DebugChildren } from '../../shared/debug-info.js';
import { notifyDebugChanged } from './debug-events.js';

/** 子进程收集输出的内存上限（字节）；超出时按宿主约定保留尾部并标记截断。由插件配置写入。 */
let maxOutputBytes = 64 * 1024 * 1024;

/** 终止受管进程范围前留给它的宽限毫秒数。由插件配置写入。 */
let terminateGraceMs = 3000;

/** 宿主能力的可配置面。 */
export interface HostRuntimePolicy {
	/** 子进程收集输出的内存上限（字节）。 */
	readonly maxOutputBytes: number;
	/** 终止受管进程范围前的宽限毫秒数。 */
	readonly terminateGraceMs: number;
}

/**
 * 设置宿主能力的策略。
 *
 * @param policy - 策略。
 */
export function setHostRuntimePolicy(policy: HostRuntimePolicy): void {
	maxOutputBytes = policy.maxOutputBytes;
	terminateGraceMs = policy.terminateGraceMs;
}

/** 文件系统目标的最小面：身份不透明，只用 `displayPath` 展示。 */
export interface FsTargetLike {
	readonly targetKey: unknown;
	readonly displayPath: string;
}

/** 目录项的最小面。 */
export interface FsEntryLike {
	readonly name: string;
	readonly type: string;
	readonly target: FsTargetLike;
}

/** 一次 `stat` 的结果：类型、体积与不透明的新鲜度令牌。 */
export interface FsInfoLike {
	readonly type: string;
	readonly size?: number | undefined;
	/** 后端给出的新鲜度令牌；内容或元数据变化时改变。 */
	readonly version?: unknown;
}

/** `ctx.fs` 的最小面：本插件用到的读取与监视操作。 */
export interface FsLike {
	resolve(path: string, opts?: { cwd?: string }): Promise<FsTargetLike>;
	stat(target: FsTargetLike): Promise<FsInfoLike | undefined>;
	readText(target: FsTargetLike): Promise<string>;
	listDir(target: FsTargetLike): Promise<readonly FsEntryLike[]>;
	watch(target: FsTargetLike, changed: (error?: Error) => void, signal: AbortSignal): Promise<() => Promise<void>>;
}

/** `ctx.subprocess` 的最小面：本插件用到的 spawn 与收集读取。 */
export interface SubprocessLike {
	spawn(spec: {
		readonly argv: readonly string[];
		readonly cwd: string;
		readonly stdio: {
			readonly stdin: 'ignore' | 'pipe' | { readonly data: string };
			readonly stdout: unknown;
			readonly stderr: unknown;
		};
		readonly graceMs: number;
		readonly signal?: AbortSignal | undefined;
		readonly env?: NodeJS.ProcessEnv | undefined;
	}): {
		readonly collected: {
			readonly stdout?: { readFrom(fromByte: number): { readonly text: string; readonly lossy: boolean } };
			readonly stderr?: { readFrom(fromByte: number): { readonly text: string; readonly lossy: boolean } };
		};
		readonly done: Promise<{ readonly exitCode: number | null; readonly signal: string | null }>;
		terminate(): void;
	};
}

/** 一次收集式调用的结果。 */
export interface CollectResult {
	/** 退出码；子进程无法启动、超时或被截断时为 -1。 */
	readonly code: number;
	/** 标准输出（按 UTF-8 解码）。 */
	readonly stdout: string;
	/** 标准错误（按 UTF-8 解码）。 */
	readonly stderr: string;
}

/** 已装载的宿主能力。 */
let installedFs: FsLike | undefined;
let installedSubprocess: SubprocessLike | undefined;

/**
 * 在跑的子进程记账：命令名与启动时刻。
 *
 * 只登记计数与时刻，不存句柄：运行态展示读它，终止仍走 {@link liveHandles}，两者各管一件事。
 */
const runningByCommand = new Map<string, number>();
/**
 * 在跑子进程的启动时刻，键为启动身份。
 *
 * 进程退出顺序与启动顺序无关，收尾按身份删除自己那一条：先进先出会让仍在运行的进程
 * 丢掉启动时刻，「最长已持续」随之偏小。
 */
const runningStartTimes = new Map<number, number>();

/** 下一次进程启动的身份；进程内单调递增。 */
let nextStartId = 1;

/** 在跑的受管子进程；宿主退出时逐个终止。 */
const liveHandles = new Set<{ terminate(): void }>();

/** 可停止子进程的登记：停止键 -> 该键下的子进程集合。 */
const cancellable = new Map<string, Set<{ terminate(): void }>>();

/**
 * 终止某个停止键下的全部子进程。
 *
 * 一次操作可能起多个子进程（例如抓取后跟随的子模块抓取各起一个）；停止请求面向整个操作，
 * 因此按键整组终止。
 *
 * @param key - 停止键。
 * @returns 实际终止的子进程数；该键没有在跑的子进程时为 0。
 */
export function terminateCancellable(key: string): number {
	const handles = cancellable.get(key);
	if (handles === undefined) return 0;
	let count = 0;
	for (const handle of handles) {
		try {
			handle.terminate();
			count += 1;
		} catch {
			/* 进程已退出 */
		}
	}
	cancellable.delete(key);
	return count;
}

/**
 * 当前登记在跑的停止键。
 *
 * @returns 停止键列表。
 */
export function cancellableKeys(): string[] {
	return [...cancellable.keys()];
}

/**
 * 让一个停止键共享另一个停止键名下的子进程。
 *
 * 并发到达的同一次抓取会共用一条在途请求，子进程只起一次、登记在发起方的键下。后来者
 * 若各自带自己的停止键，停止请求会落空；这里把后来者的键指向同一组子进程，两者都能终止它。
 *
 * @param aliasKey - 后来者的停止键。
 * @param primaryKey - 已在跑的停止键。
 * @returns 共享成功时为 true；主键下没有在跑的子进程时为 false。
 */
export function shareCancellable(aliasKey: string, primaryKey: string): boolean {
	if (aliasKey === '' || aliasKey === primaryKey) return false;
	const handles = cancellable.get(primaryKey);
	if (handles === undefined) return false;
	cancellable.set(aliasKey, handles);
	return true;
}

/**
 * 登记宿主能力。
 *
 * 服务缺失时抛错：插件没有原生回退，缺一项就无法读取仓库或运行 git，早失败比晚失败好定位。
 *
 * @param fs - `ctx.fs`。
 * @param subprocess - `ctx.subprocess`。
 * @returns 无。
 */
export function installHostCapabilities(fs: FsLike | undefined, subprocess: SubprocessLike | undefined): void {
	if (typeof fs?.resolve !== 'function' || typeof fs.watch !== 'function') {
		throw new Error('source-control 需要 ctx.fs：文件读取与目录监视都经它进行，没有原生回退');
	}
	if (typeof subprocess?.spawn !== 'function') {
		throw new Error('source-control 需要 ctx.subprocess：git 与 gh 都在受管进程范围里运行，没有原生回退');
	}
	installedFs = fs;
	installedSubprocess = subprocess;
	logDebug('runtime', '宿主能力：ctx.fs 与 ctx.subprocess 均已装载');
}

/** 清掉已装载的能力；插件卸载与测试用。 */
export function resetHostCapabilities(): void {
	installedFs = undefined;
	installedSubprocess = undefined;
	cancellable.clear();
}

/**
 * 取 `ctx.fs`；未装载时抛错。
 *
 * @returns 文件系统服务。
 */
function requireFs(): FsLike {
	if (installedFs === undefined) throw new Error('ctx.fs 未装载：installHostCapabilities 尚未执行');
	return installedFs;
}

/**
 * 取 `ctx.subprocess`；未装载时抛错。
 *
 * @returns 子进程服务。
 */
function requireSubprocess(): SubprocessLike {
	if (installedSubprocess === undefined) throw new Error('ctx.subprocess 未装载：installHostCapabilities 尚未执行');
	return installedSubprocess;
}

/** 一次收集式调用的参数。 */
export interface CollectSpec {
	/** 可执行文件名。 */
	readonly command: string;
	/** 参数数组，按原样传给子进程。 */
	readonly args: readonly string[];
	/** 工作目录；省略时用宿主进程工作目录。 */
	readonly cwd?: string | undefined;
	/** 子进程环境变量；省略时继承父进程。 */
	readonly env?: NodeJS.ProcessEnv | undefined;
	/** 超时毫秒数；省略时不设超时。 */
	readonly timeoutMs?: number | undefined;
	/** 超时时的错误文本。 */
	readonly timeoutMessage?: string | undefined;
	/** 送进标准输入的内容；省略时关闭标准输入。 */
	readonly input?: string | undefined;
	/**
	 * 可停止的登记键。
	 *
	 * 给出时把子进程登记到一个可停止的集合里，用户据此终止某个操作；省略时不登记，
	 * 只能由宿主退出统一终止。
	 */
	readonly cancelKey?: string | undefined;
	/**
	 * 外部中止信号。
	 *
	 * 请求方断开时终止该子进程：客户端每次刷新都会中止上一轮请求，不传播会让宿主留下成批的
	 * 孤儿工作。与超时信号合并使用。
	 */
	readonly abortSignal?: AbortSignal | undefined;
}

/**
 * 终止全部在跑的受管子进程。
 *
 * @returns 无。
 */
export function terminateAllChildren(): void {
	for (const handle of liveHandles) {
		try {
			handle.terminate();
		} catch {
			/* 进程已退出 */
		}
	}
	liveHandles.clear();
	runningByCommand.clear();
	runningStartTimes.clear();
	cancellable.clear();
	notifyDebugChanged();
}

/**
 * 记一次子进程结束。
 *
 * @param command - 命令名。
 * @param startId - 该次启动的身份，与登记时一致。
 */
function releaseRunningCount(command: string, startId: number): void {
	const count = runningByCommand.get(command);
	if (count !== undefined) {
		if (count <= 1) runningByCommand.delete(command);
		else runningByCommand.set(command, count - 1);
	}
	runningStartTimes.delete(startId);
	notifyDebugChanged();
}

/**
 * 读取子进程运行态。
 *
 * @returns 在跑总数、分组计数与最长时长。
 */
export function childRuntimeStats(): DebugChildren {
	const groups = [...runningByCommand].map(([command, count]) => ({ command, count }));
	groups.sort((a, b) => b.count - a.count || a.command.localeCompare(b.command));
	const earliest = runningStartTimes.size === 0 ? null : Math.min(...runningStartTimes.values());
	return {
		total: groups.reduce((sum, group) => sum + group.count, 0),
		groups,
		longestMs: earliest === null ? null : Date.now() - earliest,
		longestSince: earliest,
	};
}

/**
 * 子进程无法启动或中途失败时的结果。
 *
 * 两种情况对外都是「没有输出 + 退出码 -1 + 失败文本」，调用方按同一条路径处理。
 *
 * @param error - 捕获到的失败值。
 * @returns 失败结果。
 */
function failedResult(error: unknown): CollectResult {
	return { code: -1, stdout: '', stderr: errorText(error) };
}

/**
 * 运行一次子进程并收集输出。
 *
 * 走受管范围：终止按整棵树生效，输出按收集上限收集并在截断时报告。子进程无法启动、
 * 超时、输出被截断与提供方失败都收敛成退出码 -1，调用方的失败处理与 git 自身失败走同一条路径。
 *
 * @param spec - 见 {@link CollectSpec}。
 * @returns 退出码与输出。
 */
export async function runCollect(spec: CollectSpec): Promise<CollectResult> {
	const subprocess = requireSubprocess();
	const collect = (): { maxBytes: number } => ({ maxBytes: maxOutputBytes });
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	/* 超时后由中止信号结束受管范围；结果按子进程实际退出状态给出，文案在下面按中止原因替换。 */
	const timeout = { fired: false };
	if (spec.timeoutMs !== undefined) {
		timer = setTimeout(() => {
			timeout.fired = true;
			controller.abort();
		}, spec.timeoutMs);
	}
	// 外部中止（请求方断开）与超时共用一个控制器：两者都要终止同一个受管范围。
	const external = spec.abortSignal;
	const onExternalAbort = (): void => { controller.abort(); };
	if (external !== undefined) {
		if (external.aborted) controller.abort();
		else external.addEventListener('abort', onExternalAbort, { once: true });
	}
	let handle: ReturnType<SubprocessLike['spawn']>;
	try {
		handle = subprocess.spawn({
			argv: [spec.command, ...spec.args],
			cwd: spec.cwd ?? process.cwd(),
			stdio: {
				stdin: spec.input === undefined ? 'ignore' : { data: spec.input },
				stdout: collect(),
				stderr: collect(),
			},
			graceMs: terminateGraceMs,
			signal: controller.signal,
			env: spec.env,
		});
	} catch (error) {
		if (timer !== undefined) clearTimeout(timer);
		return failedResult(error);
	}
	liveHandles.add(handle);
	runningByCommand.set(spec.command, (runningByCommand.get(spec.command) ?? 0) + 1);
	const startId = nextStartId++;
	runningStartTimes.set(startId, Date.now());
	notifyDebugChanged();
	let registered: Set<{ terminate(): void }> | undefined;
	if (spec.cancelKey !== undefined) {
		registered = cancellable.get(spec.cancelKey);
		if (registered === undefined) { registered = new Set(); cancellable.set(spec.cancelKey, registered); }
		registered.add(handle);
	}
	try {
		const outcome = await handle.done;
		const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false };
		const stderr = handle.collected.stderr?.readFrom(0) ?? { text: '', lossy: false };
		if (timeout.fired) {
			return {
				code: -1, stdout: stdout.text,
				stderr: stderr.text !== '' ? stderr.text : (spec.timeoutMessage ?? `${spec.command} 超时未结束`),
			};
		}
		// 请求方已断开：这一轮的输出不会再有人读，按失败回投，调用方据此停止后续步骤。
		if (external?.aborted === true) {
			return { code: -1, stdout: stdout.text, stderr: stderr.text !== '' ? stderr.text : '请求已中止' };
		}
		// 输出被截断时按失败处理：git 的解析需要完整输出，截断的尾部会给出错误的提交图。
		if (stdout.lossy || stderr.lossy) {
			return {
				code: -1, stdout: stdout.text,
				stderr: `${spec.command} 输出超过 ${String(maxOutputBytes)} 字节上限，结果不可用`,
			};
		}
		return { code: outcome.exitCode ?? -1, stdout: stdout.text, stderr: stderr.text };
	} catch (error) {
		return failedResult(error);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		external?.removeEventListener('abort', onExternalAbort);
		liveHandles.delete(handle);
		releaseRunningCount(spec.command, startId);
		if (registered !== undefined) {
			registered.delete(handle);
			if (registered.size === 0) {
				// 别名键与主键指向同一个集合，一并摘掉，避免留下指向空集合的陈旧登记。
				for (const [key, handles] of cancellable) {
					if (handles === registered) cancellable.delete(key);
				}
			}
		}
	}
}

/* 宿主退出时收尾：受管范围由宿主终止。 */
process.once('exit', terminateAllChildren);

/** 一个路径的探测结果。 */
export type PathKind = 'file' | 'directory' | 'other';

/**
 * 读一个文件的全部文本。
 *
 * @param path - 绝对路径。
 * @returns 文件文本。
 */
export async function readTextAt(path: string): Promise<string> {
	const fs = requireFs();
	return fs.readText(await fs.resolve(path));
}

/**
 * 探测一个路径的类型。
 *
 * @param path - 绝对路径。
 * @returns 类型；路径不存在或不可读时为 null。
 */
export async function probePathAt(path: string): Promise<PathKind | null> {
	const fs = requireFs();
	try {
		const info = await fs.stat(await fs.resolve(path));
		return info === undefined ? null : (info.type as PathKind);
	} catch {
		return null;
	}
}

/**
 * 取一个路径的元数据。
 *
 * @param path - 绝对路径。
 * @returns 类型、体积与新鲜度令牌；路径不存在时为 undefined。
 */
export async function statAt(path: string): Promise<FsInfoLike | undefined> {
	const fs = requireFs();
	return fs.stat(await fs.resolve(path));
}

/**
 * 列出一个目录的直接子项。
 *
 * @param path - 绝对路径。
 * @returns 子项名称与类型；目录不可读时抛错，由调用方决定降级。
 */
export async function listDirAt(path: string): Promise<readonly { readonly name: string; readonly type: string }[]> {
	const fs = requireFs();
	const entries = await fs.listDir(await fs.resolve(path));
	return entries.map((entry) => ({ name: entry.name, type: entry.type }));
}

/**
 * 一次目录变化回调。
 *
 * @param error - 监视句柄的错误。
 * @param name - 变化的文件名；宿主监视不提供名字时为 null。
 * @param kind - 事件类型；宿主监视不提供类型时为 null。
 */
export type DirChangeListener = (error?: Error, name?: string | null, kind?: string | null) => void;

/**
 * 观察一个目录的变化。
 *
 * `ctx.fs.watch` 只观察该目录的直接子项、回调只给错误，名字与类型因此恒为 null。
 *
 * @param path - 绝对路径。
 * @param changed - 变化回调。
 * @param signal - 取消监视。
 * @returns 关闭监视的函数。
 */
export async function watchDirAt(
	path: string, changed: DirChangeListener, signal: AbortSignal,
): Promise<() => Promise<void>> {
	const fs = requireFs();
	return fs.watch(await fs.resolve(path), (error) => { changed(error, null, null); }, signal);
}
