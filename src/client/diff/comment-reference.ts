/**
 * 差异页的评论引用：把「哪个文件的哪几行、在哪一侧」写成一段可直接交给模型的定位文本。
 *
 * 定位的关键是「行号属于哪个版本」。同一个行号在工作区、暂存区与某个提交里含义不同，
 * 因此引用里必须带上作用域：提交哈希、工作区或暂存区。旧侧行号另外标明它编号的是哪
 * 一侧的内容。
 */

import type { GitDiffScope } from './resource-path.ts';
import { t } from '../i18n.ts';

/** 引用里被评论的那几行。 */
interface CommentRange {
	/** 注释所在的一侧：新侧（改动后）或旧侧（改动前）。 */
	readonly side: 'L' | 'R';
	/** 起始行号，闭区间。 */
	readonly startLine: number;
	/** 结束行号，闭区间；单行时等于 {@link startLine}。 */
	readonly endLine: number;
}

/**
 * 作用域在引用里的写法。
 *
 * @param scope - 比较作用域。
 * @returns 一句描述，例如 `提交 abc1234`、`工作区`、`暂存区`。
 */
function scopeLabel(scope: GitDiffScope): string {
	if (scope.kind === 'worktree') return scope.staged ? t("暂存区") : t("工作区");
	if (scope.kind === 'commit') return t(`提交 {__p0__}`, { __p0__: scope.hash.slice(0, 7) });
	return t(`提交 {__p0__} → {__p1__}`, { __p0__: scope.baseHash.slice(0, 7), __p1__: scope.hash.slice(0, 7) });
}

/**
 * 行号在引用里的来源说明。
 *
 * 新侧行号就是该版本文件的行号；旧侧行号编号的是改动前的内容，只出现在差异里，
 * 因此要说明它对应哪一个版本。
 *
 * @param scope - 比较作用域。
 * @param side - 注释所在的一侧。
 * @returns 行号来源的说明。
 */
function sideNote(scope: GitDiffScope, side: CommentRange['side']): string {
	if (side === 'R') return t("（行号为该版本文件的行号）");
	if (scope.kind === 'commit') return t(`（行号为改动前的提交 {__p0__}~1 的行号）`, { __p0__: scope.hash.slice(0, 7) });
	if (scope.kind === 'compare') return t(`（行号为改动前侧 {__p0__} 的行号）`, { __p0__: scope.baseHash.slice(0, 7) });
	return t("（行号为改动前内容的行号）");
}

/**
 * 行号区间的写法：单行给一个数，多行给闭区间。
 *
 * @param startLine - 起始行号。
 * @param endLine - 结束行号。
 * @returns 行号区间文本。
 */
function linesOfRange(startLine: number, endLine: number): string {
	return startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;
}

/**
 * 构造评论引用的定位部分。
 *
 * 顺序是「版本 → 文件地址 → 行号」，形如 `工作区 Docs/实现/代码结构.md 第 12-14 行`：
 * 版本在前，读到的人先知道行号属于哪一份内容，再看是哪个文件的哪些行。旧侧追加行号
 * 来源说明。
 *
 * @param path - 文件路径，相对仓库根。
 * @param scope - 比较作用域。
 * @param range - 被评论的行。
 * @returns 一行定位文本。
 */
export function commentReference(path: string, scope: GitDiffScope, range: CommentRange): string {
	const lines = linesOfRange(range.startLine, range.endLine);
	const where = range.side === 'R' ? '' : t(` 旧侧{__p0__}`, { __p0__: sideNote(scope, range.side) });
	return t(`{__p0__} {__p1__} 第 {__p2__} 行{__p3__}`, { __p0__: scopeLabel(scope), __p1__: path, __p2__: lines, __p3__: where });
}

/**
 * 构造合并视图里的定位引用。
 *
 * 合并视图里两栏是**两份不同的内容**（当前更改与传入的更改），行号各按自己那份编号，
 * 因此必须写明是哪一栏，不能套用差异页的新侧 / 旧侧。
 *
 * @param path - 文件路径，相对仓库根。
 * @param side - `ours` 或 `theirs`。
 * @param startLine - 起始行号。
 * @param endLine - 结束行号。
 * @returns 可插入对话输入框的定位文本。
 */
export function formatMergeComment(path: string, side: 'ours' | 'theirs', startLine: number, endLine: number): string {
	const label = side === 'ours' ? t("当前更改") : t("传入的更改");
	return t(`合并冲突 {__p0__} {__p1__}第 {__p2__} 行（行号为该侧内容自身的行号）`, { __p0__: path, __p1__: label, __p2__: linesOfRange(startLine, endLine) });
}