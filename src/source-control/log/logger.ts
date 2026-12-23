/**
 * 宿主侧文本日志：logcat 格式、每次启动一个文件、按日归档、按体积与保留期清理。
 *
 * 目录布局见 `./log-retention.ts`：`<root>/<YYYY-MM-DD>/<YYYYMMDD>-<HHmmss>.log`。
 * 根目录是插件数据目录下的 `logs`，解析见 `./dsh-home.ts`。
 *
 * 写入策略：行先入缓冲，按 `FLUSH_DELAY_MS` 合并为一次追加写；进程退出时同步收尾。
 * 单份文件写到 `LOG_FILE_CHAR_LIMIT` 时在此刻分片另起一份，不丢弃记录。
 * 体积与保留期清理在写入前按当日与全部日文件夹各判一次，判据见 log-retention.ts。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pluginHome } from './dsh-home.js';
import { formatLogLines, formatLogSegments, splitToWidth, type LogLevel } from './log-format.js';
import { createCoalesceTimer } from '../../shared/coalesce-timer.js';
import { emitToChannel, type RecordWriter } from './log-bridge.js';

export type { LogLevel };
import {
	dayFolderName, isDayFolderName, logFileName, LOG_RETENTION_DAYS, orderLogFiles, planDayEvictions, planExpiredDayFolders, DAY_FOLDER_LIMIT_BYTES, LOG_FILE_CHAR_LIMIT, OUTBOX_FOLDER,
	LOG_FILE_CHAR_LIMIT_MIN, LOG_FILE_CHAR_LIMIT_MAX,
} from './log-retention.js';

/** 级别到数值的映射，用于门控比较。 */
const LEVEL_RANK: Record<LogLevel, number> = { V: 0, D: 1, I: 2, W: 3, E: 4 };

/**
 * 日志写入器的运行期状态：每个日志实例一份。
 *
 * 级别门控、清理策略、目录与文件句柄、写入缓冲和合并定时器都挂在实例上；
 * {@link createLogger} 造出一份绑定到该状态的对象。
 */
export interface LoggerState {
	levelThreshold: number;
	retentionDays: number;
	dayLimitBytes: number;
	fileCharLimit: number;
	rootDir: string | null;
	filePath: string | null;
	dayDir: string | null;
	buffer: string[];
	fileChars: number;
	readonly flushTimer: ReturnType<typeof createCoalesceTimer>;
	exitHookInstalled: boolean;
}

/** 单条消息的字符上限；超长消息截断，避免一次写入撑爆体积上限。 */
const MAX_MESSAGE_CHARS = 8000;

/**
 * 标签字符上限；超长标签截断到该长度（末位为省略号），使记录头在最小日志文件预算内留出正文空间。
 */
const MAX_TAG_CHARS = 64;

/**
 * 分片标记占用的字符余量。
 *
 * 分片时两侧各写一行标记（「接上一份 …」「达到上限，在此分片」），它们与正文共占同一份文件。
 * 分段宽度预留这段余量，使「正文 + 标记」仍落在 {@link fileCharLimit} 以内。
 */
const SPLIT_MARK_RESERVE = 200;

/** 写入合并窗口（毫秒）。 */
const FLUSH_DELAY_MS = 250;

/** 造一份未初始化的日志状态；合并写定时器按实例创建。 */
function createLoggerState(): LoggerState {
	const state: LoggerState = {
		levelThreshold: LEVEL_RANK.I,
		retentionDays: LOG_RETENTION_DAYS,
		dayLimitBytes: DAY_FOLDER_LIMIT_BYTES,
		fileCharLimit: LOG_FILE_CHAR_LIMIT,
		rootDir: null,
		filePath: null,
		dayDir: null,
		buffer: [],
		fileChars: 0,
		flushTimer: createCoalesceTimer(FLUSH_DELAY_MS, () => { flushSyncIn(state); }, true),
		exitHookInstalled: false,
	};
	return state;
}

/**
 * 解析日志根目录。
 *
 * @returns 绝对路径。
 */
function resolveRootDir(): string {
	return join(pluginHome(), 'logs');
}

/**
 * 日志根目录的绝对路径。
 *
 * @returns 路径。
 */
function logRootIn(state: LoggerState): string {
	if (state.rootDir === null) state.rootDir = resolveRootDir();
	return state.rootDir;
}

/**
 * 当前启动的日志文件路径；尚未写入时为 null。
 *
 * @returns 路径。
 */
function currentLogFileIn(state: LoggerState): string | null {
	return state.filePath;
}

/**
 * 打开该次启动的日志文件：建立日文件夹、选择文件名、恢复已有文件的字符计数并安装退出钩子。
 *
 * 已有文件仍有写入余量时沿用并读取其字符数；余量不足时取当前日文件夹中下一个未占用的秒位。
 *
 * @param now - 启动时间。
 * @param state - 日志状态。
 */
function openFile(state: LoggerState, now: Date): void {
	const dir = join(logRootIn(state), dayFolderName(now));
	mkdirSync(dir, { recursive: true });
	state.dayDir = dir;
	const preferred = join(dir, logFileName(now));
	const existing = existsSync(preferred) ? existingChars(preferred) : 0;
	if (existing <= state.fileCharLimit - SPLIT_MARK_RESERVE) {
		state.filePath = preferred;
		state.fileChars = existing;
	} else {
		state.filePath = join(dir, logFileName(freeTimeAtOrAfter(state, now)));
		state.fileChars = 0;
	}
	if (!state.exitHookInstalled) {
		state.exitHookInstalled = true;
		// 同步收尾：缓冲里剩下的行在进程退出前落盘。
		process.on('exit', () => { flushSyncIn(state); });
	}
}

/**
 * 立即写出一行。
 *
 * 目录由 {@link openFile} 与 {@link splitFile} 各自建立，这里只追加：每行一次目录创建在
 * 调试级别下会变成每行一次系统调用。
 *
 * @param line - 已格式化的一行。
 * @param state - 日志状态。
 */
function writeLine(state: LoggerState, line: string): void {
	if (state.filePath === null) return;
	try {
		appendFileSync(state.filePath, `${line}\n`, 'utf8');
	} catch {
		/* 日志不可写不影响插件功能 */
	}
}

/**
 * 路径的文件名部分。
 *
 * @param path - 绝对路径；为 null 时给空串。
 * @returns 文件名。
 */
function fileNameOf(path: string | null): string {
	return path === null ? '' : path.split(/[\\/]/).pop() ?? '';
}

/**
 * 分片标记的一行。
 *
 * 标记按正常记录格式写出，因此日志行格式始终统一，解析方不需要为它开例外。
 *
 * @param now - 标记时间。
 * @param message - 标记正文。
 * @returns 已格式化的一行。
 */
function markLine(now: Date, message: string): string {
	return formatLogLines({ time: now, pid: process.pid, tid: 0, level: 'I', tag: 'logs', message })[0];
}

/**
 * 截断超长标签。
 *
 * @param tag - 标签。
 * @returns 不超过 {@link MAX_TAG_CHARS} 个字符的标签。
 */
function clipTag(tag: string): string {
	if (tag.length <= MAX_TAG_CHARS) return tag;
	let end = MAX_TAG_CHARS - 1;
	const previous = tag.charCodeAt(end - 1);
	const next = tag.charCodeAt(end);
	if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
	return `${tag.slice(0, end)}…`;
}

/**
 * 目标文件已有的字符数。
 *
 * @param path - 文件路径。
 * @returns 字符数；读取失败时为无穷大，调用方据此另选文件名。
 */
function existingChars(path: string): number {
	try {
		return readFileSync(path, 'utf8').length;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

/**
 * 当前日文件夹中某个时刻对应的日志文件路径。
 *
 * @param at - 文件名时刻。
 * @param state - 日志状态。
 * @returns 路径。
 */
function pathAt(state: LoggerState, at: Date): string {
	return join(state.dayDir ?? logRootIn(state), logFileName(at));
}

/**
 * 求一个不早于给定时刻、目标文件尚不存在的文件名时刻。
 *
 * @param start - 起始时刻。
 * @param skipName - 需要跳过的文件名；省略时只按存在性判断。
 * @param state - 日志状态。
 * @returns 未占用文件名的时刻。
 */
function freeTimeAtOrAfter(state: LoggerState, start: Date, skipName = ''): Date {
	let at = new Date(start.getTime());
	for (;;) {
		if (!Number.isFinite(at.getTime())) throw new RangeError('日志文件名时刻超出有效日期范围');
		if (fileNameOf(pathAt(state, at)) !== skipName && !existsSync(pathAt(state, at))) return at;
		at = new Date(at.getTime() + 1000);
	}
}

/**
 * 记录时刻：有效日期原样返回，缺失或无效时取当前时刻。
 *
 * @param time - 调用方给定的记录时刻。
 * @returns 有效日期。
 */
function validLogTime(time?: Date): Date {
	return time !== undefined && Number.isFinite(time.getTime()) ? time : new Date();
}

/**
 * 求一个不早于当前文件的启动时刻，用作新分片的文件名。
 *
 * 分片名只精确到秒，而一次写入可以连续分片；直接用写入时刻会得到与当前文件相同的名字，
 * 或者早于已顺延过的后一份文件。这里从 `max(当前文件的时刻, now)` 起找第一个名字不同且未占用的秒位。
 *
 * @param from - 当前文件名，形如 `YYYYMMDD-HHmmss.log`。
 * @param now - 分片时刻。
 * @returns 新文件的启动时刻。
 */
function splitTimeAfter(state: LoggerState, from: string, now: Date): Date {
	const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.log$/.exec(from);
	const current = match === null
		? null
		: new Date(
			Number(match[1]), Number(match[2]) - 1, Number(match[3]),
			Number(match[4]), Number(match[5]), Number(match[6]),
		);
	const at = current !== null && current.getTime() > now.getTime() ? current : new Date(now.getTime());
	return freeTimeAtOrAfter(state, at, from);
}

/**
 * 在当前时刻分片：闭合当前文件并另起一份。
 *
 * 缓冲必须先落到旧文件，否则残留的行会跟着新路径写进新文件。两侧各写一行标记，
 * 单独拿到其中一份时能看出日志从这里续到别处，不会以为记录到此为止。
 *
 * 文件名沿用 `YYYYMMDD-HHmmss.log`，不含序号：写满 `LOG_FILE_CHAR_LIMIT` 至少需要
 * 数十分钟的真实记录，跨秒是常态。同一次写入连续分片、或同一秒内写满时，新文件名顺延到
 * 当前文件之后未占用的秒位：文件名倒回旧文件会让「新文件」写回旧文件，上限就此失效。
 *
 * @param now - 分片时刻。
 * @param state - 日志状态。
 */
function splitFile(state: LoggerState, now: Date): void {
	flushSyncIn(state);
	const from = fileNameOf(state.filePath);
	const at = splitTimeAfter(state, from, now);
	const next = join(state.dayDir ?? logRootIn(state), logFileName(at));
	// 分片可能落到尚未创建的目录（日文件夹按启动时刻建立，跨日分片时目标目录还不存在）。
	try { mkdirSync(dirname(next), { recursive: true }); } catch { /* 写失败由 writeLine 吞掉 */ }
	const tail = markLine(now, `单份日志达到 ${String(state.fileCharLimit)} 字符上限，在此分片，续见 ${fileNameOf(next)}`);
	writeLine(state, tail);
	state.filePath = next;
	const head = markLine(now, `接上一份 ${from}`);
	state.fileChars = head.length + 1;
	writeLine(state, head);
}

/**
 * 同步写出全部缓冲。
 */
function flushSyncIn(state: LoggerState): void {
	state.flushTimer.cancel();
	if (state.buffer.length === 0) return;
	const lines = state.buffer;
	state.buffer = [];
	for (const line of lines) writeLine(state, line);
}

/**
 * 安排一次合并写。
 */
function schedule(state: LoggerState): void {
	state.flushTimer.schedule();
}

/**
 * 写一条日志。
 *
 * 记录先交给统一通道（`./log-bridge.ts`），再由通道的 exporter 经安装时注入的 {@link writeRecord} 落盘；
 * 通道未安装时直接落盘。两条路径都不会写出第二份。
 *
 * @param level - 级别。
 * @param tag - 标签。
 * @param message - 消息正文。
 * @param time - 记录时间；省略或无效时取当前时刻。客户端转写日志时传入条目原始时刻。
 */
function logIn(state: LoggerState, level: LogLevel, tag: string, message: string, time?: Date): void {
	if (LEVEL_RANK[level] < state.levelThreshold) return;
	const now = validLogTime(time);
	const boundedTag = clipTag(tag);
	if (emitToChannel(level, boundedTag, message, now)) return;
	writeRecordIn(state, level, boundedTag, message, now);
}

/**
 * 把一条记录写进当前日志文件。
 *
 * 级别门控在调用方，本函数只负责格式、分片与缓冲。
 *
 * @param level - 级别。
 * @param tag - 标签。
 * @param message - 消息正文。
 * @param time - 记录时刻；无效时取当前时刻。
 */
function writeRecordIn(state: LoggerState, level: LogLevel, tag: string, message: string, time: Date): void {
	const now = validLogTime(time);
	if (state.filePath === null) openFile(state, now);
	const text = message.length > MAX_MESSAGE_CHARS ? `${message.slice(0, MAX_MESSAGE_CHARS)}…` : message;
	const record = { time: now, pid: process.pid, tid: 0, level, tag: clipTag(tag) };
	/*
	 * 记录按段写入：每段连同记录头与分片标记仍落在上限内，正文一段不丢。
	 * 分片按字符计（评论侧的限制也是字符）：这段再写会越限就在此刻另起一份。
	 */
	const segments = splitToWidth(record, text, state.fileCharLimit - SPLIT_MARK_RESERVE);
	for (const line of formatLogSegments(record, segments)) {
		const added = line.length + 1;
		if (state.fileChars > 0 && state.fileChars + added > state.fileCharLimit - SPLIT_MARK_RESERVE) splitFile(state, now);
		state.buffer.push(line);
		state.fileChars += added;
	}
	// 缓冲过长时立即落盘，避免等待窗口内堆积。
	if (state.buffer.length >= 512) flushSyncIn(state);
	else schedule(state);
}


/** 一个日文件夹内的文件与体积。 */
interface DayEntry {
	readonly name: string;
	readonly size: number;
}

/**
 * 列出一个日文件夹内的日志文件。
 *
 * @param dir - 日文件夹路径。
 * @returns 文件与体积；读取失败时为空数组。
 */
function listDayFiles(dir: string): DayEntry[] {
	try {
		const entries: DayEntry[] = [];
		for (const name of readdirSync(dir)) {
			if (!name.endsWith('.log')) continue;
			try {
				entries.push({ name, size: statSync(join(dir, name)).size });
			} catch {
				/* 单个文件读不到时跳过 */
			}
		}
		return entries;
	} catch {
		return [];
	}
}

/** 一个可附带的日志文件。 */
export interface LogFileInfo {
	/** 绝对路径。 */
	readonly path: string;
	/** 日文件夹名（`YYYY-MM-DD`）。 */
	readonly day: string;
	/** 文件名。 */
	readonly name: string;
	/** 体积（字节）。 */
	readonly size: number;
	/** 最后写入时间（毫秒）。 */
	readonly modified: number;
}

/**
 * 列出最近的日志文件，按启动先后排列（最新在前）。
 *
 * 跨日文件夹汇总；日文件夹名与文件名都含时间，按日文件夹倒序、文件名倒序排列即启动先后。
 *
 * @param limit - 最多返回的文件数。
 * @param state - 日志状态。
 * @returns 日志文件列表。
 */
function recentLogFilesIn(state: LoggerState, limit = 10): LogFileInfo[] {
	const root = logRootIn(state);
	let days: string[];
	try {
		days = readdirSync(root).filter((name) => isDayFolderName(name)).sort();
	} catch {
		return [];
	}
	const files: LogFileInfo[] = [];
	for (let index = days.length - 1; index >= 0 && files.length < limit; index -= 1) {
		const day = days[index];
		const dir = join(root, day);
		for (const entry of orderLogFiles(listDayFiles(dir)).reverse()) {
			if (files.length >= limit) break;
			const path = join(dir, entry.name);
			try {
				files.push({ path, day, name: entry.name, size: entry.size, modified: statSync(path).mtimeMs });
			} catch {
				/* 单个文件读不到时跳过 */
			}
		}
	}
	return files;
}

/**
 * 清空反馈暂存目录。
 *
 * 目录里只有一次性的取用物：提交 issue 与日志评论时 `--body-file` 的载体文件。
 * 内容都已进了 issue，启动时整目录清掉即可，不影响下次提交。
 */
function cleanOutbox(state: LoggerState): void {
	const dir = join(logRootIn(state), OUTBOX_FOLDER);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	let removed = 0;
	for (const name of names) {
		try {
			rmSync(join(dir, name), { recursive: true, force: true });
			removed += 1;
		} catch {
			/* 占用中的文件留待下次启动 */
		}
	}
	if (removed > 0) logIn(state, 'I', 'logs', `已清空反馈暂存目录，删除上次会话留下的 ${String(removed)} 个文件`);
}

/**
 * 清理过期日文件夹、超限文件与反馈暂存目录。
 *
 * 保留期按日文件夹名判断；体积按同一文件夹内的启动先后淘汰，当前写入的文件不受影响。
 *
 * @param now - 当前时间。
 * @param state - 日志状态。
 */
function cleanLogsIn(state: LoggerState, now: Date = new Date()): void {
	flushSyncIn(state);
	const root = logRootIn(state);
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	cleanOutbox(state);
	const expired = planExpiredDayFolders(names, now, state.retentionDays);
	for (const name of expired) {
		try { rmSync(join(root, name), { recursive: true, force: true }); } catch { /* 占用中的目录留待下次 */ }
	}
	if (expired.length > 0) logIn(state, 'I', 'logs', `清理超出保留期（${String(state.retentionDays)} 天）的日文件夹，共删除 ${String(expired.length)} 个：${expired.join('、')}`);
	const current = state.dayDir;
	if (current === null) return;
	const currentName = current;
	const keep = state.filePath === null ? [] : [state.filePath.split(/[\\/]/).pop() ?? ''];
	const evicted = planDayEvictions(listDayFiles(currentName), state.dayLimitBytes, keep);
	for (const name of evicted) {
		try { rmSync(join(currentName, name), { force: true }); } catch { /* 单个文件删不掉时跳过 */ }
	}
	if (evicted.length > 0) logIn(state, 'I', 'logs', `当日日志体积超出 ${String(state.dayLimitBytes / (1024 * 1024))} MB 上限，按启动先后淘汰 ${String(evicted.length)} 个较旧的文件：${evicted.join('、')}`);
}

/** 日志策略的可配置面。 */
export interface LogPolicy {
	/** 级别门槛。 */
	readonly level: LogLevel;
	/** 保留天数（含当天）。 */
	readonly retentionDays: number;
	/** 单个日文件夹的体积上限（字节）。 */
	readonly dayLimitBytes: number;
	/** 单份文件的字符上限。 */
	readonly fileCharLimit: number;
}

/**
 * 初始化日志：应用日志策略，打开该次启动的文件并做一次清理。
 *
 * `DSH_SOURCE_CONTROL_LOG_LEVEL` 覆盖配置给出的级别。
 *
 * @param policy - 日志策略；省略时用内置默认值。
 * @returns 本次启动的日志文件路径。
 */
function initLogIn(state: LoggerState, policy?: LogPolicy): string {
	if (policy !== undefined) {
		state.levelThreshold = LEVEL_RANK[policy.level];
		state.retentionDays = policy.retentionDays;
		state.dayLimitBytes = policy.dayLimitBytes;
		// 上限与反馈评论的字符预算绑定：直接调用方传入的范围外取值收敛到可用区间。
		state.fileCharLimit = Math.min(Math.max(policy.fileCharLimit, LOG_FILE_CHAR_LIMIT_MIN), LOG_FILE_CHAR_LIMIT_MAX);
	}
	const envLevel = process.env.DSH_SOURCE_CONTROL_LOG_LEVEL;
	if (envLevel !== undefined && envLevel in LEVEL_RANK) state.levelThreshold = LEVEL_RANK[envLevel as LogLevel];
	const now = new Date();
	if (state.filePath === null) openFile(state, now);
	cleanLogsIn(state, now);
	return state.filePath ?? '';
}

/**
 * 测试用：重置模块状态。
 */
function resetLogStateIn(state: LoggerState): void {
	flushSyncIn(state);
	state.rootDir = null;
	state.filePath = null;
	state.dayDir = null;
	state.fileChars = 0;
	state.buffer = [];
	state.levelThreshold = LEVEL_RANK.I;
	state.retentionDays = LOG_RETENTION_DAYS;
	state.dayLimitBytes = DAY_FOLDER_LIMIT_BYTES;
	state.fileCharLimit = LOG_FILE_CHAR_LIMIT;
}

/** 日志能力面：一份状态绑定出的全部操作。 */
export interface Logger {
	readonly logRoot: () => string;
	readonly currentLogFile: () => string | null;
	readonly recentLogFiles: (limit?: number) => LogFileInfo[];
	readonly flushSync: () => void;
	readonly log: (level: LogLevel, tag: string, message: string, time?: Date) => void;
	readonly writeRecord: RecordWriter;
	readonly logTrace: (tag: string, message: string) => void;
	readonly logDebug: (tag: string, message: string) => void;
	readonly logInfo: (tag: string, message: string) => void;
	readonly logWarn: (tag: string, message: string) => void;
	readonly logError: (tag: string, message: string) => void;
	readonly cleanLogs: (now?: Date) => void;
	readonly initLog: (policy?: LogPolicy) => string;
	readonly resetLogStateForTests: () => void;
}

/** 造一份独立的日志实例；每个插件实例一份。 */
export function createLogger(): Logger {
	const state = createLoggerState();
	return {
		logRoot: () => logRootIn(state),
		currentLogFile: () => currentLogFileIn(state),
		recentLogFiles: (limit) => recentLogFilesIn(state, limit),
		flushSync: () => { flushSyncIn(state); },
		log: (level, tag, message, time) => { logIn(state, level, tag, message, time); },
		writeRecord: (level, tag, message, time) => { writeRecordIn(state, level, tag, message, time); },
		logTrace: (tag, message) => { logIn(state, 'V', tag, message); },
		logDebug: (tag, message) => { logIn(state, 'D', tag, message); },
		logInfo: (tag, message) => { logIn(state, 'I', tag, message); },
		logWarn: (tag, message) => { logIn(state, 'W', tag, message); },
		logError: (tag, message) => { logIn(state, 'E', tag, message); },
		cleanLogs: (now) => { cleanLogsIn(state, now); },
		initLog: (policy) => initLogIn(state, policy),
		resetLogStateForTests: () => { resetLogStateIn(state); },
	};
}

/** 进程内默认的日志实例；由插件入口在装载时替换为实例自己的那一份。 */
let defaultLogger: Logger | undefined;

/** 取当前默认日志实例；未显式设置时懒建一份。 */
export function defaultLog(): Logger {
	if (defaultLogger === undefined) defaultLogger = createLogger();
	return defaultLogger;
}

/**
 * 替换默认日志实例。
 *
 * @param logger - 新的日志实例；传 undefined 归还懒建的那一份。
 */
export function setDefaultLogger(logger: Logger | undefined): void {
	defaultLogger = logger;
}

/** 日志根目录的绝对路径。 */
export function logRoot(): string { return defaultLog().logRoot(); }
/** 当前启动的日志文件路径。 */
export function currentLogFile(): string | null { return defaultLog().currentLogFile(); }
/** 列出最近的日志文件。 */
export function recentLogFiles(limit = 10): LogFileInfo[] { return defaultLog().recentLogFiles(limit); }
/** 同步写出全部缓冲。 */
export function flushSync(): void { defaultLog().flushSync(); }
/** 写一条日志。 */
export function log(level: LogLevel, tag: string, message: string, time?: Date): void { defaultLog().log(level, tag, message, time); }
/** 把一条记录写进当前日志文件。 */
export function writeRecord(level: LogLevel, tag: string, message: string, time: Date): void { defaultLog().writeRecord(level, tag, message, time); }
/** 跟踪级别。 */
export function logTrace(tag: string, message: string): void { defaultLog().logTrace(tag, message); }
/** 调试级别。 */
export function logDebug(tag: string, message: string): void { defaultLog().logDebug(tag, message); }
/** 信息级别。 */
export function logInfo(tag: string, message: string): void { defaultLog().logInfo(tag, message); }
/** 警告级别。 */
export function logWarn(tag: string, message: string): void { defaultLog().logWarn(tag, message); }
/** 错误级别。 */
export function logError(tag: string, message: string): void { defaultLog().logError(tag, message); }
/** 清理过期日志。 */
export function cleanLogs(now: Date = new Date()): void { defaultLog().cleanLogs(now); }
/** 初始化日志。 */
export function initLog(policy?: LogPolicy): string { return defaultLog().initLog(policy); }
/** 测试用：重置模块状态。 */
export function resetLogStateForTests(): void { defaultLog().resetLogStateForTests(); }
