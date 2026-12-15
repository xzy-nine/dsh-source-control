/**
 * 从仓库节点树收集路径，宿主取数与客户端入口共用。
 *
 * 运行时无平台依赖，宿主与客户端各自打包。
 */
import { walkRepoNodes } from './repo-node-walk.js';
import type { RepoNode } from './repo-node.js';

/**
 * 取节点树里全部可用节点的路径。
 *
 * @param nodes - 仓库节点列表。
 * @returns 全部可用路径，含工作树与子模块。
 */
export function availableRepoPaths(nodes: readonly RepoNode[]): string[] {
	const paths: string[] = [];
	walkRepoNodes(nodes, (node) => { if (node.available) paths.push(node.path); });
	return paths;
}
