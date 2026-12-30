/**
 * DSH 版源代码管理的 git 操作层：分支、标签、远程、贮藏、合并、变基与配置等写操作。
 *
 * 每个导出函数以数组参数跑一次或多次 git，返回 `ErrorInfo`：成功为 null，失败为 git 的
 * stderr 文本。多步操作按顺序执行，任一步失败即返回该步错误并停止后续步骤。
 */
import fs from 'node:fs/promises';
import nodePath from 'node:path';
import { homedir } from 'node:os';
import type { ConfigLocation, ErrorInfo, PushMode, ResetMode } from './git-types.js';
import type { GitResult } from '../git-exec.js';
import { upstreamShortName } from './git-parse.js';
import { runGit } from '../git-exec.js';
import { isShallowClone } from './worktree-branches.js';
import { errorText } from '../../shared/error-text.js';
import type { RepoOperation } from '../../shared/repo-operation.js';

/**
 * 把 `<远程>/<分支>` 短名写成完整的远程跟踪引用。
 *
 * @param remoteBranch - 远程分支短名。
 * @returns 完整引用名；名字不含斜杠时原样返回，交给 git 自行判定。
 */
function remoteTrackingRefOf(remoteBranch: string): string {
	const at = remoteBranch.indexOf('/');
	if (at <= 0 || at === remoteBranch.length - 1) return remoteBranch;
	return 'refs/remotes/' + remoteBranch;
}

/**
 * 去掉文本末尾的换行符。
 *
 * @param text - 待处理文本。
 * @returns 去掉末尾换行后的文本。
 */
function stripTrailingNewlines(text: string): string {
	return text.replace(/[\r\n]+$/, '');
}

/**
 * 跑一次 git，并把非零退出码转成错误文本。
 *
 * @param args - 参数数组，按原样传给 git。
 * @param cwd - 工作目录，必须是仓库或其子目录；全局配置写入时为用户主目录。
 * @param options - 透传给执行层的选项；全局配置写入带 `globalConfigWrite` 与 `quietWrite`。
 * @returns 成功为 null；失败为 stderr 文本（去掉末尾换行），stderr 为空时退回 stdout，两者皆空时返回通用失败文本。
 */
async function gitErrorInfo(args: readonly string[], cwd: string, options: { readonly quietWrite?: boolean; readonly cancelKey?: string; readonly globalConfigWrite?: boolean } = {}): Promise<ErrorInfo> {
	let result: GitResult;
	try {
		result = await runGit(args, cwd, options);
	} catch (error) {
		return errorText(error);
	}
	if (result.code === 0) return null;
	const stderr = stripTrailingNewlines(result.stderr);
	if (stderr !== '') return stderr;
	const stdout = stripTrailingNewlines(result.stdout);
	return stdout !== '' ? stdout : `git ${args[0] ?? ''} 执行失败`;
}

/**
 * 贮藏应用时是否恢复暂存状态的参数。
 *
 * @param reinstateIndex - 是否恢复暂存状态。
 * @returns 要追加的参数。
 */
function indexFlags(reinstateIndex: boolean): string[] {
	return reinstateIndex ? ['--index'] : [];
}

/**
 * 合并提交要沿用的父提交序号参数。
 *
 * @param parentIndex - 父提交序号；非合并提交传不大于 0 的值。
 * @returns 要追加的参数。
 */
function parentFlags(parentIndex: number): string[] {
	return parentIndex > 0 ? ['-m', parentIndex.toString()] : [];
}

/**
 * 合并与拉取的压缩方式参数：压缩合并优先于合并提交。
 *
 * 两者互斥：`--squash` 让 git 跳过合并提交，`--no-ff` 随之失效。
 *
 * @param createNewCommit - 是否使用 `--no-ff`。
 * @param squash - 是否使用 `--squash`。
 * @returns 要追加的参数。
 */
function squashFlags(createNewCommit: boolean, squash: boolean): string[] {
	if (squash) return ['--squash'];
	return createNewCommit ? ['--no-ff'] : [];
}

/**
 * 依次向各远程推送，遇到首个错误即停。
 *
 * 调用方只给出推单个远程的实现，停止条件在此处。
 *
 * @param remotes - 目标远程名列表。
 * @param pushOne - 推送到单个远程的实现。
 * @returns 各远程的结果错误，按尝试顺序；无错误时为空数组。
 */
async function pushEveryRemote(remotes: readonly string[], pushOne: (remote: string) => Promise<ErrorInfo>): Promise<ErrorInfo[]> {
	const results: ErrorInfo[] = [];
	for (const remote of remotes) {
		const result = await pushOne(remote);
		results.push(result);
		if (result !== null) break;
	}
	return results;
}

/**
 * 列出包含指定提交的远程仓库。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希。
 * @param knownRemotes - 待判定的远程名。
 * @returns 至少有一个远程分支包含该提交的远程名；命令失败时返回 `knownRemotes`。
 */
async function remotesContainingCommit(repo: string, commitHash: string, knownRemotes: readonly string[]): Promise<readonly string[]> {
	const result = await runGit(['branch', '-r', '--contains=' + commitHash], repo).catch(() => null);
	if (result === null || result.code !== 0) return knownRemotes;
	const branchNames = result.stdout.split(/\r?\n/)
		.filter((line) => line.length > 2)
		.map((line) => line.substring(2).split(' -> ')[0]);
	return knownRemotes.filter((remote) => branchNames.some((branchName) => branchName.startsWith(remote + '/')));
}

/**
 * 暂存区有改动时提交压缩合并的结果。
 *
 * `git diff --cached --quiet` 以退出码 0 表示无暂存改动、1 表示有改动。
 *
 * @param repo - 仓库路径。
 * @param obj - 被合并进当前分支的对象。
 * @param actionOn - 合并对象类型，小写后写入提交信息。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
async function commitSquashIfStagedChangesExist(repo: string, obj: string, actionOn: string): Promise<ErrorInfo> {
	let code: number;
	try {
		code = (await runGit(['diff', '--cached', '--quiet'], repo)).code;
	} catch (error) {
		return errorText(error);
	}
	if (code !== 1) return null;
	return gitErrorInfo(['commit', '-m', `Merge ${actionOn.toLowerCase()} '${obj}'`], repo);
}

/**
 * 添加一个远程仓库。
 *
 * @param repo - 仓库路径。
 * @param name - 远程名。
 * @param url - 抓取 URL。
 * @param pushUrl - 推送 URL；null 表示与抓取 URL 相同。
 * @param fetch - 添加后是否立即抓取该远程。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function addRemote(repo: string, name: string, url: string, pushUrl: string | null, fetch: boolean): Promise<ErrorInfo> {
	const addError = await gitErrorInfo(['remote', 'add', name, url], repo);
	if (addError !== null) return addError;

	if (pushUrl !== null) {
		const pushUrlError = await gitErrorInfo(['remote', 'set-url', name, '--push', pushUrl], repo);
		if (pushUrlError !== null) return pushUrlError;
	}

	return fetch ? fetchRemote(repo, name, false, false, false, '') : null;
}

/**
 * 删除一个远程仓库。
 *
 * @param repo - 仓库路径。
 * @param name - 远程名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function deleteRemote(repo: string, name: string): Promise<ErrorInfo> {
	return gitErrorInfo(['remote', 'remove', name], repo);
}

/**
 * 编辑一个远程仓库的名称、抓取 URL 与推送 URL。
 *
 * 名称变化时先改名，其后各步以新名称寻址；URL 仅在新旧取值不同时下发。
 *
 * @param repo - 仓库路径。
 * @param nameOld - 原远程名。
 * @param nameNew - 新远程名。
 * @param urlOld - 原抓取 URL；null 表示此前未单独配置。
 * @param urlNew - 新抓取 URL；null 表示删除该配置。
 * @param pushUrlOld - 原推送 URL；null 表示此前未单独配置。
 * @param pushUrlNew - 新推送 URL；null 表示删除该配置。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function editRemote(repo: string, nameOld: string, nameNew: string, urlOld: string | null, urlNew: string | null, pushUrlOld: string | null, pushUrlNew: string | null): Promise<ErrorInfo> {
	if (nameOld !== nameNew) {
		const renameError = await gitErrorInfo(['remote', 'rename', nameOld, nameNew], repo);
		if (renameError !== null) return renameError;
	}

	if (urlOld !== urlNew) {
		const args = ['remote', 'set-url', nameNew];
		if (urlNew === null) args.push('--delete', urlOld as string);
		else if (urlOld === null) args.push('--add', urlNew);
		else args.push(urlNew, urlOld);

		const urlError = await gitErrorInfo(args, repo);
		if (urlError !== null) return urlError;
	}

	if (pushUrlOld !== pushUrlNew) {
		const args = ['remote', 'set-url', '--push', nameNew];
		if (pushUrlNew === null) args.push('--delete', pushUrlOld as string);
		else if (pushUrlOld === null) args.push('--add', pushUrlNew);
		else args.push(pushUrlNew, pushUrlOld);

		const pushUrlError = await gitErrorInfo(args, repo);
		if (pushUrlError !== null) return pushUrlError;
	}

	return null;
}

/**
 * 清理一个远程仓库中已删除的远程分支引用。
 *
 * @param repo - 仓库路径。
 * @param name - 远程名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function pruneRemote(repo: string, name: string): Promise<ErrorInfo> {
	return gitErrorInfo(['remote', 'prune', name], repo);
}

/**
 * 在指定提交上添加标签。
 *
 * @param repo - 仓库路径。
 * @param tagName - 标签名。
 * @param commitHash - 标签指向的提交哈希。
 * @param type - 标签类型；0 为轻量标签，其余为附注标签。
 * @param message - 附注标签的信息。
 * @param force - 是否覆盖同名标签。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function addTag(repo: string, tagName: string, commitHash: string, type: number, message: string, force: boolean): Promise<ErrorInfo> {
	const args = ['tag'];
	if (force) args.push('-f');
	if (type === 0) args.push(tagName);
	else args.push('-a', tagName, '-m', message);
	args.push(commitHash);
	return gitErrorInfo(args, repo);
}

/**
 * 删除标签，可同时删除远程上的同名标签。
 *
 * @param repo - 仓库路径。
 * @param tagName - 标签名。
 * @param deleteOnRemote - 同时删除标签的远程名；null 表示只删本地。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function deleteTag(repo: string, tagName: string, deleteOnRemote: string | null): Promise<ErrorInfo> {
	if (deleteOnRemote !== null) {
		const remoteError = await gitErrorInfo(['push', deleteOnRemote, '--delete', tagName], repo);
		if (remoteError !== null) return remoteError;
	}
	return gitErrorInfo(['tag', '-d', tagName], repo);
}

/**
 * 抓取实现；`addRemote` 的同名布尔参数会遮蔽导出的 `fetch`，故单独实现。
 *
 * @param repo - 仓库路径。
 * @param remote - 要抓取的远程名；null 表示全部远程。
 * @param prune - 是否清理已删除的远程分支。
 * @param pruneTags - 是否清理已删除的远程标签；为真时要求 `prune` 也为真。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
async function fetchRemote(repo: string, remote: string | null, prune: boolean, pruneTags: boolean, quiet: boolean, cancelKey: string): Promise<ErrorInfo> {
	if (pruneTags && !prune) {
		return '要清理标签，从' + (remote !== null ? '某个远程仓库' : '远程仓库') + '抓取时也必须同时启用清理。';
	}

	const args = ['fetch', remote === null ? '--all' : remote];
	if (prune) args.push('--prune');
	if (pruneTags) args.push('--prune-tags');
	args.push('--recurse-submodules=on-demand');
	return gitErrorInfo(args, repo, { quietWrite: quiet, cancelKey });
}

/**
 * 抓取远程仓库。
 *
 * @param repo - 仓库路径。
 * @param remote - 要抓取的远程名；null 表示全部远程。
 * @param prune - 是否清理已删除的远程分支。
 * @param pruneTags - 是否清理已删除的远程标签；为真时要求 `prune` 也为真。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function fetch(repo: string, remote: string | null, prune: boolean, pruneTags: boolean, quiet = false, cancelKey = ''): Promise<ErrorInfo> {
	return fetchRemote(repo, remote, prune, pruneTags, quiet, cancelKey);
}

/**
 * 只抓取某个远程上的一个分支。
 *
 * 抓取整个远程会把它名下所有分支的缺失对象一并下载：另起的一个远程若分支全在本地没有，
 * 一次抓取即整包传输，耗时可达数分钟并卡住整条抓取链。只需要当前分支的上游时用本函数，
 * 传输量按该分支的新提交计。
 *
 * 同时把远端该分支的最新提交写入它的远程跟踪引用：领先/落后计算与合并都读这条引用。
 *
 * @param repo - 仓库路径。
 * @param remote - 远程名。
 * @param branch - 该远程上的分支名。
 * @param quiet - 为 true 时按静默写操作执行。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function fetchRemoteBranch(repo: string, remote: string, branch: string, quiet = false, cancelKey = ''): Promise<ErrorInfo> {
	/*
	 * 显式写出去向：短名抓取是否更新远程跟踪引用取决于该远程的 refspec 配置，
	 * 单分支克隆留下的写法下不会更新，领先/落后计算与合并就拿不到新提交。
	 * 信源限定在 refs/heads 之下，同名标签不会参与匹配。
	 */
	const refspec = 'refs/heads/' + branch + ':refs/remotes/' + remote + '/' + branch;
	return gitErrorInfo(['fetch', remote, refspec, '--recurse-submodules=on-demand'], repo, { quietWrite: quiet, cancelKey });
}

/**
 * 恢复完整历史：把一次浅克隆补成完整仓库。
 *
 * 浅克隆由三处设置共同截断，恢复时逐项回退：
 * - 公共目录下的 `shallow` 文件记录被截断的历史起点，由 `fetch --unshallow` 从远端取回缺失的历史块；
 * - remote 的 refspec 决定抓哪些分支，`--single-branch` 留下的写法只含一条，需还原成全部远程分支；
 * - `remote.<name>.tagopt` 决定是否跟随标签，`--no-tags` 留下的取值要清掉，否则抓取仍不跟随标签。
 *
 * 一次 `--unshallow` 即补完所有远程共用的历史，因此只有第一个远程需要它；其余远程补一次普通抓取
 * 把分支与标签取回。任一步失败即返回该步错误，之前已完成的步骤保留，重试时按当前状态继续。
 *
 * @param repo - 仓库路径。
 * @param remotes - 要恢复的远程名；没有远程时历史无从取回。
 * @returns 成功为 null；失败为 git 的 stderr 文本，远程缺失时为自己的说明。
 */
export async function restoreFullHistory(repo: string, remotes: readonly string[]): Promise<ErrorInfo> {
	/*
	 * 没有远程时 `git fetch --unshallow` 以退出码 0 结束却不改动任何东西：截断的历史块本地无从补全，
	 * 因此如实报告，不让界面给出「已恢复」的假结论。
	 */
	if (remotes.length === 0) return '该仓库没有远程仓库，浅克隆截断的历史只能从远端取回。';
	/*
	 * 判断是否需要 `--unshallow` 取决于仓库当前状态而不是调用次数：已经完整的仓库再跑它会得到
	 * `--unshallow on a complete repository`，而入口在恢复成功前一直可见，重复点按因此必须走普通抓取。
	 */
	let complete = !(await isShallowClone(repo));
	for (const remote of remotes) {
		const tracked = await trackAllBranchesOf(repo, remote);
		if (tracked !== null) return tracked;
		const tags = await followTagsOf(repo, remote);
		if (tags !== null) return tags;
		const args = complete ? ['fetch', '--tags', remote] : ['fetch', '--unshallow', '--tags', remote];
		const error = await gitErrorInfo(args, repo);
		if (error !== null) return error;
		complete = true;
	}
	return null;
}

/**
 * 把一个远程的抓取范围还原成全部分支。
 *
 * 只在这一项确实被收窄时才改配置：已经跟踪全部分支的远程不留改动，避免改写用户自己的 refspec。
 *
 * @param repo - 仓库路径。
 * @param remote - 远程名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
async function trackAllBranchesOf(repo: string, remote: string): Promise<ErrorInfo> {
	const result = await runGit(['config', '--get-all', `remote.${remote}.fetch`], repo);
	if (result.code !== 0) return null;
	const spec = `refs/heads/*:refs/remotes/${remote}/*`;
	if (result.stdout.split(/\r?\n/).some((line) => line.replace(/^\+/, '').trim() === spec)) return null;
	return gitErrorInfo(['remote', 'set-branches', remote, '*'], repo);
}

/**
 * 让一个远程恢复标签跟随。
 *
 * `--no-tags` 由 `remote.<name>.tagopt` 记录；未配置该项的远程本就跟随标签，不动它。
 *
 * @param repo - 仓库路径。
 * @param remote - 远程名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
async function followTagsOf(repo: string, remote: string): Promise<ErrorInfo> {
	const result = await runGit(['config', '--get', `remote.${remote}.tagopt`], repo);
	if (result.code !== 0 || result.stdout.trim() !== '--no-tags') return null;
	return gitErrorInfo(['config', '--unset-all', `remote.${remote}.tagopt`], repo);
}

/**
 * 把分支推送到一个远程仓库。
 *
 * @param repo - 仓库路径。
 * @param branchName - 分支名。
 * @param remote - 目标远程名。
 * @param setUpstream - 是否设置上游分支。
 * @param mode - 推送模式；空串表示普通推送。
 * @param skipHooks - 是否跳过推送钩子（`--no-verify`）。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function pushBranch(repo: string, branchName: string, remote: string, setUpstream: boolean, mode: PushMode, skipHooks = false): Promise<ErrorInfo> {
	const args = ['push', remote, branchName];
	if (setUpstream) args.push('--set-upstream');
	if (mode !== '') args.push('--' + mode);
	if (skipHooks) args.push('--no-verify');
	return gitErrorInfo(args, repo);
}

/**
 * 把当前分支推送到其上游。
 *
 * 不给目标时执行不带参数的 `git push`：由 git 按 `push.default` 与分支的上游配置决定去向，
 * 当前分支没有上游时 git 会给出提示性错误。给了目标则按它显式推送。
 *
 * @param repo - 仓库路径。
 * @param skipHooks - 是否跳过推送钩子（`--no-verify`）。
 * @param cancelKey - 停止键。
 * @param target - 显式推送目标；省略时交给 git 按上游配置决定。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function pushUpstream(repo: string, skipHooks = false, cancelKey = '', target: { readonly remote: string; readonly branch: string } | null = null): Promise<ErrorInfo> {
	/*
	 * 给出目标时按 `<远程> <本地分支>:<远程分支>` 推送，而不是只写远程名。
	 *
	 * 不带 refspec 的推送由 `push.default` 决定去向：上游远程分支与本地分支不同名时
	 * （`branch.<名字>.merge` 指向别的名字），`simple` 会直接拒绝；显式写出两侧名字
	 * 让推送按上游实际绑定的分支走。
	 */
	const args = ['push'];
	if (target !== null) args.push(target.remote);
	if (skipHooks) args.push('--no-verify');
	if (target === null) return gitErrorInfo(args, repo, { cancelKey });
	return gitErrorInfo([...args, `HEAD:${target.branch}`], repo, { cancelKey });
}

/**
 * 把分支依次推送到多个远程仓库。
 *
 * @param repo - 仓库路径。
 * @param branchName - 分支名。
 * @param remotes - 目标远程名列表。
 * @param setUpstream - 是否设置上游分支。
 * @param mode - 推送模式；空串表示普通推送。
 * @param skipHooks - 是否跳过推送钩子（`--no-verify`）。
 * @returns 各远程的结果错误；无错误时为空数组，首个错误处停止推送。
 */
export async function pushBranchToMultipleRemotes(repo: string, branchName: string, remotes: readonly string[], setUpstream: boolean, mode: PushMode, skipHooks = false): Promise<ErrorInfo[]> {
	if (remotes.length === 0) {
		return ['未指定要把分支 ' + branchName + ' 推送到哪个远程仓库。'];
	}

	return pushEveryRemote(remotes, (remote) => pushBranch(repo, branchName, remote, setUpstream, mode, skipHooks));
}

/**
 * 把标签推送到多个远程仓库。
 *
 * 未跳过远程检查时，先用 `git branch -r --contains` 判定各远程是否已包含标签所在提交；
 * 有远程未包含时返回可读错误，并列出缺失标签提交的远程名。
 *
 * @param repo - 仓库路径。
 * @param tagName - 标签名。
 * @param remotes - 目标远程名列表。
 * @param commitHash - 标签指向的提交哈希。
 * @param skipRemoteCheck - 是否跳过远程存在性检查。
 * @returns 各远程的结果错误；无错误时为空数组，首个错误处停止推送。
 */
export async function pushTag(repo: string, tagName: string, remotes: readonly string[], commitHash: string, skipRemoteCheck: boolean): Promise<ErrorInfo[]> {
	if (remotes.length === 0) {
		return ['未指定要把标签 ' + tagName + ' 推送到哪个远程仓库。'];
	}

	if (!skipRemoteCheck) {
		const containing = await remotesContainingCommit(repo, commitHash, remotes);
		const missing = remotes.filter((remote) => !containing.includes(remote));
		if (missing.length > 0) {
			return ['标签指向的提交尚未推送到这些远程仓库：' + missing.join('、') + '。'];
		}
	}

	return pushEveryRemote(remotes, (remote) => gitErrorInfo(['push', remote, tagName], repo));
}

/**
 * 取一个本地分支的上游跟踪分支短名。
 *
 * @param repo - 仓库路径。
 * @param branchName - 本地分支名。
 * @returns 上游远程分支短名（如 `origin/main`）；分支没有上游或读不到时返回 null。同名本地分支
 * 存在时 git 给出多一层 `remotes/` 前缀的写法，这里收敛成短名。
 */
async function branchUpstream(repo: string, branchName: string): Promise<string | null> {
	try {
		const result = await runGit(['for-each-ref', '--format=%(upstream:short)', `refs/heads/${branchName}`], repo);
		const upstream = result.stdout.trim();
		return result.code === 0 && upstream !== '' ? upstreamShortName(upstream) : null;
	} catch {
		// 取不到仓库或 git 无法启动：按没有上游处理，调用方据此报告冲突。
		return null;
	}
}

/**
 * 检出分支；本地尚无该分支时可基于远程分支新建。
 *
 * 本地已有同名分支时 git 拒绝新建，此时只有在该分支跟踪的正是这个远程分支的情况下才检出它；
 * 跟踪别的远程或没有上游时原样返回冲突，不静默落到另一个分支上。
 *
 * @param repo - 仓库路径。
 * @param branchName - 要检出的分支名。
 * @param remoteBranch - 新建分支所基于的远程分支；null 表示直接检出已有本地分支。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function checkoutBranch(repo: string, branchName: string, remoteBranch: string | null): Promise<ErrorInfo> {
	if (remoteBranch === null) return gitErrorInfo(['checkout', branchName], repo);
	/*
	 * 起点写成完整引用、并显式要求建立跟踪。
	 *
	 * 短名起点在有同名本地分支时会被解析到那个本地分支；不显式 --track 时是否建立上游取决于
	 * branch.autoSetupMerge，取 simple 且本地名与远端名不同就无法复用这个分支。
	 */
	const created = await gitErrorInfo([
		'checkout', '-b', branchName, '--track', remoteTrackingRefOf(remoteBranch),
	], repo);
	if (created === null || !/already exists/i.test(created)) return created;
	const upstream = await branchUpstream(repo, branchName);
	return upstream === remoteBranch ? gitErrorInfo(['checkout', branchName], repo) : created;
}

/**
 * 在指定提交上创建分支，可同时检出。
 *
 * `checkout` 与 `force` 同时为真时强制重建分支后检出；检出失败写入结果列表。
 *
 * @param repo - 仓库路径。
 * @param branchName - 新分支名。
 * @param commitHash - 分支指向的提交哈希。
 * @param checkout - 创建后是否检出。
 * @param force - 是否覆盖同名分支。
 * @returns 各步的结果错误；无错误时为空数组。
 */
export async function createBranch(repo: string, branchName: string, commitHash: string, checkout: boolean, force: boolean): Promise<ErrorInfo[]> {
	const args = checkout && !force ? ['checkout', '-b'] : force ? ['branch', '-f'] : ['branch'];
	args.push(branchName, commitHash);

	const results: ErrorInfo[] = [await gitErrorInfo(args, repo)];
	if (results[0] === null && checkout && force) {
		results.push(await checkoutBranch(repo, branchName, null));
	}
	return results;
}

/**
 * 删除本地分支。
 *
 * @param repo - 仓库路径。
 * @param branchName - 分支名。
 * @param force - 是否强制删除未合并的分支。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function deleteBranch(repo: string, branchName: string, force: boolean): Promise<ErrorInfo> {
	return gitErrorInfo(['branch', force ? '-D' : '-d', branchName], repo);
}

/**
 * 删除远程分支。
 *
 * 远程上已不存在该分支时，改删本地远程跟踪分支，并在错误文本中说明该情形。
 *
 * @param repo - 仓库路径。
 * @param branchName - 分支名。
 * @param remote - 远程名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function deleteRemoteBranch(repo: string, branchName: string, remote: string): Promise<ErrorInfo> {
	const remoteError = await gitErrorInfo(['push', remote, '--delete', branchName], repo);
	if (remoteError !== null && /remote ref does not exist/i.test(remoteError)) {
		const trackingBranch = remote + '/' + branchName;
		const trackingError = await gitErrorInfo(['branch', '-d', '-r', trackingBranch], repo);
		return trackingError === null ? null : '远程仓库上不存在该分支，正在删除远程跟踪分支 ' + trackingBranch + '。\n' + trackingError;
	}
	return remoteError;
}

/**
 * 把远程分支取到本地分支。
 *
 * @param repo - 仓库路径。
 * @param remote - 远程名。
 * @param remoteBranch - 远程分支名。
 * @param localBranch - 本地分支名。
 * @param force - 是否强制覆盖本地分支。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function fetchIntoLocalBranch(repo: string, remote: string, remoteBranch: string, localBranch: string, force: boolean): Promise<ErrorInfo> {
	const args = ['fetch'];
	if (force) args.push('-f');
	args.push(remote, remoteBranch + ':' + localBranch);
	return gitErrorInfo(args, repo);
}

/**
 * 把远程分支拉取进当前分支。
 *
 * `squash` 与 `createNewCommit` 只在需要合并时生效；压缩合并后若暂存区有改动则自动提交。
 *
 * @param repo - 仓库路径。
 * @param branchName - 远程分支名。
 * @param remote - 远程名。
 * @param createNewCommit - 合并时是否使用 `--no-ff`。
 * @param squash - 合并时是否使用 `--squash`。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function pullBranch(repo: string, branchName: string, remote: string, createNewCommit: boolean, squash: boolean): Promise<ErrorInfo> {
	const args = ['pull', remote, branchName, ...squashFlags(createNewCommit, squash)];

	const pullError = await gitErrorInfo(args, repo);
	if (pullError !== null) return pullError;
	return squash ? commitSquashIfStagedChangesExist(repo, remote + '/' + branchName, 'Branch') : null;
}

/**
 * 重命名本地分支。
 *
 * @param repo - 仓库路径。
 * @param oldName - 原分支名。
 * @param newName - 新分支名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function renameBranch(repo: string, oldName: string, newName: string): Promise<ErrorInfo> {
	return gitErrorInfo(['branch', '-m', oldName, newName], repo);
}

/**
 * 把分支或提交合并进当前分支。
 *
 * `squash` 与 `createNewCommit` 互斥，前者优先；压缩合并且未指定 `noCommit` 时若暂存区有改动则自动提交。
 *
 * @param repo - 仓库路径。
 * @param obj - 被合并的对象。
 * @param actionOn - 合并对象类型，用于自动提交的信息。
 * @param createNewCommit - 是否使用 `--no-ff`。
 * @param squash - 是否使用 `--squash`。
 * @param noCommit - 是否使用 `--no-commit`。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function merge(repo: string, obj: string, actionOn: string, createNewCommit: boolean, squash: boolean, noCommit: boolean, cancelKey = ''): Promise<ErrorInfo> {
	const args = ['merge', obj, ...squashFlags(createNewCommit, squash)];
	if (noCommit) args.push('--no-commit');

	const mergeError = await gitErrorInfo(args, repo, { cancelKey });
	if (mergeError !== null) return mergeError;
	return squash && !noCommit ? commitSquashIfStagedChangesExist(repo, obj, actionOn) : null;
}

/**
 * 中止进行中的操作，把工作区恢复到操作前。
 *
 * 已解决的冲突文件会随 `--abort` 一并回到操作前的状态；无冲突但 `--no-commit` 的合并与
 * 从提交区间开始的拣选同样适用：`cherry-pick --abort` 回退整个区间，不只是当前那一条。
 *
 * @param repo - 仓库路径。
 * @param operation - 要中止的操作。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function abortOperation(repo: string, operation: RepoOperation): Promise<ErrorInfo> {
	return gitErrorInfo([operation, '--abort'], repo);
}

/**
 * 把当前分支变基到分支或提交。
 *
 * 交互式变基需要终端，本实现直接返回不支持。
 *
 * @param repo - 仓库路径。
 * @param obj - 变基的目标对象。
 * @param actionOn - 变基对象类型。
 * @param ignoreDate - 是否使用 `--ignore-date`。
 * @param interactive - 是否交互式变基。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function rebase(repo: string, obj: string, actionOn: string, ignoreDate: boolean, interactive: boolean): Promise<ErrorInfo> {
	if (interactive) return 'DSH 版本不支持交互式变基';

	const args = ['rebase', obj];
	if (ignoreDate) args.push('--ignore-date');
	return gitErrorInfo(args, repo);
}

/**
 * 把指定修订导出为归档文件。
 *
 * @param repo - 仓库路径。
 * @param ref - 要归档的修订。
 * @param outputFilePath - 归档文件的输出路径。
 * @param type - 归档格式。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function archive(repo: string, ref: string, outputFilePath: string, type: 'tar' | 'zip'): Promise<ErrorInfo> {
	return gitErrorInfo(['archive', '--format=' + type, '-o', outputFilePath, ref], repo);
}

/**
 * 检出指定提交，进入分离头指针状态。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function checkoutCommit(repo: string, commitHash: string): Promise<ErrorInfo> {
	return gitErrorInfo(['checkout', commitHash], repo);
}

/**
 * 把指定提交拣选到当前分支。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希。
 * @param parentIndex - 合并提交要沿用的父提交序号；非合并提交传不大于 0 的值。
 * @param recordOrigin - 是否使用 `-x` 记录来源提交。
 * @param noCommit - 是否使用 `--no-commit` 只应用改动。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function cherrypickCommit(repo: string, commitHash: string, parentIndex: number, recordOrigin: boolean, noCommit: boolean): Promise<ErrorInfo> {
	const args = ['cherry-pick', ...parentFlags(parentIndex)];
	if (noCommit) args.push('--no-commit');
	if (recordOrigin) args.push('-x');
	args.push(commitHash);
	return gitErrorInfo(args, repo);
}

/**
 * 从当前分支丢弃指定提交。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 要丢弃的提交哈希。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function dropCommit(repo: string, commitHash: string): Promise<ErrorInfo> {
	return gitErrorInfo(['rebase', '--onto', commitHash + '^', commitHash], repo);
}

/**
 * 把当前分支重置到指定提交。
 *
 * @param repo - 仓库路径。
 * @param commit - 目标提交。
 * @param resetMode - 重置模式。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function resetToCommit(repo: string, commit: string, resetMode: ResetMode): Promise<ErrorInfo> {
	return gitErrorInfo(['reset', '--' + resetMode, commit], repo);
}

/**
 * 还原指定提交的改动。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 要还原的提交哈希。
 * @param parentIndex - 合并提交要沿用的父提交序号；非合并提交传不大于 0 的值。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function revertCommit(repo: string, commitHash: string, parentIndex: number): Promise<ErrorInfo> {
	const args = ['revert', '--no-edit', ...parentFlags(parentIndex), commitHash];
	return gitErrorInfo(args, repo);
}

/**
 * 写入一条配置。
 *
 * 全局位置不依赖仓库：以用户主目录为工作目录写入，跳过仓库级目录所有权短路。
 *
 * @param repo - 仓库路径；全局位置忽略。
 * @param key - 配置键。
 * @param value - 配置值。
 * @param location - 写入位置。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function setConfigValue(repo: string, key: string, value: string, location: ConfigLocation): Promise<ErrorInfo> {
	if (location === 'global') {
		return gitErrorInfo(['config', '--global', key, value], homedir(), { quietWrite: true, globalConfigWrite: true });
	}
	return gitErrorInfo(['config', '--' + location, key, value], repo);
}

/**
 * 删除一条配置的全部取值。
 *
 * 键不存在时 git 以退出码 5 结束，按成功处理；全局位置不依赖仓库。
 *
 * @param repo - 仓库路径；全局位置忽略。
 * @param key - 配置键。
 * @param location - 配置所在位置。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export async function unsetConfigValue(repo: string, key: string, location: ConfigLocation): Promise<ErrorInfo> {
	const global = location === 'global';
	const args = ['config', global ? '--global' : '--' + location, '--unset-all', key];
	const result = await runGit(args, global ? homedir() : repo, global ? { quietWrite: true, globalConfigWrite: true } : {});
	if (result.code === 0 || result.code === 5) return null;
	const stderr = stripTrailingNewlines(result.stderr);
	if (stderr !== '') return stderr;
	const stdout = stripTrailingNewlines(result.stdout);
	return stdout !== '' ? stdout : `git ${args[0] ?? ''} 执行失败`;
}

/**
 * 在给定目录初始化一个空仓库。
 *
 * 不带参数提交信息与远程：初始分支名由 git 自身的 `init.defaultBranch` 决定。目录已在仓库内时
 * git 拒绝，错误原文回投。
 *
 * @param repo - 目标目录，通常是会话工作区根。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function initRepository(repo: string): Promise<ErrorInfo> {
	return gitErrorInfo(['init'], repo);
}

/**
 * 清理未跟踪文件。
 *
 * @param repo - 仓库路径。
 * @param directories - 是否连同未跟踪目录一并清理。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function cleanUntrackedFiles(repo: string, directories: boolean): Promise<ErrorInfo> {
	return gitErrorInfo(['clean', '-f' + (directories ? 'd' : '')], repo);
}

/**
 * 把单个文件还原到指定修订的版本。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 目标修订。
 * @param filePath - 文件路径。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function resetFileToRevision(repo: string, commitHash: string, filePath: string): Promise<ErrorInfo> {
	return gitErrorInfo(['checkout', commitHash, '--', filePath], repo);
}

/**
 * 应用一条贮藏，保留该贮藏。
 *
 * @param repo - 仓库路径。
 * @param selector - 贮藏选择器。
 * @param reinstateIndex - 是否使用 `--index` 恢复暂存状态。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function applyStash(repo: string, selector: string, reinstateIndex: boolean): Promise<ErrorInfo> {
	return gitErrorInfo(['stash', 'apply', ...indexFlags(reinstateIndex), selector], repo);
}

/**
 * 基于一条贮藏新建分支并应用该贮藏。
 *
 * @param repo - 仓库路径。
 * @param selector - 贮藏选择器。
 * @param branchName - 新分支名。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function branchFromStash(repo: string, selector: string, branchName: string): Promise<ErrorInfo> {
	return gitErrorInfo(['stash', 'branch', branchName, selector], repo);
}

/**
 * 丢弃一条贮藏。
 *
 * @param repo - 仓库路径。
 * @param selector - 贮藏选择器。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function dropStash(repo: string, selector: string): Promise<ErrorInfo> {
	return gitErrorInfo(['stash', 'drop', selector], repo);
}

/**
 * 弹出并应用一条贮藏。
 *
 * @param repo - 仓库路径。
 * @param selector - 贮藏选择器。
 * @param reinstateIndex - 是否使用 `--index` 恢复暂存状态。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function popStash(repo: string, selector: string, reinstateIndex: boolean): Promise<ErrorInfo> {
	return gitErrorInfo(['stash', 'pop', ...indexFlags(reinstateIndex), selector], repo);
}

/**
 * 把当前未提交改动存入一条新贮藏。
 *
 * @param repo - 仓库路径。
 * @param message - 贮藏信息；空串表示不指定信息。
 * @param includeUntracked - 是否使用 `--include-untracked` 一并存入未跟踪文件。
 * @returns 成功为 null；失败为 git 的 stderr 文本。
 */
export function pushStash(repo: string, message: string, includeUntracked: boolean): Promise<ErrorInfo> {
	const args = ['stash', 'push'];
	if (includeUntracked) args.push('--include-untracked');
	if (message !== '') args.push('--message', message);
	return gitErrorInfo(args, repo);
}

/**
 * 合并被自己拒绝的原因。
 *
 * 调用方按它分支，不按错误文本：文本是给人看的，措辞改动不该改变调用方的行为。
 */
export type MergeIntoBranchCode = 'detached-head' | 'same-branch' | 'no-branch' | 'not-tip';

/** 合并到选中分支的结果。 */
export interface MergeIntoBranchResult {
	/** 失败时的错误文本；成功为 null。 */
	readonly error: ErrorInfo;
	/** 被自己拒绝时的原因；其余情形为 null。 */
	readonly code: MergeIntoBranchCode | null;
	/** 检出并合并后所在的分支名。 */
	readonly branchName: string;
	/** git 生成的初始合并提交信息；无待合并状态时为 null。 */
	readonly mergeMessage: string | null;
	/** 合并是否因冲突而停下；停下时仍有待合并状态。 */
	readonly conflicted: boolean;
}

/**
 * 读出待合并状态下 git 生成的提交信息。
 *
 * `MERGE_MSG` 的位置随工作树而变（链接工作树在 `.git/worktrees/<name>/` 下），
 * 因此经 `git rev-parse --git-path MERGE_MSG` 取路径。无待合并状态时该文件不存在。
 *
 * @param repo - 仓库路径。
 * @returns 提交信息；无待合并状态时返回 null。
 */
async function readMergeMessage(repo: string): Promise<string | null> {
	const result = await runGit(['rev-parse', '--git-path', 'MERGE_MSG'], repo);
	if (result.code !== 0) return null;
	const relative = result.stdout.trim();
	if (relative === '') return null;
	const absolute = nodePath.isAbsolute(relative) ? relative : nodePath.resolve(repo, relative);
	try {
		const text = await fs.readFile(absolute, 'utf8');
		return text.replace(/[\r\n]+$/, '');
	} catch {
		return null;
	}
}

/** 合并方式。 */
export type MergeMode = 'default' | 'no-ff' | 'squash';

/**
 * 合并方式对应的 `git merge` 选项。
 *
 * `default` 交给 git 自行决定是否快进；`no-ff` 强制建立合并提交；
 * `squash` 只把改动写进索引，不建立合并关系。
 *
 * @param mode - 合并方式。
 * @returns 要追加的选项。
 */
function mergeModeArgs(mode: MergeMode): readonly string[] {
	if (mode === 'no-ff') return ['--no-ff'];
	if (mode === 'squash') return ['--squash'];
	return [];
}

/**
 * 检出选中的分支，并把检出前的当前分支合并过去，停在未提交状态。
 *
 * 三种合并方式都带 `--no-commit`：合并结果停在待提交状态，由用户确认后再提交。
 * 成功与冲突都保留待合并状态，冲突时 git 以非零退出，但初始提交信息仍已写入
 * `MERGE_MSG`，因此两种情况都回传该信息。`squash` 不写 `MERGE_MSG`，此时回传 null。
 *
 * @param repo - 仓库路径。
 * @param branchName - 要检出并合并到的分支名。
 * @param message - 合并提交信息；空串表示使用 git 生成的初始信息。
 * @param mode - 合并方式；缺省为 `default`。
 * @returns 分支名、初始合并信息与冲突标记；检出或合并失败时 `error` 为错误文本。
 */
export async function mergeCurrentIntoBranch(repo: string, branchName: string, message: string, mode: MergeMode = 'default'): Promise<MergeIntoBranchResult> {
	const empty: MergeIntoBranchResult = { error: null, code: null, branchName, mergeMessage: null, conflicted: false };

	/* 检出前的当前分支名；分离头指针时为空，此时没有可合并回去的分支。 */
	const current = await runGit(['symbolic-ref', '--short', '-q', 'HEAD'], repo);
	const source = current.code === 0 ? current.stdout.trim() : '';
	if (source === '') {
		return { ...empty, code: 'detached-head', error: '当前处于分离头指针状态，没有可合并到选中分支的分支。' };
	}
	if (source === branchName) {
		return { ...empty, code: 'same-branch', error: '选中的就是当前分支。' };
	}

	const checkoutError = await gitErrorInfo(['checkout', branchName], repo);
	if (checkoutError !== null) return { ...empty, error: checkoutError };

	const args = ['merge', ...mergeModeArgs(mode), '--no-commit'];
	if (message !== '') args.push('--message', message);
	args.push(source);
	const mergeError = await gitErrorInfo(args, repo);
	const mergeMessage = await readMergeMessage(repo);
	/* 非零退出可能是冲突（仍处待合并状态），也可能是真正的失败；以 MERGE_HEAD 区分。 */
	if (mergeError !== null) {
		const mergeHead = await runGit(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], repo);
		if (mergeHead.code !== 0) return { ...empty, error: mergeError };
		return { error: null, code: null, branchName, mergeMessage, conflicted: true };
	}
	return { error: null, code: null, branchName, mergeMessage, conflicted: false };
}
