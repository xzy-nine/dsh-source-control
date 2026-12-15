/**
 * 基准脚本用的宿主接入面：装载真实路由依赖后返回命令分派入口。
 *
 * 基准只测命令分派，不测 Remote 往返。一元命令由 ./remote-service.ts 的 @Remote 注册暴露，
 * 其实现经 handleApi 分派；这里直接调 handleApi，跳过 Typert 传输层。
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
 * 装载真实路由依赖并返回发命令的函数。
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
	const { handleApi } = await import(pathToFileURL(hostProduct('routes.js')).href);
	return {
		/**
		 * 发一条命令。
		 *
		 * @param message - 命令载荷，必须含 `command`。
		 * @returns 业务载荷。
		 */
		async call(message) {
			const { command, ...rest } = message;
			const result = await handleApi(command, rest, new AbortController().signal);
			if (typeof result.error === 'string' && result.error !== '') throw new Error(result.error);
			return result;
		},
	};
}
