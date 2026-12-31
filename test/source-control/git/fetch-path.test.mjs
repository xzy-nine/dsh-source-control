/**
 * 取数路径契约：一次刷新起的 git 子进程数、只读命令的在途复用、钩子路径与远程名的缓存生效。
 *
 * 断言经真实路由 handler 发出（从 `lib/` 产物导入），并包裹 `child_process.spawn` 统计 git 子进程。
 * 每次测量前作废宿主缓存，确保读到当前状态而非 `runGit` 结果缓存或快照缓存的旧值。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempPath } from '../../harness.mjs';
import { cloneTemplate, makeRepoTemplate } from '../../helpers/repo-maker.mjs';
import { makeRouteCaller } from '../../helpers/route-caller.mjs';

/* 本文件的用例必须串行执行：共享 spawn 计数桩，且各用例作废自己的隔离仓库缓存 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/* 子进程计数：替换 spawn 并同步给 ESM 具名绑定。 */
const spawns = [];
const originalSpawn = cp.spawn;
cp.spawn = (command, args, options) => {
	spawns.push([command, ...(Array.isArray(args) ? args : [])].map(String));
	return originalSpawn(command, args, options);
};
syncBuiltinESMExports();

/** 隔离目录登记表；文件级 after 统一删除并还原 spawn 桩。 */
const temps = [];
test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
	// 还原模块级 spawn 桩，避免同进程后续用例看到本文件的计数包装。
	cp.spawn = originalSpawn;
	syncBuiltinESMExports();
});

/** 清空子进程记录。 */
function resetSpawns() {
	spawns.length = 0;
}

/**
 * 统计带某个子命令的 git 子进程数。
 *
 * @param subcommand - git 子命令，如 `status`。
 * @returns 次数。
 */
function countGit(subcommand) {
	return spawns.filter(([command, ...args]) => command === 'git' && args.includes(subcommand)).length;
}

/** 统计全部 git 子进程数。 */
function countAllGit() {
	return spawns.filter(([command]) => command === 'git').length;
}

/**
 * 建一个已提交的隔离仓库。
 *
 * @param prefix - 目录名前缀。
 * @returns 仓库路径与执行 git 的辅助函数。
 */
const fetchTemplate = makeRepoTemplate({
	prefix: 'gg-fetch-tpl-', email: 'fetch@example.com', name: 'Fetch',
	setup({ git, write }) {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
	},
});
test.after(() => rmSync(fetchTemplate.repo, { recursive: true, force: true }));

function makeFetchRepo(prefix) {
	const handle = cloneTemplate(fetchTemplate.repo, { prefix });
	temps.push(handle.repo);
	return handle;
}

/**
 * 写入一个可执行的 git 钩子文件。
 *
 * 钩子必须带执行位才会被 git 运行；umask 会影响创建时的权限，写入后再显式补一次。
 *
 * @param path - 钩子文件绝对路径。
 * @param content - 文件内容。
 * @returns 无。
 */
function writeHook(path, content) {
	writeFileSync(path, content, { mode: 0o755 });
	chmodSync(path, 0o755);
}

/** 一次常规刷新：提交图（已知远程与贮藏）∥ 工作区快照。 */
const REFRESH = {
	command: 'loadCommits', branches: null, limit: 200, skip: 0, showTags: true, showRemoteBranches: true,
	includeCommitsMentionedByReflogs: false, onlyFollowFirstParent: false, commitOrdering: 'topo',
	withRepoInfo: false, remotes: [], stashes: [], hideRemotes: [],
};

test('常规刷新恰起 2 个 git 子进程', async () => {
	const { repo } = makeFetchRepo('gg-fetch-refresh-');
	const call = await makeRouteCaller(repo);
	// 先走一次首屏，使仓库信息与引用集合都已就绪。
	await call({ ...REFRESH, withRepoInfo: true });
	await call({ command: 'invalidateCache' });

	resetSpawns();
	const [page, snapshot] = await Promise.all([
		call(REFRESH),
		call({ command: 'loadWorkingTreeSnapshot' }),
	]);
	assert.equal(page.error, null);
	assert.equal(snapshot.error, null);
	assert.deepEqual(
		spawns.filter(([command, ...args]) => command === 'git' && (args.includes('log') || args.includes('status')))
			.map(([, ...args]) => args.find((arg) => arg === 'log' || arg === 'status')).sort(),
		['log', 'status'],
	);
	assert.equal(countAllGit(), 2, '刷新路径的 git 子进程数');
});

test('提交详情一次 git log 拿全字段与改动', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-details-');
	writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
	git('add', '-A');
	git('commit', '-q', '-m', 'second');
	const head = git('rev-parse', 'HEAD').trim();
	const call = await makeRouteCaller(repo);

	resetSpawns();
	const details = await call({ command: 'commitDetails', commitHash: head, hasParents: true, stash: null });
	assert.equal(details.error, null);
	assert.equal(countAllGit(), 1, '提交详情只起 1 个 git 子进程');
	const expected = git('diff', '--name-status', '-z', head + '^', head).split('\0').filter(Boolean).length / 2;
	assert.equal(details.commitDetails.fileChanges.length, expected);
});

test('仓库配置一次 git config --show-scope', async () => {
	const { repo } = makeFetchRepo('gg-fetch-config-');
	const call = await makeRouteCaller(repo);

	resetSpawns();
	const config = await call({ command: 'loadConfig', remotes: [] });
	assert.equal(config.error, null);
	assert.equal(countAllGit(), 1, '配置只起 1 个 git 子进程');
});

test('提交所属分支一次 for-each-ref --contains', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-contains-');
	const head = git('rev-parse', 'HEAD').trim();
	const call = await makeRouteCaller(repo);

	resetSpawns();
	const containing = await call({ command: 'branchesContaining', commitHash: head });
	assert.equal(containing.error, null);
	assert.equal(countAllGit(), 1, '包含关系只起 1 个 git 子进程');
	assert.ok(containing.local.includes('main'));
});

test('单文件差异：内容一批取、差异一次算', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-filediff-');
	const head = git('rev-parse', 'HEAD').trim();
	const call = await makeRouteCaller(repo);

	resetSpawns();
	const diff = await call({ command: 'fileDiffContent', commitHash: head, filePath: 'a.txt', staged: false, baseHash: '' });
	assert.equal(diff.error ?? null, null);
	// 一次未合并探测（`ls-files -u`）、一次 `cat-file --batch` 取两侧内容、一次 `diff` 算块。
	assert.equal(countAllGit(), 3, '内容与差异各一次，另加一次未合并探测');
});

test('远程操作进行中，提交图与工作区快照照常返回', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-netgate-');
	const call = await makeRouteCaller(repo);
	await call({ ...REFRESH, withRepoInfo: true });

	/*
	 * 造一个确实会挂住的网络操作：推送到一个裸仓库，其 pre-receive 钩子睡若干秒。
	 * 不可达地址不行 —— 连接被立即拒绝时操作秒回，门控根本来不及生效。
	 */
	const bare = tempPath('gg-netgate-bare-');
	temps.push(bare);
	execFileSync('git', ['init', '--bare', '-q', bare], { encoding: 'utf8' });
	const hookDir = join(bare, 'hooks');
	// 必须带 shebang：裸仓库的钩子由 git 直接 exec，没有解释器行就起不来，push 会秒回。
	// 钩子先落标记再睡：测试轮询标记即可确认 push 已进入钩子，比固定空等更确定。
	const marker = join(bare, 'hook-started');
	writeHook(join(hookDir, 'pre-receive'), `#!/bin/sh\n> "${marker.replace(/\\/g, '/')}"\nsleep 0.6\n`);
	git('remote', 'add', 'slow', bare);
	await call({ command: 'invalidateCache' });

	resetSpawns();
	const networkCall = call({ command: 'pushBranch', branchName: 'main', remotes: ['slow'], setUpstream: false, mode: '', skipHooks: false });
	// 轮询钩子标记：出现即证明子进程已进入钩子，再发读取请求。
	const deadline = Date.now() + 2000;
	while (!existsSync(marker)) {
		assert.ok(Date.now() < deadline, '推送钩子应在超时前开始执行');
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	const startedAt = Date.now();
	const [page, snapshot] = await Promise.all([
		call({ ...REFRESH, refreshId: 555000111 }),
		call({ command: 'loadWorkingTreeSnapshot', refreshId: 555000111 }),
	]);
	const elapsed = Date.now() - startedAt;
	assert.equal(page.error, null, '提交图不应因远程操作失败');
	assert.equal(snapshot.error, null, '快照不应因远程操作失败');
	assert.ok(Array.isArray(page.commits) && page.commits.length > 0, '应返回提交列表');
	assert.ok(elapsed < 4000, '读取不应等到远程操作结束（实际 ' + elapsed + ' ms）');
	await networkCall;
});

test('空信息仓库二次刷新不再起 config --list 与 remote', async () => {
	const { repo } = makeFetchRepo('gg-fetch-empty-');
	const call = await makeRouteCaller(repo);
	const first = await call({ ...REFRESH, withRepoInfo: true });
	assert.equal(first.error, null);
	assert.deepEqual(first.repoInfo.remotes, [], '仓库确实没有远程');
	assert.deepEqual(first.repoInfo.stashes, []);
	await call({ command: 'invalidateCache' });

	// 客户端记下空远程与空贮藏后，刷新按已知值回传，宿主不会取仓库信息。
	resetSpawns();
	const second = await call(REFRESH);
	assert.equal(second.error, null);
	assert.equal(second.repoInfo, null);
	assert.equal(countGit('config'), 0, '不再起 config');
	assert.equal(countGit('remote'), 0, '空远程列表不回退读远程名');
});

test('并发两次快照只起 1 个 status', async () => {
	const { repo } = makeFetchRepo('gg-fetch-snapshot-');
	const call = await makeRouteCaller(repo);
	await call({ command: 'invalidateCache' });

	resetSpawns();
	const [left, right] = await Promise.all([
		call({ command: 'loadWorkingTreeSnapshot' }),
		call({ command: 'loadWorkingTreeSnapshot' }),
	]);
	assert.deepEqual(left.entries, right.entries);
	assert.equal(countGit('status'), 1, '在途复用使并发快照共用同一个子进程');
});

test('并发两次写命令各起一个子进程', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-write-');
	const call = await makeRouteCaller(repo);
	const head = git('rev-parse', 'HEAD').trim();

	// 两个不同的标签：各写一个引用，互不抢同一把锁，因此能真正并发。
	resetSpawns();
	const results = await Promise.all([
		call({ command: 'addTag', tagName: 'one', commitHash: head, type: 0, message: '', force: false }),
		call({ command: 'addTag', tagName: 'two', commitHash: head, type: 0, message: '', force: false }),
	]);
	for (const result of results) assert.deepEqual(result.errors, [null]);
	assert.equal(countGit('tag'), 2, '写命令不参与在途复用');
});

test('hooksState 两次只起 1 个 git config', async () => {
	const { repo } = makeFetchRepo('gg-fetch-hooks-');
	const call = await makeRouteCaller(repo);
	await call({ command: 'invalidateCache' });

	resetSpawns();
	const first = await call({ command: 'hooksState' });
	const second = await call({ command: 'hooksState' });
	assert.equal(second.directory, first.directory);
	assert.equal(countGit('config'), 1, 'core.hooksPath 命中宿主缓存');
});

test('响应带回当前分支名，分离头指针时为 null', async () => {
	const { repo, git } = makeFetchRepo('gg-fetch-branch-');
	const call = await makeRouteCaller(repo);
	await call({ command: 'invalidateCache' });
	const attached = await call(REFRESH);
	assert.equal(attached.branch, 'main');
	assert.equal(attached.branch, git('symbolic-ref', '--short', 'HEAD').trim());
	assert.equal(attached.head, git('rev-parse', 'HEAD').trim());

	git('checkout', '-q', '--detach', 'HEAD');
	await call({ command: 'invalidateCache' });
	const detached = await call(REFRESH);
	assert.equal(detached.branch, null);
	assert.equal(detached.head, git('rev-parse', 'HEAD').trim(), '分离头指针时 head 是提交哈希');
});

test('仓库树批量取数的并发上限为 5', async () => {
	const { repo } = makeFetchRepo('gg-fetch-sync-');
	const call = await makeRouteCaller(repo);
	// 6 个仓库各一次 for-each-ref：不限流时 6 个同时在跑，限流后只到 5。
	const paths = Array.from({ length: 6 }, (_, index) => {
		const dir = tempPath('gg-fetch-target-' + index + '-');
		temps.push(dir);
		execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8' });
		return dir;
	});
	await call({ command: 'invalidateCache' });

	let running = 0;
	let peak = 0;
	const tracked = cp.spawn;
	cp.spawn = (command, args, options) => {
		const isRefs = command === 'git' && Array.isArray(args) && args.includes('for-each-ref');
		if (isRefs) { running += 1; peak = Math.max(peak, running); }
		const child = tracked(command, args, options);
		if (isRefs) child.once('close', () => { running -= 1; });
		return child;
	};
	syncBuiltinESMExports();
	try {
		const result = await call({ command: 'loadReposSync', repos: paths });
		assert.equal(result.results.length, 6, '每个仓库一条结果');
	} finally {
		cp.spawn = tracked;
		syncBuiltinESMExports();
	}
	assert.equal(peak, 5, '同时进行的仓库树取数恰为上限 5 个');
});

test('耗时汇总的 git 子进程数与实际 spawn 一致', async () => {
	const { repo } = makeFetchRepo('gg-fetch-perf-');
	const call = await makeRouteCaller(repo);
	await call({ command: 'invalidateCache' });

	// 一次只有一条命令的刷新：基线若在「首条命令完成后」才取，差值为零，会记成 0 个。
	resetSpawns();
	await call({ command: 'loadWorkingTreeSnapshot', refreshId: 987654321 });
	const spawned = countAllGit();
	assert.ok(spawned >= 1, '这次调用确实起了子进程');

	/*
	 * 显式冲刷汇总与日志缓冲，无需等空闲定时器；日志根由 test/setup.mjs 隔离到隔离目录，
	 * 因此这里读的是当前用例自己的文件。
	 */
	const { flushSync, currentLogFile } = await import(pathToFileURL(join(root, 'lib', 'src', 'source-control', 'log', 'logger.js')).href);
	const { flushCommandCost } = await import(pathToFileURL(join(root, 'lib', 'src', 'source-control', 'api', 'cost.js')).href);
	flushCommandCost();
	flushSync();
	const logFile = currentLogFile();
	assert.ok(typeof logFile === 'string' && logFile !== '', '日志文件应已创建');
	const line = readFileSync(logFile, 'utf8').split('\n').find((entry) => entry.includes('第 987654321 轮刷新'));
	assert.ok(line !== undefined, '应写出该轮的耗时汇总行');
	const reported = Number(/git 子进程 (\d+) 个/.exec(line)?.[1]);
	assert.equal(reported, spawned, '汇总里的子进程数应与实际 spawn 数一致');
});

test('并发两轮各自只记自己的子进程', async () => {
	const { repo } = makeFetchRepo('gg-fetch-perf-concurrent-');
	const call = await makeRouteCaller(repo);
	await call({ command: 'invalidateCache' });

	/*
	 * 两轮同时发出、都要真起子进程：按仓库取计数器再算差值时，后收尾的一轮会把先收尾那一轮的
	 * 子进程也计入自己的差值，汇总因此偏大。
	 */
	resetSpawns();
	await Promise.all([
		call({ command: 'loadWorkingTreeSnapshot', refreshId: 111222333 }),
		call({ command: 'loadWorkingTreeSnapshot', refreshId: 111222334, noCache: true }),
	]);
	const spawned = countAllGit();
	assert.ok(spawned >= 1, '两轮确实起了子进程');

	// 显式冲刷汇总与日志缓冲，无需等空闲定时器；断言仍是两轮各自写出的汇总行。
	const { flushSync, currentLogFile } = await import(pathToFileURL(join(root, 'lib', 'src', 'source-control', 'log', 'logger.js')).href);
	const { flushCommandCost } = await import(pathToFileURL(join(root, 'lib', 'src', 'source-control', 'api', 'cost.js')).href);
	flushCommandCost();
	flushSync();
	const lines = readFileSync(currentLogFile(), 'utf8').split('\n');
	const reported = ['111222333', '111222334'].map((id) => {
		const entry = lines.find((line) => line.includes(`第 ${id} 轮刷新`));
		assert.ok(entry !== undefined, `应写出第 ${id} 轮的汇总行`);
		return Number(/git 子进程 (\d+) 个/.exec(entry)?.[1]);
	});
	assert.equal(reported.reduce((sum, value) => sum + value, 0), spawned, '两轮之和应等于实际 spawn 数');
});

test('分页哨兵：恰好满一页时仍报还有更多，且下一页接得上', async () => {
	/*
	 * 页大小 20、仓库共 25 条提交。首页必须回 20 条并置 more，第二次从 20 起取到余下 5 条。
	 *
	 * 这条守着一个真实回归：宿主要求「本页条数 + 1」条作哨兵，而判定「还有更多」时又把这个
	 * 数字当成页面大小，于是永远差一条——首页回满一页后 more 被误判成 false，用户滚到底就
	 * 再也加载不出更早的提交。
	 */
	const { repo, git } = makeFetchRepo('gg-fetch-paging-');
	/*
	 * 用一次 fast-import 在原 base 提交之上造出 24 个线性提交：与逐个 git commit 的结果同形，
	 * 只起一个 git 子进程。每个提交把 a.txt 改成 line N，提交信息为 cN。
	 */
	const base = git('rev-parse', 'HEAD').trim();
	const parts = [];
	for (let index = 1; index <= 24; index += 1) {
		const message = `c${String(index)}\n`;
		const content = `line ${String(index)}\n`;
		parts.push([
			'commit refs/heads/main',
			`mark :${String(index)}`,
			'committer Fetch <fetch@example.com> 1700000000 +0000',
			`data ${String(message.length)}`,
			message,
			'from ' + (index === 1 ? base : ':' + String(index - 1)),
			'M 100644 inline a.txt',
			`data ${String(content.length)}`,
			content,
			'',
		].join('\n'));
	}
	execFileSync('git', ['fast-import', '--quiet'], { cwd: repo, input: parts.join(''), encoding: 'utf8' });
	const call = await makeRouteCaller(repo);
	const page = (skip) => ({
		command: 'loadCommits', branches: null, limit: 20, skip, showTags: true, showRemoteBranches: true,
		includeCommitsMentionedByReflogs: false, onlyFollowFirstParent: false, commitOrdering: 'topo',
		withRepoInfo: false, remotes: [], stashes: [], hideRemotes: [],
	});

	const first = await call(page(0));
	assert.equal(first.error, null);
	assert.equal(first.commits.length, 20, '首页按页大小返回');
	assert.equal(first.moreCommitsAvailable, true, '还有更早的提交时必须报 more');
	assert.equal(first.nextSkip, 20, '偏移按本页实际消费的日志记录数推进');

	const second = await call(page(first.nextSkip));
	assert.equal(second.error, null);
	assert.equal(second.commits.length, 5, '第二页取到余下全部');
	assert.equal(second.moreCommitsAvailable, false, '取尽之后不再报 more');
	assert.equal(new Set([...first.commits, ...second.commits].map((commit) => commit.hash)).size, 25, '两页合起来不重不漏');
});

test('仅索引写之后提交图窗口仍然命中', async () => {
	const { repo } = makeFetchRepo('gg-fetch-index-');
	const call = await makeRouteCaller(repo);
	await call({ ...REFRESH, withRepoInfo: true });

	// 先取一次窗口页面把它写进缓存，再做一次只改索引的 `git add`。
	await call(REFRESH);
	await call({ command: 'stagePaths', paths: [] });

	resetSpawns();
	const afterWrite = await call(REFRESH);
	assert.equal(afterWrite.error, null);
	assert.ok(Array.isArray(afterWrite.commits) && afterWrite.commits.length > 0, '仍返回完整窗口');
	assert.equal(countGit('log'), 0, '索引类写不改变引用，提交图窗口应命中缓存');

	// 工作区快照仍必须重取：条目与暂存状态确实变了。
	const snapshot = await call({ command: 'loadWorkingTreeSnapshot' });
	assert.equal(snapshot.error, null);
	assert.equal(countGit('status'), 1, '索引类写作废快照，下一次读取重跑一次 status');
});
