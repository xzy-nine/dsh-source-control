/**
 * 宿主 Remote 关联服务的键名与读取：冒号键为主，点号键为回退。
 */

/** 可按键名取服务的最小面：`ctx` 与其注入作用域都满足。 */
export interface RemoteKeySource {
	get?(name: string): unknown;
}

/** `desktopFiles` 命名空间的关联服务键名，冒号在前、点号在后。 */
export const REMOTE_DESKTOP_FILES_KEYS: readonly string[] = ['remote:desktopFiles', 'remote.desktopFiles'];

/** `sourceControl` 命名空间的关联服务键名，冒号在前、点号在后。 */
export const REMOTE_SOURCE_CONTROL_KEYS: readonly string[] = ['remote:sourceControl', 'remote.sourceControl'];

/**
 * 按候选键名读取一个关联服务；缺席或取值抛错时继续尝试下一个键名。
 *
 * @param source - 带 `get` 的上下文或作用域。
 * @param keys - 候选服务键名，按优先级排列。
 * @returns 取到的服务；全部缺席时为 undefined。
 */
export function remoteServiceOf(source: RemoteKeySource | null | undefined, keys: readonly string[]): unknown {
	if (source === null || source === undefined || typeof source.get !== 'function') return undefined;
	for (const key of keys) {
		try {
			const value = source.get(key);
			if (value !== undefined && value !== null) return value;
		} catch { /* 该键名在当前运行时缺席 */ }
	}
	return undefined;
}

/**
 * 读取关联服务，服务缺席时经父服务的点号属性回退。
 *
 * @param source - 带 `get` 的上下文或作用域。
 * @param keys - 候选关联服务键名，按优先级排列。
 * @param property - 父服务 `remote` 上的子服务属性名。
 * @returns 取到的服务；缺席时为 undefined。
 */
export function remoteNamespaceOf(source: RemoteKeySource | null | undefined, keys: readonly string[], property: string): unknown {
	const direct = remoteServiceOf(source, keys);
	if (direct !== undefined) return direct;
	try {
		const parent = source?.get?.('remote') as Record<string, unknown> | undefined;
		const value = parent?.[property];
		return value !== undefined && value !== null ? value : undefined;
	} catch {
		return undefined;
	}
}
