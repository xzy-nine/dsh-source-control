/**
 * 基准脚本用的宿主接入面：按当前连接接口注册命令通道与 Fetch 路由，并按命令的形状发请求。
 *
 * 生产接入面由 `ctx.connection` 提供；这里只复现本插件用到的那两个方法，通道与命令名由
 * `routes.js` 导出的常量给出，脚本不自行拼写路径。
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = join(root, 'test', 'host-fixture.mjs');

/** 宿主产物里的路由模块路径。 */
export const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 取宿主产物路径；产物缺失时给出可执行的提示并退出。
 *
 * @param rel - `lib/src/source-control/` 下的相对路径。
 * @returns 绝对路径。
 */
export function hostProduct(rel) {
	const path = join(root, 'lib', 'src', 'source-control', rel);
	if (!existsSync(path)) {
		console.error('未找到宿主产物，请先 pnpm build:host：' + path);
		process.exit(1);
	}
	return path;
}

/**
 * 注册真实路由并返回发命令的函数。
 *
 * @returns 发命令的函数：入参是命令载荷（含 `command`），返回业务载荷。
 */
export async function benchConnection() {
	/*
	 * 数据层经注入的宿主能力读盘与起子进程，本进程没有宿主：装上 Node 原生实现的那一套，
	 * 与测试进程用的是同一份能力面。
	 */
	const runtime = await import(pathToFileURL(hostProduct('host-runtime.js')).href);
	const fixture = await import(pathToFileURL(fixturePath).href);
	runtime.installHostCapabilities(fixture.nodeBackedFs(), fixture.nodeBackedSubprocess());
	const { registerGgRoutes, API_CHANNEL } = await import(pathToFileURL(hostProduct('routes.js')).href);
	const rpcHandlers = new Map();
	const fetchRoutes = new Map();
	registerGgRoutes({
		rpc: {
			handle(channel, handler) {
				rpcHandlers.set(channel, handler);
				return () => {};
			},
		},
		fetch: {
			register(route) {
				fetchRoutes.set(route.path, route);
				return () => {};
			},
		},
	});
	const handler = rpcHandlers.get(API_CHANNEL);
	if (handler === undefined) throw new Error('没有注册 RPC 通道 ' + API_CHANNEL);
	return {
		/**
		 * 发一条命令。
		 *
		 * @param message - 命令载荷，必须含 `command`。
		 * @returns 业务载荷。
		 */
		async call(message) {
			const { command, ...rest } = message;
			const result = await handler(command, rest, new AbortController().signal, { principal: { kind: 'owner' } });
			if (result.ok !== true) throw new Error(result.error.message);
			return result.value;
		},
		fetchRoutes,
	};
}
