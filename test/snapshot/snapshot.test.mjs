/**
 * 工作区快照命令 `loadWorkingTreeSnapshot` 的契约回归：经真实路由 handler 发请求，用隔离仓库校验。
 *
 * 被测模块有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此从 `lib/` 产物导入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 建一个已配置身份的隔离仓库。
 *
 * @returns 仓库路径与 git / 写文件辅助函数。
 */
function makeRepo() {
	const repo = mkdtempSync(join(tmpdir(), 'gg-snap-'));
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const write = (name, content) => writeFileSync(join(repo, name), content);
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'snap@example.com');
	git('config', 'user.name', 'Snap');
	return { repo, git, write };
}

/**
 * 取一条经真实路由 handler 发请求的调用函数。
 *
 * @param repo - 仓库路径。
 * @returns 发送命令并解析响应的函数。
 */
async function makeCaller(repo) {
	const { registerGgRoutes } = await import(pathToFileURL(routesPath).href);
	const routes = new Map();
	registerGgRoutes({
		register(spec) {
			routes.set(spec.path, spec.handler);
			return () => {};
		},
	});
	const handler = routes.get('/dsh-source-control/gg/api');
	return (message) => new Promise((resolve, reject) => {
		const body = JSON.stringify({ repo, ...message });
		const req = {
			method: 'POST',
			on(event, callback) {
				if (event === 'data') callback(Buffer.from(body, 'utf8'));
				if (event === 'end') callback();
				return req;
			},
		};
		const res = {
			writeHead() {},
			end(text) {
					try { resolve(JSON.parse(text)); } catch { reject(new Error(`非 JSON 响应：${text}`)); }
			},
		};
		Promise.resolve(handler(req, res)).catch(reject);
	});
}

/** 请求一次工作区快照。 */
async function snapshot(call) {
	return call({ command: 'loadWorkingTreeSnapshot' });
}

/**
 * 作废宿主缓存后请求一次快照。
 *
 * 快照结果在宿主有短暂 TTL，测试里两次快照之间仓库已变化，必须先作废才能读到新状态。
 *
 * @param call - 发送命令的函数。
 * @returns 快照响应。
 */
async function freshSnapshot(call) {
	await call({ command: 'invalidateCache' });
	return snapshot(call);
}

/** 条目按契约四字段归一，用于逐条对照。 */
function normalize(entries) {
	return entries.map((entry) => ({
		path: entry.path,
		origPath: entry.origPath ?? null,
		index: entry.index,
		worktree: entry.worktree,
	}));
}

/**
 * 独立推导工作区条目：直接用 `git status --porcelain -z` 的原始输出，不经过被测解析层。
 *
 * v1 的两列与 v2 的 XY 同义（`.` 与空格都表示该侧无改动），重命名记录同样是新路径在前、
 * 旧路径在后；因此这份推导与快照解析互为独立实现，可用来对照。
 *
 * @param git - 在隔离仓库里执行 git 的函数。
 * @returns 四字段归一后的条目，按路径升序。
 */
function deriveEntries(git) {
	const raw = git('status', '--porcelain', '-z', '--untracked-files=all');
	const records = raw.split('\0');
	const entries = [];
	for (let at = 0; at < records.length; at += 1) {
		const record = records[at];
		if (record.length < 4) continue;
		const index = record.slice(0, 1) === '.' ? ' ' : record.slice(0, 1);
		const worktree = record.slice(1, 2) === '.' ? ' ' : record.slice(1, 2);
		const path = record.slice(3);
		let origPath = null;
		if (index === 'R' || index === 'C') {
			at += 1;
			origPath = records[at] ?? null;
		}
		entries.push({ path, origPath, index, worktree });
	}
	return entries.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * 请求一次快照，并与独立推导的条目逐条对照（含顺序）。
 *
 * @param call - 经真实路由 handler 发请求的函数。
 * @param git - 在隔离仓库里执行 git 的函数。
 * @returns 快照响应与独立推导的条目。
 */
async function snapshotWithWorkingTree(call, git) {
	const snap = await call({ command: 'loadWorkingTreeSnapshot' });
	const derived = deriveEntries(git);
	assert.deepEqual(
		normalize(snap.entries),
		derived,
		'快照条目应与 git status 的独立推导逐条全等（含顺序）',
	);
	return { snap, working: derived };
}

test('干净仓库：entries 为空且无上游', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.command, 'loadWorkingTreeSnapshot');
		assert.equal(String(snap.repo).replace(/\\/g, '/'), repo.replace(/\\/g, '/'));
		assert.equal(snap.error, null);
		assert.deepEqual(snap.entries, []);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('工作区快照：未跟踪、已修改、已暂存、重命名（含中文路径）与排序', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		write('mod.txt', 'm\n');
		write('中文原.md', 'cn\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');

		write('a.txt', 'one2\n');
		git('add', 'a.txt');
		write('mod.txt', 'm2\n');
		write('staged.txt', 's\n');
		git('add', 'staged.txt');
		git('mv', '中文原.md', '中文新.md');
		write('untracked.txt', 'u\n');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.equal(snap.entries.length, 5);

		const paths = snap.entries.map((entry) => entry.path);
		assert.deepEqual(paths, [...paths].sort((left, right) => left.localeCompare(right)), 'entries 应按 path 升序');
		for (const entry of snap.entries) {
			assert.equal(typeof entry.path, 'string');
			assert.equal(typeof entry.index, 'string');
			assert.equal(typeof entry.worktree, 'string');
			assert.equal(entry.index.length, 1, 'index 应为单个状态码');
			assert.equal(entry.worktree.length, 1, 'worktree 应为单个状态码');
		}

		const byPath = new Map(snap.entries.map((entry) => [entry.path, entry]));

		const staged = byPath.get('a.txt');
		assert.equal(staged.index, 'M');
		assert.equal(staged.worktree, ' ');
		assert.equal(staged.origPath, null);

		const modified = byPath.get('mod.txt');
		assert.equal(modified.index, ' ');
		assert.equal(modified.worktree, 'M');
		assert.equal(modified.origPath, null);

		const added = byPath.get('staged.txt');
		assert.equal(added.index, 'A');
		assert.equal(added.worktree, ' ');
		assert.equal(added.origPath, null);

		const untracked = byPath.get('untracked.txt');
		assert.equal(untracked.index, '?');
		assert.equal(untracked.worktree, '?');
		assert.equal(untracked.origPath, null);

		const renamed = byPath.get('中文新.md');
		assert.equal(renamed.index, 'R');
		assert.equal(renamed.worktree, ' ');
		assert.equal(renamed.origPath, '中文原.md');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('分离头指针：branch 为 null', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		git('checkout', '-q', '--detach');
		assert.equal(git('branch', '--show-current').trim(), '');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.equal(snap.branch, null);
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('无上游：已配置远程但分支未跟踪时 upstream 为 null、ahead/behind 为 0', async () => {
	const { repo, git, write } = makeRepo();
	const remote = mkdtempSync(join(tmpdir(), 'gg-snap-untracked-'));
	try {
		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		git('remote', 'add', 'origin', remote);
		git('fetch', '-q', 'origin');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
		rmSync(remote, { recursive: true, force: true });
	}
});

test('有上游：领先 1 落后 0', async () => {
	const { repo, git, write } = makeRepo();
	const remote = mkdtempSync(join(tmpdir(), 'gg-snap-ahead-'));
	try {
		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '--set-upstream', 'origin', 'main');

		write('a.txt', 'one\ntwo\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'second');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, 'origin/main');
		assert.equal(snap.ahead, 1);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
		rmSync(remote, { recursive: true, force: true });
	}
});

test('上游引用被删除但 branch.<name>.remote 仍在：upstream 为 null、ahead/behind 为 0', async () => {
	const { repo, git, write } = makeRepo();
	const remote = mkdtempSync(join(tmpdir(), 'gg-snap-gone-'));
	try {
		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '--set-upstream', 'origin', 'main');
		git('update-ref', '-d', 'refs/remotes/origin/main');

		assert.equal(git('config', 'branch.main.remote').trim(), 'origin');
		assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main').trim(), '');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.equal(snap.branch, 'main');
		assert.equal(snap.upstream, null);
		assert.equal(snap.ahead, 0);
		assert.equal(snap.behind, 0);
	} finally {
		rmSync(repo, { recursive: true, force: true });
		rmSync(remote, { recursive: true, force: true });
	}
});

test('上游是名字形如 `heads/x` 的本地分支时，引用仍是那个本地分支', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n')
		git('add', '-A')
		git('commit', '-q', '-m', 'base')
		git('branch', 'heads/foo')
		git('branch', '--set-upstream-to=heads/foo', 'main')
		// git 打印的短名是 `heads/foo`：不能只试 `refs/heads/foo`。
		assert.equal(git('for-each-ref', '--format=%(upstream)', 'refs/heads/main').trim(), 'refs/heads/heads/foo')
		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git)
		assert.equal(snap.error, null)
		assert.equal(snap.upstreamRef, 'refs/heads/heads/foo', '完整引用是那个本地分支')
	} finally {
		rmSync(repo, { recursive: true, force: true })
	}
})

test('上游是名字形如 `remotes/x` 的本地分支时，引用仍按本地分支给出', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n')
		git('add', '-A')
		git('commit', '-q', '-m', 'base')
		git('branch', 'remotes/origin/main')
		// 同名远程跟踪引用不在场：只有本地分支这一种可能。
		git('branch', '--set-upstream-to=remotes/origin/main', 'main')
		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git)
		assert.equal(snap.error, null)
		assert.equal(snap.upstreamRef, 'refs/heads/remotes/origin/main', '完整引用取本地分支')
	} finally {
		rmSync(repo, { recursive: true, force: true })
	}
})

test('对照：复杂工作区下快照条目与 git status 的独立推导一致', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('keep.txt', 'keep\n');
		write('mod.txt', 'm\n');
		write('del.txt', 'd\n');
		write('中文旧.md', 'cn\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');

		write('mod.txt', 'm2\n');
		git('add', 'mod.txt');
		write('mod.txt', 'm3\n');
		git('rm', '-q', 'del.txt');
		git('mv', '中文旧.md', '中文新.md');
		write('keep.txt', 'keep2\n');
		write('untracked.txt', 'u\n');

		const { snap } = await snapshotWithWorkingTree(await makeCaller(repo), git);
		assert.equal(snap.error, null);
		assert.ok(snap.entries.length > 0, '复杂工作区应有条目');

		const byPath = new Map(normalize(snap.entries).map((entry) => [entry.path, entry]));
		assert.equal(byPath.get('mod.txt').index, 'M');
		assert.equal(byPath.get('mod.txt').worktree, 'M');
		assert.equal(byPath.get('del.txt').index, 'D');
		assert.equal(byPath.get('keep.txt').worktree, 'M');
		assert.equal(byPath.get('中文新.md').index, 'R');
		assert.equal(byPath.get('中文新.md').origPath, '中文旧.md');
		assert.equal(byPath.get('untracked.txt').index, '?');
		assert.equal(byPath.get('untracked.txt').worktree, '?');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('非仓库：不起子进程，直接回空快照', async () => {
	const absent = join(tmpdir(), `gg-snap-absent-${Date.now()}`);
	const snap = await snapshot(await makeCaller(absent));
	assert.equal(snap.command, 'loadWorkingTreeSnapshot');
	/*
	 * 非仓库路径不会让每条 git 命令各自失败一遍：工作区根常常只是一层目录，那样一轮刷新会起
	 * 五六个必定失败的子进程。判据是文件系统，命中即回空快照，error 保持 null。
	 */
	assert.equal(snap.error, null, '非仓库不是错误状态');
	assert.equal(snap.branch, null);
	assert.equal(snap.upstream, null);
	assert.equal(snap.ahead, 0);
	assert.equal(snap.behind, 0);
	assert.equal(snap.operation, null);
	assert.equal((snap.entries ?? []).length, 0, '非仓库没有工作区条目');
});

test('合并状态：冲突合并与无冲突 --no-commit 合并都判为合并中', async () => {
	/*
	 * 两种情形都要覆盖：`--no-commit` 的无冲突合并没有 unmerged 记录，
	 * 只看 `git status` 的冲突列会漏判。
	 */
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'base\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('checkout', '-q', '-b', 'feat');
		write('a.txt', 'feat\n');
		git('commit', '-q', '-am', 'feat');
		git('checkout', '-q', 'main');
		write('a.txt', 'main\n');
		git('commit', '-q', '-am', 'main');

		const call = await makeCaller(repo);
		assert.equal((await freshSnapshot(call)).operation, null, '未合并时没有停下的操作');

		// 冲突合并：git 以非零退出，合并状态仍建立。
		try { git('merge', 'feat'); } catch { /* 冲突时 git 非零退出 */ }
		assert.equal((await freshSnapshot(call)).operation, 'merge', '冲突合并应判为合并中');

		assert.equal((await freshSnapshot(call)).operation, 'merge', '冲突合并判为合并');

		const aborted = await call({ command: 'abortOperation', operation: 'merge' });
		assert.equal(aborted.error, null, '中止合并应成功');
		const after = await freshSnapshot(call);
		assert.equal(after.operation, null, '中止后不再处于合并中');
		assert.equal(after.operation, null, '中止后没有停下的操作');
		assert.equal(after.entries.length, 0, '中止后工作区恢复干净');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('合并状态：无冲突的 --no-commit 合并也判为合并中', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'base\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('checkout', '-q', '-b', 'feat');
		write('b.txt', 'feat\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'feat');
		git('checkout', '-q', 'main');
		write('c.txt', 'main\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'main');
		git('merge', '--no-ff', '--no-commit', 'feat');

		const call = await makeCaller(repo);
		const snap = await snapshot(call);
		assert.equal(snap.entries.some((entry) => entry.index === 'U' || entry.worktree === 'U'), false, '没有冲突记录');
		assert.equal(snap.operation, 'merge', '仍应判为合并中');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('合并状态：冲突合并后不作废缓存也能读到合并状态', async () => {
	/*
	 * 冲突合并以非零退出，但已建立待合并状态与未解决条目。宿主快照缓存由写命令结束时的通知
	 * 清空；只在退出码为 0 时通知会让这里读到合并前的快照。
	 */
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'base\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		git('checkout', '-q', '-b', 'feat');
		write('a.txt', 'feat\n');
		git('commit', '-q', '-am', 'feat');
		git('checkout', '-q', 'main');
		write('a.txt', 'main\n');
		git('commit', '-q', '-am', 'main');

		const call = await makeCaller(repo);
		const before = await snapshot(call);
		assert.equal(before.operation, null);
		assert.deepEqual(before.entries, []);

		const merged = await call({ command: 'merge', obj: 'feat', actionOn: 'Branch', createNewCommit: true });
		assert.equal(typeof merged.error, 'string', '冲突合并不以成功返回');

		// 不作废缓存：写命令结束时的通知应已清空宿主快照缓存。
		const after = await snapshot(call);
		assert.equal(after.operation, 'merge', '冲突合并后应读到合并中');
		assert.equal(after.entries.some((entry) => entry.index === 'U'), true, '冲突条目应出现');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});
/** 跑一条预期非零退出的 git，冲突时 git 以非零结束。 */
function gitAllowingFailure(repo, ...args) {
	try {
		execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
	} catch {
		/* 冲突与中止都以非零退出，状态看快照而非退出码 */
	}
}

test('操作状态：拣选、还原与变基停下都判出具体操作', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c1');
		git('checkout', '-q', '-b', 'feat');
		write('a.txt', 'feat\n');
		git('commit', '-q', '-am', 'f2');
		git('checkout', '-q', 'main');
		write('a.txt', 'main\n');
		git('commit', '-q', '-am', 'main2');

		const call = await makeCaller(repo);
		assert.equal((await snapshot(call)).operation, null, '干净工作区没有停下的操作');

		gitAllowingFailure(repo, 'cherry-pick', 'feat');
		const picked = await freshSnapshot(call);
		assert.equal(picked.operation, 'cherry-pick', '拣选冲突停下判为拣选');
		assert.equal(picked.operation, 'cherry-pick', '拣选停下是一步拣选，不是合并');

		const abortedPick = await call({ command: 'abortOperation', operation: 'cherry-pick' });
		assert.equal(abortedPick.error, null, '中止拣选应成功');
		assert.equal((await freshSnapshot(call)).operation, null, '中止拣选后没有停下的操作');

		// 还原一次改动同一行的提交同样停在冲突上。
		write('a.txt', 'two\n');
		git('commit', '-q', '-am', 'c2');
		write('a.txt', 'three\n');
		git('commit', '-q', '-am', 'c3');
		gitAllowingFailure(repo, 'revert', '--no-edit', 'HEAD~1');
		assert.equal((await freshSnapshot(call)).operation, 'revert', '还原冲突停下判为还原');
		const abortedRevert = await call({ command: 'abortOperation', operation: 'revert' });
		assert.equal(abortedRevert.error, null, '中止还原应成功');
		assert.equal((await freshSnapshot(call)).operation, null, '中止还原后没有停下的操作');

		// 变基停下写的是 rebase-merge 目录，与合并、拣选的登记项都不同。
		git('checkout', '-q', '-b', 'side', 'HEAD~1');
		write('a.txt', 'side\n');
		git('commit', '-q', '-am', 'side1');
		git('checkout', '-q', 'main');
		gitAllowingFailure(repo, 'rebase', 'side');
		assert.equal((await freshSnapshot(call)).operation, 'rebase', '变基停下判为变基');
		const abortedRebase = await call({ command: 'abortOperation', operation: 'rebase' });
		assert.equal(abortedRebase.error, null, '中止变基应成功');
		assert.equal((await freshSnapshot(call)).operation, null, '中止变基后没有停下的操作');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('操作状态：apply 后端的变基与 git am 共用目录名，只认变基', async () => {
	const { repo, git, write } = makeRepo();
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c1');
		git('format-patch', '-1', '-o', 'patches');
		write('a.txt', 'two\n');
		git('commit', '-q', '-am', 'c2');

		const call = await makeCaller(repo);
		// git am 停在 rebase-apply 目录上，但那份目录里没有 rebasing 标记。
		gitAllowingFailure(repo, 'am', join(repo, 'patches', '0001-c1.patch'));
		assert.equal((await freshSnapshot(call)).operation, null, 'git am 不算仓库操作');
		gitAllowingFailure(repo, 'am', '--abort');

		git('config', 'rebase.backend', 'apply');
		git('checkout', '-q', '-b', 'side', 'HEAD~1');
		write('a.txt', 'side\n');
		git('commit', '-q', '-am', 'side1');
		git('checkout', '-q', 'main');
		gitAllowingFailure(repo, 'rebase', 'side');
		assert.equal((await freshSnapshot(call)).operation, 'rebase', 'apply 后端的变基同样判为变基');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});
