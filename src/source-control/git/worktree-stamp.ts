/**
 * 工作区指纹：用 git 元数据文件的 stat 令牌判定工作区是否可能变化。
 *
 * `git status` 的输出由索引、HEAD 与配置决定；这些文件未变时，同一次快照仍可复用。
 * 指纹只是保守判据：拿不到布局或 stat 时返回 null，让调用方直接执行 git status。
 */
import { join } from 'node:path';
import { statAt } from '../runtime/host-runtime.js';
import { repoLayout } from './repo-facts.js';
import type { RepoLayout } from './repo-facts.js';

/** 一次工作区指纹：文件新鲜度令牌与大小的序列。 */
export type WorkingTreeStamp = string;

/** 参与指纹判定的文件路径（相对 git 目录）。 */
const GIT_DIR_FILES = ['index', 'HEAD', 'config', 'COMMIT_EDITMSG', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'] as const;

/** 参与指纹判定的文件路径（相对公共目录）。 */
const COMMON_DIR_FILES = ['config'] as const;

/**
 * 读取一个文件的类型、新鲜度令牌与大小；不存在时记空串。
 *
 * @param path - 绝对路径。
 * @returns 类型、令牌与大小组成的分段；无令牌时退回体积。
 */
export async function fileStampOf(path: string): Promise<string> {
	const info = await statAt(path);
	if (info === undefined) return '';
	const token = info.version === undefined ? `size:${String(info.size ?? '')}` : JSON.stringify(info.version);
	return `${info.type}:${token}:${String(info.size ?? '')}`;
}

/**
 * 计算一个仓库的工作区指纹。
 *
 * @param repo - 仓库路径。
 * @returns 指纹；仓库布局不可用时为 null。
 */
export async function workingTreeStamp(repo: string): Promise<WorkingTreeStamp | null> {
	const layout: RepoLayout | null = await repoLayout(repo);
	if (layout === null) return null;
	const parts: string[] = [];
	for (const file of GIT_DIR_FILES) parts.push(await fileStampOf(join(layout.gitDir, file)));
	for (const file of COMMON_DIR_FILES) {
		if (layout.commonDir !== layout.gitDir) parts.push(await fileStampOf(join(layout.commonDir, file)));
	}
	return parts.join('\x01');
}
