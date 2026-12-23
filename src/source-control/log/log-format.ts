/**
 * logcat 文本日志的格式层：时间戳、级别与单行拼装。
 *
 * 采用 Android logcat 的 threadtime 形态：
 * `MM-DD HH:MM:SS.mmm  PID  TID  LEVEL TAG: message`
 * 每条记录以时间戳开头；含换行的消息按行拆成多条记录，续行沿用同一时间戳与级别。
 */
import { pad2, pad3 } from '../../shared/pad-number.js';

/** logcat 级别字符。 */
export type LogLevel = 'V' | 'D' | 'I' | 'W' | 'E';

/** 一条待写入的日志记录。 */
export interface LogRecord {
	/** 记录时间。 */
	readonly time: Date;
	/** 进程 id。 */
	readonly pid: number;
	/** 线程 id。 */
	readonly tid: number;
	/** 级别。 */
	readonly level: LogLevel;
	/** 标签，写日志的模块名。 */
	readonly tag: string;
	/** 消息正文；可含换行。 */
	readonly message: string;
}


/**
 * logcat 时间戳：`MM-DD HH:MM:SS.mmm`。
 *
 * @param time - 记录时间。
 * @returns 时间戳文本。
 */
export function formatLogTimestamp(time: Date): string {
	return `${pad2(time.getMonth() + 1)}-${pad2(time.getDate())} `
		+ `${pad2(time.getHours())}:${pad2(time.getMinutes())}:${pad2(time.getSeconds())}.${pad3(time.getMilliseconds())}`;
}

/** 进程号与线程号的列宽。 */
const THREAD_COLUMN = 5;

/** 一次子进程失败写进日志的 stderr 字符上限。 */
export const MAX_FAILURE_LOG_CHARS = 2000;

/**
 * 失败明细接在日志正文之后的片段。
 *
 * stderr 为空时不拼换行：否则会多出一条只有前缀的空记录。
 *
 * @param stderr - 子进程的标准错误。
 * @returns 以换行开头的明细；stderr 为空时为空串。
 */
export function failureLogTail(stderr: string): string {
	const detail = stderr.trim().slice(0, MAX_FAILURE_LOG_CHARS);
	return detail === '' ? '' : `\n${detail}`;
}

/**
 * 把一段消息切成若干段，每段对应一条物理日志行。
 *
 * 段内保留原文的换行符；按顺序直接拼接（`join('')`）等于入参，包含空行、连续换行与末尾换行。
 * 每段连同记录头与行尾换行符不超过给定宽度；超长的行在字符边界硬断，不拆开 UTF-16 代理对。
 *
 * @param record - 记录；其 message 被忽略。
 * @param message - 待切分的消息。
 * @param width - 单段（含记录头与换行符）的字符上限；至少容纳一个字符。
 * @returns 各段消息；`segments.join('') === message`。
 */
export function splitToWidth(record: Omit<LogRecord, 'message'>, message: string, width: number): string[] {
	const headLength = formatLogLines({ ...record, message: '' })[0].length + 1;
	const limit = Math.max(1, width - headLength);
	const segments: string[] = [];
	const lines = message.split('\n');
	for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
		const line = lines[lineIndex];
		const separator = lineIndex < lines.length - 1 ? '\n' : '';
		if (line === '') {
			segments.push(separator);
			continue;
		}
		let rest = line;
		while (rest.length > 0) {
			let cut = Math.min(limit, rest.length);
			if (cut < rest.length && cut > 0) {
				const previous = rest.charCodeAt(cut - 1);
				const next = rest.charCodeAt(cut);
				if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut -= 1;
			}
			if (cut === 0) cut = Math.min(2, rest.length);
			const piece = rest.slice(0, cut);
			rest = rest.slice(cut);
			segments.push(rest.length === 0 ? piece + separator : piece);
		}
	}
	return segments;
}

/**
 * 把 {@link splitToWidth} 产出的段格式化为物理日志行。
 *
 * 非末段结尾的换行符只作段间分隔，不生成空记录；末段按 {@link formatLogLines} 生成记录，
 * 末尾换行因此保留为空行。各段行数合计与直接格式化整条消息一致。
 *
 * @param record - 记录；其 message 被忽略。
 * @param segments - 按原顺序排列的段。
 * @returns 物理日志行。
 */
export function formatLogSegments(record: Omit<LogRecord, 'message'>, segments: readonly string[]): string[] {
	const lines: string[] = [];
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index];
		const message = index < segments.length - 1 && segment.endsWith('\n') ? segment.slice(0, -1) : segment;
		lines.push(...formatLogLines({ ...record, message }));
	}
	return lines;
}

/**
 * 拼一条 logcat 记录（不含换行符）。
 *
 * 消息内含换行时逐行写出，续行共享同一时间戳与级别，因此每一行都以时间戳开头。
 *
 * @param record - 记录。
 * @returns 以 `\n` 分隔的若干行。
 */
export function formatLogLines(record: LogRecord): string[] {
	const stamp = formatLogTimestamp(record.time);
	const head = `${stamp} ${String(record.pid).padStart(THREAD_COLUMN)} ${String(record.tid).padStart(THREAD_COLUMN)} ${record.level} ${record.tag}: `;
	return record.message.split('\n').map((line) => head + line);
}
