/**
 * 变更树行组件：文件行、文件夹行与子树，以及工作区分组的行节点。
 */
import { React, css, shared, cx, t, CollapseRegion } from './ui.ts';
import {
	FileTypeIcon, IconChevronDownOutlineRegular, IconCloseOutlineRegular,
	IconFolderCloseRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { handleRowKeyDown, rowEventAt, rowKeyHandler } from '../../../ui/row-keys.ts';
import { openFileChangeMenu, openFolderChangeMenu } from './menus.ts';
import {
	stickyPathOf,
	type FolderChangeRow, type NestedChangeRow, type TreeEntry,
} from '../change-tree.ts';
import { guidesOf, splitPath } from '../tree-row-parts.ts';
import type { ChangeMenuDeps } from '../change-menu.ts';
import type { WorkingTreeEntry } from '../../../shared/types.ts';
import { isUntrackedFile } from './model.ts';

/** 空的折叠集合；未传折叠状态时共用这一份。 */
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

/** 展开态箭头：分组外壳与文件夹行共用。 */
export function chevronSpan(open: boolean, size: number): React.ReactElement {
	return React.createElement('span', { className: cx(shared.repoChevron, !open && shared.isCollapsed) },
		React.createElement(IconChevronDownOutlineRegular, { size }));
}

/** 变更树里文件行的外壳属性：行高亮、点击与右键、缩进、图标与文件名。 */
export interface ChangeFileShellProps {
	readonly name: string;
	readonly depth: number;
	/** 悬停提示；省略时用条目路径。 */
	readonly title?: string | undefined;
	/** 文件名之前的内容，如提交改动行的状态字符。 */
	readonly lead?: React.ReactNode;
	/** 行尾内容：状态字符，以及各分组自己的悬停按钮。 */
	readonly children?: React.ReactNode;
	readonly onClick: (event: React.MouseEvent<HTMLDivElement>) => void;
	readonly onContextMenu?: ((event: React.MouseEvent<HTMLDivElement>) => void) | undefined;
}

/** 一个变更文件行的外壳参数：节点，加上外壳自己的标题、点击与行尾内容。 */
export type ChangeFileRowFields<Entry extends TreeEntry> =
	{ readonly node: Extract<NestedChangeRow<Entry>, { kind: 'file' }> } & Omit<ChangeFileShellProps, 'name' | 'depth'>;

/**
 * 一个变更文件行：缩进、类型图标、文件名与调用方给的行尾内容。
 *
 * @param fields - 见 {@link ChangeFileRowFields}。
 * @returns 文件行元素。
 */
export function changeFileRow<Entry extends TreeEntry>({
	node, title, onClick, onContextMenu, lead, children,
}: ChangeFileRowFields<Entry>): React.ReactElement {
	const entry = node.row.entry;
	const { name } = splitPath(entry.path);
	return React.createElement(ChangeFileShell, {
		key: `e:${entry.path}`, name, depth: node.row.depth, title: title ?? entry.path, onClick, onContextMenu, lead,
	}, children);
}

/** 变更区一行的交互参数。 */
export interface WorktreeRowFields {
	readonly busy: boolean;
	readonly staged: boolean;
	/** 所属分组键：行内折叠闭包按它调用 toggleChange。 */
	readonly groupKey: string;
	readonly toggleChange: (key: string, path: string) => void;
	readonly onStage: (paths: readonly string[]) => void;
	readonly onUnstage: (paths: readonly string[]) => void;
	readonly onDiscard: (paths: readonly string[], untracked: boolean) => void;
	/** 丢弃整个文件夹下的改动。 */
	readonly onDiscardFolder: (path: string) => void;
	/** 打开文件：isNew 为 true 时按普通文件打开（新文件没有可比差异）。 */
	readonly onOpen: (entry: WorkingTreeEntry, isNew: boolean) => void;
	/** 把该目标写成 `@` 引用插进对话输入框。 */
	readonly onAddToChat: (path: string, folder: boolean) => void;
	/** 右键菜单的依赖面；文件夹行与文件行共用同一份注册表。 */
	readonly menu: ChangeMenuDeps;
}

/** 文件夹行的交互参数：切换折叠、右键菜单与行尾按钮。 */
export interface FolderRowFields {
	/** 切换该目录的折叠状态；入参为目录路径。 */
	readonly onToggle?: (path: string) => void;
	/** 行的右键菜单。 */
	readonly onContextMenu?: ((event: React.MouseEvent<HTMLDivElement>) => void) | undefined;
	/** 行尾的悬停按钮。 */
	readonly actions?: React.ReactNode;
}

/** 变更树里的文件夹行：子树的一行，加上展开态与点击。 */
export interface ChangeFolderRowProps extends FolderRowFields {
	readonly row: FolderChangeRow;
	readonly open: boolean;
	/**
	 * 吸顶时改显示这条完整路径；省略时行名不变。
	 *
	 * 常态显示行自身的名字：目录链已经由缩进表达了层次，再重复一遍完整路径只是噪声。
	 */
	readonly stickyLabel?: string | undefined;
	/** 点击该行。 */
	readonly onToggle: () => void;
	/** 行尾的悬停按钮；省略时只画计数。 */
	readonly children?: React.ReactNode;
}

/**
 * 变更树里的文件夹行：缩进、折叠箭头、目录图标、名称、行尾按钮与计数。
 *
 * 暂存/未暂存分组、合并冲突分组与提交详情分组共用同一种画法，视觉上因此没有差别。
 * 所有文件夹行钉在同一处（分组标题正下方一行）：层级更深的行后出现在 DOM 里、层叠更高，
 * 因此会盖住浅层那一行。屏幕上同一时刻只有一行吸顶，显示的是当前最深的那条完整路径。
 * 名字分两段：常态显示行自身的名字，吸顶时换成完整路径。
 *
 * @param props - 见 {@link ChangeFolderRowProps}。
 * @returns 文件夹行元素。
 */
export function ChangeFolderRow({ row, open, onToggle, children, onContextMenu, stickyLabel }: ChangeFolderRowProps): React.ReactElement {
	// 吸顶判定读层级：容器顶部相交的行里取最深的一个。
	const attrs = { 'data-change-folder-row': row.path, 'data-change-folder-depth': String(row.depth) };
	return React.createElement('div',
		{
			className: cx(css.change, css.folder, css.stickyFolder), title: row.path, role: 'button', tabIndex: 0, 'aria-expanded': open,
			onClick: onToggle, onContextMenu, ...attrs,
			onKeyDown: rowKeyHandler<HTMLDivElement>({ onActivate: onToggle, onContextMenu, expanded: open, onToggle }),
		},
		...guidesOf(row.depth),
		chevronSpan(open, 12),
		React.createElement(open ? IconFolderOpenOutlineRegular : IconFolderCloseRegular, { size: 14 }),
		React.createElement('span', { className: css.changeName },
			React.createElement('span', { className: css.folderName }, row.name),
			stickyLabel !== undefined && React.createElement('span', { className: css.folderStickyName }, stickyLabel)),
		children,
		React.createElement('span', { className: cx(css.rowTail, css.count) }, String(row.count)),
	);
}

/**
 * 一个文件夹行连同它的子树。
 *
 * 子树包住文件夹行与全部下级行：该行的吸顶只在自己这棵子树的高度内生效，滚过之后随子树
 * 一起上移，下一级文件夹行随即接管顶部。
 *
 * @param props.row - 文件夹行。
 * @param props.open - 子树是否展开；折叠时子行不渲染。
 * @param props.children - 子行。
 * @returns 子树元素。
 */
export function ChangeFolderSubtree({ row, open, children, onToggle, onContextMenu, actions, stickyLabel }: {
	readonly row: FolderChangeRow;
	readonly open: boolean;
	readonly children?: React.ReactNode;
	/** 吸顶路径条上的完整路径。 */
	readonly stickyLabel?: string | undefined;
} & FolderRowFields): React.ReactElement {
	return React.createElement('div', { className: css.subtree, 'data-change-folder': row.path },
		React.createElement(ChangeFolderRow, {
			row, open, onContextMenu, children: actions, stickyLabel,
			onToggle: () => { onToggle?.(row.path); },
		}),
		React.createElement(CollapseRegion, { open, className: css.subtreeChildren }, children),
	);
}

export interface TreeRenderOptions {
	readonly collapsed?: ReadonlySet<string> | undefined;
}

/**
 * 按层渲染一组嵌套行。
 *
 * 文件行由 {@link changeFileRow} 统一建元素，调用方只给该行的标题、点击与行尾内容；
 * 文件夹行包成子树并递归渲染它的子行。三个变更分组的行因此只有这一处建元素。
 *
 * @param rows - 该层的节点。
 * @param file - 文件行的标题、点击与行尾内容。
 * @param folder - 文件夹行的交互参数；省略时不带行尾按钮。
 * @param options - 折叠状态；省略时全部展开。
 * @returns 该层的行元素序列。
 */

export function changeTreeNodes<Entry extends TreeEntry>(
	rows: readonly NestedChangeRow<Entry>[],
	file: (node: Extract<NestedChangeRow<Entry>, { kind: 'file' }>) => Omit<ChangeFileShellProps, 'name' | 'depth'>,
	folder: (node: Extract<NestedChangeRow<Entry>, { kind: 'folder' }>) => FolderRowFields = () => ({}),
	options: TreeRenderOptions = {},
): React.ReactElement[] {
	const collapsed = options.collapsed ?? EMPTY_COLLAPSED;
	return rows.map((node) => {
		if (node.kind === 'file') return changeFileRow({ node, ...file(node) });
		const fields = folder(node);
		const open = !collapsed.has(node.row.path);
		return React.createElement(ChangeFolderSubtree, {
			key: `f:${node.row.path}`, row: { ...node.row, open }, open,
			stickyLabel: stickyPathOf(node.row),
			onToggle: fields.onToggle, onContextMenu: fields.onContextMenu, actions: fields.actions,
		}, ...changeTreeNodes(node.children, file, folder, options));
	});
}

/**
 * 变更树里文件行的外壳：三组共用同一套缩进、图标与文件名画法，尾部内容由调用方给。
 *
 * @param props - 见 {@link ChangeFileShellProps}。
 * @returns 文件行元素。
 */
export function ChangeFileShell({ name, depth, title, lead, children, onClick, onContextMenu }: ChangeFileShellProps): React.ReactElement {
	const className = cx(css.change, css.changeOpenable);
	return React.createElement(
		'div',
		{
			className, title, role: 'button', tabIndex: 0,
			onClick, onContextMenu,
			onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
				handleRowKeyDown(event, { onActivate: () => { onClick(rowEventAt(event.currentTarget)); }, onContextMenu });
			},
		},
		...fileRowLead(depth, name),
		lead,
		fileNameNode(name),
		children,
	);
}

/**
 * 行尾的悬停按钮：内容由调用方给（图标或字形）。
 *
 * 点按钮不该同时选中该行，因此点击事件在此拦下。
 *
 * @param props.title - 按钮文案，同时作为悬停提示。
 * @param props.busy - 进行中：按钮禁用。
 * @param props.extraClass - 附加类名。
 * @param props.content - 按钮内容。
 * @param props.action - 点击动作。
 * @returns 按钮元素。
 */
function changeButtonNode({ title, busy, extraClass, content, action }: {
	readonly title: string;
	readonly busy: boolean;
	readonly extraClass?: string | undefined;
	readonly content: React.ReactNode;
	readonly action: () => void;
}): React.ReactElement {
	const click = (event: React.MouseEvent<HTMLButtonElement>): void => { event.stopPropagation(); action(); };
	return React.createElement(
		'button',
		{ type: 'button', className: extraClass === undefined ? css.changeBtn : cx(css.changeBtn, extraClass), title, disabled: busy, onClick: click },
		content,
	);
}

/**
 * 一个图标按钮。
 *
 * @param title - 按钮文案。
 * @param busy - 进行中：按钮禁用。
 * @param icon - 按钮图标。
 * @param action - 点击动作。
 * @returns 按钮元素。
 */
function iconButtonNode(
	title: string,
	busy: boolean,
	icon: React.ComponentType<{ size?: number }>,
	action: () => void,
): React.ReactElement {
	return changeButtonNode({ title, busy, content: React.createElement(icon, { size: 14 }), action });
}

/**
 * 「插入对话引用」的悬停按钮。
 *
 * 图标位置给 `@` 字形本身：它就是这个动作产出的引用前缀。
 *
 * @param busy - 进行中：按钮禁用。
 * @param action - 点击后插入该目标的 `@` 引用。
 * @returns 按钮元素。
 */
export function addToChatButton(busy: boolean, action: () => void): React.ReactElement {
	return changeButtonNode({ title: t("插入对话引用"), busy, extraClass: css.mentionBtn, content: '@', action });
}

/**
 * 文件行的缩进导引与类型图标。
 *
 * @param depth - 目录深度。
 * @param name - 文件名，决定图标。
 * @returns 该行的前置节点。
 */
function fileRowLead(depth: number, name: string): React.ReactNode[] {
	return [...guidesOf(depth), React.createElement(FileTypeIcon, { path: name, size: 14 })];
}

/**
 * 文件名节点：外层撑开宽度，内层承接省略号截断。
 *
 * @param name - 文件名。
 * @returns 文件名元素。
 */
function fileNameNode(name: string): React.ReactElement {
	const inner = React.createElement('span', { className: css.changeText }, name);
	return React.createElement('span', { className: css.changeName }, inner);
}

/**
 * 文件夹行的悬停按钮：插入对话引用，以及该分组允许的暂存 / 取消暂存与丢弃。
 *
 * @param row - 文件夹行。
 * @param fields - 见 {@link WorktreeRowFields}。
 * @returns 按钮元素序列。
 */
export function folderRowActions(row: FolderChangeRow, fields: WorktreeRowFields): React.ReactNode[] {
	const { busy, staged, onStage, onUnstage, onDiscardFolder, onAddToChat } = fields;
	const path = row.path;
	const nodes: React.ReactNode[] = [addToChatButton(busy, () => { onAddToChat(path, true); })];
	if (staged) {
		nodes.push(iconButtonNode(t("取消暂存此文件夹"), busy, IconCloseOutlineRegular, () => { onUnstage([path + '/']); }));
		return nodes;
	}
	nodes.push(iconButtonNode(t("丢弃此文件夹的改动"), busy, IconTrashOutlineRegular, () => { onDiscardFolder(path); }));
	nodes.push(iconButtonNode(t("暂存此文件夹"), busy, IconPlusOutlineRegular, () => { onStage([path + '/']); }));
	return nodes;
}

/**
 * 一个变更文件行的外壳参数。
 *
 * @param node - 文件节点。
 * @param fields - 见 {@link WorktreeRowFields}。
 * @returns 文件行的标题、点击与行尾内容。
 */
export function worktreeFileNode(
	node: Extract<NestedChangeRow, { kind: 'file' }>,
	fields: WorktreeRowFields,
): Omit<ChangeFileShellProps, 'name' | 'depth'> {
	const { busy, staged, onStage, onUnstage, onDiscard, onOpen, onAddToChat, menu } = fields;
	const entry = node.row.entry;
	const type = staged ? entry.index : (entry.worktree === '?' ? 'U' : entry.worktree);
	const untracked = entry.index === '?' && entry.worktree === '?';
	// 未跟踪文件没有可比差异，按普通文件打开；已暂存的新增 A 仍走差异视图。
	const isNew = isUntrackedFile(entry);
	return {
		// 整行可点：点击文件行即打开该文件；悬停按钮只留会改状态或引用该行的动作。
		onClick: (event) => {
			if (busy) return;
			event.preventDefault();
			onOpen(entry, isNew);
		},
		onContextMenu: (event) => { openFileChangeMenu(event, menu, entry); },
		children: [
			// 悬停按钮排在状态字符之前：不悬停时状态字符落在最右列，与文件夹数量同列。
			addToChatButton(busy, () => { onAddToChat(entry.path, false); }),
			staged
				? iconButtonNode(t("取消暂存"), busy, IconCloseOutlineRegular, () => { onUnstage([entry.path]); })
				: React.createElement(
					React.Fragment,
					null,
					iconButtonNode(t("丢弃改动"), busy, IconTrashOutlineRegular, () => { onDiscard([entry.path], untracked); }),
					iconButtonNode(t("暂存改动"), busy, IconPlusOutlineRegular, () => { onStage([entry.path]); }),
				),
			React.createElement('span', { key: 'status', className: cx(css.rowTail, css.status), 'data-type': type }, type),
		],
	};
}

/**
 * 一个变更分组的全部行。
 *
 * @param rows - 该分组的嵌套行。
 * @param fields - 见 {@link WorktreeRowFields}。
 * @returns 行元素序列。
 */
export function worktreeChangeNodes(
	rows: readonly NestedChangeRow[],
	fields: WorktreeRowFields,
	collapsed?: ReadonlySet<string>,
): React.ReactElement[] {
	const options: TreeRenderOptions = { collapsed };
	return changeTreeNodes(rows, (node) => worktreeFileNode(node, fields), (node) => worktreeFolderFields(node, fields), options);
}

/**
 * 工作区文件夹行的交互参数。
 *
 * @param node - 文件夹节点。
 * @param fields - 所属分组的行字段。
 * @returns 文件夹行参数。
 */
export function worktreeFolderFields(node: Extract<NestedChangeRow, { kind: 'folder' }>, fields: WorktreeRowFields): FolderRowFields {
	return {
		onToggle: (path) => { fields.toggleChange(fields.groupKey, path); },
		onContextMenu: (event) => { openFolderChangeMenu(event, fields.menu, node.row); },
		actions: folderRowActions(node.row, fields),
	};
}
