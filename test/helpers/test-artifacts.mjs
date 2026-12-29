/**
 * 测试产物加载器：按入口加载 lib/test-artifacts/<入口>.cjs。
 *
 * 每个入口独立成包，与浏览器运行时的模块实例边界一致；
 * 测试不连接 src/ 源码。
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const artifactDir = join(here, '..', '..', 'lib', 'test-artifacts');

/** 产物文件路径；入口缺失即失败。 */
export function artifactPath(entry) {
	const file = join(artifactDir, entry.endsWith('.js') || entry.endsWith('.json') ? entry : `${entry}.js`);
	if (!existsSync(file) || !pathToFileURL(file).href.startsWith(pathToFileURL(artifactDir).href)) {
		throw new Error(`测试产物不存在：${entry}`);
	}
	return file;
}

/** 加载一个独立打包的被测模块。 */
export async function loadArtifact(entry) {
	return await import(pathToFileURL(artifactPath(entry)).href);
}

/** 取一个被测模块的具名导出。 */
export async function artifactOf(entry) {
	return loadArtifact(entry);
}

/** 生成动态 import 使用的产物 file URL。 */
export function artifactUrl(entry) {
	return pathToFileURL(artifactPath(entry)).href;
}
