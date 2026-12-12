/**
 * 仓库变化监视的判据：路径归属、工具调用节流的扫描触发、会话空闲的全局刷新与结构比对。
 *
 * 扫描由 `setRepositoryScanForTest` 换成计数替身，用例因此不读真实文件系统，也不依赖目录事件。
 * 定时器窗口由 `setToolScanThrottleForTest` / `setSessionIdleDelayForTest` 收窄到毫秒级。
 *
 * 用例必须串行执行：登记表、定时器与订阅者都是模块级单例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importHostModule } from '../lib-import.mjs';
import { serial } from '../harness.mjs';

const module = await importHostModule('source-control/repo-watcher.js');
const {
	closeRepositoryWatchers, noteContextTouch, noteSessionIdle, noteSessionIdleSoon, noteToolActivity,
	onRepositoryTreeChange, onRepositoryWorktreeChange, scanRepositoriesNow,
	setRepositoryScanForTest, setSessionIdleDelayForTest, setToolScanThrottleForTest,
} = module;
const {
	registerRepositories, registerWorkspace, repositoryOwningPath,
} = await importHostModule('source-control/repo-watch-registry.js');

/**
 * 等条件成立。
 *
 * @param predicate - 判定函数。
 * @param timeoutMs - 超时毫秒数。
 * @returns 成立时为 true。
 */
async function waitFor(predicate, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await new Promise((done) => setTimeout(done, 10));
	}
	return false;
}

/**
 * 造一个按工作区根返回仓库集合的扫描替身。
 *
 * `repos` 可在用例中途改写，用来制造仓库增删。
 *
 * @returns 扫描函数、调用记录与可改写的仓库集合。
 */
function fakeScanner() {
	const calls = [];
	const repos = new Map();
	const scan = async (root, options) => {
		calls.push({ root, options });
		const nodes = (repos.get(root) ?? []).map((path) => ({ kind: 'repo', path, children: [] }));
		return { nodes, truncated: false, usedCache: options.knownRepos !== undefined };
	};
	return { scan, calls, repos };
}

/**
 * 让一个工作区返回固定的仓库集合。
 *
 * @param harness - 扫描替身。
 * @param root - 工作区根。
 * @param paths - 顶层仓库路径。
 * @returns 无。
 */
function setRepos(harness, root, paths) {
	harness.repos.set(root, paths);
}

/** 在指定目录执行一次 git。 */
function gitIn(cwd, ...args) {
	return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/** 把监视模块恢复到初始状态并撤销扫描替身。 */
function reset() {
	closeRepositoryWatchers();
	setRepositoryScanForTest(null);
	setToolScanThrottleForTest(3000);
	setSessionIdleDelayForTest(5000);
}

test('未登记任何仓库时路径不归属任何仓库', () => {
	try {
		assert.equal(repositoryOwningPath(''), null);
		assert.equal(repositoryOwningPath(join('root', 'unknown', 'a.ts')), null);
	} finally {
		reset();
	}
});

serial('路径归属按登记的最深仓库折算', () => {
	try {
		const repo = join('root', 'alpha');
		const submodule = join(repo, 'vendor', 'dep');
		registerRepositories([repo, submodule]);
		assert.equal(repositoryOwningPath(repo), repo, '仓库根归属该仓库');
		assert.equal(repositoryOwningPath(join(repo, 'src', 'deep', 'a.ts')), repo, '仓库内的路径归属该仓库');
		assert.equal(repositoryOwningPath(join(submodule, 'a.ts')), submodule, '子模块内的路径归属子模块');
		assert.equal(repositoryOwningPath(join('root', 'other', 'a.ts')), null, '登记范围外的路径不归属');
	} finally {
		reset();
	}
});

serial('上下文事件按所属仓库发一次内容变化通知', async () => {
	try {
		const repo = join('root', 'alpha');
		const seen = [];
		const off = onRepositoryWorktreeChange((path) => { seen.push(path); });
		registerRepositories([repo]);
		noteContextTouch(join(repo, 'src', 'a.ts'));
		assert.ok(await waitFor(() => seen.length > 0), '上下文事件应触发内容变化通知');
		assert.deepEqual(seen, [repo]);
		off();
	} finally {
		reset();
	}
});

serial('节流窗口内的多次工具调用只触发一次扫描', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(120);
		const root = join('root', 'ws');
		setRepos(harness, root, [join(root, 'alpha')]);
		registerWorkspace(root);
		for (let index = 0; index < 5; index += 1) noteToolActivity();
		assert.ok(await waitFor(() => harness.calls.length > 0), '节流窗口到期应扫描一次');
		// 再等一个窗口，确认窗口内的其余调用没有各排一次扫描。
		await new Promise((done) => setTimeout(done, 200));
		assert.equal(harness.calls.length, 1, '窗口内只扫描一次');
	} finally {
		reset();
	}
});

serial('节流窗口到期后的工具调用另起一次扫描', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(80);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		noteToolActivity();
		assert.ok(await waitFor(() => harness.calls.length === 1), '第一次扫描');
		await new Promise((done) => setTimeout(done, 120));
		noteToolActivity();
		assert.ok(await waitFor(() => harness.calls.length === 2), '窗口过后再调一次应再扫描');
	} finally {
		reset();
	}
});

serial('tools/result 的嵌套调用不单独计数', async () => {
	const harness = fakeScanner();
	const disposers = [];
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(60);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);

		const { registerGgRoutes } = await importHostModule('source-control/routes.js');
		const listeners = new Map();
		const ctx = {
			on(event, listener) {
				listeners.set(event, listener);
				return () => { listeners.delete(event); };
			},
		};
		disposers.push(...registerGgRoutes({ register() { return () => {}; } }, undefined, ctx));
		const onResult = listeners.get('tools/result');
		assert.equal(typeof onResult, 'function', '应订阅 tools/result');

		for (let index = 0; index < 4; index += 1) onResult({ parent: { token: 'p' } });
		await new Promise((done) => setTimeout(done, 150));
		assert.equal(harness.calls.length, 0, '嵌套调用不触发扫描');

		onResult({});
		assert.ok(await waitFor(() => harness.calls.length === 1), '顶层结算触发一次扫描');
	} finally {
		for (const dispose of disposers) dispose();
		reset();
	}
});

serial('会话空闲做一次全局刷新，并通知扫描看不到的已登记仓库', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const top = join(root, 'alpha');
		const worktree = join(root, 'alpha-wt');
		setRepos(harness, root, [top]);
		registerRepositories([top, worktree]);
		registerWorkspace(root);
		const seen = [];
		const off = onRepositoryWorktreeChange((path) => { seen.push(path); });
		await noteSessionIdle();
		assert.equal(harness.calls.length, 1, '会话空闲扫描一次');
		assert.ok(seen.includes(top), '顶层仓库发内容变化通知');
		assert.ok(seen.includes(worktree), '扫描看不到的工作树逐个通知');
		off();
	} finally {
		reset();
	}
});

serial('仓库集合变化发结构事件，其余仓库发内容变化通知', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const alpha = join(root, 'alpha');
		setRepos(harness, root, [alpha]);
		// 登记时面板已拿到这个仓库：首轮扫描因此不是「多出一个仓库」。
		registerRepositories([alpha]);
		registerWorkspace(root);
		const trees = [];
		const contents = [];
		const offTree = onRepositoryTreeChange((path) => { trees.push(path); });
		const offContent = onRepositoryWorktreeChange((path) => { contents.push(path); });
		await scanRepositoriesNow();
		assert.deepEqual(trees, [], '基线不报结构变化');

		contents.length = 0;
		const beta = join(root, 'beta');
		setRepos(harness, root, [alpha, beta]);
		const changed = await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '仓库集合变化按工作区根报结构事件');
		assert.deepEqual(changed, [beta], '返回值给出新增的仓库');
		assert.deepEqual(contents, [alpha], '集合未变的仓库只发内容变化通知');
		offTree();
		offContent();
	} finally {
		reset();
	}
});

serial('仓库被移出工作区同样报结构事件', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const alpha = join(root, 'alpha');
		const beta = join(root, 'beta');
		setRepos(harness, root, [alpha, beta]);
		registerRepositories([alpha, beta]);
		registerWorkspace(root);
		const trees = [];
		const off = onRepositoryTreeChange((path) => { trees.push(path); });
		await scanRepositoriesNow();
		setRepos(harness, root, [alpha]);
		const changed = await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '仓库消失按工作区根报结构事件');
		assert.deepEqual(changed, [beta], '返回值给出消失的仓库');
		off();
	} finally {
		reset();
	}
});

serial('工作区里新建仓库由工具调用扫描报告', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(60);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		const trees = [];
		const off = onRepositoryTreeChange((path) => { trees.push(path); });
		await scanRepositoriesNow();
		const created = join(root, 'nested', 'new-repo');
		setRepos(harness, root, [created]);
		noteToolActivity();
		assert.ok(await waitFor(() => trees.length > 0), '工具调用扫描应发现新建的仓库');
		assert.deepEqual(trees, [root], '结构事件按工作区根给出');
		off();
	} finally {
		reset();
	}
});

serial('扫描进行中的重复调用共享一轮结果，结束后补跑一次', async () => {
	let release = () => {};
	const gate = new Promise((done) => { release = done; });
	let scans = 0;
	const scan = async (root, options) => {
		scans += 1;
		await gate;
		return { nodes: [], truncated: false, usedCache: options.knownRepos !== undefined };
	};
	try {
		setRepositoryScanForTest(scan);
		registerWorkspace(join('root', 'ws'));
		const first = scanRepositoriesNow();
		const second = scanRepositoriesNow();
		assert.equal(first, second, '在跑的那一轮被复用');
		assert.equal(scans, 1, '共享一轮扫描');
		release();
		await first;
		// 补跑的那一轮按最新状态收尾：在跑的扫描期间收到的触发不丢。
		assert.ok(await waitFor(() => scans === 2), '结束后补跑一次');
	} finally {
		reset();
	}
});

serial('关闭监视后登记与定时器一并清空', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(60);
		const root = join('root', 'ws');
		setRepos(harness, root, [join(root, 'alpha')]);
		registerRepositories([join(root, 'alpha')]);
		registerWorkspace(root);
		noteToolActivity();
		noteSessionIdleSoon();
		closeRepositoryWatchers();
		await new Promise((done) => setTimeout(done, 200));
		assert.equal(harness.calls.length, 0, '关闭后排队的扫描不再执行');
		assert.equal(repositoryOwningPath(join(root, 'alpha', 'a.ts')), null, '登记已清空');
		assert.doesNotThrow(() => { closeRepositoryWatchers(); }, '重复收尾同样安静');
	} finally {
		reset();
	}
});

serial('同一工作区的不同写法只登记一次', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		registerWorkspace(root.replace(/\\/g, '/'));
		await scanRepositoriesNow();
		assert.equal(harness.calls.length, 1, '同一工作区只扫描一次');
	} finally {
		reset();
	}
});

serial('扫描失败保留上一份快照，恢复后仍走已知位置快路径', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);

		await scanRepositoriesNow();
		assert.equal(harness.calls[0].options.knownRepos, undefined, '首轮没有已知位置');

		// 让这一轮抛错：失败不产生结果，不该被当成「这个工作区没有仓库」。
		const failing = async () => { throw new Error('scan boom'); };
		setRepositoryScanForTest(failing);
		await scanRepositoriesNow();

		setRepositoryScanForTest(harness.scan);
		await scanRepositoriesNow();
		assert.deepEqual(harness.calls.at(-1).options.knownRepos, [repo], '恢复后仍按已知位置核对，不退化成完整扫描');
	} finally {
		reset();
	}
});
serial('首轮扫描对登记表里没有的仓库补一次结构事件', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		// 面板取到的是空工作区：登记之后、首次扫描之前工具在其中建了仓库。
		setRepos(harness, root, [join(root, 'alpha')]);
		registerWorkspace(root);
		const trees = [];
		const off = onRepositoryTreeChange((path) => { trees.push(path); });
		await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '首轮发现登记表外的仓库要通知面板重取树');
		// 此后两轮快照相同，不再重复通知。
		trees.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(trees, [], '快照相同时不重复通知');
		off();
	} finally {
		reset();
	}
});

serial('结构指纹取不到时仓库照常发内容变化通知', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const trees = [];
		const contents = [];
		const offTree = onRepositoryTreeChange((path) => { trees.push(path); });
		const offContent = onRepositoryWorktreeChange((path) => { contents.push(path); });
		// 路径不是仓库：公共目录解析不出来，指纹为空串，结构判定因此不产生信号。
		await scanRepositoriesNow();
		assert.deepEqual(trees, [], '首轮只记基线');
		contents.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(trees, [], '指纹不变时不报结构变化');
		assert.deepEqual(contents, [repo], '集合未变的仓库照常发内容变化通知');
		offTree();
		offContent();
	} finally {
		reset();
	}
});
serial('新建链接工作树由子节点结构指纹发现', async () => {
	const harness = fakeScanner();
	const temps = [];
	try {
		const root = mkdtempSync(join(tmpdir(), 'gg-watch-'));
		temps.push(root);
		const repo = join(root, 'alpha');
		mkdirSync(repo, { recursive: true });
		gitIn(repo, 'init', '-q', '-b', 'main');
		gitIn(repo, 'config', 'user.email', 'w@example.com');
		gitIn(repo, 'config', 'user.name', 'W');
		writeFileSync(join(repo, 'a.txt'), 'one\n');
		gitIn(repo, 'add', '-A');
		gitIn(repo, 'commit', '-q', '-m', 'base');

		setRepositoryScanForTest(harness.scan);
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const trees = [];
		const contents = [];
		const offTree = onRepositoryTreeChange((path) => { trees.push(path); });
		const offContent = onRepositoryWorktreeChange((path) => { contents.push(path); });
		await scanRepositoriesNow();
		assert.deepEqual(trees, [], '首轮只记基线');

		// 顶层仓库路径不变，只有公共目录下多出一条工作树登记。
		gitIn(repo, 'worktree', 'add', '-q', join(root, 'linked'), '-b', 'linked');
		contents.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '工作树增删要报结构事件，让面板重取树');
		assert.deepEqual(contents, [], '结构变化由结构事件覆盖，不再发内容变化通知');
		offTree();
		offContent();
	} finally {
		for (const dir of temps) rmSync(dir, { recursive: true, force: true });
		reset();
	}
});
serial('扫描判定的内容变化会作废该仓库的宿主缓存', async () => {
	const harness = fakeScanner();
	const disposers = [];
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const { registerGgRoutes } = await importHostModule('source-control/routes.js');
		disposers.push(...registerGgRoutes({ register() { return () => {}; } }));
		const cache = await importHostModule('source-control/host-cache.js');
		const params = {
			head: 'aaa', maxCommits: 100, ordering: 'topo', showTags: true, showRemoteBranches: true,
			showStashes: true, onlyFollowFirstParent: false, includeCommitsMentionedByReflogs: false,
			hideRemotes: [], branches: null, remotes: [], stashes: [],
		};
		const value = { commits: [], head: 'aaa', tags: [], moreCommitsAvailable: false, nextSkip: 0, foreignBranches: [] };
		await scanRepositoriesNow();
		cache.writeGraph(repo, params, value);
		assert.notEqual(cache.readGraph(repo, params), undefined, '写入后可命中');
		await scanRepositoriesNow();
		assert.equal(cache.readGraph(repo, params), undefined, '内容变化通知前作废，HEAD 未变也不回投旧值');
	} finally {
		for (const dispose of disposers) dispose();
		reset();
	}
});
