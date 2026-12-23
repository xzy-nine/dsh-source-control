/**
 * 变更区的目录树：把带路径的条目组成可折叠的文件树，以及菜单路径的绝对化。
 *
 * 与 React 无关的纯变换，便于直接单测。
 */
import { normalizePath } from '../../shared/path-key.ts';
import type { WorkingTreeEntry } from '../../shared/types.ts';

/** 带路径的树条目：工作区条目与提交改动文件都满足。 */
export interface TreeEntry {
	readonly path: string;
}

/**
 * 把菜单里的路径拼成绝对路径。
 *
 * 菜单给出的路径相对仓库根（git 的输出形态），而仓库根是绝对路径。已经是绝对路径的
 * 输入原样返回：本地排除文件这类目标在 `.git` 目录内，客户端持有的就是绝对路径。
 * 分隔符沿用仓库根的写法，Windows 上得到 `E:\repo\src\a.ts` 这样的原生形式。
 *
 * @param repoRoot - 仓库根的绝对路径。
 * @param path - 菜单给出的路径，相对仓库根或已是绝对路径。
 * @returns 绝对路径。
 */
export function absolutePathOf(repoRoot: string, path: string): string {
	const root = repoRoot.replace(/[\\/]+$/, '');
	const target = path;
	// 绝对路径：盘符（`C:/`、`C:\`）、POSIX 前导斜杠或 UNC（`\\server\share`）。
	if (/^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/') || /^\\\\/.test(target)) return target;
	if (root === '') return target;
	const separator = root.includes('\\') ? '\\' : '/';
	return `${root}${separator}${target.replace(/^[\\/]+/, '').split(/[\\/]/).join(separator)}`;
}

/**
 * 把仓库内的目标写成对话里的 `@` 引用。
 *
 * `@` 的解析基准是会话工作区根，因此工作区内的目标写相对路径、工作区外的目标写绝对路径。
 * 含空白或引号时按 `@"…"` 写法引用；文件夹保留尾斜杠。
 *
 * @param workspaceRoot - 会话工作区根的绝对路径；未知时为空串。
 * @param repoRoot - 仓库根的绝对路径。
 * @param path - 目标路径，相对仓库根或已是绝对路径。
 * @param folder - 目标是文件夹时为 true。
 * @returns `@` 开头的引用文本。
 */
export function mentionPathOf(workspaceRoot: string, repoRoot: string, path: string, folder = false): string {
	const absolute = absolutePathOf(repoRoot, path);
	const relative = relativeToRoot(workspaceRoot, absolute);
	const target = (relative === null ? absolute : relative).replace(/\\/g, '/');
	const slashed = folder ? `${target.replace(/\/+$/, '')}/` : target;
	return /[\s"]/u.test(slashed) ? `@"${slashed}"` : `@${slashed}`;
}

/**
 * 绝对路径相对某个根的部分。
 *
 * 大小写与分隔符按 {@link normalizePath} 归一后比较，返回的部分保留原文大小写。
 *
 * @param root - 根的绝对路径。
 * @param absolute - 目标绝对路径。
 * @returns 相对路径；目标不在根之下或根本身未知时为 null。
 */
function relativeToRoot(root: string, absolute: string): string | null {
	const base = normalizePath(root);
	if (base === '') return null;
	const normalized = normalizePath(absolute);
	if (normalized === base) return null;
	if (!normalized.startsWith(`${base}/`)) return null;
	return absolute.replace(/\\/g, '/').slice(base.length + 1);
}

/** 变更树节点。 */
export interface ChangeTreeNode<Entry extends TreeEntry> {
	readonly folders: Map<string, ChangeTreeNode<Entry>>;
	readonly files: Entry[];
	/** 子树（含自身节点）的文件总数；建树时累加，拍平时直接读。 */
	count: number;
}

/** 变更树的一行：文件夹行或文件行。 */
export type ChangeRow<Entry extends TreeEntry = WorkingTreeEntry> =
	| { readonly kind: 'folder'; readonly name: string; readonly path: string; readonly depth: number; readonly open: boolean; readonly count: number }
	| { readonly kind: 'file'; readonly entry: Entry; readonly depth: number };

/** 空树节点：文件夹挂在 folders，文件挂在 files。 */
function emptyTree<Entry extends TreeEntry>(): ChangeTreeNode<Entry> {
	return { folders: new Map(), files: [], count: 0 };
}

/** 把变更条目按「目录/文件」拆成可折叠的文件夹树。 */
function buildChangeTree<Entry extends TreeEntry>(entries: readonly Entry[]): ChangeTreeNode<Entry> {
	const root = emptyTree<Entry>();
	for (const entry of entries) {
		const parts = entry.path.split('/');
		let node = root;
		// 沿路径逐级累加：每个祖先节点的 count 都含该条目。
		node.count += 1;
		for (let i = 0; i < parts.length - 1; i++) {
			const part = parts[i];
			if (!node.folders.has(part)) node.folders.set(part, emptyTree<Entry>());
			node = node.folders.get(part) as ChangeTreeNode<Entry>;
			node.count += 1;
		}
		node.files.push(entry);
	}
	return root;
}

/** 把文件夹树拍平成可见行；出现在 collapsed 里的文件夹不展开其子节点。 */
function flattenChangeTree<Entry extends TreeEntry>(
	node: ChangeTreeNode<Entry>, prefix: string, depth: number, collapsed: ReadonlySet<string>, out: ChangeRow<Entry>[], descending: boolean,
): void {
	const folderNames = [...node.folders.keys()].sort();
	if (descending) folderNames.reverse();
	for (const name of folderNames) {
		// 单链合并：目录下只有一个子目录、自身又没有文件时，逐级并入同一行。
		// 否则每级都只含一个子目录，会得到一串没有信息量的层级。
		let label = name;
		let path = prefix === '' ? name : `${prefix}/${name}`;
		let child = node.folders.get(name) as ChangeTreeNode<Entry>;
		while (child.files.length === 0 && child.folders.size === 1) {
			const entry = [...child.folders.entries()].at(0);
			if (entry === undefined) break;
			const [onlyName, onlyChild] = entry;
			label = `${label}/${onlyName}`;
			path = `${path}/${onlyName}`;
			child = onlyChild;
		}
		const open = !collapsed.has(path);
		out.push({ kind: 'folder', name: label, path, depth, open, count: child.count });
		if (open) flattenChangeTree(child, path, depth + 1, collapsed, out, descending);
	}
	const files = node.files.slice().sort((a, b) => a.path.localeCompare(b.path));
	if (descending) files.reverse();
	for (const entry of files) out.push({ kind: 'file', entry, depth });
}

/** 文件夹行与文件行的行类型。 */
export type FolderChangeRow<Entry extends TreeEntry = WorkingTreeEntry> = Extract<ChangeRow<Entry>, { kind: 'folder' }>;
/** 文件行的行类型。 */
export type FileChangeRow<Entry extends TreeEntry = WorkingTreeEntry> = Extract<ChangeRow<Entry>, { kind: 'file' }>;

/**
 * 变更树的一棵子树的节点：文件夹节点带自己的子节点。
 *
 * 子节点嵌在文件夹节点里，渲染时文件夹行与它的子树因此可以合成一个容器，
 * 文件夹行按层级吸顶时只钉在自己那棵子树的高度范围内。
 */
export type NestedChangeRow<Entry extends TreeEntry = WorkingTreeEntry> =
	| { readonly kind: 'folder'; readonly row: FolderChangeRow<Entry>; readonly children: readonly NestedChangeRow<Entry>[] }
	| { readonly kind: 'file'; readonly row: FileChangeRow<Entry> };

/**
 * 把拍平的行按层级嵌成子树。
 *
 * @param rows - {@link changeRowsOf} 给出的行序列。
 * @returns 顶层节点序列。
 */
export function nestedRowsOf<Entry extends TreeEntry>(rows: readonly ChangeRow<Entry>[]): NestedChangeRow<Entry>[] {
	const root: NestedChangeRow<Entry>[] = [];
	/** 当前打开的各级文件夹节点的子列表，按深度递增；末尾是最近一个。 */
	const stack: { depth: number; children: NestedChangeRow<Entry>[] }[] = [{ depth: 0, children: root }];
	for (const row of rows) {
		while (stack.length > 1 && (stack.at(-1) as { depth: number }).depth >= row.depth) stack.pop();
		const parent = (stack.at(-1) as { children: NestedChangeRow<Entry>[] }).children;
		if (row.kind === 'folder') {
			const children: NestedChangeRow<Entry>[] = [];
			parent.push({ kind: 'folder', row, children });
			stack.push({ depth: row.depth, children });
			continue;
		}
		parent.push({ kind: 'file', row });
	}
	return root;
}

/**
 * 吸顶时显示的文件夹路径。
 *
 * 取从仓库根起的完整路径（`src/client/translate/`），而不是行自身的名字：该行吸顶时，
 * 上游各级已被压到它上方，只看名字读不出它在仓库里的位置。末尾的斜杠把文件夹与同名文件
 * 区分开。
 *
 * @param row - 文件夹行；其 `path` 相对仓库根。
 * @returns 带尾斜杠的完整路径。
 */
export function stickyPathOf(row: FolderChangeRow<TreeEntry>): string {
	return `${row.path}/`;
}

/**
 * 把条目排成变更树的行。
 *
 * 从最早出现分叉的公共目录开始显示，而不是从根逐级展开：根到该目录之间每级都只有一个
 * 子目录，逐级展示只会得到一串没有信息量的层级。
 *
 * 同层的文件夹与文件默认按路径升序排列，与更改区一致；`descending` 为 true 时倒序，
 * 供日志这类「最新的在最前」的列表使用。
 *
 * @param entries - 条目列表，路径以 `/` 分隔且相对仓库根。
 * @param collapsed - 已折叠的目录路径集合。
 * @param descending - 同层是否按路径倒序。
 * @returns 可见行序列。
 */
export function changeRowsOf<Entry extends TreeEntry>(
	entries: readonly Entry[], collapsed: ReadonlySet<string>, descending = false,
): ChangeRow<Entry>[] {
	const rows: ChangeRow<Entry>[] = [];
	flattenChangeTree(buildChangeTree(entries), '', 1, collapsed, rows, descending);
	return rows;
}
