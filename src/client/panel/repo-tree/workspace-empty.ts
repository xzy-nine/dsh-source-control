/**
 * 面板空态的判据：什么情况下用一块空态取代更改区与图形区，以及唯一的下一步动作是什么。
 *
 * 仓库状态与后端连接状态各自给出空态：仓库状态由 {@link workspaceEmptyOf} 判定，断链由
 * {@link connectionLostEmpty} 判定。判据是纯函数，不依赖 React，可直接单测。
 */
import type { RepoNode } from '../../shared/types.ts';
import { t } from '../../i18n.ts';

/** 空态里可执行的动作。 */
export type WorkspaceEmptyAction = 'init-workspace' | 'init-submodule' | 'reconnect' | 'none';

/** 一块面板空态。 */
export interface WorkspaceEmpty {
	/** 一句话结论。 */
	readonly title: string;
	/** 说明当前为何读不到仓库数据。 */
	readonly description: string;
	/** 主按钮文案；`none` 动作时为 null。 */
	readonly action: string | null;
	/** 主按钮的动作。 */
	readonly actionKind: WorkspaceEmptyAction;
	/** 动作的目标路径：初始化子模块时为子模块路径，其余为空串。 */
	readonly path: string;
	/** 以警告样式呈现时附带警告图标。 */
	readonly warning: boolean;
}

/** 空态判据的入参。 */
export interface WorkspaceEmptyInput {
	/** 会话是否有工作区。 */
	readonly hasWorkspace: boolean;
	/** 仓库树是否仍在发现中。 */
	readonly treeLoading: boolean;
	/** 选中的节点；未选中时为 null。 */
	readonly selectedNode: RepoNode | null;
	/** 工作区根自身是否是一个仓库节点。 */
	readonly workspaceIsRepo: boolean;
}

/**
 * 取选中的节点读不到数据时的空态。
 *
 * @param node - 选中节点。
 * @returns 空态；节点可用时为 null。
 */
function unavailableNodeEmpty(node: RepoNode): WorkspaceEmpty | null {
	if (node.available) return null;
	if (node.kind === 'submodule') {
		return {
			title: t('子模块 {name} 尚未检出', { name: node.name }),
			description: t('该目录没有工作区，无法读取分支与提交；初始化后可查看。'),
			action: t('初始化子模块'),
			actionKind: 'init-submodule',
			path: node.path,
			warning: false,
		};
	}
	return {
		title: t('{name} 不在磁盘上', { name: node.name }),
		description: t('该目录已被删除或移动。刷新存储库区后这个节点会随之消失。'),
		action: null,
		actionKind: 'none',
		path: node.path,
		warning: false,
	};
}

/**
 * 取工作区里没有仓库时的空态。
 *
 * @param treeLoading - 仓库树是否仍在发现中。
 * @param workspaceIsRepo - 工作区根自身是否是一个仓库节点。
 * @returns 空态；仓库树仍在发现或工作区根已是仓库时为 null。
 */
function absentRepositoryEmpty(treeLoading: boolean, workspaceIsRepo: boolean): WorkspaceEmpty | null {
	if (treeLoading || workspaceIsRepo) return null;
	return {
		title: t('该工作区还没有 git 仓库'),
		description: t('在工作区根初始化一个空仓库后，这里会显示更改和提交图。'),
		action: t('初始化仓库'),
		actionKind: 'init-workspace',
		path: '',
		warning: false,
	};
}

/**
 * 判定当前要显示的面板空态。
 *
 * 顺序即优先级：选中的节点读不到数据时先说明该节点；仓库树就绪且工作区里没有仓库时再说明工作区。
 * 两者都不成立时返回 null，面板照常渲染更改区与图形区。
 *
 * @param input - 见 {@link WorkspaceEmptyInput}。
 * @returns 空态；不需要空态时为 null。
 */
export function workspaceEmptyOf(input: WorkspaceEmptyInput): WorkspaceEmpty | null {
	if (!input.hasWorkspace) return null;
	if (input.selectedNode !== null) return unavailableNodeEmpty(input.selectedNode);
	return absentRepositoryEmpty(input.treeLoading, input.workspaceIsRepo);
}

/**
 * 取后端断链时的面板空态。
 *
 * @param state - 连接状态：已断开或重连中。
 * @returns 断链空态。
 */
export function connectionLostEmpty(state: 'disconnected' | 'connecting'): WorkspaceEmpty {
	if (state === 'connecting') {
		return {
			title: t('正在重新连接后端…'),
			description: t('连接恢复后会自动刷新仓库数据。'),
			action: t('立即重连'),
			actionKind: 'reconnect',
			path: '',
			warning: true,
		};
	}
	return {
		title: t('与后端连接已断开'),
		description: t('无法读取仓库数据；连接恢复后会自动刷新，也可以立即重连。'),
		action: t('重新连接'),
		actionKind: 'reconnect',
		path: '',
		warning: true,
	};
}
