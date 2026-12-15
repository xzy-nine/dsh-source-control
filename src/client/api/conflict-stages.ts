/**
 * 冲突条目的阶段查询客户端。
 *
 * 阶段决定某一侧是否还有内容（`采用我方/采用对方` 是否成立），宿主一次取回整批，
 * 变更区把结果按路径存进一个 Map。
 */
import { callApi } from './http.ts';
import { recordListOf } from '../../shared/record-list.ts';
import type { ConflictStages } from '../shared/types.ts';
import { t } from '../i18n.ts';

/**
 * 一批路径的阶段。
 *
 * @param repo - 仓库路径。
 * @param paths - 文件路径，相对仓库根。
 * @returns 路径到阶段的映射；未合并条目之外的路径不含在内。
 */
export async function loadConflictStagesOf(repo: string, paths: readonly string[]): Promise<ReadonlyMap<string, ConflictStages>> {
	const payload = await callApi(repo, { command: 'conflictStages', paths });
	const out = new Map<string, ConflictStages>();
	for (const record of recordListOf(payload.stages)) {
		if (typeof record.path !== 'string') continue;
		out.set(record.path, {
			base: record.base === true,
			ours: record.ours === true,
			theirs: record.theirs === true,
		});
	}
	return out;
}

/** 解决动作的展示文案：保存源文案，读取时按当前语言翻译。 */
export const CONFLICT_ACTION_TEXT = {
	get ours() { return t("采用我方版本"); },
	get theirs() { return t("采用对方版本"); },
	get delete() { return t("删除文件"); },
	get markResolved() { return t("标记为已解决"); },
	get restoreMarkers() { return t("重新生成冲突标记"); },
};
