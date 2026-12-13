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
 * 经真实 RPC 处理器发一条命令。
 *
 * @param fake - {@link fakeConnection} 的结果。
 * @param channel - RPC 通道。
 * @param message - 命令载荷，必须含 `command`。
 * @param peer - 代表调用方的 Peer；省略时按 owner 处理。
 * @returns 命令结果载荷。
 */
export async function callCommand(fake, channel, message, peer = { principal: { kind: 'owner' } }) {
	const handler = fake.rpcHandlers.get(channel);
	if (handler === undefined) throw new Error(`没有注册 RPC 通道 ${channel}`);
	const { command, ...rest } = message;
	const controller = new AbortController();
	const result = await handler(command, rest, controller.signal, peer);
	// Connection 的信封：通道级拒绝变成一个错误对象，业务载荷原样交出。
	if (result.ok !== true) throw new Error(result.error.message);
	return result.value;
}
