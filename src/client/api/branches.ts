/**
 * 分支与提交级操作：检出、创建、删除、重命名、合并、变基、拣选与重置。
 *
 * 本模块的命令失败一律由 {@link callApi} 抛出；调用方拿到的只有成功值。
 */
import type { RepoOperation } from '../../shared/repo-operation.ts';
import { callApi } from './http.ts';

/** 合并到选中分支的结果。 */
export interface MergeIntoBranchResult {
	/** 检出并合并后所在的分支名。 */
	readonly branchName: string;
	/** git 生成的初始合并提交信息；无待合并状态时为 null。 */
	readonly mergeMessage: string | null;
	/** 是否因冲突而停下。 */
	readonly conflicted: boolean;
}

/**
 * 检出指定分支。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 分支名。
 * @param remoteBranch - 新建并跟踪的远程分支；本地已有时传 null。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function checkoutBranch(cwd: string, branchName: string, remoteBranch: string | null = null): Promise<void> {
	await callApi(cwd, { command: 'checkoutBranch', branchName, remoteBranch });
}

/**
 * 从某提交创建分支。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 新分支名。
 * @param commitHash - 起点提交哈希。
 * @param checkout - 创建后是否检出。
 * @param force - 是否强制覆盖同名分支。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function createBranch(cwd: string, branchName: string, commitHash: string, checkout = true, force = false): Promise<void> {
	await callApi(cwd, { command: 'createBranch', branchName, commitHash, checkout, force });
}

/**
 * 删除本地分支。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 分支名。
 * @param forceDelete - 是否强制删除未合并分支。
 * @param deleteOnRemotes - 同时删除的远程分支名。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function deleteBranch(cwd: string, branchName: string, forceDelete = false, deleteOnRemotes: readonly string[] = []): Promise<void> {
	await callApi(cwd, { command: 'deleteBranch', branchName, forceDelete, deleteOnRemotes });
}

/**
 * 重命名分支。
 *
 * @param cwd - 会话工作区路径。
 * @param oldName - 原分支名。
 * @param newName - 新分支名。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function renameBranch(cwd: string, oldName: string, newName: string): Promise<void> {
	await callApi(cwd, { command: 'renameBranch', oldName, newName });
}

/**
 * 删除远程分支。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 远程分支短名（含远程前缀由 remote 拼接）。
 * @param remote - 远程名。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function deleteRemoteBranch(cwd: string, branchName: string, remote: string): Promise<void> {
	await callApi(cwd, { command: 'deleteRemoteBranch', branchName, remote });
}

/**
 * 把远程分支取到同名本地分支。
 *
 * @param cwd - 会话工作区路径。
 * @param remote - 远程名。
 * @param remoteBranch - 远程分支名。
 * @param localBranch - 本地分支名。
 * @param force - 是否强制覆盖本地分支。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function fetchIntoLocalBranch(cwd: string, remote: string, remoteBranch: string, localBranch: string, force = false): Promise<void> {
	await callApi(cwd, { command: 'fetchIntoLocalBranch', remote, remoteBranch, localBranch, force });
}

/**
 * 把远程分支拉入当前分支。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 远程分支名。
 * @param remote - 远程名。
 * @param createNewCommit - 是否生成合并提交。
 * @param squash - 是否压缩合并。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function pullBranch(cwd: string, branchName: string, remote: string, createNewCommit = false, squash = false): Promise<void> {
	await callApi(cwd, { command: 'pullBranch', branchName, remote, createNewCommit, squash });
}

/**
 * 检出指定提交（分离 HEAD）。
 *
 * @param cwd - 会话工作区路径。
 * @param commitHash - 提交哈希。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function checkoutCommit(cwd: string, commitHash: string): Promise<void> {
	await callApi(cwd, { command: 'checkoutCommit', commitHash });
}

/**
 * 把提交拣选到当前分支。
 *
 * @param cwd - 会话工作区路径。
 * @param commitHash - 提交哈希。
 * @param parentIndex - 合并提交要拣选的父提交序号；非合并提交传 -1。
 * @param recordOrigin - 是否在提交信息记录来源。
 * @param noCommit - 是否只应用改动不提交。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function cherrypickCommit(cwd: string, commitHash: string, parentIndex = -1, recordOrigin = false, noCommit = false): Promise<void> {
	await callApi(cwd, { command: 'cherrypickCommit', commitHash, parentIndex, recordOrigin, noCommit });
}

/**
 * 把当前分支重置到指定提交。
 *
 * @param cwd - 会话工作区路径。
 * @param commitHash - 目标提交哈希。
 * @param resetMode - 重置模式。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function resetToCommit(cwd: string, commitHash: string, resetMode = 'mixed'): Promise<void> {
	await callApi(cwd, { command: 'resetToCommit', commit: commitHash, resetMode });
}

/**
 * 在指定提交上生成还原提交。
 *
 * @param cwd - 会话工作区路径。
 * @param commitHash - 要还原的提交哈希。
 * @param parentIndex - 合并提交要还原的父提交序号；非合并提交传 -1。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function revertCommit(cwd: string, commitHash: string, parentIndex = -1): Promise<void> {
	await callApi(cwd, { command: 'revertCommit', commitHash, parentIndex });
}

/**
 * 把目标合并进当前分支。
 *
 * @param cwd - 会话工作区路径。
 * @param obj - 目标分支名或提交哈希。
 * @param createNewCommit - 是否生成合并提交。
 * @param squash - 是否压缩合并。
 * @param noCommit - 是否只应用改动不提交。
 * @param cancelKey - 可停止操作的停止键。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function merge(cwd: string, obj: string, createNewCommit = false, squash = false, noCommit = false, cancelKey = ''): Promise<void> {
	await callApi(cwd, { command: 'merge', obj, actionOn: 'Branch', createNewCommit, squash, noCommit, cancelKey });
}

/**
 * 中止进行中的操作，把工作区恢复到操作前。
 *
 * 已解决的冲突改动与拣选区间里尚未应用的那几条提交会一并丢弃，因此调用方先确认。
 *
 * @param cwd - 会话工作区路径。
 * @param operation - 要中止的操作。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function abortOperation(cwd: string, operation: RepoOperation): Promise<void> {
	await callApi(cwd, { command: 'abortOperation', operation });
}

/**
 * 检出选中分支，并把检出前的当前分支合并过去，停在未提交状态。
 *
 * 三种合并方式都停在待提交状态；冲突时同样保持待合并状态，`mergeMessage` 仍会给出
 * （`squash` 除外，它不写合并信息）。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 要检出并合并到的分支名。
 * @param commitHash - 该分支的尖端提交哈希；宿主据此校验合并目标。
 * @param message - 合并提交信息；空串表示使用 git 生成的初始信息。
 * @param mode - 合并方式：`default` 交给 git 决定是否快进，`no-ff` 强制建立合并提交，`squash` 压缩为一次待提交的改动。
 * @returns 分支名、初始合并信息与冲突标记。
 * @throws 被宿主拒绝或 git 失败时抛出 {@link ApiError}。
 */
export async function mergeIntoBranch(cwd: string, branchName: string, commitHash: string, message = '', mode = 'default'): Promise<MergeIntoBranchResult> {
	const payload = await callApi(cwd, { command: 'mergeIntoBranch', branchName, commitHash, message, mode });
	return {
		branchName: typeof payload.branchName === 'string' ? payload.branchName : branchName,
		mergeMessage: typeof payload.mergeMessage === 'string' ? payload.mergeMessage : null,
		conflicted: payload.conflicted === true,
	};
}

/**
 * 把当前分支变基到目标。
 *
 * @param cwd - 会话工作区路径。
 * @param obj - 目标分支名或提交哈希。
 * @param ignoreDate - 是否保留原提交时间。
 * @param interactive - 是否交互式变基。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function rebase(cwd: string, obj: string, ignoreDate = true, interactive = false): Promise<void> {
	await callApi(cwd, { command: 'rebase', obj, actionOn: 'Branch', ignoreDate, interactive });
}