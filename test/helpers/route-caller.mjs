/**
 * 经真实路由 handler 发请求的命令调用器：夹具只复现宿主接入面，命令分派走生产实现。
 */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callCommand, fakeConnection } from '../command-client.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 取一条经真实路由 handler 发请求的调用函数。
 *
 * @param repo - 仓库路径。
 * @returns 发送命令并解析响应的函数。
 */
export async function makeRouteCaller(repo) {
	const { registerGgRoutes, API_CHANNEL } = await import(pathToFileURL(routesPath).href);
	const fake = fakeConnection();
	registerGgRoutes(fake.connection);
	return (message) => callCommand(fake, API_CHANNEL, { repo, ...message });
}

/** 路由产物路径：需要直接导入命令分派模块的文件用它。 */
export const ROUTES_PATH = routesPath;