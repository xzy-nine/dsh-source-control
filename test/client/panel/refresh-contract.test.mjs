/**
 * 刷新路径的图形区状态契约：只取快照的刷新不得让图形区卡在 loading。
 *
 * 用 jsdom + react-dom/client 真实挂载 `useGraphData`，用可控延迟的 fetch 桩制造「提交图仍在途」
 * 的时序，再触发只取快照的刷新，断言 `phase` 最终收敛到 ready 且提交列表非空。
 *
 * 该文件依赖 devDependencies 中的 jsdom；该包无法加载时整体跳过。
 */
import { artifactOf } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { snapshotGlobals } from '../../harness.mjs';

/* 本文件的用例必须串行执行：用例各开一个 jsdom 窗口并覆写浏览器全局与 fetch */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** jsdom 的 JSDOM 构造；包无法加载时为 null。 */
let JSDOM = null;
try {
	({ JSDOM } = await import('jsdom'));
} catch {
	JSDOM = null;
}
const skip = JSDOM === null ? '未安装 jsdom，跳过客户端 hook 契约' : false;

/** 稳定的设置对象：每次渲染都新建会让 refresh 回调重建并触发 effect 循环。 */
const SETTINGS = {
	commitOrdering: 'topo', showStashes: true, showTags: true, showRemoteBranches: true,
	onlyFollowFirstParent: false, includeCommitsMentionedByReflogs: false, autoRefresh: false,
};
/** 稳定的回调：同上。 */
const noop = () => {};

/** 提交图响应体。 */
const COMMITS_PAYLOAD = {
	command: 'loadCommits', error: null, onlyFollowFirstParent: false,
	commits: [{ hash: 'c1', parents: [], heads: ['main'], tags: [], remotes: [], stash: null, message: 'c1', author: 'a', email: 'a@b.c', date: 1700000000 }],
	head: 'c1', branch: 'main', tags: [], moreCommitsAvailable: false, nextCursor: null, repoInfo: null,
};
/** 工作区快照响应体。 */
const SNAPSHOT_PAYLOAD = {
	command: 'loadWorkingTreeSnapshot', error: null,
	entries: [{ path: 'a.txt', origPath: null, index: ' ', worktree: 'M' }],
	head: 'c1', branch: 'main', upstream: 'origin/main', upstreamRef: 'refs/remotes/origin/main', ahead: 0, behind: 0,
};

/**
 * 安装 DOM 并挂载 `useGraphData`。
 *
 * @param initialDelays - 挂载前就要生效的命令延迟；首屏请求在 `render` 期间发出，延迟必须在挂载
 *   之前设置才能制造「首屏在途」的时序。
 * @returns 状态读取器、刷新函数与请求记录。
 */
async function mount(initialDelays = {}, overrides = {}) {
	const restoreGlobals = snapshotGlobals(MOUNTED_GLOBALS);
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
		url: 'http://localhost/', pretendToBeVisual: true,
	});
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
	globalThis.HTMLElement = dom.window.HTMLElement;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;

	const React = (await import(pathToFileURL(join(root, 'node_modules/react/index.js')).href)).default;
	const { createRoot } = await import(pathToFileURL(join(root, 'node_modules/react-dom/client.js')).href);
const { useGraphData } = await artifactOf('src/client/panel/graph/use-graph-data');
	const { installLegacyClientConnection: installClientConnection } = await import(pathToFileURL(join(root, 'test/client-remote.mjs')).href);
	const act = React.unstable_act ?? React.act;

	/** 请求记录与按命令配置的延迟。 */
	const calls = [];
	/** 完整请求体记录：断言筛选等入参用。 */
	const bodies = [];
	const delays = new Map(Object.entries(initialDelays).filter(([, value]) => value !== 'deferred'));
	/** 被挡住并等待显式放行的命令。 */
	const deferred = new Set(Object.entries(initialDelays).filter(([, value]) => value === 'deferred').map(([command]) => command));
	/** 被挡住且尚未放行的请求：命令名 → 等待放行的 Promise 列表。 */
	const waiters = new Map();
	const waitDeferred = (command) => new Promise((resolve) => {
		if (!waiters.has(command)) waiters.set(command, []);
		waiters.get(command).push(resolve);
	});
	/** 放行被挡住的请求；放行后同一命令的后续请求不再被挡。 */
	const release = (command) => {
		deferred.delete(command);
		const pending = waiters.get(command) ?? [];
		waiters.set(command, []);
		for (const resolve of pending) resolve();
	};
	/** 让同一命令的后续请求进入被挡状态。 */
	const defer = (command) => { deferred.add(command); };
	/** 当前快照条目；测试可改写以制造条目变化。 */
	const snapshot = { entries: SNAPSHOT_PAYLOAD.entries };
	/** 快照命令是否按失败回投；测试可改写。 */
	const fail = { snapshot: false };
	/**
	 * 提交图数据源；`records` 为 null 时回固定响应。
	 *
	 * 给出 `records` 后按请求的 `limit` 与 `skip` 切窗口，并像宿主那样在窗口前插入一条贮藏行：
	 * 贮藏行不是 `git log` 记录，`nextSkip` 只按实际消费的记录数推进。
	 */
	const graph = { records: null, stash: false };
	/** 按请求切出的提交图响应。 */
	const graphPayload = (body) => {
		if (graph.records === null) return COMMITS_PAYLOAD;
		const limit = body.limit ?? 200;
		const skip = body.skip ?? 0;
		const window = graph.records.slice(skip, skip + limit + 1);
		const moreCommitsAvailable = window.length === limit + 1;
		const page = moreCommitsAvailable ? window.slice(0, limit) : window;
		const stashRow = {
			hash: 'stash0', parents: ['c1'], heads: [], tags: [], remotes: [],
			stash: { selector: 'refs/stash@{0}' }, message: 'WIP', author: 'a', email: 'a@b.c', date: 1700000000,
		};
		return {
			...COMMITS_PAYLOAD,
			commits: graph.stash ? [stashRow, ...page] : page,
			moreCommitsAvailable,
			nextSkip: skip + page.length,
		};
	};
	installClientConnection({
		rpc: {
			async call(_channel, endpoint, payload, signal) {
				const body = { ...payload, command: endpoint };
				return replyOf(body, signal);
			},
		},
	});
	/** 按命令名回投载荷，并复现中止与延迟。 */
	const replyOf = async (body, signal) => {
		calls.push(body.command);
		bodies.push(body);
		if (deferred.has(body.command)) await waitDeferred(body.command);
		else {
			const wait = delays.get(body.command) ?? 0;
			if (wait > 0) await new Promise((done) => setTimeout(done, wait));
		}
		// 与真实载体一致：请求被中止时调用方看到 AbortError，而不是拿到正常响应。
		if (signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
		/*
		 * 快照命令失败时宿主回的是「空条目 + error 文本」，而不是非 2xx：夹具按同一形状回投，
		 * 用来验证客户端把这类结果当成失败。
		 */
		const payload = body.command === 'loadCommits' ? graphPayload(body)
			: body.command === 'loadWorkingTreeSnapshot' ? (fail.snapshot
				? { command: body.command, error: 'fatal: not a git repository: x/.git/modules/y', entries: [], head: null, branch: null, upstream: null, upstreamRef: null, ahead: 0, behind: 0, operation: null, truncated: false }
				: { ...SNAPSHOT_PAYLOAD, entries: snapshot.entries })
				: body.command === 'loadRepoInfo' ? { command: body.command, error: null, branches: ['main'], head: 'main', remotes: [], stashes: [] }
					: { command: body.command, error: null };
		return payload;
	};

	const reactRoot = createRoot(document.getElementById('root'));
	/** hook 的最新状态与函数。 */
	const latest = { state: null, refresh: null, refreshEntries: null, loadMore: null };
	/** 当前仓库路径；测试可改写以制造换仓库。 */
	const target = { path: '/repo' };
	/** hook 的可变入参：本用例的筛选与分叉来源等。 */
	const options = { filter: undefined, branchBase: null, headHint: null, upstreamHint: null, upstreamRefHint: null, ...overrides };
	function Probe() {
		const result = useGraphData({
			workingTreePath: target.path, hasWorkspace: true, maxCommits: 200,
			settings: SETTINGS, selectedId: null, setSyncById: noop,
			filter: options.filter, branchBase: options.branchBase,
			headHint: options.headHint, upstreamHint: options.upstreamHint, upstreamRefHint: options.upstreamRefHint,
		});
		latest.state = result.state;
		latest.refresh = result.refresh;
		latest.refreshEntries = result.refreshEntries;
		latest.loadMore = result.loadMore;
		return null;
	}
	await act(async () => { reactRoot.render(React.createElement(Probe)); });
	/**
	 * 卸载并还原全部全局：不关闭的 jsdom 窗口会随用例数累积句柄。
	 *
	 * @returns 卸载完成后的 Promise。
	 */
	const teardown = async () => {
		await act(async () => { reactRoot.unmount(); });
		dom.window.close();
		installClientConnection(undefined);
		restoreGlobals();
	};
	return {
		calls, bodies, delays, release, defer, snapshot, fail, graph, latest, act, reactRoot, teardown,
		/** 让快照命令按失败回投。 */
		set failSnapshot(value) { fail.snapshot = value; },
		get failSnapshot() { return fail.snapshot; },
		/** 换到另一个仓库并重渲染。 */
		setPath: (path) => {
			target.path = path;
			return act(async () => { reactRoot.render(React.createElement(Probe)); });
		},
		/** 改写 hook 入参（筛选、分叉来源等）并重渲染。 */
		setOptions: (next) => {
			Object.assign(options, next);
			return act(async () => { reactRoot.render(React.createElement(Probe)); });
		},
	};
}

/** mount 覆写的浏览器全局；每个用例结束后按原值还原。 */
const MOUNTED_GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT', 'fetch'];

/** 让出一轮事件循环并让 React 处理副作用。 */
async function settle(harness) {
	await harness.act(async () => { await new Promise((done) => setImmediate(done)); });
}

/**
 * 轮询等待条件成立，避免固定毫秒在慢机器上拿到中间态。
 *
 * @param harness - 挂载句柄。
 * @param predicate - 条件。
 * @param what - 条件描述，超时时用来说明等的是什么。
 * @param timeoutMs - 最长等待时间。
 * @returns 条件成立时结束。
 */
async function settleUntil(harness, predicate, what, maxRounds = 200) {
	for (let round = 0; round < maxRounds; round += 1) {
		if (predicate()) return;
		await settle(harness);
	}
	if (predicate()) return;
	throw new Error(`等待超时：${what}`);
}

/**
 * 推进到「不再有待处理的刷新」为止。
 *
 * 取数起点（分支与上游）在首轮快照回填后会变一次，因此挂载后可能连发两轮请求。断言前必须等到
 * 请求数不再增长，否则并发的两轮会混在一起。
 *
 * @param harness - 挂载句柄。
 * @param quietMs - 判定静默的时长。
 * @param timeoutMs - 等待上限。
 * @returns 静默时为 true。
 */
async function settleQuiescent(harness, quietRounds = 10, maxRounds = 200) {
	let seen = harness.calls.length;
	let quiet = 0;
	for (let round = 0; round < maxRounds; round += 1) {
		await settle(harness);
		if (harness.calls.length !== seen) {
			seen = harness.calls.length;
			quiet = 0;
			continue;
		}
		quiet += 1;
		if (quiet >= quietRounds) return true;
	}
	return false;
}

async function settleUntilReady(harness, maxRounds = 100) {
	for (let round = 0; round < maxRounds; round += 1) {
		// 还要等后台登记清空：就绪后仍可能有一轮对账刷新在途。
		const state = harness.latest.state;
		if (state.phase === 'ready' && state.background.length === 0) return true;
		await settle(harness);
	}
	return false;
}

test('提交图在途时触发只取快照的刷新：phase 仍收敛到 ready', { skip }, async () => {
	/*
	 * 延迟必须在挂载之前设好：首屏请求在 render 期间发出，挂载完成时若首屏已就绪，`phase` 已是
	 * ready，后续无论怎么 abort 都不会 stuck —— 那样就构造不出本用例要覆盖的时序。
	 */
	const harness = await mount({ loadCommits: 'deferred' });
	assert.equal(harness.latest.state.phase, 'loading', '挂载后首屏应仍在途');
	// 用 full 制造真实的在途窗口：它会把 phase 置 loading 并发出提交图请求。
	await harness.act(async () => {
		void harness.latest.refresh('full');
		await Promise.resolve();
		assert.equal(harness.latest.state.phase, 'loading', '触发时提交图应在途');
		await harness.latest.refreshEntries();
	});
	// 在途窗口已构造完毕：放行被挡的请求，只验证 phase 能收敛。
	harness.release('loadCommits');
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && harness.latest.state.commits.length > 0, 'phase 收敛到 ready 且提交列表非空');
	await harness.teardown();
});

test('只取快照的刷新：更新条目、不改 phase、条目未变时提交列表内容不变', { skip }, async () => {
	const harness = await mount();
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(harness.latest.state.phase, 'ready');
	const commitsBefore = harness.latest.state.commits.map((commit) => commit.hash);
	await harness.act(async () => { await harness.latest.refreshEntries(); });
	assert.equal(harness.latest.state.phase, 'ready', '只取快照不改 phase');
	assert.equal(harness.latest.state.entries.length, 1);
	assert.deepEqual(harness.latest.state.commits.map((commit) => commit.hash), commitsBefore, '条目未变时提交列表内容不变');
	await harness.teardown();
});

test('只取快照的刷新：条目由零变正时补出未提交行', { skip }, async () => {
	const harness = await mount();
	// 初始仓库干净：没有未提交行。
	harness.snapshot.entries = [];
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(harness.latest.state.entries.length, 0);
	assert.equal(harness.latest.state.commits.some((commit) => commit.hash === '*'), false);

	// 随后产生改动：只取快照的刷新应补出未提交行。
	harness.snapshot.entries = SNAPSHOT_PAYLOAD.entries;
	await harness.act(async () => { await harness.latest.refreshEntries(); });
	assert.equal(harness.latest.state.entries.length, 1);
	const row = harness.latest.state.commits.find((commit) => commit.hash === '*');
	assert.ok(row !== undefined, '条目由零变正时必须补出未提交行');
	await harness.teardown();
});

test('reconcile 刷新：后台刷新登记在取数期间非空、结束后清空', { skip }, async () => {
	// 两路都延迟：登记在请求发出时写入，取数返回后才移除。
	const harness = await mount({ loadCommits: 'deferred', loadWorkingTreeSnapshot: 'deferred' });
	harness.release('loadCommits');
	harness.release('loadWorkingTreeSnapshot');
	await settleUntilReady(harness);
	assert.equal(harness.latest.state.phase, 'ready');
	assert.deepEqual(harness.latest.state.background, [], '首屏收敛后不应有残留登记');
	// 再次挡住两路，用于断言 reconcile 期间两个作用面都已登记。
	harness.defer('loadCommits');
	harness.defer('loadWorkingTreeSnapshot');

	/*
	 * 断言放在独立的 act 块里：同一 act 内的 await 之后读到的仍是进入该块时的快照，
	 * 看不到这期间的状态推进。
	 */
	await harness.act(async () => { void harness.latest.refresh('reconcile'); });
	await settleUntil(harness, () => harness.latest.state.background.length === 2, '两路后台登记出现');
	/*
	 * 两路并行、各有 100ms 延迟，此刻都在途：两个作用面都应登记，界面据此给出指示。
	 * full 模式不登记——它改用 phase 呈现占位。
	 */
	const scopes = harness.latest.state.background.map((entry) => entry.scope).sort();
	assert.deepEqual(scopes, ['entries', 'graph'], 'reconcile 期间两个作用面都应登记');
	assert.equal(harness.latest.state.phase, 'ready', 'reconcile 不改 phase');

	harness.release('loadCommits');
	harness.release('loadWorkingTreeSnapshot');
	await settleUntil(harness, () => harness.latest.state.background.length === 0 && harness.latest.state.lastRefreshAt > 0, '刷新结束并记下完成时刻');
	await harness.teardown();
});

test('full 刷新：不走后台登记，改用 phase 呈现', { skip }, async () => {
	const harness = await mount({ loadCommits: 'deferred' });
	harness.release('loadCommits');
	await settleUntilReady(harness);
	assert.equal(harness.latest.state.phase, 'ready');
	await settleQuiescent(harness);
	harness.defer('loadCommits');
	await harness.act(async () => { void harness.latest.refresh('full'); });
	assert.equal(harness.latest.state.phase, 'loading', 'full 模式应置加载态');
	assert.deepEqual(harness.latest.state.background, [], 'full 模式不应登记后台刷新');
	harness.release('loadCommits');
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && harness.latest.state.entries.length > 0, 'full 刷新回到 ready');
	await harness.teardown();
});

test('只取快照的刷新：登记 entries 作用面', { skip }, async () => {
	const harness = await mount({ loadWorkingTreeSnapshot: 'deferred' });
	harness.release('loadWorkingTreeSnapshot');
	await settleUntilReady(harness);
	harness.defer('loadWorkingTreeSnapshot');
	await harness.act(async () => { void harness.latest.refreshEntries(); });
	const scopes = harness.latest.state.background.map((entry) => entry.scope);
	assert.deepEqual(scopes, ['entries'], '只应登记 entries');
	harness.release('loadWorkingTreeSnapshot');
	await settleUntil(harness, () => harness.latest.state.background.length === 0, 'entries 后台登记清空');
	await harness.teardown();
});

test('刷新失败：相位不留在 loading，错误照常上报', { skip }, async () => {
	// 宿主的快照命令把「仓库可用但读不出来」放在 error 里回投：这类结果必须按失败处理。
	const harness = await mount();
	await settleUntilReady(harness);
	assert.equal(harness.latest.state.phase, 'ready');
	// 让快照命令回一条命令级 error，模拟 gstatus 之类的取数失败。
	harness.failSnapshot = true;
	await harness.act(async () => { await harness.latest.refresh('full'); });
	assert.equal(harness.latest.state.phase, 'ready', '失败之后相位必须收回来，否则更改区永远停在占位');
	assert.equal(harness.latest.state.entriesPhase, 'ready', '更改区那一路同样要收回来');
	assert.match(String(harness.latest.state.error), /fatal/, '失败原因仍要写进状态供报错弹窗使用');
	harness.failSnapshot = false;
	// 恢复后主动刷新应能把数据重新取回来。
	await harness.act(async () => { await harness.latest.refresh('full'); });
	assert.equal(harness.latest.state.error, null, '恢复后错误应被清掉');
	assert.equal(harness.latest.state.entries.length, 1);
	await harness.teardown();
});

test('换仓库：取数返回前条目与提交列表已清空', { skip }, async () => {
	const harness = await mount();
	await settleUntilReady(harness);
	assert.equal(harness.latest.state.entries.length, 1, '初始应有一个条目');
	assert.ok(harness.latest.state.commits.length > 0, '初始应有提交');
	// 换仓库由 workingTreePath 变化触发：改探针的入参即可，fetch 桩对任意路径都给同一份数据。
	harness.defer('loadWorkingTreeSnapshot');
	harness.defer('loadCommits');
	await harness.setPath('/other');
	assert.deepEqual(harness.latest.state.entries, [], '取数返回前必须清空旧仓库的条目');
	assert.deepEqual(harness.latest.state.commits, [], '取数返回前必须清空旧仓库的提交列表');
	harness.release('loadWorkingTreeSnapshot');
	harness.release('loadCommits');
	await settleUntil(harness, () => harness.latest.state.entries.length === 1 && harness.latest.state.phase === 'ready', '新仓库取数返回');
	await harness.teardown();
});
/**
 * 取最近一次提交图请求的引用起点。
 *
 * @param harness - 挂载句柄。
 * @returns `branches` 入参；最近一次请求不是提交图时为 undefined。
 */
function lastBranches(harness) {
	const last = [...harness.bodies].reverse().find((body) => body.command === 'loadCommits');
	return last === undefined ? undefined : last.branches;
}

test('取数起点：手选筛选把选中引用交给宿主', { skip }, async () => {
	const harness = await mount({}, { filter: { mode: 'manual', ids: ['refs/heads/dev'] } });
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && harness.latest.state.commits.length > 0, '手选筛选取数完成');
	assert.deepEqual(lastBranches(harness), ['refs/heads/dev'], '手选引用按完整引用名传给 git log');
	assert.deepEqual(harness.latest.state.commits.map((commit) => commit.hash).filter((hash) => hash !== '*'), ['c1']);
	await harness.teardown();
});

test('取数起点：自动筛选取当前分支、上游与分叉来源', { skip }, async () => {
	const harness = await mount({}, {
		headHint: 'main', upstreamHint: 'origin/main', upstreamRefHint: 'refs/remotes/origin/main',
		// 分叉来源带所属仓库：只有与当前仓库一致时才会被采用。
		branchBase: { repo: '/repo', branch: 'main', base: 'origin/dev', baseRef: 'refs/remotes/origin/dev' },
	});
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && harness.latest.state.commits.length > 0, '自动筛选取数完成');
	// 分叉来源用完整引用交给 git log：裸短名与同名分支撞车时会被解析到别处。
	assert.deepEqual(lastBranches(harness), ['refs/heads/main', 'refs/remotes/origin/main', 'refs/remotes/origin/dev']);
	await harness.teardown();
});

/**
 * 取最近一次提交图请求的窗口大小。
 *
 * @param harness - 挂载句柄。
 * @returns `limit` 入参；最近一次请求不是提交图时为 undefined。
 */
function lastLimit(harness) {
	const last = [...harness.bodies].reverse().find((body) => body.command === 'loadCommits');
	return last === undefined ? undefined : last.limit;
}

/** 构造 `count` 条日志记录。 */
function recordsOf(count) {
	return Array.from({ length: count }, (_, index) => ({
		hash: 'c' + String(index + 1), parents: [], heads: [], tags: [], remotes: [], stash: null,
		message: 'c' + String(index + 1), author: 'a', email: 'a@b.c', date: 1700000000,
	}));
}

test('对账刷新：窗口不随列表里的贮藏行逐轮增大', { skip }, async () => {
	// 记录数大于初始窗口，窗口才会由已加载记录数决定；窗口前再插一条贮藏行。
	const harness = await mount();
	harness.graph.records = recordsOf(250);
	harness.graph.stash = true;
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	const first = lastLimit(harness);
	assert.equal(harness.latest.state.commits.some((commit) => commit.stash !== null), true, '首轮应带上贮藏行');
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(lastLimit(harness), first, '第二轮窗口必须与第一轮相同');
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(lastLimit(harness), first, '第三轮窗口同样不变');
	// 窗口稳定后数据保持不变：提交列表必须保持原引用，图形区因此不重算。
	const before = harness.latest.state.commits.map((commit) => commit.hash);
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.deepEqual(harness.latest.state.commits.map((commit) => commit.hash), before, '数据未变时提交列表内容不变');
	await harness.teardown();
});

test('对账刷新：触底加载过的分页不被收回', { skip }, async () => {
	const harness = await mount();
	harness.graph.records = recordsOf(250);
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	const firstPage = harness.latest.state.commits.length;
	await harness.act(async () => { await harness.latest.loadMore(); });
	const loaded = harness.latest.state.commits.length;
	assert.equal(loaded > firstPage, true, '触底加载应追加下一页');
	// 已加载的日志记录数由 `nextSkip` 给出；列表长度另有未提交伪提交行与贮藏行。
	const recordsLoaded = harness.latest.state.nextSkip;
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(lastLimit(harness) >= recordsLoaded, true, '对账窗口不小于已加载的日志记录数');
	assert.equal(harness.latest.state.commits.length, loaded, '对账不收回已加载的分页');
	await harness.teardown();
});

test('切换筛选会按新起点重取提交图', { skip }, async () => {
	const harness = await mount();
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && harness.latest.state.commits.length > 0, '首屏取数完成');
	assert.deepEqual(lastBranches(harness), ['refs/heads/main', 'refs/remotes/origin/main'], '分支与上游从响应取到后自动模式收窄');
	const before = harness.bodies.filter((body) => body.command === 'loadCommits').length;
	await harness.setOptions({ filter: { mode: 'manual', ids: ['refs/heads/dev'] } });
	await settleUntil(harness, () => harness.latest.state.phase === 'ready' && JSON.stringify(lastBranches(harness)) === JSON.stringify(['refs/heads/dev']), '新筛选取数完成');
	assert.ok(harness.bodies.filter((body) => body.command === 'loadCommits').length > before, '换筛选应重取');
	assert.deepEqual(lastBranches(harness), ['refs/heads/dev']);
	await harness.teardown();
});

/**
 * 最近一次提交图请求是否带 `fresh`。
 *
 * @param harness - 挂载后的状态读取器。
 * @returns 带 fresh 时为 true。
 */
/**
 * 取最近一次提交图请求体。
 *
 * @param harness - 挂载句柄。
 * @returns 该请求体；没有提交图请求时为 undefined。
 */
function lastGraphBody(harness) {
	return [...harness.bodies].reverse().find((body) => body.command === 'loadCommits');
}

function lastFresh(harness) {
	const last = [...harness.bodies].reverse().find((body) => body.command === 'loadCommits');
	return last === undefined ? undefined : last.fresh;
}

function lastSnapshotNoCache(harness) {
	const last = [...harness.bodies].reverse().find((body) => body.command === 'loadWorkingTreeSnapshot');
	return last === undefined ? undefined : last.noCache;
}

test('主动刷新：作废随取数一并下发，不再单独发一趟', { skip }, async () => {
	const harness = await mount();
	await settleQuiescent(harness);
	harness.calls.length = 0;
	harness.bodies.length = 0;

	await harness.act(async () => { await harness.latest.refresh('full'); });

	// 宿主的图窗口有效期 30s：不作废时两次点击之间读到的仍是同一份旧数据。
	assert.equal(harness.calls.includes('invalidateCache'), false, '作废并进取数请求，不再单独发一条命令');
	assert.equal(lastFresh(harness), true, '主动刷新的提交图请求带 fresh');
	assert.equal(lastSnapshotNoCache(harness), true, '主动刷新的快照跳过宿主结果缓存');
	await harness.teardown();
});

test('上屏补齐带 fresh，但不复位扫描退避、不改 mode', { skip }, async () => {
	const harness = await mount();
	await settleQuiescent(harness);
	harness.bodies.length = 0;
	await harness.act(async () => { await harness.latest.refresh('reconcile', { fresh: true }); });
	assert.equal(lastFresh(harness), true, '补取要读当前值');
	assert.equal(lastGraphBody(harness)?.resetScanBackoff, undefined, '补取不改动扫描节拍');
	assert.equal(harness.latest.state.phase, 'ready', '补取仍走对账模式');
	await harness.teardown();
});

test('主动刷新带扫描退避复位意图，后台刷新不带', { skip }, async () => {
	const harness = await mount();
	await settleQuiescent(harness);
	harness.bodies.length = 0;
	await harness.act(async () => { await harness.latest.refresh('full'); });
	assert.equal(lastGraphBody(harness)?.resetScanBackoff, true, '用户主动刷新要求复位工具扫描退避');
	harness.bodies.length = 0;
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	assert.equal(lastGraphBody(harness)?.resetScanBackoff, undefined, '后台对账不该改动扫描节拍');
	await harness.teardown();
});

test('主动刷新：不收回已加载的分页', { skip }, async () => {
	const harness = await mount();
	harness.graph.records = recordsOf(250);
	await harness.act(async () => { await harness.latest.refresh('reconcile'); });
	await harness.act(async () => { await harness.latest.loadMore(); });
	const loaded = harness.latest.state.commits.length;
	const recordsLoaded = harness.latest.state.nextSkip;
	assert.ok(loaded > 200, '前提：已加载超过初始窗口');

	await harness.act(async () => { await harness.latest.refresh('full'); });

	assert.ok(lastLimit(harness) >= recordsLoaded, '主动刷新按已加载的记录数取窗口');
	assert.ok(harness.latest.state.commits.length >= loaded, '主动刷新不丢已加载的提交');
	await harness.teardown();
});

test('对账刷新不作废宿主缓存，也不跳过快照缓存', { skip }, async () => {
	const harness = await mount();
	await settleQuiescent(harness);
	harness.calls.length = 0;
	harness.bodies.length = 0;

	await harness.act(async () => { await harness.latest.refresh('reconcile'); });

	assert.equal(harness.calls.includes('invalidateCache'), false, '后台对账沿用缓存');
	assert.equal(lastFresh(harness) === true, false, '后台对账不作废宿主缓存');
	assert.equal(lastSnapshotNoCache(harness) === true, false, '后台对账允许命中快照缓存');
	await harness.teardown();
});
