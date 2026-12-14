/**
 * 测试用的宿主接入面替身：把 `registerGgRoutes` 注册的 RPC 通道与 Fetch 路由收进一张表，
 * 并按调用方的形状发请求。
 *
 * 生产接入面由 `ctx.connection` 提供；这里只复现本插件用到的那两个方法。
 */

/**
 * 造一个接入面替身。
 *
 * @returns 替身、收集到的 RPC 处理器与 Fetch 路由。
 */
export function fakeConnection() {
	const rpcHandlers = new Map();
	const fetchRoutes = new Map();
	const disposers = [];
	return {
		rpcHandlers,
		fetchRoutes,
		disposers,
		connection: {
			rpc: {
				handle(channel, handler) {
					rpcHandlers.set(channel, handler);
					const dispose = () => { rpcHandlers.delete(channel); };
					disposers.push(dispose);
					return dispose;
				},
			},
			fetch: {
				register(route) {
					fetchRoutes.set(route.path, route);
					const dispose = () => { fetchRoutes.delete(route.path); };
					disposers.push(dispose);
					return dispose;
				},
			},
		},
	};
}

/**
 * 直接调用宿主命令分派器。
 *
 * @param _fake - 旧接入面替身，保留参数形状。
 * @param _channel - 旧通道名，保留参数形状。
 * @param message - 命令载荷，必须含 `command`。
 * @returns 命令结果载荷。
 */
export async function callCommand(_fake, _channel, message) {
	const { handleApi } = await import('../lib/src/source-control/routes.js');
	const { command, ...rest } = message;
	return handleApi(command, rest, new AbortController().signal);
}
