/**
 * 命令域共享的可配置默认值。
 *
 * 由插件入口在注册时写入；命令域读它作为缺省值，客户端显式给出的参数仍然优先。
 */

/** 仓库发现的默认扫描深度。 */
let discoverMaxDepth = 3;

/**
 * 设置仓库发现的默认扫描深度。
 *
 * @param depth - 深度。
 */
export function setDiscoverMaxDepth(depth: number): void {
	discoverMaxDepth = depth;
}

/**
 * 取仓库发现的默认扫描深度。
 *
 * @returns 深度。
 */
export function getDiscoverMaxDepth(): number {
	return discoverMaxDepth;
}
