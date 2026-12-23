/**
 * 状态文档迁移与类型化访问器回归。
 *
 * 从 `lib/` 产物导入宿主 `state-store.js`（`pretest` 先重建），从 `src/` 直连客户端
 * `path-key.ts` 做归一化跨端一致性校验。每个用例用 `DSH_SOURCE_CONTROL_HOME` 隔离磁盘文档。
 *
 * 迁移用例显式传入 sessionId -> 工作区根 的解析器，不依赖真实 DSH 会话存储；接域路径用假的
 * sessionPersistence 提供已存会话 header。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';

import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempPath } from '../../harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const statePath = join(root, 'lib', 'src', 'source-control', 'state-store.js');
const clientPathKey = join(root, 'src', 'client', 'shared', 'path-key.ts');

const temps = [];
test.after(() => { for (const dir of temps) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } } });

/**
 * 在独立 home 下取一份 state-store 模块实例并写好初始文档。
 *
 * @param {string} json - 初始文档 JSON。
 * @returns 模块导出与 home 路径。
 */
async function freshState(json) {
	const home = tempPath('dsh-state-');
	temps.push(home);
	process.env.DSH_SOURCE_CONTROL_HOME = home;
	if (json !== undefined) writeFileSync(join(home, 'state.json'), json);
	const mod = await import(pathToFileURL(statePath).href + '?v=' + temps.length);
	mod.resetStateCache();
	return { mod, home };
}

test('normalizePath：盘符路径小写、反斜杠转正斜杠、去尾斜杠', async () => {
	const { mod } = await freshState();
	assert.equal(mod.normalizePath('E:\\GitHubCode\\repo\\'), 'e:/githubcode/repo');
	assert.equal(mod.normalizePath('e:/GitHubCode/repo/'), 'e:/githubcode/repo');
	assert.equal(mod.normalizePath('E:/GitHubCode/repo'), 'e:/githubcode/repo');
	assert.equal(mod.normalizePath('/home/user/repo/'), '/home/user/repo');
	assert.equal(mod.normalizePath(null), '');
	assert.equal(mod.normalizePath(''), '');
});

test('normalizePath：与客户端 path-key 等价', async () => {
	const { mod } = await freshState();
	const client = await import(pathToFileURL(clientPathKey).href);
	const samples = [
		'E:\\GitHubCode\\02DSH\\dshPlugins\\dsh-source-control',
		'e:/githubcode/02dsh/dshplugins/dsh-source-control/',
		'C:\\Users\\WINDOWS\\.dsh',
		'/home/user/repo',
	];
	for (const p of samples) assert.equal(mod.normalizePath(p), client.normalizePath(p), `差异：${p}`);
});

test('migrateV1ToV3：各分区按类型归位', async () => {
	const { mod } = await freshState();
	const v1 = {
		version: 1,
		entries: {
			'dsh-source-control-settings': { autoFetch: true },
			'dsh-source-control-repo-open': false,
			'dsh-source-control-graph-height': 400,
			'dsh-source-control-ref-filter': { 'e:/githubcode/repo': 'all' },
			'dsh-source-control-ref-filter:E:\\githubcode\\other': { mode: 'manual', selected: ['main', 'feature/x'] },
			'dsh-source-control-ref-filter:e:/githubcode/auto': { mode: 'auto', selected: [] },
			'dsh-source-control-selection:session-abc': 'E:/GitHubCode/repo',
			'dsh-source-control-expanded:session-abc': ['e:/githubcode/repo', 'e:/githubcode/other'],
			'dsh-source-control-expanded:session-def': JSON.stringify(['e:/githubcode/x']),
			'ggg-commit-msg:e:/githubcode/repo': 'fix: bug',
			'ggg-commit-msg:e:/githubcode/empty': '',
			'dsh-source-control-migrated': true,
		},
		repos: {
			'E:\\GitHubCode': [
				{ path: 'E:/GitHubCode/repo', name: 'repo' },
			],
		},
	};
	// 两个会话还原到同一工作区根：按 updatedAt 取最新（同刻时 session-abc 先入，session-def 后入）。
	const cwds = { 'session-abc': 'E:/GitHubCode', 'session-def': 'E:/GitHubCode' };
	const doc = mod.migrateV1ToV3(v1, 1000, (id) => cwds[id] ?? null);
	assert.deepEqual(doc.settings, { autoFetch: true });
	assert.equal(doc.layout.repoOpen, false);
	assert.equal(doc.layout.graphHeight, 400);
	assert.equal(doc.layout.graphOpen, true, '缺省 graphOpen');
	assert.equal(doc.layout.repoHeight, 200, '缺省 repoHeight');
	// ref-filter：全局表 + 旧按仓库键合并；自动模式不落盘。
	assert.equal(doc.refFilters['e:/githubcode/repo'], 'all');
	assert.deepEqual(doc.refFilters['e:/githubcode/other'], ['refs/heads/main', 'refs/remotes/feature/x']);
	assert.ok(!('e:/githubcode/auto' in doc.refFilters), '自动模式不落盘');
	// 工作区：键为工作区根，仓库位置并入；会话的选中与展开折进同一表。
	assert.ok('e:/githubcode' in doc.workspaces, '仓库位置落进工作区');
	assert.equal(doc.workspaces['e:/githubcode'].repos.length, 1);
	assert.equal(doc.workspaces['e:/githubcode'].repos[0].path, 'E:/GitHubCode/repo');
	// 两个会话同工作区、updatedAt 相同：session-def 后写且只有展开项，选中仓库为 null。
	assert.equal(doc.workspaces['e:/githubcode'].selectedRepo, null);
	// 草稿：非空保留，空串丢弃。
	assert.equal(doc.drafts.commitMessages['e:/githubcode/repo'], 'fix: bug');
	assert.ok(!('e:/githubcode/empty' in doc.drafts.commitMessages));
});

test('migrateV1ToV3：空会话与不可还原会话不保留', async () => {
	const { mod } = await freshState();
	const v1 = {
		version: 1,
		entries: {
			'dsh-source-control-selection:session-empty': null,
			'dsh-source-control-expanded:session-empty': [],
			'dsh-source-control-selection:session-lost': 'E:/GitHubCode/repo',
		},
		repos: {},
	};
	const doc = mod.migrateV1ToV3(v1, 1000, () => null);
	assert.deepEqual(doc.workspaces, {}, '无法还原工作区的会话丢弃');
});

test('migrateV2ToV3：会话与仓库位置按工作区根合并，updatedAt 取最新', async () => {
	const { mod } = await freshState();
	const v2 = {
		schemaVersion: 2,
		settings: null,
		layout: null,
		refFilters: {},
		sessions: {
			'session-old': { selectedRepo: 'e:/githubcode/old', expandedRepos: [], updatedAt: 500 },
			'session-new': { selectedRepo: 'e:/githubcode/new', expandedRepos: ['e:/githubcode/new'], updatedAt: 900 },
		},
		repoLocations: { 'E:\\GitHubCode': [{ path: 'E:/GitHubCode/repo', name: 'repo' }] },
		drafts: null,
	};
	// 两个会话都还原到 e:/githubcode，旧的先入、新的后入：取 updatedAt 最新的 session-new。
	const doc = mod.migrateV2ToV3(v2, (id) => (id === 'session-old' || id === 'session-new' ? 'E:/GitHubCode' : null));
	assert.ok('e:/githubcode' in doc.workspaces);
	assert.equal(doc.workspaces['e:/githubcode'].selectedRepo, 'e:/githubcode/new');
	assert.deepEqual(doc.workspaces['e:/githubcode'].expandedRepos, ['e:/githubcode/new']);
	assert.equal(doc.workspaces['e:/githubcode'].updatedAt, 900);
	assert.equal(doc.workspaces['e:/githubcode'].repos.length, 1, '仓库位置并入同一工作区');
	assert.ok(!('sessions' in doc));
	assert.ok(!('repoLocations' in doc));
});

test('migrateV2ToV3：无法还原工作区的会话丢弃，仓库位置键归一保留', async () => {
	const { mod } = await freshState();
	const v2 = {
		schemaVersion: 2, settings: null, layout: null, refFilters: {},
		sessions: { s1: { selectedRepo: 'e:/githubcode/x', expandedRepos: [], updatedAt: 1 } },
		repoLocations: { 'E:\\GitHubCode\\': [{ path: 'e:/githubcode/repo', name: 'repo' }] },
		drafts: null,
	};
	const doc = mod.migrateV2ToV3(v2, () => null);
	assert.deepEqual(Object.keys(doc.workspaces), ['e:/githubcode'], '仅剩仓库位置所在工作区');
	assert.equal(doc.workspaces['e:/githubcode'].selectedRepo, null);
	assert.equal(doc.workspaces['e:/githubcode'].repos.length, 1);
});

test('writeWorkspace：合并部分状态并刷 updatedAt', async () => {
	const { mod } = await freshState(JSON.stringify({ schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null }));
	mod.resetStateCache();
	mod.writeWorkspace('E:/GitHubCode', { selectedRepo: 'E:/GitHubCode/repo' });
	const snap = mod.readSnapshot();
	assert.equal(snap.workspaces['e:/githubcode'].selectedRepo, 'e:/githubcode/repo');
	assert.equal(snap.workspaces['e:/githubcode'].expandedRepos.length, 0);
	assert.ok(snap.workspaces['e:/githubcode'].updatedAt > 0);
	// 只写 expanded，selectedRepo 保留。
	const before = snap.workspaces['e:/githubcode'].updatedAt;
	await new Promise((r) => setTimeout(r, 5));
	mod.writeWorkspace('E:/GitHubCode', { expandedRepos: ['e:/githubcode/other'] });
	const snap2 = mod.readSnapshot();
	assert.equal(snap2.workspaces['e:/githubcode'].selectedRepo, 'e:/githubcode/repo');
	assert.deepEqual(snap2.workspaces['e:/githubcode'].expandedRepos, ['e:/githubcode/other']);
	assert.ok(snap2.workspaces['e:/githubcode'].updatedAt > before, 'updatedAt 应刷新');
});

test('writeWorkspace：树状态都空且无仓库位置时删除工作区，有仓库位置时保留', async () => {
	const { mod } = await freshState(JSON.stringify({ schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces: { 'e:/githubcode': { selectedRepo: 'e:/githubcode/r', expandedRepos: [], repos: [], updatedAt: 1 } }, drafts: null }));
	mod.resetStateCache();
	mod.writeWorkspace('E:/GitHubCode', { selectedRepo: null, expandedRepos: [] });
	assert.ok(!('e:/githubcode' in mod.readSnapshot().workspaces), '无仓库位置时删除');

	mod.writeRepoLocations('E:/GitHubCode', [{ path: 'E:/GitHubCode/repo', name: 'repo' }]);
	mod.writeWorkspace('E:/GitHubCode', { selectedRepo: null, expandedRepos: [] });
	const ws = mod.readSnapshot().workspaces['e:/githubcode'];
	assert.ok(ws !== undefined, '仍有仓库位置时保留');
	assert.equal(ws.repos.length, 1);
});

test('pruneWorkspaces：按年龄与上限删除', async () => {
	const now = Date.now();
	const workspaces = {};
	for (let i = 0; i < 5; i += 1) workspaces[`s${i}`] = { selectedRepo: 'e:/r', expandedRepos: [], repos: [], updatedAt: now - i * 1000 };
	const { mod } = await freshState(JSON.stringify({ schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces, drafts: null }));
	mod.resetStateCache();
	// 年龄阈值 2500ms：s0/s1/s2 保留，s3/s4 过期。
	mod.pruneWorkspaces(2500, 200);
	let snap = mod.readSnapshot();
	assert.equal(Object.keys(snap.workspaces).length, 3);
	assert.ok('s0' in snap.workspaces && 's1' in snap.workspaces && 's2' in snap.workspaces);
	// 上限 2：按 updatedAt 升序删最旧（s0 最旧）。
	mod.pruneWorkspaces(Infinity, 2);
	snap = mod.readSnapshot();
	assert.equal(Object.keys(snap.workspaces).length, 2);
	assert.ok('s0' in snap.workspaces && 's1' in snap.workspaces, '保留最新的两个');
});

test('readRepoLocations / writeRepoLocations / listRepoLocationWorkspaces：经工作区读写', async () => {
	const { mod } = await freshState(JSON.stringify({ schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null }));
	mod.resetStateCache();
	assert.deepEqual(mod.readRepoLocations('E:/GitHubCode'), []);
	mod.writeRepoLocations('E:/GitHubCode', [{ path: 'E:/GitHubCode/repo', name: 'repo' }]);
	assert.deepEqual(mod.readRepoLocations('e:/githubcode/'), [{ path: 'E:/GitHubCode/repo', name: 'repo' }]);
	assert.deepEqual(mod.listRepoLocationWorkspaces(), ['e:/githubcode']);
});

test('readSnapshot：v1 文档首次读取自动导入，旧文件保持原样', async () => {
	const original = JSON.stringify({ version: 1, entries: { 'dsh-source-control-settings': { x: 1 } }, repos: {} });
	const { mod, home } = await freshState(original);
	mod.resetStateCache();
	const snap = mod.readSnapshot();
	assert.deepEqual(snap.settings, { x: 1 });
	// 旧文件只作导入来源：不改写，便于回滚。
	const { readFileSync } = await import('node:fs');
	assert.equal(readFileSync(join(home, 'state.json'), 'utf8'), original);
});

test('readSnapshot：v2 文档首次读取自动导入', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 2, settings: { y: 2 }, layout: null, refFilters: {},
		sessions: {}, repoLocations: { 'e:/githubcode': [{ path: 'e:/githubcode/repo', name: 'repo' }] }, drafts: null,
	}));
	mod.resetStateCache();
	const snap = mod.readSnapshot();
	assert.deepEqual(snap.settings, { y: 2 });
	assert.equal(snap.workspaces['e:/githubcode'].repos.length, 1);
});

test('openStateStore：宿主未装载 storageDomain 时装载失败', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 3, settings: { z: 3 }, layout: null, refFilters: {}, workspaces: {}, drafts: null,
	}));
	mod.resetStateCache();
	await assert.rejects(() => mod.openStateStore(undefined), /storageDomain/);
	assert.equal(mod.stateDomainReady(), false);
	assert.match(mod.stateDomainFailure() ?? '', /storageDomain/);
});

test('openStateStore：域打开失败时抛错而不是回退文件', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 3, settings: { z: 3 }, layout: null, refFilters: {}, workspaces: {}, drafts: null,
	}));
	mod.resetStateCache();
	const broken = { open: async () => { throw new Error('disk full'); } };
	await assert.rejects(() => mod.openStateStore(broken), /disk full/);
	assert.equal(mod.stateDomainReady(), false);
});

test('closeStateStore：关闭句柄，卸载后可以重新打开同名域', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null,
	}));
	mod.resetStateCache();
	// 模拟真实 facility：同名域同时只能开一个，关掉才放行。
	let openName = null;
	let closed = 0;
	const facility = {
		open: async () => {
			if (openName !== null) throw new Error(`domain '${openName}' is already open`);
			openName = 'source_control';
			return {
				global: { get: () => ({ writtenAt: 1, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null }), set: async () => {} },
				close: async () => { closed += 1; openName = null; },
			};
		},
	};
	await mod.openStateStore(facility);
	assert.equal(mod.stateDomainReady(), true);
	await mod.closeStateStore();
	assert.equal(closed, 1, '关闭交给域句柄');
	assert.equal(mod.stateDomainReady(), false);
	// 关掉之后再开同名域不应撞 already-open。
	await mod.openStateStore(facility);
	assert.equal(mod.stateDomainReady(), true);
	await mod.closeStateStore();
});

test('openStateStore：同名域已被占用时接管已有句柄', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	// 模拟上一轮装载没关就重载：open 抛 already-open，get 能拿到那个句柄。
	const existing = {
		global: { get: () => ({ writtenAt: 5, settings: { adopted: true }, layout: null, refFilters: {}, workspaces: {}, drafts: null }), set: async () => {} },
		close: async () => {},
	};
	const facility = {
		open: async () => { throw new Error("domain 'source_control' is already open"); },
		get: (name) => (name === 'source_control' ? existing : undefined),
	};
	await mod.openStateStore(facility);
	assert.equal(mod.stateDomainReady(), true);
	assert.deepEqual(mod.readSnapshot().settings, { adopted: true }, '接管后读到同一份域');
	await mod.closeStateStore();
});

test('openStateStore：设施方法以原 facility 为接收者调用', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	// 回归：曾把 open/get 拆出来单独调用，丢 this 后 get 读到 undefined 并炸在 .get 上。
	const facility = {
		table: new Map(),
		async open() {
			const self = this;
			if (!(self.table instanceof Map)) throw new Error('open 丢了 this');
			return {
				global: { get: () => ({ writtenAt: 1, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null }), set: async () => {} },
				close: async () => {},
			};
		},
	};
	await mod.openStateStore(facility);
	assert.equal(mod.stateDomainReady(), true);
	await mod.closeStateStore();
});

test('openStateStore：打开期间被关闭时丢弃句柄，不发布状态', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	// 会话表读取挂住打开流程：关闭在 open 返回之前发生。
	let releaseList;
	const listPending = new Promise((resolve) => { releaseList = resolve; });
	let closed = 0;
	const facility = {
		open: async () => ({
			global: { get: () => ({ writtenAt: 0 }), set: async () => {} },
			close: async () => { closed += 1; },
		}),
	};
	const persistence = { list: async () => { await listPending; return []; } };
	const opening = mod.openStateStore(facility, () => persistence);
	// 让 open 走到读会话表那一步再关闭。
	await new Promise((resolve) => setTimeout(resolve, 0));
	await mod.closeStateStore();
	releaseList();
	await opening;
	assert.equal(closed, 1, '过期的打开取得的句柄被关闭');
	assert.equal(mod.stateDomainReady(), false, '关闭后不再发布域状态');
});

test('closeStateStore：未打开时是空操作，且可重复调用', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	await mod.closeStateStore();
	await mod.closeStateStore();
	assert.equal(mod.stateDomainReady(), false);
});

test('openStateStore：接上 storage domain 后读域里的文档', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 3, settings: { legacy: true }, layout: null, refFilters: {}, workspaces: {}, drafts: null,
	}));
	mod.resetStateCache();
	const stored = { writtenAt: 7, settings: { fromDomain: 1 }, layout: null, refFilters: {}, workspaces: {}, drafts: null };
	let written = null;
	const fakeDomain = {
		open: async () => ({ global: { get: () => stored, set: async (value) => { written = value; } } }),
	};
	await mod.openStateStore(fakeDomain);
	assert.equal(mod.stateDomainReady(), true);
	assert.deepEqual(mod.readSnapshot().settings, { fromDomain: 1 }, '域里的文档优先于旧文件');
	mod.writeSettings({ changed: true });
	await new Promise((r) => setTimeout(r, 0));
	assert.deepEqual(written?.settings, { changed: true }, '写入交给域');
});

test('openStateStore：旧版 v2 会话键经 sessionPersistence 的 header 还原工作区根', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 2, settings: null, layout: null, refFilters: {},
		sessions: { 'session-a': { selectedRepo: 'e:/githubcode/repo', expandedRepos: [], updatedAt: 900 } },
		repoLocations: {}, drafts: null,
	}));
	mod.resetStateCache();
	const fakeDomain = {
		open: async () => ({ global: { get: () => ({ writtenAt: 0 }), set: async () => {} } }),
	};
	const fakePersistence = {
		list: async () => [
			{ header: { id: 'session-a', cwd: 'E:/GitHubCode' } },
			{ header: { id: 'session-b' } },
			{ header: { cwd: 'E:/GitHubCode/other' } },
		],
	};
	await mod.openStateStore(fakeDomain, () => fakePersistence);
	const ws = mod.readSnapshot().workspaces['e:/githubcode'];
	assert.ok(ws !== undefined, '会话 header 的 cwd 还原成工作区根');
	assert.equal(ws.selectedRepo, 'e:/githubcode/repo');
	assert.equal(ws.updatedAt, 900);
	assert.ok(!('e:/githubcode/other' in mod.readSnapshot().workspaces), '无会话 id 的 header 丢弃');
});

test('openStateStore：sessionPersistence 缺失或列表失败时丢弃会话条目，不抛错', async () => {
	const legacy = JSON.stringify({
		schemaVersion: 2, settings: null, layout: null, refFilters: {},
		sessions: { 'session-a': { selectedRepo: 'e:/githubcode/repo', expandedRepos: [], updatedAt: 900 } },
		repoLocations: { 'E:\\GitHubCode': [{ path: 'E:/GitHubCode/repo', name: 'repo' }] }, drafts: null,
	});
	for (const probe of [undefined, () => undefined, () => ({ list: async () => { throw new Error('boom'); } })]) {
		const { mod } = await freshState(legacy);
		mod.resetStateCache();
		const fakeDomain = {
			open: async () => ({ global: { get: () => ({ writtenAt: 0 }), set: async () => {} } }),
		};
		await mod.openStateStore(fakeDomain, probe);
		const ws = mod.readSnapshot().workspaces['e:/githubcode'];
		assert.ok(ws !== undefined, '仓库位置仍在');
		assert.equal(ws.selectedRepo, null, '无法还原的会话条目丢弃');
	}
});

test('readDraft / clearDraft：按归一化键读写', async () => {
	const { mod } = await freshState(JSON.stringify({
		schemaVersion: 3, settings: null, layout: null, refFilters: {}, workspaces: {},
		drafts: { commitMessages: { 'e:/githubcode/repo': 'fix' } },
	}));
	mod.resetStateCache();
	assert.equal(mod.readDraft('E:\\GitHubCode\\repo'), 'fix');
	assert.equal(mod.readDraft('e:/githubcode/other'), null);
	mod.clearDraft('E:/GitHubCode/repo');
	assert.equal(mod.readDraft('e:/githubcode/repo'), null);
});

test('writeDraft：ifAbsent 不覆盖已有草稿，普通写入允许覆盖', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	const stored = { writtenAt: 1, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null };
	const fakeDomain = { open: async () => ({ global: { get: () => stored, set: async () => {} } }) };
	await mod.openStateStore(fakeDomain);
	await mod.writeDraft('E:/GitHubCode/repo', 'first');
	await mod.writeDraft('E:/GitHubCode/repo', 'migrated', true);
	assert.equal(mod.readDraft('E:/GitHubCode/repo'), 'first', '已有草稿不被迁移覆盖');
	await mod.writeDraft('E:/GitHubCode/repo', 'edited');
	assert.equal(mod.readDraft('E:/GitHubCode/repo'), 'edited', '普通写入允许覆盖');
});

test('flushState / writeLayout：写入串行落盘并报告本次失败', async () => {
	const { mod } = await freshState();
	mod.resetStateCache();
	const stored = { writtenAt: 1, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null };
	const events = [];
	const saved = [];
	let call = 0;
	let releaseFirst;
	const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
	const fakeDomain = {
		open: async () => ({
			global: {
				get: () => stored,
				set: async (value) => {
					const index = ++call;
					events.push(`start:${index}`);
					if (index === 1) {
						await firstGate;
						events.push('fail:1');
						throw new Error('disk full');
					}
					saved.push(value);
					events.push(`end:${index}`);
				},
			},
		}),
	};
	await mod.openStateStore(fakeDomain);
	const firstWrite = mod.writeSettings({ n: 1 });
	const layoutWrite = mod.writeLayout({ repoOpen: false, graphOpen: true, graphHeight: 123, repoHeight: 45 });
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.deepEqual(events, ['start:1'], '第一次写入未完成时第二次 set 尚未开始');
	releaseFirst();
	const firstFailure = await firstWrite;
	assert.match(firstFailure ?? '', /disk full/);
	assert.equal(await layoutWrite, null);
	await mod.flushState();
	assert.deepEqual(events, ['start:1', 'fail:1', 'start:2', 'end:2'], '第一次结束后队列继续执行第二次写入');
	assert.equal(saved.length, 1);
	assert.deepEqual(saved[0].settings, { n: 1 });
	assert.equal(saved[0].layout.graphHeight, 123);
	const snapshot = mod.readSnapshot();
	assert.equal(snapshot.layout.graphHeight, 123);
	assert.deepEqual(snapshot.settings, { n: 1 });
});
