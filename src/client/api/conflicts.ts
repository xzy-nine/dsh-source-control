/**
 * 冲突条目的解决命令客户端。
 *
 * 宿主按路径逐个处置，单条失败只回投原因，因此逐条失败是本命令结果的一部分：
 * 变更区据此只移除真正解决的条目，失败原因由面板汇总提示。
 */
import { callApi } from './http.ts';
import { stringListOf } from '../../shared/record-list.ts';
import type { ConflictAction, ConflictReport } from '../shared/types.ts';

/**
 * 对一批未合并路径执行解决动作。
 *
 * @param repo - 仓库路径。
 * @param paths - 文件路径，相对仓库根。
 * @param action - 解决动作。
 * @returns 已处置的路径与失败原因。
 * @throws 命令级失败时抛出 {@link ApiError}；逐条失败留在返回值里，不抛。
 */
export async function resolveConflict(repo: string, paths: readonly string[], action: ConflictAction): Promise<ConflictReport> {
	const payload = await callApi(repo, { command: 'resolveConflict', paths, action }, undefined, { partialErrors: true });
	return { resolved: stringListOf(payload.resolved), errors: stringListOf(payload.errors) };
}
