/**
 * 变更区：工作区变更的目录树纯函数，以及文件行、展开块与变更分组三个展示组件。
 *
 * 纯函数只做数据变换；数据加载与动作编排留在面板。
 */
import React from 'react';
import {
	FileTypeIcon, IconChevronDownOutlineRegular, IconCloseOutlineRegular,
	IconFolderCloseRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { showContextMenu, type ContextMenuItem } from '../ui/context-menu.ts';
import { showConfirmation } from '../ui/dialog.ts';
import { handleRowKeyDown, rowEventAt, rowKeyHandler } from '../ui/row-keys.ts';
import { changeMenuItems, type ChangeMenuContext, type ChangeMenuDeps } from './change-menu.ts';
import { discardEntries, isUntrackedEntry, stageEntries, unstageEntries } from './optimistic.ts';
import {
	absolutePathOf, changeRowsOf, nestedRowsOf, stickyPathOf,
	type ChangeRow, type FolderChangeRow, type NestedChangeRow, type TreeEntry,
} from './change-tree.ts';
import type { ChangeTreeGroupFields } from './change-tree-group.ts';
import { guidesOf } from './tree-rows.tsx';
import { indexGroupOf, worktreeGroupOf } from './conflicts.ts';
import type { ChangeActions, CommitFile, WorkingTreeEntry } from '../shared/types.ts';
import css from '../css/changes.module.css';
import { t } from '../i18n.ts';

/** 样式映射的对外出口：渲染测试要按作用域化后的真实类名查询元素。 */
export const changesStyles = css;
import shared from '../css/shared.module.css';
import { MENU_TARGET_CLASS } from '../css/state-classes.ts';
import { cx } from '../css/cx.ts';
import { CollapseRegion } from '../ui/motion.ts';

/** 空的折叠集合；未传折叠状态时共用这一份。 */
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

/** 变更条目的展示信息：状态字符与是否已暂存。 */
export interface ChangeInfo {
	readonly staged: boolean;
	readonly type: string;
	readonly untracked: boolean;
}

/**
 * 变更条目的展示信息：状态字符与是否已暂存。
 *
 * @param entry - 工作区条目。
 * @returns 展示信息。
 */
export function changeOf(entry: WorkingTreeEntry): ChangeInfo {
	const indexStatus = entry.index;
	const worktreeStatus = entry.worktree;
	const staged = indexStatus !== ' ' && indexStatus !== '?' && indexStatus !== '';
	// 展示用状态：已暂存看索引列，未暂存看工作区列。
	const type = staged ? indexStatus : (worktreeStatus === '?' ? 'U' : worktreeStatus);
	const untracked = indexStatus === '?' && worktreeStatus === '?';
	return { staged, type, untracked };
}

/** 拆分路径为「目录 + 文件名」，用于右侧对齐显示。 */
export function splitPath(path: string): { dir: string; name: string } {
	const at = path.lastIndexOf('/');
	return at === -1 ? { dir: '', name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) };
}

/**
 * 在指针位置弹出某个目标的右键菜单，并在关闭时撤下高亮类。
 *
 * @param event - 右键事件；坐标取自它。
 * @param build - 构建菜单项。
 * @returns 无。
 */
export function openTargetMenu(event: React.MouseEvent<HTMLElement>, build: () => ContextMenuItem[]): void {
	event.preventDefault();
	const target = event.currentTarget;
	target.classList.add(MENU_TARGET_CLASS);
	showContextMenu({
		x: event.clientX, y: event.clientY, items: build(),
		onClose: () => { target.classList.remove(MENU_TARGET_CLASS); },
	});
}

/**
 * 在指针位置弹出某个变更目标的右键菜单。
 *
 * 目标行上的右键一律先阻止冒泡：不回传的话，事件会落到外层分组或面板，两次弹菜单。
 *
 * @param event - 右键事件。
 * @param spec - 该目标的菜单上下文。
 * @returns 无。
 */
export function openChangeTargetMenu(event: React.MouseEvent<HTMLElement>, spec: ChangeMenuContext): void {
	event.stopPropagation();
	openTargetMenu(event, () => changeMenuItems(spec));
}

/**
 * 弹出一个文件行的右键菜单；未跟踪与否决定「丢弃」走哪条命令。
 *
 * @param event - 右键事件。
 * @param deps - 变更区的数据与回调。
 * @param entry - 文件行条目。
 * @returns 无。
 */
export function openFileChangeMenu(
	event: React.MouseEvent<HTMLElement>,
	deps: ChangeMenuDeps,
	entry: WorkingTreeEntry,
): void {
	openChangeTargetMenu(event, {
		target: 'file', deps, path: entry.path, paths: [entry.path], count: 1,
		entry, untracked: entry.index === '?' && entry.worktree === '?',
	});
}

/**
 * 弹出一个文件夹行的右键菜单；文件夹按目录整体执行，因此 pathspec 带尾斜杠。
 *
 * @param event - 右键事件。
 * @param deps - 变更区的数据与回调。
 * @param row - 文件夹行。
 * @returns 无。
 */
export function openFolderChangeMenu(
	event: React.MouseEvent<HTMLElement>,
	deps: ChangeMenuDeps,
	row: Extract<ChangeRow, { kind: 'folder' }>,
): void {
	openChangeTargetMenu(event, {
		target: 'folder', deps, path: row.path, paths: [row.path + '/'], count: row.count,
		entry: null, untracked: false,
	});
}

/**
 * 把一批条目按是否未跟踪拆成两条命令各自的路径集合。
 *
 * 未跟踪文件要经 `git clean` 删除、已跟踪文件要经 `git restore` 还原，两者是不同的命令；
 * 混在一批里下发会让 `git restore` 因无效 pathspec 整体失败。
 *
 * @param entries - 工作区条目。
 * @returns 已跟踪与未跟踪的路径，各自保持原有顺序。
 */
function splitUntracked(entries: readonly WorkingTreeEntry[]): { tracked: string[]; untracked: string[] } {
	const tracked: string[] = [];
	const untracked: string[] = [];
	for (const entry of entries) {
		if (entry.index === '?' && entry.worktree === '?') untracked.push(entry.path);
		else tracked.push(entry.path);
	}
	return { tracked, untracked };
}

/**
 * 生成丢弃改动的确认文案。
 *
 * @param scope - 目标前缀：文件夹为 `<路径> 下`，分组为 `''`。
 * @param count - 涉及的条目数。
 * @param untrackedCount - 其中未跟踪文件数；大于零时措辞说明这些文件会被删除。
 * @returns 确认文案。
 */
function discardMessage(scope: string, count: number, untrackedCount: number): string {
	const head = t(`确定丢弃 {__p0__}这 {__p1__} 个文件的改动？`, { __p0__: scope, __p1__: count });
	return untrackedCount > 0
		? t(`{__p0__}其中 {__p1__} 个未跟踪文件会被删除，均无法恢复。`, { __p0__: head, __p1__: untrackedCount })
		: t(`{__p0__}未提交的改动会丢失，且无法恢复。`, { __p0__: head });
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

/**
 * 是否只能按整文件打开：未跟踪（`?`）的文件不在索引里，没有可比差异。
 *
 * 已暂存的新增（`A`）不在此列：它已进索引，`git diff --cached` 能给出完整的新增差异。
 *
 * @param entry - 工作区条目。
 * @returns 没有可比差异、只能按整文件打开时为 true。
 */
export function isUntrackedFile(entry: WorkingTreeEntry): boolean {
	return isUntrackedEntry(entry);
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
		React.createElement('span', { className: cx(shared.repoChevron, !open && shared.isCollapsed) },
			React.createElement(IconChevronDownOutlineRegular, { size: 12 })),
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
	return React.createElement('span', { className: css.changeName },
		React.createElement('span', { className: css.changeText }, name));
}

/**
 * 文件夹行的悬停按钮：插入对话引用，以及该分组允许的暂存 / 取消暂存与丢弃。
 *
 * @param row - 文件夹行。
 * @param fields - 见 {@link WorktreeRowFields}。
 * @returns 按钮元素序列。
 */
function folderRowActions(row: FolderChangeRow, fields: WorktreeRowFields): React.ReactNode[] {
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
function worktreeFileNode(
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
function worktreeFolderFields(node: Extract<NestedChangeRow, { kind: 'folder' }>, fields: WorktreeRowFields): FolderRowFields {
	return {
		onToggle: (path) => { fields.toggleChange(fields.groupKey, path); },
		onContextMenu: (event) => { openFolderChangeMenu(event, fields.menu, node.row); },
		actions: folderRowActions(node.row, fields),
	};
}

/** 提交展开块里的改动文件列表。 */
export interface CommitDetailProps {
	readonly files: readonly CommitFile[];
	readonly busy: boolean;
	/** 是否仍在读取文件列表；false 时 files 为空即该提交确实没有改动。 */
	readonly loading: boolean;
	/** 改动文件是否因上限而截断：为 true 时 files 只是前一部分。 */
	readonly truncated: boolean;
	readonly collapsed: ReadonlySet<string>;
	readonly onToggle: (path: string) => void;
	/** 打开文件：isNew 为 true 时按普通文件打开（新增文件没有可比差异）。 */
	readonly onOpen: (path: string, isNew: boolean) => void;
}

/**
 * 提交改动文件列表；点击文件行在侧边栏打开文件视图。
 *
 * @param props - 见 {@link CommitDetailProps}。
 * @returns 文件列表元素。
 */
function CommitDetailView({ files, busy, loading, truncated, collapsed, onToggle, onOpen }: CommitDetailProps): React.ReactElement {
	// 记忆化必须在提前返回之前：它也是 hook。
	const rows = React.useMemo<NestedChangeRow<CommitFile>[]>(() => nestedRowsOf(changeRowsOf(files, new Set())), [files]);
	if (files.length === 0) {
		// 读取中与「确实没有改动」必须分开：空提交（如 --allow-empty）不是加载中。
		return React.createElement('div', { className: shared.hint },
			loading ? t("正在加载改动文件…") : t("该提交没有文件改动"));
	}
	return React.createElement(
		'div',
		{ className: cx(css.changes, css.detailChanges) },
		...changeTreeNodes(
			rows,
			(node) => {
				const entry = node.row.entry;
				const stat = entry.additions !== null;
				// 提交里的 `A` 有旧侧（空文件），差异可算：只有未跟踪的 `U` 没有可比内容。
				const isNew = entry.type === 'U';
				return {
					onClick: () => { if (!busy) onOpen(entry.path, isNew); },
					lead: React.createElement('span', { className: css.status, 'data-type': entry.type }, entry.type),
					children: stat && React.createElement(
						'span',
						{ className: css.detailStat },
						React.createElement('span', { className: css.detailAdd }, `+${String(entry.additions)}`),
						React.createElement('span', { className: css.detailDel }, `-${String(entry.deletions)}`),
					),
				};
			},
			() => ({ onToggle }),
			{ collapsed },
		),
		// 宿主侧按完整深度截断改动列表：保留下来的是浅层那一段，须说明。
		truncated && React.createElement('div', { className: shared.hint }, t("改动过多，仅列出较浅层的改动")),
	);
}

export const CommitDetail = React.memo(CommitDetailView);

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
			React.createElement('span', { className: cx(shared.repoChevron, !open && shared.isCollapsed) },
				React.createElement(IconChevronDownOutlineRegular, { size: 14 })),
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
function ChangeGroupView({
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
