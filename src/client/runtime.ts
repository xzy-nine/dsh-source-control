/**
 * 客户端运行期：一个插件实例持有的服务接入点。
 *
 * Remote 贡献、宿主 API 传输的失败转报钩子与宿主共享菜单服务都挂在运行期上；
 * 插件入口在装载时创建一份并设为默认，卸载时释放默认引用。
 */
import { createClientRemote, currentClientRemote, setDefaultClientRemote, type ClientRemoteRuntime } from './api/remote.ts';
import { createApiTransport, currentApiTransport, setDefaultApiTransport, type ApiTransport } from './api/http.ts';
import { createSharedContextMenu, currentSharedContextMenu, setDefaultSharedContextMenu, type SharedContextMenu } from './ui/context-menu.ts';

/** 客户端运行期：每个插件实例一份。 */
export interface ClientRuntime {
	/** Client Remote 接入实例。 */
	readonly remote: ClientRemoteRuntime;
	/** 宿主 API 传输实例。 */
	readonly api: ApiTransport;
	/** 共享菜单接入实例。 */
	readonly menu: SharedContextMenu;
}

/**
 * 造一份独立的客户端运行期。
 *
 * @returns 客户端运行期。
 */
export function createClientRuntime(): ClientRuntime {
	const remote = createClientRemote();
	const api = createApiTransport(remote);
	return { remote, api, menu: createSharedContextMenu() };
}

/**
 * 把运行期设为默认接入实例，供模块级命令封装与菜单入口使用。
 *
 * @param runtime - 要启用的运行期。
 */
export function activateClientRuntime(runtime: ClientRuntime): void {
	setDefaultClientRemote(runtime.remote);
	setDefaultApiTransport(runtime.api);
	setDefaultSharedContextMenu(runtime.menu);
}

/**
 * 释放运行期的默认引用；默认实例已换成别的运行期时不动。
 *
 * @param runtime - 要释放的运行期。
 */
export function releaseClientRuntime(runtime: ClientRuntime): void {
	if (currentClientRemote() === runtime.remote) setDefaultClientRemote(undefined);
	if (currentApiTransport() === runtime.api) setDefaultApiTransport(undefined);
	if (currentSharedContextMenu() === runtime.menu) setDefaultSharedContextMenu(undefined);
}
