/**
 * 宿主 Remote 关联服务的冒号键名：`remote:<namespace>`。
 */

/** 可按键名取服务的最小面：`ctx` 与其注入作用域都满足。 */
export interface RemoteKeySource {
	get?(name: string): unknown;
}

/** `desktopFiles` 命名空间的关联服务键名。 */
export const REMOTE_DESKTOP_FILES_KEY = 'remote:desktopFiles';

/** `sourceControl` 命名空间的关联服务键名。 */
export const REMOTE_SOURCE_CONTROL_KEY = 'remote:sourceControl';

/**
 * 按关联服务键名读取一个服务。
 *
 * @param source - 带 `get` 的上下文或作用域。
 * @param key - 关联服务键名。
 * @returns 取到的服务；缺席或取值抛错时为 undefined。
 */
export function remoteServiceOf(source: RemoteKeySource | null | undefined, key: string): unknown {
	if (source === null || source === undefined || typeof source.get !== 'function') return undefined;
	try {
		const value = source.get(key);
		return value !== undefined && value !== null ? value : undefined;
	} catch {
		return undefined;
	}
}
