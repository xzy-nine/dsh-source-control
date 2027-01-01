/**
 * 统一差异（unified diff）的 hunk 解析：把 git 的输出切成逐块内容与行号区间。
 *
 * 差异视图按 hunk 逐块渲染，不把整份文件交给前端本地算 diff：
 * 本地 diff 在改动量超过搜索上限时会退化成整文件「全删全加」。
 * 输出形状与 DSH 的 WorkspaceDiffHunk 一致，供复制来的 FileDiff 直接使用。
 *
 * 解析委托给 `parse-diff`，这里只做输出形状与无换行标记过滤的适配。
 */
import parseDiff from 'parse-diff';

/** 一个 hunk：两侧行号区间与带 `+`/`-`/空格前缀的行。 */
export interface DiffHunkText {
	/** 旧侧起始行号（从 1 开始）。 */
	readonly oldStart: number;
	/** 旧侧行数。 */
	readonly oldLines: number;
	/** 新侧起始行号（从 1 开始）。 */
	readonly newStart: number;
	/** 新侧行数。 */
	readonly newLines: number;
	/** 行内容，首字符是 `+`、`-` 或空格。 */
	readonly lines: string[];
}

/**
 * 解析统一差异为逐块内容。
 *
 * 只读取 hunk：文件头（`diff --git`、`---`、`+++`、`index` 等）在首个 `@@` 之前一律跳过；
 * `\ No newline at end of file` 不进入任何一行。二进制差异没有 hunk，返回空数组。
 *
 * @param diffText - `git diff --no-color` 的输出。
 * @returns 逐块内容，按出现顺序。
 */
export function parseUnifiedDiffHunks(diffText: string): DiffHunkText[] {
	const hunks: DiffHunkText[] = [];
	for (const file of parseDiff(diffText)) {
		for (const chunk of file.chunks) {
			const lines: string[] = [];
			for (const change of chunk.changes) {
				if (change.content.startsWith('\\')) continue;
				lines.push(change.content);
			}
			hunks.push({
				...rangeOfChunk(chunk), lines,
			});
		}
	}
	return hunks;
}

/** 取 `parse-diff` 块的行号区间。 */
function rangeOfChunk(chunk: { oldStart: number; oldLines: number; newStart: number; newLines: number }) {
	return { oldStart: chunk.oldStart, oldLines: chunk.oldLines, newStart: chunk.newStart, newLines: chunk.newLines };
}
