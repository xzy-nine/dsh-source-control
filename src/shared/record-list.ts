/**
 * 未类型化响应载荷里的记录读取：按字段形状过滤宿主返回的条目。
 *
 * 运行时无平台依赖，宿主与客户端各自打包。
 */

/**
 * 从数组里取出对象记录，跳过非对象条目。
 *
 * @param value - 载荷里的取值；非数组时按空数组处理。
 * @returns 对象记录，保持原顺序。
 */
export function recordListOf(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) return [];
	const records: Record<string, unknown>[] = [];
	for (const item of value as unknown[]) {
		if (item !== null && typeof item === 'object') records.push(item as Record<string, unknown>);
	}
	return records;
}

/**
 * 从数组里取出字符串，跳过其余类型。
 *
 * @param value - 载荷里的取值；非数组时按空数组处理。
 * @returns 字符串数组，保持原顺序。
 */
export function stringListOf(value: unknown): string[] {
	return Array.isArray(value) ? (value as unknown[]).filter((item): item is string => typeof item === 'string') : [];
}

/**
 * 取一个有限数值。
 *
 * @param value - 载荷里的取值。
 * @param fallback - 不是有限数值时的回退值。
 * @returns 该数值或回退值。
 */
export function numberOf(value: unknown, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * 取一个字符串。
 *
 * @param value - 载荷里的取值。
 * @param fallback - 不是字符串时的回退值。
 * @returns 该字符串或回退值。
 */
export function stringOf(value: unknown, fallback = ''): string {
	return typeof value === 'string' ? value : fallback;
}