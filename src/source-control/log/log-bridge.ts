/**
 * 本插件日志与 DSH 统一日志通道之间的桥。
 *
 * 两个方向：
 * - 出：`logger.ts` 的 `log()` 把记录交给这里，这里用 `ctx.logger` 的级别方法写出，
 *   本插件的记录因此同时到达宿主已注册的其他 exporter（控制台等）。
 * - 入：这里用 `ctx.logger.exporter()` 注册写文件的 exporter，把本插件 logger 的记录交回
 *   安装方注入的写出函数；文件格式、分片、保留策略与客户端上报路径都不变。
 *
 * 宿主的 `Message` 不携带调用方指定的时刻与内部 tag，因此写出前把整条记录放在模块内的
 * `pending` 里。`ctx.logger` 的方法同步遍历 exporter，导出期间 `pending` 始终是当前这条。
 */
import type { LogLevel } from './log-format.js';

/** 记录写出函数：把一条记录交回文件管线。 */
export type RecordWriter = (level: LogLevel, tag: string, message: string, time: Date) => void;

/** 本插件在宿主日志里的 logger 名；exporter 只接收这个名字的记录。 */
const PLUGIN_LOGGER_NAME = 'dsh-source-control';

/** 记录进统一通道时用的级别方法名。 */
const METHOD_OF_LEVEL: Record<LogLevel, 'debug' | 'info' | 'warn' | 'error'> = {
	V: 'debug', D: 'debug', I: 'info', W: 'warn', E: 'error',
};

/** 宿主级别方法名到本插件级别的反查；exporter 兜底时用。 */
const LEVEL_OF_METHOD: Record<string, LogLevel> = { debug: 'D', info: 'I', warn: 'W', error: 'E' };

/** 一条正在导出的记录。 */
interface PendingRecord {
	readonly level: LogLevel;
	readonly tag: string;
	readonly message: string;
	readonly time: Date;
}

/** 当前正在导出的记录；不在导出窗口内时为 undefined。 */
let pending: PendingRecord | undefined;

/**
 * 当前记录是否已由文件 exporter 写入。
 *
 * 宿主同步遍历已注册的 exporter 且不捕获异常：文件 exporter 之后的其他 exporter 抛错时，
 * 落盘已经发生。异常路径按这个标记区分「尚未落盘」与「已落盘、后续 exporter 失败」。
 */
let fileExported = false;

/** 宿主 logger 的一个级别方法。 */
type LoggerMethod = (...args: unknown[]) => void;

/** `ctx.logger` 的最小面：本模块只用到带名 logger 的四个级别方法。 */
export interface LogChannelContext {
	logger?: (name: string) => { debug: LoggerMethod; info: LoggerMethod; warn: LoggerMethod; error: LoggerMethod } | undefined;
}

/** 宿主交给 exporter 的一条记录。 */
interface ExportedMessage {
	readonly name: string;
	readonly type: string;
	readonly ts: number;
	readonly args: readonly unknown[];
}

/** 宿主 logger 服务的 exporter 注册面。 */
interface ExporterHost {
	exporter(exporter: { levels: Record<string, number>; export(message: ExportedMessage): void }): unknown;
}

/** 已安装的写出函数；未安装时为 null。 */
let channel: ((level: LogLevel, tag: string, message: string, time: Date) => void) | null = null;

/**
 * 安装日志桥。
 *
 * 宿主没有 `ctx.logger` 时保持未安装，`log()` 直接落盘（测试进程与宿主初始化早期）。
 *
 * @param ctx - 宿主上下文。
 * @param write - 记录写出函数。
 * @returns 卸载函数；未安装时为空函数。
 */
export function installLogBridge(ctx: LogChannelContext, write: RecordWriter): () => void {
	const service = ctx.logger as unknown as ExporterHost | undefined;
	if (typeof service?.exporter !== 'function') return () => { /* 未安装 */ };
	const logger = (service as unknown as (name: string) => { debug: LoggerMethod; info: LoggerMethod; warn: LoggerMethod; error: LoggerMethod } | undefined)(PLUGIN_LOGGER_NAME);
	if (logger === undefined) return () => { /* 未安装 */ };
	// 写文件的 exporter：只收本插件 logger 的记录，别的插件日志不进本插件的日志文件。
	service.exporter({
		// 0 为 ERROR、3 为 DEBUG：门槛放到最宽，级别过滤仍由 logger.ts 的阈值决定。
		levels: { default: 3 },
		export: (message) => {
			if (message.name !== PLUGIN_LOGGER_NAME) return;
			const record = pending;
			if (record !== undefined) {
				write(record.level, record.tag, record.message, record.time);
				fileExported = true;
				return;
			}
			// 兜底：不经 log() 到达本 logger 的记录，按宿主字段还原。
			write(
				LEVEL_OF_METHOD[message.type] ?? 'I',
				'logger',
				message.args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '),
				new Date(message.ts),
			);
			fileExported = true;
		},
	});
	channel = (level, tag, message, time) => {
		pending = { level, tag, message, time };
		fileExported = false;
		try {
			// `%s` 占位：消息正文里的 `%d` 之类不会被当成格式化占位符。
			logger[METHOD_OF_LEVEL[level]]('%s', `[${tag}] ${message}`);
		} finally {
			pending = undefined;
		}
	};
	return () => {
		channel = null;
		pending = undefined;
		fileExported = false;
	};
}

/**
 * 把一条记录交给统一通道。
 *
 * @param level - 级别。
 * @param tag - 标签。
 * @param message - 消息正文。
 * @param time - 记录时刻。
 * @returns 记录是否已经落盘；未安装、通道在文件导出前抛错时为 false，调用方据此直接落盘。
 */
export function emitToChannel(level: LogLevel, tag: string, message: string, time: Date): boolean {
	const sink = channel;
	if (sink === null) return false;
	try {
		sink(level, tag, message, time);
		return true;
	} catch {
		// 通道抛错不表示记录缺失：落盘已完成时返回 true，未完成时由调用方补写。
		pending = undefined;
		return fileExported;
	}
}
