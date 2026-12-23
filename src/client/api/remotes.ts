/**
 * 远程仓库与仓库配置：抓取、推送、远程增删改、用户身份与配置归档导出。
 *
 * 命令失败一律由 {@link callApi} 抛出；本模块只处理成功值。
 */
import { callApi } from './http.ts';

/**
 * 抓取远端引用。
 *
 * 给出 `branch` 时只抓该远程上的这一个分支：抓整个远程会把它名下所有分支的缺失对象
 * 一并下载，另起一个分支全在本地没有的远程时一次就是整包传输。
 *
 * @param cwd - 会话工作区路径。
 * @param name - 远程名；null 表示全部远程。
 * @param prune - 是否修剪已删除的远程分支。
 * @param pruneTags - 是否修剪远程标签。
 * @param branch - 该远程上的分支名；给出时只抓这一个，此时 `name` 必填且两个清理选项须为 false。
 * @param cancelKey - 可停止操作的停止键。
 * @returns 引用是否发生变化；无变化时调用方不必重取。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function fetchRepo(cwd: string, name: string | null, prune = false, pruneTags = false, branch: string | null = null, cancelKey = ''): Promise<boolean> {
	const payload = await callApi(cwd, { command: 'fetch', name, prune, pruneTags, branch, cancelKey });
	// 宿主编比较了抓取前后的引用：无变化时重取一遍拿到的还是旧数据。
	return payload.changed === true;
}

/**
 * 推送分支。
 *
 * 逐条远程的失败由 {@link callApi} 收集后抛出，调用方拿到的是整体成功。
 *
 * @param cwd - 会话工作区路径。
 * @param branchName - 要推送的分支名。
 * @param remotes - 目标远程仓库；空数组表示不推送。
 * @param skipHooks - 是否跳过推送钩子（`--no-verify`）。
 * @param mode - 推送模式：空串为普通推送，`force` 覆盖远程分支。
 * @throws 任一远程失败时抛出 {@link ApiError}。
 */
export async function pushBranch(
	cwd: string,
	branchName: string,
	remotes: readonly string[],
	skipHooks = false,
	mode: '' | 'force' | 'force-with-lease' = '',
): Promise<void> {
	await callApi(cwd, { command: 'pushBranch', branchName, remotes, setUpstream: true, mode, skipHooks });
}

/** {@link pushUpstream} 的选项。 */
export interface PushUpstreamOptions {
	/** 是否跳过推送钩子（`--no-verify`）。 */
	readonly skipHooks?: boolean;
	/** 可停止操作的停止键；省略时不登记。 */
	readonly cancelKey?: string;
	/** 显式推送目标；省略时交给 git 按上游配置决定。 */
	readonly target?: { readonly remote: string; readonly branch: string } | null;
}

/**
 * 把当前分支推送到其上游。
 *
 * 不带目标时执行 `git push`，推送去向由 git 按分支的上游配置决定。
 *
 * @param cwd - 会话工作区路径。
 * @param options - 见 {@link PushUpstreamOptions}。
 * @throws 推送失败时抛出 {@link ApiError}；失败文本仍由调用方按 git 措辞改写展示。
 */
export async function pushUpstream(cwd: string, options: PushUpstreamOptions = {}): Promise<void> {
	const { skipHooks = false, cancelKey = '', target = null } = options;
	await callApi(cwd, {
		command: 'pushUpstream', skipHooks, cancelKey,
		...(target === null ? {} : { remote: target.remote, branch: target.branch }),
	});
}

/**
 * 读取仓库配置（远程、issue 链接等）。
 *
 * @param cwd - 会话工作区路径。
 * @param remotes - 远程名列表。
 * @returns 配置数据。
 * @throws 读取失败时抛出 {@link ApiError}。
 */
export async function loadConfig(cwd: string, remotes: readonly string[]): Promise<Record<string, unknown>> {
	return callApi(cwd, { command: 'loadConfig', remotes });
}

/**
 * 删除远程。
 *
 * @param cwd - 会话工作区路径。
 * @param name - 远程名。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function deleteRemote(cwd: string, name: string): Promise<void> {
	await callApi(cwd, { command: 'deleteRemote', name });
}

/**
 * 编辑 git 用户身份（user.name 与 user.email）。
 *
 * @param cwd - 会话工作区路径。
 * @param name - 用户名。
 * @param email - 邮箱。
 * @param location - 写入位置。
 * @param deleteLocalName - 是否同时删除本地 user.name 覆盖。
 * @param deleteLocalEmail - 是否同时删除本地 user.email 覆盖。
 * @throws 任一条写入失败时抛出 {@link ApiError}，错误文本汇总各条原因。
 */
export async function editUserDetails(cwd: string, name: string, email: string, location: string, deleteLocalName: boolean, deleteLocalEmail: boolean): Promise<void> {
	await callApi(cwd, { command: 'editUserDetails', name, email, location, deleteLocalName, deleteLocalEmail });
}

/**
 * 删除 git 用户身份。
 *
 * @param cwd - 会话工作区路径。
 * @param name - 是否删除 user.name。
 * @param email - 是否删除 user.email。
 * @param location - 删除位置。
 * @throws 任一条删除失败时抛出 {@link ApiError}，错误文本汇总各条原因。
 */
export async function deleteUserDetails(cwd: string, name: boolean, email: boolean, location: string): Promise<void> {
	await callApi(cwd, { command: 'deleteUserDetails', name, email, location });
}

/**
 * 添加远程仓库。
 *
 * @param cwd - 会话工作区路径。
 * @param name - 远程名。
 * @param url - 抓取 URL。
 * @param pushUrl - 推送 URL；与抓取 URL 相同时传 null。
 * @param fetch - 添加后是否立即抓取。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function addRemote(cwd: string, name: string, url: string, pushUrl: string | null = null, fetch = false): Promise<void> {
	await callApi(cwd, { command: 'addRemote', name, url, pushUrl, fetch });
}

/**
 * 编辑远程仓库（名称、URL、推送 URL）。
 *
 * @param cwd - 会话工作区路径。
 * @param nameOld - 原远程名。
 * @param nameNew - 新远程名。
 * @param urlOld - 原 URL。
 * @param urlNew - 新 URL。
 * @param pushUrlOld - 原推送 URL。
 * @param pushUrlNew - 新推送 URL。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function editRemote(cwd: string, nameOld: string, nameNew: string, urlOld: string | null, urlNew: string | null, pushUrlOld: string | null, pushUrlNew: string | null): Promise<void> {
	await callApi(cwd, { command: 'editRemote', nameOld, nameNew, urlOld, urlNew, pushUrlOld, pushUrlNew });
}

/**
 * 创建归档（zip/tar/tar.gz）。
 *
 * @param cwd - 会话工作区路径。
 * @param ref - 归档起点（分支名、标签名或提交哈希）。
 * @param format - 归档格式：`zip`、`tar` 或 `tgz`。
 * @param outputPath - 归档输出路径（绝对路径）。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function createArchive(cwd: string, ref: string, format: string, outputPath: string): Promise<void> {
	await callApi(cwd, { command: 'createArchive', ref, format, outputPath });
}

/**
 * 停止一次可停止的操作。
 *
 * 宿主按停止键整组终止该操作起的 git 子进程，等待方随即得到失败结果；已经结束的操作
 * 返回 0，属正常情况。
 *
 * @param cwd - 会话工作区路径。
 * @param key - 停止键。
 * @returns 实际终止的子进程数。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function cancelOperation(cwd: string, key: string): Promise<number> {
	const payload = await callApi(cwd, { command: 'cancelOperation', key });
	const stopped = payload.stopped;
	return typeof stopped === 'number' ? stopped : 0;
}

/**
 * 导出仓库配置为 JSON。
 *
 * @param cwd - 会话工作区路径。
 * @returns 仓库配置对象。
 * @throws 命令失败时抛出 {@link ApiError}。
 */
export async function exportRepoConfig(cwd: string): Promise<Record<string, unknown> | null> {
	const payload = await callApi(cwd, { command: 'exportRepoConfig' });
	return (payload.config ?? null) as Record<string, unknown> | null;
}
