/**
 * 解析层测试：用真实 git 输出校验各解析函数，覆盖 NUL 分隔、重命名记录、
 * 附注标签解引用、未提交伪提交与贮藏插入位置等边界。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importHostModule } from '../lib-import.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

const mod = await importHostModule('source-control/git-parse.js');
const {
	DETAILS_FORMAT, GITLINK_MODE, LOG_FORMAT, REF_BRANCH_FORMAT, REF_FORMAT, STASH_FORMAT,
	assembleCommits, generateFileChanges, parseCommitDetails, parseConfigList, parseDecorations,
	parseIndexEntries, parseLog, parseNameStatus, parseNumStat, parseRefs, parseRefsAndBranches, parseScopedConfigList,
	parseStashReflog, refsFromDecorations, splitRecords, UNCOMMITTED,
} = mod;

/**
 * 建一个隔离仓库。
 *
 * @returns 仓库路径与执行 git 的辅助函数。
 */
function makeRepo() {
	const repo = mkdtempSync(join(tmpdir(), 'gg-parse-'));
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const write = (name, content) => writeFileSync(join(repo, name), content);
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'parse@example.com');
	git('config', 'user.name', 'Parse');
	return { repo, git, write };
}

test('splitRecords 按固定字段数切分并丢弃末尾空字段', () => {
	assert.deepEqual(splitRecords('', 3), []);
	assert.deepEqual(splitRecords('a\0b\0c\0', 3), [['a', 'b', 'c']]);
	assert.deepEqual(splitRecords('a\0b\0c\0d\0e\0f\0', 3), [['a', 'b', 'c'], ['d', 'e', 'f']]);
	// 尾部残片不足一组时丢弃，不产生半条记录。
	assert.deepEqual(splitRecords('a\0b\0c\0d\0', 3), [['a', 'b', 'c']]);
});

test('parseIndexEntries 取模式、哈希、阶段与含空格的路径', () => {
	const sha = 'a'.repeat(40);
	assert.deepEqual(parseIndexEntries(`${GITLINK_MODE} ${sha} 0\tsub dir\0`), [
		{ mode: GITLINK_MODE, sha, stage: 0, path: 'sub dir' },
	]);
	// 路径在第一个制表符之后，因此可以含空格与制表符。
	assert.deepEqual(parseIndexEntries(`100644 ${sha} 0\ta\tb\0`), [
		{ mode: '100644', sha, stage: 0, path: 'a\tb' },
	]);
	// 字段不足、无制表符与阶段非数字的记录丢弃。
	assert.deepEqual(parseIndexEntries(`100644 ${sha}\0`), []);
	assert.deepEqual(parseIndexEntries(`${sha} 0\tplain\0`), []);
	assert.deepEqual(parseIndexEntries(''), []);
});

test('提交信息含换行与 NUL 相邻字符时仍可解析', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'subject line\n\nbody with 换行 and more');
		const raw = git('-c', 'log.showSignature=false', 'log', '-z', `--format=${LOG_FORMAT}`, '-n', '1');
		const commits = parseLog(raw);
		assert.equal(commits.length, 1);
		// %s 只取标题：正文不进入 message。
		assert.equal(commits[0].message, 'subject line');
		assert.equal(commits[0].parents.length, 0);
		assert.equal(commits[0].email, 'parse@example.com');
		assert.ok(commits[0].date > 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('非 ASCII 路径在 -z 下原样取回', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('中文 文件.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		const raw = git('diff-tree', '--name-status', '-r', '--root', '--find-renames', '--diff-filter=AMDR', '-z', 'HEAD');
		const records = parseNameStatus(raw, { skipLeadingObjectName: true });
		assert.equal(records.length, 1);
		assert.equal(records[0].newFilePath, '中文 文件.txt');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('重命名在 name-status 与 numstat 下都带新旧两个路径', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('mv', 'a.txt', 'b.txt');
		git('commit', '-q', '-m', 'rename');

		const status = parseNameStatus(git('diff', '--name-status', '-z', '-M', 'HEAD~1', 'HEAD'));
		assert.deepEqual(status, [{ type: 'R', oldFilePath: 'a.txt', newFilePath: 'b.txt' }]);

		const numstat = parseNumStat(git('diff', '--numstat', '-z', '-M', 'HEAD~1', 'HEAD'));
		assert.equal(numstat.length, 1);
		assert.equal(numstat[0].filePath, 'b.txt');
		assert.equal(numstat[0].additions, 0);
		assert.equal(numstat[0].deletions, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('二进制文件的增删数解析为 null', () => {
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));
		git('add', '-A');
		git('commit', '-q', '-m', 'binary');
		const numstat = parseNumStat(
			git('diff-tree', '--numstat', '-r', '--root', '--find-renames', '--diff-filter=AMDR', '-z', 'HEAD'),
			{ skipLeadingObjectName: true },
		);
		assert.equal(numstat.length, 1);
		assert.equal(numstat[0].filePath, 'bin.dat');
		assert.equal(numstat[0].additions, null);
		assert.equal(numstat[0].deletions, null);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('附注标签标注到被标注的提交而非标签对象', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('tag', '-a', 'ann', '-m', 'annotated');
		git('tag', 'light');

		const refs = parseRefs(git('for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/tags'));
		const commitHash = git('rev-parse', 'HEAD').trim();
		const tagObjectHash = git('rev-parse', 'refs/tags/ann').trim();
		assert.notEqual(tagObjectHash, commitHash);

		const ann = refs.tags.find((tag) => tag.name === 'ann');
		const light = refs.tags.find((tag) => tag.name === 'light');
		assert.equal(ann.annotated, true);
		assert.equal(ann.hash, commitHash, '附注标签应解引用到提交');
		assert.equal(light.annotated, false);
		assert.equal(light.hash, commitHash);
		assert.deepEqual(refs.heads, [{ hash: commitHash, name: 'main' }]);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('远程 HEAD 符号引用与隐藏远程被排除', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		const head = git('rev-parse', 'HEAD').trim();
		git('update-ref', 'refs/remotes/origin/main', head);
		git('update-ref', 'refs/remotes/upstream/main', head);

		const raw = git('for-each-ref', `--format=${REF_FORMAT}`, 'refs/remotes');
		const all = parseRefs(raw);
		assert.deepEqual(all.remotes.map((r) => r.name), ['origin/main', 'upstream/main']);

		const hidden = parseRefs(raw, ['upstream']);
		assert.deepEqual(hidden.remotes.map((r) => r.name), ['origin/main']);

		git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
		const withHead = parseRefs(git('for-each-ref', `--format=${REF_FORMAT}`, 'refs/remotes'));
		assert.ok(!withHead.remotes.some((r) => r.name.endsWith('/HEAD')), '远程 HEAD 不应出现');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('合并枚举与单独枚举引用得到同一结果，并同时给出分支列表', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('tag', '-a', 'ann', '-m', 'annotated');
		git('tag', 'light');
		git('branch', 'feature');
		const head = git('rev-parse', 'HEAD').trim();
		git('update-ref', 'refs/remotes/origin/main', head);
		git('update-ref', 'refs/remotes/upstream/main', head);
		git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

		const refs = ['refs/heads', 'refs/tags', 'refs/remotes'];
		const separate = parseRefs(git('for-each-ref', `--format=${REF_FORMAT}`, ...refs));
		const merged = parseRefsAndBranches(git('for-each-ref', `--format=${REF_BRANCH_FORMAT}`, ...refs));

		// 引用集合与单独枚举逐条一致。
		const sortByName = (list) => [...list].sort((a, b) => a.name.localeCompare(b.name));
		assert.deepEqual(sortByName(merged.refs.heads), sortByName(separate.heads));
		assert.deepEqual(sortByName(merged.refs.tags), sortByName(separate.tags));
		assert.deepEqual(sortByName(merged.refs.remotes), sortByName(separate.remotes));

		// 分支列表：当前分支在首位，远程 HEAD 不出现在列表里。
		assert.equal(merged.branch, 'main');
		assert.equal(merged.branches[0], 'main', '当前分支应在首位');
		assert.ok(merged.branches.includes('feature'));
		assert.ok(merged.branches.includes('origin/main'));
		assert.ok(!merged.branches.some((name) => name.endsWith('/HEAD')), '远程 HEAD 不应作为分支');

		// 隐藏远程同时作用于引用集合与分支列表。
		const hidden = parseRefsAndBranches(git('for-each-ref', `--format=${REF_BRANCH_FORMAT}`, ...refs), ['upstream']);
		assert.deepEqual(hidden.refs.remotes.map((r) => r.name), ['origin/main']);
		assert.ok(!hidden.branches.includes('upstream/main'));
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('配置列表按键取值且值中的换行被保留', () => {
	const stdout = 'user.name\nalice\0core.bare\nfalse\0weird.value\nline1\nline2\0';
	const configs = parseConfigList(stdout);
	assert.equal(configs['user.name'], 'alice');
	assert.equal(configs['core.bare'], 'false');
	assert.equal(configs['weird.value'], 'line1\nline2');
});

test('带作用域的配置按来源分流，合并表以更近的作用域为准', () => {
	// 作用域自成一个 NUL 字段，其后是 `键\n值`；git 按优先级从低到高输出。
	const stdout = 'system\0core.autocrlf\ntrue\0global\0user.name\nglobal-user\0'
		+ 'local\0user.name\nlocal-user\0worktree\0core.bare\nfalse\0command\0core.bare\ntrue\0';
	const scoped = parseScopedConfigList(stdout);
	assert.equal(scoped.global['user.name'], 'global-user');
	assert.equal(scoped.local['user.name'], 'local-user');
	assert.equal(scoped.local['core.bare'], undefined, 'worktree 作用域不进可编辑的本地视图');
	assert.equal(scoped.merged['user.name'], 'local-user', '合并表以更近的作用域覆盖');
	assert.equal(scoped.merged['core.bare'], 'true', 'command 作用域优先级最高');
	assert.equal(scoped.merged['core.autocrlf'], 'true');
});

test('提交详情解析正文并保留签名状态', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'subject\n\nbody first\nbody second\n\n');
		const raw = git('-c', 'log.showSignature=false', 'show', '-z', '--quiet', `--format=${DETAILS_FORMAT}`, 'HEAD');
		const details = parseCommitDetails(raw);
		assert.equal(details.hash, git('rev-parse', 'HEAD').trim());
		assert.deepEqual(details.parents, []);
		assert.equal(details.author, 'Parse');
		assert.equal(details.committer, 'Parse');
		// 末尾空行去掉，正文内部换行保留。
		assert.equal(details.body, 'subject\n\nbody first\nbody second');
		assert.equal(details.signature, null);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('贮藏 reflog 解析出基提交与选择器', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		const base = git('rev-parse', 'HEAD').trim();
		write('a.txt', 'two');
		write('untracked.txt', 'u');
		git('stash', 'push', '-u', '-m', 'stash msg');

		const stashes = parseStashReflog(git('reflog', '-z', `--format=${STASH_FORMAT}`, 'refs/stash', '--'));
		assert.equal(stashes.length, 1);
		assert.equal(stashes[0].baseHash, base);
		assert.equal(stashes[0].selector, 'refs/stash@{0}');
		// 带未跟踪文件时第三个父提交存在。
		assert.notEqual(stashes[0].untrackedFilesHash, null);
		assert.equal(stashes[0].author, 'Parse');
		assert.ok(stashes[0].message.includes('stash msg'));
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});


test('改动列表把状态信息与增删数合并到同一路径', () => {
	const changes = generateFileChanges(
		[
			{ type: 'M', oldFilePath: 'a.txt', newFilePath: 'a.txt' },
			{ type: 'R', oldFilePath: 'old.txt', newFilePath: 'new.txt' },
		],
		[{ filePath: 'a.txt', additions: 3, deletions: 1 }],
		{ deleted: ['a.txt', 'gone.txt'], untracked: ['u.txt'] },
	);
	assert.deepEqual(changes, [
		{ oldFilePath: 'a.txt', newFilePath: 'a.txt', type: 'D', additions: 3, deletions: 1 },
		{ oldFilePath: 'old.txt', newFilePath: 'new.txt', type: 'R', additions: null, deletions: null },
		{ oldFilePath: 'gone.txt', newFilePath: 'gone.txt', type: 'D', additions: null, deletions: null },
		{ oldFilePath: 'u.txt', newFilePath: 'u.txt', type: 'U', additions: null, deletions: null },
	]);
});

test('未提交伪提交不在宿主侧插入：该行由客户端按工作区快照补出', () => {
	const refs = { head: 'h1', heads: [], tags: [], remotes: [] };
	const graph = assembleCommits(
		[{ hash: 'h1', parents: [], author: 'A', email: 'a@b.c', date: 10, message: 'first' }],
		refs, [], [], true, 300,
	);
	assert.deepEqual(graph.commits.map((commit) => commit.hash), ['h1']);
	assert.equal(graph.commits.some((commit) => commit.hash === UNCOMMITTED), false);
	assert.equal(graph.head, 'h1');
	assert.equal(graph.moreCommitsAvailable, false);
});

test('多取的一条被丢弃并置 moreCommitsAvailable', () => {
	const records = [
		{ hash: 'h3', parents: ['h2'], author: 'A', email: '', date: 3, message: 'c' },
		{ hash: 'h2', parents: ['h1'], author: 'A', email: '', date: 2, message: 'b' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 1, message: 'a' },
	];
	const graph = assembleCommits(records, { head: 'h3', heads: [], tags: [], remotes: [] }, [], [], true, 2);
	assert.equal(graph.commits.length, 2);
	assert.equal(graph.moreCommitsAvailable, true);
	assert.deepEqual(graph.commits.map((commit) => commit.hash), ['h3', 'h2']);
});

test('只被贮藏引用的提交在基提交前插入', () => {
	const records = [
		{ hash: 'h2', parents: ['h1'], author: 'A', email: '', date: 20, message: 'second' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 10, message: 'first' },
	];
	const stash = {
		hash: 's1', baseHash: 'h1', untrackedFilesHash: null, selector: 'refs/stash@{0}',
		author: 'A', email: '', date: 15, message: 'stashed',
	};
	const graph = assembleCommits(records, { head: 'h2', heads: [], tags: [], remotes: [] }, [stash], [], true, 300);
	assert.deepEqual(graph.commits.map((commit) => commit.hash), ['h2', 's1', 'h1']);
	assert.equal(graph.commits[1].stash.selector, 'refs/stash@{0}');
	assert.deepEqual(graph.commits[1].parents, ['h1']);
	assert.equal(graph.commits[2].stash, null);
});

test('已在列表中的贮藏只标记不插入', () => {
	const records = [
		{ hash: 's1', parents: ['h1'], author: 'A', email: '', date: 15, message: 'stashed' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 10, message: 'first' },
	];
	const stash = {
		hash: 's1', baseHash: 'h1', untrackedFilesHash: null, selector: 'refs/stash@{0}',
		author: 'A', email: '', date: 15, message: 'stashed',
	};
	const graph = assembleCommits(records, { head: 'h1', heads: [], tags: [], remotes: [] }, [stash], [], true, 300);
	assert.deepEqual(graph.commits.map((commit) => commit.hash), ['s1', 'h1']);
	assert.equal(graph.commits[0].stash.selector, 'refs/stash@{0}');
});

test('多个贮藏插在同一基提交上时按时间倒序', () => {
	const records = [{ hash: 'h1', parents: [], author: 'A', email: '', date: 10, message: 'first' }];
	const mk = (hash, date) => ({
		hash, baseHash: 'h1', untrackedFilesHash: null, selector: `refs/stash@{${hash}}`,
		author: 'A', email: '', date, message: hash,
	});
	const graph = assembleCommits(
		records, { head: 'h1', heads: [], tags: [], remotes: [] },
		[mk('old', 12), mk('new', 18)], [], true, 300,
	);
	assert.deepEqual(graph.commits.map((commit) => commit.hash), ['new', 'old', 'h1']);
});

test('分支、标签与远程标注到对应提交并带上所属远程', () => {
	const records = [
		{ hash: 'h2', parents: ['h1'], author: 'A', email: '', date: 2, message: 'b' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 1, message: 'a' },
	];
	const refs = {
		head: 'h2',
		heads: [{ hash: 'h2', name: 'main' }, { hash: 'h1', name: 'feature' }],
		tags: [{ hash: 'h2', name: 'v1', annotated: true }, { hash: 'h1', name: 'light', annotated: false }],
		remotes: [{ hash: 'h2', name: 'origin/main' }, { hash: 'h1', name: 'other/x' }],
	};
	const graph = assembleCommits(records, refs, [], ['origin'], true, 300);
	assert.deepEqual(graph.commits[0].heads, ['main']);
	assert.deepEqual(graph.commits[1].heads, ['feature']);
	assert.deepEqual(graph.commits[0].tags, [{ name: 'v1', annotated: true }]);
	assert.deepEqual(graph.commits[0].remotes, [{ name: 'origin/main', remote: 'origin' }]);
	assert.deepEqual(graph.commits[1].remotes, [{ name: 'other/x', remote: null }]);
	assert.deepEqual(graph.tags, ['v1', 'light']);
	assert.equal(graph.head, 'h2');
});

test('不显示标签时提交上不带标签但 tags 列表仍返回', () => {
	const records = [{ hash: 'h1', parents: [], author: 'A', email: '', date: 1, message: 'a' }];
	const refs = { head: 'h1', heads: [], tags: [{ hash: 'h1', name: 'v1', annotated: false }], remotes: [] };
	const graph = assembleCommits(records, refs, [], [], false, 300);
	assert.deepEqual(graph.commits[0].tags, []);
	assert.deepEqual(graph.tags, ['v1']);
});

test('nextSkip 按日志记录数推进，不计入插入的贮藏行', () => {
	/*
	 * 贮藏行是引用而不是 `git log` 记录：按 `commits` 长度算偏移会让下一页跳过真实提交。
	 * 这里取两条记录、上限 300（无更多），偏移从 0 起，期望推进 2 而不是 3。
	 */
	const records = [
		{ hash: 'h2', parents: ['h1'], author: 'A', email: '', date: 20, message: 'second' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 10, message: 'first' },
	];
	const stash = {
		selector: 'refs/stash@{0}', hash: 's1', baseHash: 'h1',
		author: 'A', email: '', date: 15, message: 'stashed', untrackedFilesHash: null,
	};
	const graph = assembleCommits(records, { head: 'h2', heads: [], tags: [], remotes: [] }, [stash], [], true, 300, 0);
	assert.equal(graph.commits.length, 3, '贮藏行确实插入了列表');
	assert.equal(graph.nextSkip, 2, '偏移只计日志记录数');

	// 从非零偏移开始：累加而不是重置。
	const next = assembleCommits(records, { head: 'h2', heads: [], tags: [], remotes: [] }, [stash], [], true, 300, 40);
	assert.equal(next.nextSkip, 42, '偏移在入参基础上累加');
});

test('nextSkip 在有更多时按实际消费的记录数推进', () => {
	// 取 3 条、上限 2：多取的那条作哨兵后被弹出，偏移只推进 2。
	const records = [
		{ hash: 'h3', parents: [], author: 'A', email: '', date: 30, message: 'c' },
		{ hash: 'h2', parents: [], author: 'A', email: '', date: 20, message: 'b' },
		{ hash: 'h1', parents: [], author: 'A', email: '', date: 10, message: 'a' },
	];
	const graph = assembleCommits(records, { head: 'h3', heads: [], tags: [], remotes: [] }, [], [], true, 2, 0);
	assert.equal(graph.moreCommitsAvailable, true);
	assert.equal(graph.commits.length, 2);
	assert.equal(graph.nextSkip, 2, '哨兵不计入偏移');
});
test('装饰解析出分支、标签与远程分支', () => {
	const empty = { heads: [], tags: [], remotes: [] };
	assert.deepEqual(parseDecorations(''), empty);
	assert.deepEqual(parseDecorations('HEAD'), empty, '分离头指针的裸 HEAD 不指向具体引用');
	assert.deepEqual(parseDecorations('HEAD -> refs/heads/main'), { heads: ['main'], tags: [], remotes: [] });
	const all = parseDecorations('HEAD -> refs/heads/main, refs/remotes/upstream/dev, refs/remotes/origin/main, tag: refs/tags/v1, refs/stash');
	assert.deepEqual(all.heads, ['main']);
	assert.deepEqual(all.tags, ['v1']);
// 同一类引用按名字升序，与引用枚举的顺序一致。
	assert.deepEqual(all.remotes, ['origin/main', 'upstream/dev']);
	assert.deepEqual(parseDecorations('refs/remotes/origin/HEAD'), empty, '远程 HEAD 符号引用不参与');
});

test('装饰组装与 for-each-ref 组装逐条一致', () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('tag', '-a', 'ann', '-m', 'annotated');
		git('tag', 'light');
		git('branch', 'feature');
		const base = git('rev-parse', 'HEAD').trim();
		git('update-ref', 'refs/remotes/origin/main', base);
		git('update-ref', 'refs/remotes/upstream/dev', base);
		write('a.txt', 'two');
		git('add', '-A');
		git('commit', '-q', '-m', 'next');
		const head = git('rev-parse', 'HEAD').trim();
		const args = [
			'-c', 'log.showSignature=false', 'log', '-z', '--decorate=full', `--format=${LOG_FORMAT}`, '--topo-order',
			'--branches', '--tags', '--remotes', 'HEAD', '--',
		];
		const records = parseLog(git(...args));
		const remoteNames = ['origin', 'upstream'];
		const decorated = assembleCommits(
			records, { ...refsFromDecorations(records), head }, [], remoteNames, true, 200,
		);
		const enumerated = assembleCommits(
			records,
			{ ...parseRefsAndBranches(git('for-each-ref', `--format=${REF_BRANCH_FORMAT}`, 'refs/heads', 'refs/tags', 'refs/remotes')).refs, head },
			[], remoteNames, true, 200,
		);
		/* 装饰无法区分附注标签，标签只比名字。 */
		const strip = (commits) => commits.map((commit) => ({
			hash: commit.hash, heads: commit.heads, remotes: commit.remotes,
			tags: commit.tags.map((tag) => tag.name),
		}));
		assert.deepEqual(strip(decorated.commits), strip(enumerated.commits));
		assert.deepEqual([...decorated.tags].sort(), [...enumerated.tags].sort());
		assert.equal(decorated.head, head);
		/* 关闭远程分支时，装饰里的远程引用同样不进入提交图。 */
		const noRemotes = assembleCommits(
			records, { ...refsFromDecorations(records, [], false), head }, [], remoteNames, true, 200,
		);
		assert.ok(noRemotes.commits.every((commit) => commit.remotes.length === 0));
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});
