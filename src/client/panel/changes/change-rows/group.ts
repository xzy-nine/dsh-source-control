/**
 * 变更分组：暂存的更改与更改两个分组共享的组件、外壳与动作编排。
 */
import { React, css, cx, t, CollapseRegion } from './ui.ts';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { showConfirmation } from '../../../ui/dialog.ts';
import { rowKeyHandler } from '../../../ui/row-keys.ts';
import { openChangeTargetMenu } from './menus.ts';
import { discardEntries, stageEntries, unstageEntries } from '../../optimistic.ts';
import { absolutePathOf, changeRowsOf, nestedRowsOf, type NestedChangeRow } from '../change-tree.ts';
import type { ChangeTreeGroupFields } from '../change-tree-group.ts';
import { indexGroupOf, worktreeGroupOf } from '../../conflicts.ts';
import { chevronSpan, worktreeChangeNodes } from './rows.ts';
import { discardMessage, splitUntracked } from './model.ts';
import type { ChangeActions, WorkingTreeEntry } from '../../../shared/types.ts';
import type { ChangeMenuDeps } from '../change-menu.ts';

/** 分组外壳的属性：标题、计数、展开态与三个交互入口。 */
export interface ChangeGroupShellProps {
	/** 分组标题。 */
	readonly title: string;
	/** 计数文案；截断时带 `+`。 */
	readonly count: string;
	/** 分组是否展开。 */
	readonly open: boolean;
	/** 点击分组标题。 */
	readonly onToggleGroup: () => void;
	/** 分组标题的右键菜单。 */
	readonly onContextMenu?: ((event: React.MouseEvent<HTMLDivElement>) => void) | undefined;
	/** 展开后的行。 */
	readonly children?: React.ReactNode;
}

/**
 * 一个变更分组的外壳：标题行 + 可展开的行容器。
 *
 * @param props - 见 {@link ChangeGroupShellProps}。
 * @returns 分组元素。
 */
export function ChangeGroupShell({ title, count, open, onToggleGroup, onContextMenu, children }: ChangeGroupShellProps): React.ReactElement {
	return React.createElement(
		'div',
		{ className: css.changeGroup },
		React.createElement(
			'div',
			{
				className: cx(css.change, css.groupRoot), role: 'button', tabIndex: 0, 'aria-expanded': open,
				onClick: () => { onToggleGroup(); }, onContextMenu,
				onKeyDown: rowKeyHandler<HTMLDivElement>({ onActivate: onToggleGroup, onContextMenu, expanded: open, onToggle: onToggleGroup }),
			},
			chevronSpan(open, 14),
			React.createElement('span', { className: css.groupTitle }, title),
			React.createElement('span', { className: css.count }, count),
		),
		React.createElement(CollapseRegion, { open, className: css.changes }, children),
	);
}


/** 一个变更分组：暂存的更改 / 更改。 */
export interface ChangeGroupProps extends ChangeActions, ChangeTreeGroupFields {
	/** 把该目标写成 `@` 引用插进对话输入框。 */
	readonly onAddToChat: (path: string, folder: boolean) => void;
	readonly staged: boolean;
	/** 工作区条目是否已在上限处截断：为 true 时计数只是下限。 */
	readonly truncated: boolean;
	readonly entries: readonly WorkingTreeEntry[];
	readonly busy: boolean;
	readonly workingTreePath: string;
	readonly open: boolean;
	readonly onToggleGroup: () => void;
	readonly forceShow?: boolean;
}

/**
 * 一个变更分组：暂存的更改 / 更改。
 *
 * 属性不变时不重渲染：过滤、建树、路径集合与菜单依赖面都按属性记忆化。
 *
 * @param props - 见 {@link ChangeGroupProps}。
 * @returns 分组元素；无对应条目时返回空数组。
 */
export function ChangeGroupView({
	staged, truncated, entries, busy, workingTreePath, collapsed, toggleChange, groupKey, open, onToggleGroup, run,
	stagePaths, unstagePaths, discardPaths, openDiff, onAddToGitignore, onAddToLocalExclude, onAddToChat, forceShow,
}: ChangeGroupProps): React.ReactElement | [] {
	// 分组白名单：未合并条目的两列不属于任一侧，因此只出现在「合并冲突」分组里。
	const visible = React.useMemo(
		() => entries.filter((entry) => (staged ? indexGroupOf(entry) : worktreeGroupOf(entry))),
		[entries, staged],
	);
	const rows = React.useMemo<NestedChangeRow[]>(() => nestedRowsOf(changeRowsOf(visible, new Set())), [visible]);
	const allPaths = React.useMemo(() => visible.map((entry) => entry.path), [visible]);
	const title = staged ? t("暂存的更改") : t("更改");
	// 暂存与取消暂存只改工作区条目，不动引用与提交历史：对账只重取工作区快照。
	const onStage = React.useCallback((paths: readonly string[]): void => {
		void run('commit', async () => { await stagePaths(workingTreePath, paths); }, undefined, (entries) => stageEntries(entries, paths), { historyChanged: false, intent: t(`暂存 {__p0__} 个路径`, { __p0__: String(paths.length) }) });
	}, [run, stagePaths, workingTreePath]);
	const onUnstage = React.useCallback((paths: readonly string[]): void => {
		void run('commit', async () => { await unstagePaths(workingTreePath, paths); }, undefined, (entries) => unstageEntries(entries, paths), { historyChanged: false, intent: t(`取消暂存 {__p0__} 个路径`, { __p0__: String(paths.length) }) });
	}, [run, unstagePaths, workingTreePath]);
	/**
	 * 暂存该分组内的全部改动。
	 *
	 * 下发空路径而不是把成千上万个路径逐个传下去：宿主据此走 `git add --all`，一条命令完成。
	 * 乐观更新仍按可见条目推算，界面立刻反映结果。
	 */
	const onStageAll = React.useCallback((): void => {
		void run('commit', async () => { await stagePaths(workingTreePath, []); }, undefined, (entries) => stageEntries(entries, allPaths), { historyChanged: false, intent: t("暂存全部") });
	}, [run, stagePaths, workingTreePath, allPaths]);
	/**
	 * 取消暂存该分组内的全部改动。
	 *
	 * 与 {@link onStageAll} 同理：空路径表示全部，宿主按 `git restore --staged -- .` 执行。
	 */
	const onUnstageAll = React.useCallback((): void => {
		void run('commit', async () => { await unstagePaths(workingTreePath, []); }, undefined, (entries) => unstageEntries(entries, allPaths), { historyChanged: false, intent: t("取消暂存全部") });
	}, [run, unstagePaths, workingTreePath, allPaths]);
	/**
	 * 丢弃一批路径的改动；未跟踪与已跟踪分两条命令下发。
	 *
	 * 只有真正丢弃的路径才从条目里移除：子模块条目可能因为内部有改动或尚未初始化而未能移动，
	 * 它必须留在列表里。
	 *
	 * @param tracked - 已跟踪的路径。
	 * @param untrackedPaths - 未跟踪的路径。
	 * @returns 无。
	 */
	const discardBoth = React.useCallback(async (tracked: readonly string[], untrackedPaths: readonly string[]): Promise<void> => {
		/** 该次操作实际丢弃的路径；由操作体写入，乐观更新据此移除条目。 */
		const discarded: string[] = [];
		// 丢弃只改工作区条目，不动引用与提交历史：对账只重取工作区快照。
		await run('commit', async () => {
			if (tracked.length > 0) discarded.push(...(await discardPaths(workingTreePath, tracked, false)).discarded);
			if (untrackedPaths.length > 0) discarded.push(...(await discardPaths(workingTreePath, untrackedPaths, true)).discarded);
		}, undefined, (entries) => discardEntries(entries, discarded), { historyChanged: false, intent: t(`丢弃改动（{__p0__} 个已跟踪、{__p1__} 个未跟踪）`, { __p0__: String(tracked.length), __p1__: String(untrackedPaths.length) }) });
	}, [run, discardPaths, workingTreePath]);
	/**
	 * 文件夹、分组与单条路径共用同一条确认与执行路径。
	 *
	 * @param message - 确认框正文。
	 * @param tracked - 已跟踪的路径。
	 * @param untrackedPaths - 未跟踪的路径。
	 * @param confirmLabel - 确认按钮文案。
	 * @returns 无。
	 */
	const confirmDiscard = React.useCallback((message: string, tracked: readonly string[], untrackedPaths: readonly string[], confirmLabel = t("丢弃")): void => {
		const options = { title: t("丢弃改动"), message, confirmLabel, danger: true };
		void showConfirmation(options).then((confirmed) => {
			if (!confirmed) return;
			return discardBoth(tracked, untrackedPaths);
		});
	}, [discardBoth]);
	/**
	 * 丢弃某个文件夹下的全部改动。
	 *
	 * @param folderPath - 文件夹路径，相对仓库根。
	 */
	const onDiscardFolder = React.useCallback((folderPath: string): void => {
		const inside = visible.filter((entry) => entry.path.startsWith(folderPath + '/'));
		const { tracked, untracked: untrackedPaths } = splitUntracked(inside);
		confirmDiscard(discardMessage(folderPath + t(" 下"), inside.length, untrackedPaths.length), tracked, untrackedPaths);
	}, [visible, confirmDiscard]);
	const onDiscard = React.useCallback((paths: readonly string[], untracked: boolean): void => {
		// 丢弃改动不可撤销：文件与文件夹右键、行内按钮、丢弃全部都经这里，统一先确认。
		// 未跟踪文件经 `git clean` 删除。
		const message = untracked
			? (paths.length === 1
				? t("确定删除未跟踪文件 ") + paths[0] + t("？删除后无法恢复。")
				: t("确定删除这 ") + String(paths.length) + t(" 个未跟踪文件？删除后无法恢复。"))
			: (paths.length === 1
				? t("确定丢弃 ") + paths[0] + t(" 的改动？未提交的改动会丢失，且无法恢复。")
				: t("确定丢弃这 ") + String(paths.length) + t(" 个文件的改动？未提交的改动会丢失，且无法恢复。"));
		confirmDiscard(message, untracked ? [] : paths, untracked ? paths : [], untracked ? t("删除") : t("丢弃"));
	}, [confirmDiscard]);
	/**
	 * 丢弃该分组内全部改动。
	 *
	 * @returns 无。
	 */
	const onDiscardAll = React.useCallback((): void => {
		const { tracked, untracked: untrackedPaths } = splitUntracked(visible);
		confirmDiscard(discardMessage('', allPaths.length, untrackedPaths.length), tracked, untrackedPaths);
	}, [visible, allPaths, confirmDiscard]);
	// 点击文件行时把本分组的文件列表一并传下去：差异页的下拉框据此在同一作用域内切换。
	const onOpen = React.useCallback((item: WorkingTreeEntry, isNew: boolean): void => { void openDiff('*', item.path, staged, isNew, undefined, allPaths); }, [openDiff, staged, allPaths]);
	/** 右键「打开」固定按整文件打开；左键点击仍按是否新增决定差异或整文件。 */
	const onOpenFile = React.useCallback((item: WorkingTreeEntry): void => { void openDiff('*', item.path, staged, true, undefined, allPaths); }, [openDiff, staged, allPaths]);
	/** 右键菜单的依赖面；文件夹行、文件行与分组标题行共用同一份注册表。 */
	const menu = React.useMemo<ChangeMenuDeps>(() => ({
		busy, staged, truncated, onStage, onUnstage, onStageAll, onUnstageAll, onDiscard, onDiscardFolder,
		onDiscardGroup: onDiscardAll,
		onOpenFile, onAddToGitignore, onAddToLocalExclude, onAddToChat,
		// 菜单里的路径相对仓库根；复制时给出绝对路径，便于直接粘进终端或编辑器。
		onCopyPath: (path: string) => { void writeClipboard(absolutePathOf(workingTreePath, path)); },
	}), [busy, staged, truncated, onStage, onUnstage, onStageAll, onUnstageAll, onDiscard, onDiscardFolder, onDiscardAll, onOpenFile, onAddToGitignore, onAddToLocalExclude, onAddToChat, workingTreePath]);
	const handleHeadContextMenu = React.useCallback((event: React.MouseEvent<HTMLDivElement>): void => {
		openChangeTargetMenu(event, {
			target: 'group', deps: menu, path: null, paths: [], count: allPaths.length,
			entry: null, untracked: false,
		});
	}, [menu, allPaths]);
	if (visible.length === 0 && !forceShow) return [];
	return React.createElement(ChangeGroupShell, {
		title,
		count: String(visible.length) + (truncated ? '+' : ''),
		open,
		onToggleGroup,
		onContextMenu: handleHeadContextMenu,
	},
		...worktreeChangeNodes(rows, {
			busy, staged, groupKey, toggleChange,
			onStage, onUnstage, onDiscard, onDiscardFolder, onOpen, onAddToChat, menu,
		}, collapsed),
	);
}

export const ChangeGroup = React.memo(ChangeGroupView);
