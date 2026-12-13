/**
 * 仓库变化监视的判据：路径归属、工具调用节流的扫描触发、会话空闲的全局刷新与结构比对。
 *
 * 扫描由 `setRepositoryScanForTest` 换成计数替身，用例因此不读真实文件系统，也不依赖目录事件。
 * 定时器窗口由 `setToolScanThrottleForTest` / `setSessionIdleDelayForTest` / `setRepoCoalesceForTest` 收窄到毫秒级。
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
	closeRepositoryWatchers, noteContextTouch, noteFileWrite, noteSessionIdle, noteSessionIdleSoon, noteToolActivity,
	noteToolSettled, onRepositoryTreeChange, onRepositoryWorktreeChange, scanRepositoriesNow,
	nextToolScanDelay, resetToolScanBackoff, setRepoCoalesceForTest, setRepositoryScanForTest, setSessionIdleDelayForTest, setToolScanThrottleForTest,
	toolScanDelayForTest,
} = module;
const {
	registerRepositories, registerWorkspace, repositoryOwningPath, setActiveWorkspaces,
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


/**
 * 经真实路由 handler 发一条命令。
 *
 * @param handler - `/dsh-source-control/gg/api` 的 handler。
 * @param message - 命令载荷。
 * @returns 解析后的响应。
 */
function postCommand(handler, message) {
	return new Promise((resolve, reject) => {
		const body = JSON.stringify(message);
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
	setRepoCoalesceForTest(10);
}

// 合并窗口在测试态统一收窄，所有用例共享该值。
setRepoCoalesceForTest(10);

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

serial('切走的工作区保留比较基线，回到前台时删除能上报', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const visible = join('root', 'visible');
		const hidden = join('root', 'hidden');
		const hiddenRepo = join(hidden, 'repo');
		setRepos(harness, hidden, [hiddenRepo]);
		registerWorkspace(hidden);
		// 首轮建立基线，随后切走该工作区。
		await scanRepositoriesNow();
		setActiveWorkspaces([visible], { owner: 'page-a', sequence: 11 });
		await scanRepositoriesNow();

		// 离开期间仓库消失：回到前台后那一轮必须认出这一变化并发结构通知。
		setRepos(harness, hidden, []);
		setActiveWorkspaces([visible, hidden], { owner: 'page-a', sequence: 12 });
		const trees = [];
		const off = onRepositoryTreeChange((path) => { trees.push(path); });
		try {
			await scanRepositoriesNow();
			assert.ok(trees.length > 0, '离开期间的删除必须在回到前台的那一轮上报');
		} finally {
			off();
		}
	} finally {
		reset();
	}
});

serial('浏览器重载后新实例的声明仍然生效', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const visible = join('root', 'visible');
		const reloaded = join('root', 'reloaded');
		setRepos(harness, reloaded, [join(reloaded, 'repo')]);
		registerWorkspace(reloaded);
		// 旧页面实例连续声明到较大序号。
		setActiveWorkspaces([visible], { owner: 'page-a', sequence: 7 });
		// 浏览器重载：新实例的序号从 1 重新计数，声明必须照常生效。
		setActiveWorkspaces([reloaded], { owner: 'page-b', sequence: 1 });

		harness.calls.length = 0;
		await scanRepositoriesNow();
		assert.ok(harness.calls.some((call) => call.root === reloaded), '新实例声明的工作区必须参与后台扫描');
		assert.ok(!harness.calls.some((call) => call.root === visible), '旧实例声明的集合必须让位');
	} finally {
		reset();
	}
});

serial('同一实例内后到的旧声明不覆盖已应用值', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const first = join('root', 'first');
		const second = join('root', 'second');
		setRepos(harness, first, [join(first, 'repo')]);
		setRepos(harness, second, [join(second, 'repo')]);
		registerWorkspace(first);
		registerWorkspace(second);
		setActiveWorkspaces([first], { owner: 'page-a', sequence: 2 });
		// 早发的第 1 版后到：同一实例内序号更小，必须丢弃。
		const removed = setActiveWorkspaces([second], { owner: 'page-a', sequence: 1 });
		assert.deepEqual(removed, [], '被取代的声明不生效');
		harness.calls.length = 0;
		await scanRepositoriesNow();
		assert.ok(harness.calls.some((call) => call.root === first), '仍按已应用的集合扫描');
		assert.ok(!harness.calls.some((call) => call.root === second), '被丢弃的声明不改变集合');
	} finally {
		reset();
	}
});

serial('只有被会话显示的工作区参与后台扫描', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const visible = join('root', 'visible');
		const hidden = join('root', 'hidden');
		setRepos(harness, visible, [join(visible, 'repo')]);
		setRepos(harness, hidden, [join(hidden, 'repo')]);
		registerWorkspace(visible);
		registerWorkspace(hidden);
		setActiveWorkspaces([visible], { owner: 'page-c', sequence: 1 });
		await scanRepositoriesNow();
		assert.deepEqual(harness.calls.map((call) => call.root), [visible], '切走的工作区不参与扫描');

		// 回到前台：重新声明后按首轮扫描一次。
		harness.calls.length = 0;
		setActiveWorkspaces([visible, hidden], { owner: 'page-c', sequence: 2 });
		await scanRepositoriesNow();
		assert.ok(harness.calls.some((call) => call.root === hidden), '回到前台的工作区重新参与扫描');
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
		await new Promise((done) => setTimeout(done, 40));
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
		await new Promise((done) => setTimeout(done, 30));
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
		await new Promise((done) => setTimeout(done, 30));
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
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '仓库集合变化按工作区根报结构事件');
		assert.deepEqual(outcome.changed, [beta], '返回值给出新增的仓库');
		assert.deepEqual(contents, [], '没有写入标记的仓库不发内容变化通知');
		assert.equal(outcome.notified, true, '结构事件算作已通知');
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
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(trees, [root], '仓库消失按工作区根报结构事件');
		assert.deepEqual(outcome.changed, [beta], '返回值给出消失的仓库');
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
		await new Promise((done) => setTimeout(done, 40));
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

serial('没有写入标记的仓库不发内容变化通知', async () => {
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
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(trees, [], '指纹不变时不报结构变化');
		assert.deepEqual(contents, [], '没有写入标记时不发内容变化通知');
		assert.equal(outcome.notified, false, '界面信息没有变化');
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
		noteFileWrite(join(repo, 'a.txt'));
		await scanRepositoriesNow();
		assert.equal(cache.readGraph(repo, params), undefined, '内容变化通知前作废，HEAD 未变也不回投旧值');
	} finally {
		for (const dispose of disposers) dispose();
		reset();
	}
});
serial('写入标记让扫描发出内容变化通知并复位退避', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		await scanRepositoriesNow();
		contents.length = 0;
		noteFileWrite(join(repo, 'src', 'a.ts'));
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(contents, [repo], '写入标记的仓库发内容变化通知');
		assert.equal(outcome.notified, true);
		// 标记随扫描消费：下一轮没有新写入就不再通知。
		contents.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(contents, [], '标记已消费');
		off();
	} finally {
		reset();
	}
});

serial('写入落在登记范围外时不产生标记', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		await scanRepositoriesNow();
		contents.length = 0;
		noteFileWrite(join('root', 'other', 'a.ts'));
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(contents, []);
		assert.equal(outcome.notified, false);
		off();
	} finally {
		reset();
	}
});

serial('无实际更新的工具调用按倍率后延扫描间隔', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(40);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		await scanRepositoriesNow();
		assert.equal(toolScanDelayForTest(), 40, '初值为节流窗口');
		noteToolActivity();
		assert.ok(await waitFor(() => toolScanDelayForTest() > 40), '无更新的扫描后延');
		assert.equal(toolScanDelayForTest(), 80, '按倍率增长');
	} finally {
		reset();
	}
});

serial('退避按倍率增长并在上限处停住', () => {
	try {
		let delay = 3000;
		for (let round = 0; round < 10; round += 1) delay = nextToolScanDelay(delay, false, 3000);
		assert.equal(delay, 120_000, '后延到上限后不再增长');
		assert.equal(nextToolScanDelay(delay, false, 3000), 120_000, '上限处保持');
		assert.equal(nextToolScanDelay(delay, true, 3000), 3000, '有通知即回初值');
	} finally {
		reset();
	}
});

serial('写入标记把退避复位到初值', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(40);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		await scanRepositoriesNow();
		noteToolActivity();
		assert.ok(await waitFor(() => toolScanDelayForTest() > 40), '先进入退避');
		noteFileWrite(join(repo, 'a.ts'));
		assert.equal(toolScanDelayForTest(), 40, '写入后复位');
	} finally {
		reset();
	}
});
serial('工具结算时把待处理的写入标记立刻结算成一轮扫描', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		await scanRepositoriesNow();
		const before = harness.calls.length;
		noteFileWrite(join(repo, 'a.ts'));
		noteToolSettled();
		assert.ok(await waitFor(() => harness.calls.length > before), '结算时补跑一轮扫描');
	} finally {
		reset();
	}
});

serial('没有待处理写入时工具结算不排扫描', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		await scanRepositoriesNow();
		const before = harness.calls.length;
		noteToolSettled();
		await new Promise((done) => setTimeout(done, 40));
		assert.equal(harness.calls.length, before, '没有标记时不补跑');
	} finally {
		reset();
	}
});
serial('手动刷新把退避复位到初值', async () => {
	const harness = fakeScanner();
	const disposers = [];
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(40);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const { registerGgRoutes } = await importHostModule('source-control/routes.js');
		const routes = new Map();
		disposers.push(...registerGgRoutes({ register(spec) { routes.set(spec.path, spec.handler); return () => {}; } }));
		await scanRepositoriesNow();
		noteToolActivity();
		assert.ok(await waitFor(() => toolScanDelayForTest() > 40), '先进入退避');
		// 手动刷新走 invalidateCache：那一轮取数由面板直接发起，不经过扫描。
		await postCommand(routes.get('/dsh-source-control/gg/api'), { command: 'invalidateCache', repo });
		assert.equal(toolScanDelayForTest(), 40, '手动刷新后复位');
	} finally {
		for (const dispose of disposers) dispose();
		reset();
	}
});
serial('用户主动刷新经 loadCommits 的 fresh 复位退避，轮询的 fresh 不复位', async () => {
	const harness = fakeScanner();
	const disposers = [];
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(40);
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		const { registerGgRoutes } = await importHostModule('source-control/routes.js');
		const routes = new Map();
		disposers.push(...registerGgRoutes({ register(spec) { routes.set(spec.path, spec.handler); return () => {}; } }));
		const handler = routes.get('/dsh-source-control/gg/api');
		await scanRepositoriesNow();
		noteToolActivity();
		assert.ok(await waitFor(() => toolScanDelayForTest() > 40), '前提：已进入退避');
		// 后台刷新只带 fresh：它要读当前值，不改动扫描节拍。
		await postCommand(handler, { command: 'loadCommits', repo, branches: null, limit: 10, skip: 0, fresh: true });
		assert.equal(toolScanDelayForTest() > 40, true, '轮询与对账刷新不复位退避');
		await postCommand(handler, { command: 'loadCommits', repo, branches: null, limit: 10, skip: 0, fresh: true, resetScanBackoff: true });
		assert.equal(toolScanDelayForTest(), 40, '用户主动刷新复位退避');
	} finally {
		for (const dispose of disposers) dispose();
		reset();
	}
});

serial('扫描期间新到的写入标记留给下一轮', async () => {
	const harness = fakeScanner();
	let release = () => {};
	const gate = new Promise((done) => { release = done; });
	try {
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		// 首轮建立基线。
		setRepositoryScanForTest(harness.scan);
		await scanRepositoriesNow();
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		// 扫描卡在 gate 上时写入同一仓库：这次标记不能被本轮吞掉。
		setRepositoryScanForTest(async (dir, options) => { await gate; return harness.scan(dir, options); });
		const running = scanRepositoriesNow();
		noteFileWrite(join(repo, 'a.ts'));
		release();
		await running;
		setRepositoryScanForTest(harness.scan);
		contents.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(contents, [repo], '扫描期间新到的标记在下一轮仍然通知');
		off();
	} finally {
		reset();
	}
});

serial('扫描失败保留写入标记，重试成功后仍通知', async () => {
	const harness = fakeScanner();
	try {
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		setRepositoryScanForTest(harness.scan);
		await scanRepositoriesNow();
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		noteFileWrite(join(repo, 'a.ts'));
		setRepositoryScanForTest(async () => { throw new Error('boom'); });
		await scanRepositoriesNow();
		setRepositoryScanForTest(harness.scan);
		contents.length = 0;
		await scanRepositoriesNow();
		assert.deepEqual(contents, [repo], '失败的那一轮不消费标记');
		off();
	} finally {
		reset();
	}
});

serial('已登记的工作树与子模块的写入同样通知', async () => {
	const harness = fakeScanner();
	try {
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		const worktree = join(root, 'alpha-wt');
		setRepos(harness, root, [repo]);
		registerRepositories([repo, worktree]);
		registerWorkspace(root);
		setRepositoryScanForTest(harness.scan);
		await scanRepositoriesNow();
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		noteFileWrite(join(worktree, 'a.ts'));
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(contents, [worktree], '工作树不是顶层仓库，也要按标记通知');
		assert.equal(outcome.notified, true);
		off();
	} finally {
		reset();
	}
});

serial('结算扫描后标记被清掉，不再重复通知', async () => {
	const harness = fakeScanner();
	try {
		const root = join('root', 'ws');
		const repo = join(root, 'alpha');
		setRepos(harness, root, [repo]);
		registerRepositories([repo]);
		registerWorkspace(root);
		setRepositoryScanForTest(harness.scan);
		await scanRepositoriesNow();
		const contents = [];
		const off = onRepositoryWorktreeChange((path) => { contents.push(path); });
		noteFileWrite(join(repo, 'a.ts'));
		await scanRepositoriesNow();
		noteToolSettled();
		assert.ok(await waitFor(() => harness.calls.length >= 3, 4000), '结算补扫');
		// 结算清理在补扫之后：再等一个合并窗口，此后标记不再产生通知。
		await new Promise((done) => setTimeout(done, 60));
		contents.length = 0;
		const outcome = await scanRepositoriesNow();
		assert.deepEqual(contents, [], '已结算的标记不再重复通知');
		assert.equal(outcome.notified, false);
		off();
	} finally {
		reset();
	}
});

serial('手动刷新重排已排定的工具扫描计时器', async () => {
	const harness = fakeScanner();
	try {
		setRepositoryScanForTest(harness.scan);
		setToolScanThrottleForTest(40);
		const root = join('root', 'ws');
		setRepos(harness, root, []);
		registerWorkspace(root);
		await scanRepositoriesNow();
		noteToolActivity();
		assert.ok(await waitFor(() => toolScanDelayForTest() > 40), '先进入退避');
		const before = harness.calls.length;
		// 复位后按初值重排：待处理的那次扫描不必等旧的长间隔。
		noteToolActivity();
		resetToolScanBackoff();
		assert.ok(await waitFor(() => harness.calls.length > before, 2000), '重排后按初值扫描');
	} finally {
		reset();
	}
});
