/**
 * 仓库树节点：宿主枚举与客户端渲染共用同一数据形状。
 *
 * 运行时无平台依赖，宿主与客户端各自打包。
 */

/** 节点种类：主工作树仓库、链接工作树、子模块。 */
export type RepoNodeKind = 'repo' | 'worktree' | 'submodule';

/** 一个仓库、工作树或子模块节点。 */
export interface RepoNode {
	/** 规范化绝对路径派生的稳定标识。 */
	readonly id: string;
	/** 节点绝对路径。 */
	readonly path: string;
	/** 末段目录名。 */
	readonly name: string;
	/** 节点种类。 */
	readonly kind: RepoNodeKind;
	/** 当前分支；分离头指针为 null。 */
	readonly branch: string | null;
	/** 分离头指针时的提交短哈希；已检出的子模块同样提供。 */
	readonly head: string | null;
	/** 路径在磁盘上是否存在。 */
	readonly available: boolean;
	/** 该节点所属仓库是否为浅克隆：历史被截断，浅克隆之外的分支与标签不可见。 */
	readonly shallowClone: boolean;
	/** 工作树与子模块。 */
	readonly children: RepoNode[];
}

/**
 * 从节点列表里取出顶层仓库节点。
 *
 * @param nodes - 节点列表；只取 `kind === 'repo'` 的项。
 * @returns 仓库节点，保持原顺序。
 */
function topLevelRepos<T extends { readonly kind: string }>(nodes: ReadonlyArray<T>): T[] {
	return nodes.filter((node) => node.kind === 'repo');
}

/**
 * 从节点列表里取出顶层仓库路径。
 *
 * @param nodes - 节点列表；只取 `kind === 'repo'` 的项。
 * @returns 仓库路径列表，保持原顺序。
 */
export function repoPathsOf(nodes: ReadonlyArray<{ readonly kind: string; readonly path: string }>): string[] {
	return topLevelRepos(nodes).map((node) => node.path);
}

/**
 * 从节点列表里取出顶层仓库位置缓存条目。
 *
 * @param nodes - 节点列表；只取 `kind === 'repo'` 的项。
 * @returns 路径与名称条目，保持原顺序。
 */
export function repoLocationsOf(nodes: ReadonlyArray<{ readonly kind: string; readonly path: string; readonly name: string }>): Array<{ readonly path: string; readonly name: string }> {
	return topLevelRepos(nodes).map((node) => ({ path: node.path, name: node.name }));
}
