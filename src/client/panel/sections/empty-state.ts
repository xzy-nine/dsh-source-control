/**
 * 面板空态：工作区里没有仓库、选中的节点尚未检出，或与后端连接断开。
 *
 * 没有可读的仓库数据时，面板在存储库区之后只渲染这一块内容：提交框、变更列表与提交图都不显示，
 * 由这里说明原因并给出唯一的下一步动作。
 */
import React from 'react';
import { Button, IconWarningTriangleOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import css from '../../css/sections.module.css';

/** 空态的内容。 */
export interface WorkspaceEmptyState {
	/** 一句话结论。 */
	readonly title: string;
	/** 说明当前为何读不到仓库数据。 */
	readonly description: string;
	/** 主按钮文案；为 null 时不显示按钮。 */
	readonly action: string | null;
	/** 以警告样式呈现：显示警告图标。 */
	readonly warning: boolean;
}

/** 空态组件的属性。 */
export interface WorkspaceEmptyProps {
	readonly empty: WorkspaceEmptyState;
	/** 动作进行中：只禁用按钮。 */
	readonly busy: boolean;
	readonly onAction: () => void;
}

/**
 * 渲染一块面板空态。
 *
 * @param props - 见 {@link WorkspaceEmptyProps}。
 * @returns 空态元素。
 */
export function WorkspaceEmpty({ empty, busy, onAction }: WorkspaceEmptyProps): React.ReactElement {
	return React.createElement(
		'div',
		{ className: css.workspaceEmpty },
		empty.warning && React.createElement('span', { className: css.workspaceEmptyIcon },
			React.createElement(IconWarningTriangleOutlineRegular, { size: 20 })),
		React.createElement('div', { className: css.workspaceEmptyTitle }, empty.title),
		React.createElement('div', { className: css.workspaceEmptyText }, empty.description),
		empty.action !== null && React.createElement(Button, {
			variant: 'primary', size: 'sm', disabled: busy, onClick: onAction,
		}, empty.action),
	);
}
