/**
 * 远程分支的本地命名：给出远程分支的远程名与检出时的本地分支名。
 */
import { forgeCommitOf, forgeOf, type ForgeCommit, type ForgeRemote } from './forge.ts';
import type { Remote } from './types.ts';

/**
 * 远端列表里是否有 GitHub 仓库。
 *
 * @param remotes - 远端列表。
 * @returns 存在 GitHub 远端时为 true。
 */
export function hasGitHubRemote(remotes: readonly Remote[]): boolean {
	return remotes.some((remote) => {
		const found = forgeOf(typeof remote.url === 'string' ? remote.url.trim().replace(/\/+$/, '') : '');
		return found?.host === 'github.com';
	});
}

/**
 * 远程分支标记所属的远程名。
 *
 * 远程分支短名的形态是 `远程名/分支名`。
 *
 * @param branch - 远程分支短名。
 * @returns 远程名；无法拆出时为空串。
 */
export function remoteNameOfBranch(branch: string): string {
	const separator = branch.indexOf('/');
	return separator <= 0 ? '' : branch.slice(0, separator);
}

/**
 * 检出远程分支时使用的本地分支名。
 *
 * `origin` 是本地分支默认跟踪的远程，它的分支用去掉远程名的短名；其余远程沿用短名会与本地
 * 已有的同名分支撞名，git 无从分辨，因此用 `远程名/分支名` 全名，让同名的多个远程分支各自
 * 有本地分支。
 *
 * @param remoteBranch - 远程分支短名，形态为 `远程名/分支名`。
 * @returns 本地分支名；不是远程分支短名时原样返回。
 */
export function localNameForRemoteBranch(remoteBranch: string): string {
	const remote = remoteNameOfBranch(remoteBranch);
	if (remote !== 'origin') return remoteBranch;
	return remoteBranch.slice(remote.length + 1);
}

/**
 * 从包含该提交的远程分支中选出对应远端，再生成提交页信息。
 *
 * 先按包含关系过滤远端，`origin` 优先只在匹配集合内生效。
 *
 * @param remotes - 远端列表。
 * @param branches - 包含该提交的远程分支短名。
 * @param hash - 提交哈希。
 * @returns 托管站名称与提交页地址；没有匹配远端时返回 null。
 */
export function forgeCommitForBranches(
	remotes: readonly ForgeRemote[],
	branches: readonly string[],
	hash: string,
): ForgeCommit | null {
	const containing = new Set(branches.map(remoteNameOfBranch).filter((name) => name !== ''));
	return forgeCommitOf(remotes.filter((remote) => containing.has(remote.name)), hash);
}
