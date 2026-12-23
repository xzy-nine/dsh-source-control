/**
 * 提交展开块里的改动文件列表。
 */
import { React, css, shared, cx, t } from './ui.ts';
import { changeRowsOf, nestedRowsOf, type NestedChangeRow } from '../change-tree.ts';
import type { CommitFile } from '../../../shared/types.ts';
import { changeTreeNodes } from './rows.ts';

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
