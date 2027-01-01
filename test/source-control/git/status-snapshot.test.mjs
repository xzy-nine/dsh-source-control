/**
 * 工作区快照解析：用真实 git 输出校验 `--porcelain=v2 --branch -z` 的条目与分支字段。
 *
 * `status-parse.ts` 有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此从 `lib/` 产物导入；
 * `pretest` 会先重建产物。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

import { join } from 'node:path';
import { importHostModule } from '../../lib-import.mjs';
import { tempPath } from '../../harness.mjs';
import { cloneTemplate, makeRepoTemplate } from '../../helpers/repo-maker.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

const { parseStatusSnapshot } = await importHostModule('source-control/git/status-parse.js');

/** 已配置身份的模板仓库；各用例复制出独立副本。 */
const snapshotTemplate = makeRepoTemplate({ prefix: 'gg-snapshot-', email: 'snap@example.com', name: 'Snap' });
test.after(() => rmSync(snapshotTemplate.repo, { recursive: true, force: true }));

/** 建一个用于快照解析测试的隔离仓库。 */
function makeSnapshotRepo() {
	return cloneTemplate(snapshotTemplate.repo, { prefix: 'gg-snapshot-copy-' });
}

/** 读取快照：参数与宿主命令一致。 */
function snapshot(repo) {
	const stdout = execFileSync('git', ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	return parseStatusSnapshot(stdout);
}

test('干净仓库只有分支信息', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		const snap = snapshot(repo);
		assert.deepEqual(snap.entries, []);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('上游写成 remotes/ 前缀时收敛成远程分支短名', () => {
	// 本地分支名与上游短名相同时 git 的 `branch.upstream` 带多一层前缀。
	const snap = parseStatusSnapshot('# branch.oid abc123\0# branch.head other/main\0# branch.upstream remotes/other/main\0# branch.ab +0 -0\0');
	assert.equal(snap.branch, 'other/main');
	assert.equal(snap.upstream, 'other/main');
});

test('条目上限：按完整深度截断，浅层路径优先保留', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		// 浅层 2 条、深度 2 与深度 3 各若干：上限只够浅层 + 部分深度 2 时，深度 3 必须整层丢弃。
		write('top1.txt', '1');
		write('top2.txt', '2');
		mkdirSync(join(repo, 'd1/d2'), { recursive: true });
		write('d1/a.txt', 'a');
		write('d1/b.txt', 'b');
		write('d1/d2/c.txt', 'c');
		write('d1/d2/d.txt', 'd');
		const stdout = execFileSync('git', ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
		// 上限 4：浅层 2 条整层保留，剩余 2 个名额刚好放下 d1 这一组；d1/d2 那一层整层丢弃。
		const capped = parseStatusSnapshot(stdout, 4);
		assert.equal(capped.entries.length, 4, '条目数应停在上限');
		assert.equal(capped.truncated, true, '还有未保留的条目时必须标记截断');
		const paths = capped.entries.map((entry) => entry.path).sort();
		assert.deepEqual(paths, ['d1/a.txt', 'd1/b.txt', 'top1.txt', 'top2.txt'], '按整层与整个目录保留，更深的整层丢弃');
		// 名额不足以放下整组时不保留该组的任何一条：目录不会只显示一半。
		const partial = parseStatusSnapshot(stdout, 3);
		assert.deepEqual(partial.entries.map((entry) => entry.path).sort(), ['top1.txt', 'top2.txt']);
		// 上限覆盖全部记录时不标记。
		const exact = parseStatusSnapshot(stdout, 6);
		assert.equal(exact.entries.length, 6);
		assert.equal(exact.truncated, false);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('未跟踪、已修改、已暂存与重命名各自的 XY 状态', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('a.txt', 'one\ntwo\n');
		write('b.txt', 'x\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('mv', 'a.txt', 'renamed.txt');
		write('b.txt', 'x\nmore\n');
		write('untracked.txt', 'new');
		git('add', 'b.txt');

		const snap = snapshot(repo);
		const byPath = new Map(snap.entries.map((entry) => [entry.path, entry]));
		assert.deepEqual(byPath.get('b.txt'), { path: 'b.txt', origPath: null, index: 'M', worktree: ' ' }, '普通条目不带未合并标记');
		assert.deepEqual(byPath.get('renamed.txt'), { path: 'renamed.txt', origPath: 'a.txt', index: 'R', worktree: ' ' });
		assert.deepEqual(byPath.get('untracked.txt'), { path: 'untracked.txt', origPath: null, index: '?', worktree: '?' });
		assert.equal(snap.entries.length, 3, '重命名的旧路径不作为独立条目');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('非 ASCII 路径原样取回', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('中文 文件.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		write('中文 文件.txt', 'two');
		const snap = snapshot(repo);
		assert.equal(snap.entries[0].path, '中文 文件.txt');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('分离头指针时分支为 null', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('checkout', '-q', '--detach', 'HEAD');
		assert.equal(snapshot(repo).branch, null);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('尚无提交时分支仍可取，未跟踪文件照常列出', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('n.txt', 'x');
		const snap = snapshot(repo);
		assert.equal(snap.branch, 'main');
		assert.deepEqual(snap.entries.map((entry) => entry.path), ['n.txt']);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('有上游时给出上游名与领先落后数', () => {
	const { repo, git, write } = makeSnapshotRepo();
	const remote = tempPath('gg-snapshot-remote-');
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '--set-upstream', 'origin', 'main');
		write('a.txt', 'one\ntwo\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'second');

		const snap = snapshot(repo);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, 'origin/main');
		assert.equal(snap.ahead, 1);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
		rmSync(remote, { recursive: true, force: true });
	}
});

test('上游引用被删除时按无上游处理', () => {
	const { repo, git, write } = makeSnapshotRepo();
	const remote = tempPath('gg-snapshot-remote-');
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '--set-upstream', 'origin', 'main');
		// 配置仍在，引用被删：git 只给出 branch.upstream，不给 branch.ab。
		git('update-ref', '-d', 'refs/remotes/origin/main');

		const snap = snapshot(repo);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
		rmSync(remote, { recursive: true, force: true });
	}
});

test('未合并记录按 XY 两列给出', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('c.txt', 'base');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('checkout', '-q', '-b', 'side');
		write('c.txt', 'side');
		git('add', '-A');
		git('commit', '-q', '-m', 'side');
		git('checkout', '-q', 'main');
		write('c.txt', 'main');
		git('add', '-A');
		git('commit', '-q', '-m', 'main');
		try { git('merge', 'side'); } catch { /* 冲突是预期结果 */ }

		const snap = snapshot(repo);
		const entry = snap.entries.find((item) => item.path === 'c.txt');
		assert.notEqual(entry, undefined);
		assert.equal(entry.index, 'U');
		assert.equal(entry.worktree, 'U');
		assert.equal(entry.unmerged, true, '未合并记录要带上标记，分组与差异页据此处理');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('超出上限时截断条目但保留分支信息', () => {
	const { repo, git, write } = makeSnapshotRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		write('a.txt', 'two');
		write('b.txt', 'b');
		const stdout = execFileSync('git', ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
		const snap = parseStatusSnapshot(stdout, 1);
		assert.equal(snap.entries.length, 1);
		assert.equal(snap.branch, 'main');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});
