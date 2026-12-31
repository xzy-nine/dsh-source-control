/**
 * 补丁块的切分与按块重放：分段暂存、取消暂存与冲突分段取一侧都建立在它上面。
 *
 * `git diff` 的一份补丁由文件头与若干 `@@` 块组成。把某一块单独交回 git
 * （`git apply --cached` 暂存、`--cached -R` 取消暂存）就能只动这一块，
 * 不必整文件进出索引。输入输出都是文本，不调用 git。
 *
 * 块头、块数与行号由 `parse-diff` 解析校验；块体原文仍按原始文本切片，
 * 因为重放要求字节级原文（`parse-diff` 不保留原始行尾与无换行标记）。
 */
import parseDiff from 'parse-diff';

/** 一块差异的两侧行号区间。 */
export interface HunkRange {
	/** 旧侧起始行号。 */
	readonly oldStart: number;
	/** 旧侧行数。 */
	readonly oldLines: number;
	/** 新侧起始行号。 */
	readonly newStart: number;
	/** 新侧行数。 */
	readonly newLines: number;
}

/** 一个补丁块：`@@` 头与其后的行。 */
export interface PatchHunk extends HunkRange {
	/** 块在整个补丁里的下标，从 0 开始。 */
	readonly index: number;
	/** `@@ -a,b +c,d @@` 头，含行尾换行。 */
	readonly header: string;
	/** 块体，每行以空格、`+` 或 `-` 开头；末行保证带换行。 */
	readonly body: string;
}

/** 一份切开的补丁：文件头与各块。 */
export interface ParsedPatch {
	/** `diff --git` 起、首个 `@@` 前的全部行；末尾带换行。 */
	readonly header: string;
	/** 各块，按出现顺序。 */
	readonly hunks: readonly PatchHunk[];
}

/**
 * 把一份补丁按块切开。
 *
 * 没有 `@@`（二进制差异、纯模式改动、改名）时返回空块表，块级操作对它们无从下手；
 * 二进制文件的行首没有 `@@`，正好落在这里。
 *
 * @param diffText - `git diff --no-color` 的输出。
 * @returns 文件头与各块；不含 hunk 时 `hunks` 为空。
 */
export function parsePatch(diffText: string): ParsedPatch {
	const first = diffText.search(/^@@/m);
	if (first < 0) return { header: diffText, hunks: [] };
	const header = diffText.slice(0, first);
	const parts = diffText.slice(first).split(/^(?=@@)/m);
	const parsed = parseDiff(diffText).flatMap((file) => file.chunks);
	const hunks: PatchHunk[] = [];
	let chunkIndex = 0;
	for (const [index, part] of parts.entries()) {
		if (!part.startsWith('@@')) continue;
		const newline = part.indexOf('\n');
		if (newline < 0) continue;
		const head = part.slice(0, newline);
		const chunk = parsed.at(chunkIndex);
		if (chunk === undefined || chunk.content.replace(/\r$/, '') !== head) continue;
		chunkIndex += 1;
		hunks.push({
			index,
			header: head + '\n',
			// git 要求补丁以换行结束：缺它时整份补丁被判成 corrupt。
			body: part.slice(newline + 1).replace(/\n*$/, '\n'),
			...rangeOf(chunk),
		});
	}
	return { header, hunks };
}

/**
 * 按块下标重放出一份可交给 `git apply` 的补丁。
 *
 * @param patch - 已切开的补丁。
 * @param indexes - 要保留的块下标。
 * @returns 补丁文本；`indexes` 为空时为空串。
 */
export function patchOf(patch: ParsedPatch, indexes: readonly number[]): string {
	const picked = new Set(indexes);
	const kept = patch.hunks.filter((hunk) => picked.has(hunk.index));
	if (kept.length === 0) return '';
	return patch.header + kept.map((hunk) => hunk.header + hunk.body).join('');
}

/**
 * 取一个补丁块的范围内字段。
 *
 * 两块视图（客户端分段暂存与宿主的块列表）都只需要这四个字段，投影只写这一处。
 *
 * @param hunk - 补丁块。
 * @returns 两侧行号区间。
 */
export function rangeOf(hunk: HunkRange): HunkRange {
	const { oldStart, oldLines, newStart, newLines } = hunk;
	return { oldStart, oldLines, newStart, newLines };
}
