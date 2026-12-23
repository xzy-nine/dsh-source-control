/**
 * 变更条目的展示信息与丢弃确认文案。
 */
import { isUntrackedEntry } from '../../optimistic.ts';
import type { WorkingTreeEntry } from '../../../shared/types.ts';
import { t } from '../../../i18n.ts';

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

export function splitUntracked(entries: readonly WorkingTreeEntry[]): { tracked: string[]; untracked: string[] } {
	const isUntracked = (entry: WorkingTreeEntry): boolean => entry.index === '?' && entry.worktree === '?';
	return {
		tracked: entries.filter((entry) => !isUntracked(entry)).map((entry) => entry.path),
		untracked: entries.filter(isUntracked).map((entry) => entry.path),
	};
}

/**
 * 生成丢弃改动的确认文案。
 *
 * @param scope - 目标前缀：文件夹为 `<路径> 下`，分组为 `''`。
 * @param count - 涉及的条目数。
 * @param untrackedCount - 其中未跟踪文件数；大于零时措辞说明这些文件会被删除。
 * @returns 确认文案。
 */
export function discardMessage(scope: string, count: number, untrackedCount: number): string {
	const head = t(`确定丢弃 {__p0__}这 {__p1__} 个文件的改动？`, { __p0__: scope, __p1__: count });
	return untrackedCount > 0
		? t(`{__p0__}其中 {__p1__} 个未跟踪文件会被删除，均无法恢复。`, { __p0__: head, __p1__: untrackedCount })
		: t(`{__p0__}未提交的改动会丢失，且无法恢复。`, { __p0__: head });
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
