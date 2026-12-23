/**
 * 日志目录的命名、排序与清理判据（纯函数）。
 *
 * 目录布局：`<root>/<YYYY-MM-DD>/<YYYYMMDD>-<HHmmss>.log`。
 * 日文件夹名带日期，文件名带启动时刻，因此同一文件夹内按文件名升序即为启动先后。
 */
import { pad2 } from '../../shared/pad-number.js';
import { cutoffDayKey as cutoffDay, dayKey } from '../../shared/day-key.js';

/** 单个日文件夹的体积上限（字节）。 */
export const DAY_FOLDER_LIMIT_BYTES = 15 * 1024 * 1024;

/** 日志保留天数：含当天在内的天数。 */
export const LOG_RETENTION_DAYS = 15;

/**
 * 单份日志的字符上限。
 *
 * GitHub 的 issue 评论正文上限是 65536 字符（mediumblob 262144 字节 ÷ 4），日志要能被
 * 整份投进一条评论，落盘时就按它约束。留约 5500 字符给 `<details>` 包装、标题与行数摘要。
 */
export const LOG_FILE_CHAR_LIMIT = 60000;

/**
 * 单份日志字符上限的可用区间。
 *
 * 下界容纳一条记录头加一段正文，上界是评论正文上限扣除评论包装后的余量：
 * 超过上界的文件装不进一条评论，提交反馈时会被截断。
 */
export const LOG_FILE_CHAR_LIMIT_MIN = 1024;
export const LOG_FILE_CHAR_LIMIT_MAX = 60000;

/**
 * 反馈暂存目录名：落在日志根目录下，启动时整目录清空。
 *
 * 目录中存放提交 issue 与评论时 `--body-file` 的载体文件，内容已提交进 issue。
 */
export const OUTBOX_FOLDER = 'outbox';

/** 日文件夹名：`YYYY-MM-DD`。 */
const DAY_FOLDER_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 一个日志文件的名称与体积。 */
export interface LogFileEntry {
	readonly name: string;
	readonly size: number;
}

/**
 * 本地日期键：`YYYY-MM-DD`。
 *
 * @param time - 时间。
 * @returns 日期键。
 */
export function dayFolderName(time: Date): string {
	return dayKey(time);
}

/**
 * 一次启动对应的日志文件名：`YYYYMMDD-HHmmss.log`。
 *
 * 日期段与时刻段都定宽补零，因此按名称字典序排列即启动先后。
 * 同一秒内重启会落到同一个文件名；打开时读取已有字符数，余量不足则另取未占用的文件名。
 *
 * @param startup - 启动时间。
 * @returns 文件名。
 */
export function logFileName(startup: Date): string {
	const date = `${startup.getFullYear()}${pad2(startup.getMonth() + 1)}${pad2(startup.getDate())}`;
	const clock = `${pad2(startup.getHours())}${pad2(startup.getMinutes())}${pad2(startup.getSeconds())}`;
	return `${date}-${clock}.log`;
}

/**
 * 判断一个目录名是否是日文件夹名。
 *
 * @param name - 目录名。
 * @returns 是日文件夹名时为 true。
 */
export function isDayFolderName(name: string): boolean {
	return DAY_FOLDER_PATTERN.test(name);
}

/**
 * 按启动先后排列日志文件（文件名升序）。
 *
 * @param files - 文件列表。
 * @returns 新数组。
 */
export function orderLogFiles<T extends { readonly name: string }>(files: readonly T[]): T[] {
	return [...files].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/**
 * 日文件夹超限时的淘汰名单。
 *
 * 从最新文件向前累计体积，超出上限的旧文件进入淘汰名单；`keep` 中的文件不参与累计、
 * 也不被淘汰（当前进程正在写入的那一份）。
 *
 * @param files - 该日文件夹内的文件。
 * @param limitBytes - 体积上限（字节）。
 * @param keep - 需要保留的文件名。
 * @returns 待淘汰的文件名，按启动先后排列。
 */
export function planDayEvictions(files: readonly LogFileEntry[], limitBytes: number, keep: readonly string[]): string[] {
	const kept = new Set(keep);
	const ordered = orderLogFiles(files).filter((file) => !kept.has(file.name));
	const survivors = new Set<string>();
	let budget = limitBytes;
	for (let index = ordered.length - 1; index >= 0; index -= 1) {
		const file = ordered[index];
		budget -= Math.max(0, file.size);
		if (budget >= 0) survivors.add(file.name);
	}
	return ordered.filter((file) => !survivors.has(file.name)).map((file) => file.name);
}

/**
 * 已过保留期的日文件夹名单。
 *
 * 当天算第一天：保留 `retentionDays` 天，日期早于截止日的文件夹整体删除。
 *
 * @param names - 目录名列表。
 * @param now - 当前时间。
 * @param retentionDays - 保留天数。
 * @returns 待删除的目录名。
 */
export function planExpiredDayFolders(names: readonly string[], now: Date, retentionDays: number = LOG_RETENTION_DAYS): string[] {
	const cutoffKey = cutoffDay(now, retentionDays);
	return names.filter((name) => isDayFolderName(name) && name < cutoffKey);
}
