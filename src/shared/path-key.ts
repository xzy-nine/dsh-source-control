/**
 * 路径键的归一化：仓库节点 id 与按仓库持久化的键共用同一形态。
 *
 * 统一 `/` 分隔并去掉尾斜杠；Windows 与盘符路径按大小写不敏感处理，统一小写。
 * 同一仓库在不同来源下的写法（`E:\x` / `e:/x/`）因此落到同一个键。
 *
 * 路径判定按运行平台、navigator 与盘符前缀，宿主与客户端共用这一份。
 */

/** 当前平台是否按大小写不敏感比较路径。 */
const platform = (globalThis as { process?: { platform?: string } }).process?.platform;
const PLATFORM_CASE_INSENSITIVE = platform === 'win32'
	|| (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent));

/**
 * 只统一分隔符并去掉尾斜杠，不改大小写。
 *
 * 需要保留原始大小写时用它（如展示与地址拼接）；需要稳定键时用 {@link normalizePath}。
 *
 * @param path - 任意路径。
 * @returns `/` 分隔、去掉尾斜杠的路径。
 */
export function slashPath(path: string | null | undefined): string {
	return (path ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * 把路径规范化为稳定的键。
 *
 * @param path - 任意路径。
 * @returns `/` 分隔、去掉尾斜杠的路径；大小写不敏感环境下统一小写。
 */
export function normalizePath(path: string | null | undefined): string {
	const normalized = slashPath(path);
	const insensitive = PLATFORM_CASE_INSENSITIVE || /^[a-zA-Z]:\//.test(normalized);
	return insensitive ? normalized.toLowerCase() : normalized;
}

/**
 * 取路径末段作为展示名。
 *
 * @param path - 任意路径。
 * @returns 最后一段；路径只有一段时原样返回。
 */
export function folderNameOf(path: string | null | undefined): string {
	const trimmed = slashPath(path);
	const cut = trimmed.lastIndexOf('/');
	return cut === -1 ? trimmed : trimmed.slice(cut + 1);
}