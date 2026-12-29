/**
 * 托管站与远程分支命名测试。
 *
 * 覆盖 HTTPS / scp / `ssh://` 三种地址形态下任意托管站的提交页地址、远程分支名的拆分与
 * 检出时的本地分支名；判定结果决定提交菜单与悬浮卡片里的网页入口。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const {
	forgeCommitForBranches, hasGitHubRemote, localNameForRemoteBranch, remoteNameOfBranch,
} = await artifactOf("src/client/shared/github");
const { forgeCommitOf, forgeRemoteNames } = await artifactOf("src/client/shared/forge");

/** 一个远端条目。 */
const remote = (name, url) => ({ name, url });


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('托管站远端识别', (t) => {
	t.test('识别 GitHub 地址形态（含无 .git 形式）', () => {
		assert.equal(hasGitHubRemote([remote('origin', 'https://github.com/owner/repo.git')]), true);
		assert.equal(hasGitHubRemote([remote('origin', 'git@github.com:owner/repo.git')]), true);
		assert.equal(hasGitHubRemote([remote('origin', 'ssh://git@github.com/owner/repo.git')]), true);
		assert.equal(hasGitHubRemote([remote('origin', 'https://github.com/owner/repo')]), true);
	});

	t.test('非 GitHub 远端不算 GitHub 仓库', () => {
		assert.equal(hasGitHubRemote([remote('origin', 'https://gitlab.com/owner/repo.git')]), false);
		assert.equal(hasGitHubRemote([remote('origin', 'git@gitee.com:owner/repo.git')]), false);
		assert.equal(hasGitHubRemote([remote('origin', 'C:\\repos\\demo')]), false);
		assert.equal(hasGitHubRemote([remote('origin', undefined)]), false);
		assert.equal(hasGitHubRemote([]), false);
	});

	t.test('提交页地址优先 origin，并去掉 .git 后缀', () => {
		const remotes = [
			remote('upstream', 'https://github.com/other/repo.git'),
			remote('origin', 'git@github.com:owner/repo.git'),
		];
		assert.deepEqual(forgeCommitOf(remotes, 'abc123'), { name: 'GitHub', url: 'https://github.com/owner/repo/commit/abc123' });
		assert.equal(forgeCommitOf([remote('origin', 'C:\\repos\\demo')], 'abc123'), null);
	});

	t.test('按 GitHub 提交页格式支持任意托管站与多层组路径', () => {
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'https://gitlab.com/group/sub/repo.git')], 'abc123'),
			{ name: 'GitLab', url: 'https://gitlab.com/group/sub/repo/commit/abc123' },
		);
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'git@gitee.com:owner/repo.git')], 'abc123'),
			{ name: 'Gitee', url: 'https://gitee.com/owner/repo/commit/abc123' },
		);
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'ssh://git@bitbucket.org/owner/repo.git')], 'abc123'),
			{ name: 'Bitbucket', url: 'https://bitbucket.org/owner/repo/commits/abc123' },
		);
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'git@git.mycompany.com:team/project.git')], 'abc123'),
			{ name: 'git.mycompany', url: 'https://git.mycompany.com/team/project/commit/abc123' },
		);
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'https://code.internal.net/org/sub/repo')], 'abc123'),
			{ name: 'code.internal', url: 'https://code.internal.net/org/sub/repo/commit/abc123' },
		);
	});

	t.test('HTTP(S) 显式端口进入网页地址，SSH 传输端口不进入', () => {
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'https://git.example.com:8443/team/repo.git')], 'abc123'),
			{ name: 'git.example', url: 'https://git.example.com:8443/team/repo/commit/abc123' },
		);
		assert.deepEqual(
			forgeCommitOf([remote('origin', 'ssh://git@git.example.com:2222/team/repo.git')], 'abc123'),
			{ name: 'git.example', url: 'https://git.example.com/team/repo/commit/abc123' },
		);
	});

	t.test('从包含该提交的远程分支中选远端，origin 优先只在匹配集合内生效', () => {
		const remotes = [
			remote('origin', 'https://github.com/owner/repo.git'),
			remote('upstream', 'https://gitlab.com/team/repo.git'),
		];
		assert.deepEqual(
			forgeCommitForBranches(remotes, ['upstream/topic'], 'abc123'),
			{ name: 'GitLab', url: 'https://gitlab.com/team/repo/commit/abc123' },
		);
		assert.equal(forgeCommitForBranches(remotes, ['other/topic'], 'abc123'), null);
		assert.equal(forgeCommitForBranches(remotes, [], 'abc123'), null);
	});

	t.test('取指向托管站的远程名', () => {
		const remotes = [
			remote('origin', 'git@github.com:owner/repo.git'),
			remote('mirror', 'https://gitlab.com/owner/repo.git'),
			remote('local', 'C:\\repos\\demo'),
		];
		assert.deepEqual([...forgeRemoteNames(remotes)].sort(), ['mirror', 'origin']);
	});

	t.test('远程分支短名拆出远程名', () => {
		assert.equal(remoteNameOfBranch('origin/main'), 'origin');
		assert.equal(remoteNameOfBranch('origin/feature/nested'), 'origin');
		assert.equal(remoteNameOfBranch('main'), '');
		assert.equal(remoteNameOfBranch('/main'), '');
	});

	t.test('检出远程分支时的本地分支名', () => {
		assert.equal(localNameForRemoteBranch('origin/main'), 'main');
		assert.equal(localNameForRemoteBranch('origin/feature/nested'), 'feature/nested');
		assert.equal(localNameForRemoteBranch('other/main'), 'other/main');
		assert.equal(localNameForRemoteBranch('upstream/release/1.0'), 'upstream/release/1.0');
		assert.equal(localNameForRemoteBranch('main'), 'main');
	});
});
