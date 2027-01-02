/**
 * 工作区范围解析、文件夹分组与持久化键兼容的回归。
 */
import { artifactOf } from '../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const scopeMod = await artifactOf('src/client/workspace-scope');
const pathMod = await artifactOf('src/client/shared/path-key');
const treeMod = await artifactOf('src/client/panel/repo-tree/repo-tree');
const preloadMod = await artifactOf('src/client/panel/repo-tree/repo-preload');

const ws = {
	list: {
		getSnapshot: () => ({
			items: [
				{ workspaceId: 'w1', defaultEnvironmentId: 'e1', path: '/main', title: 'Workspace', sessionIds: ['s1'] },
			],
		}),
		subscribe: () => () => {},
	},
	environments: {
		getSnapshot: () => [
			{ environmentId: 'e1', resources: [{ kind: 'dir', path: '/main' }, { kind: 'dir', path: '/extra' }] },
		],
		subscribe: () => () => {},
	},
};
const sessions = {
	list: {
		getSnapshot: () => ({
			byId: { s1: { cwd: '/main' } },
			projectionsBySession: { s1: { values: { workingDirectory: '/main/sub' } } },
		}),
		subscribe: () => () => {},
	},
};

test('resolveWorkspaceScope：按 workspaceId 解析工作区全部文件夹与当前会话目录', () => {
	const scope = scopeMod.resolveWorkspaceScope({ sessionId: 's1', sessions, workspaces: ws });
	assert.equal(scope.key, 'w1');
	assert.equal(scope.workspaceId, 'w1');
	assert.deepEqual(scope.folders, ['/main', '/extra']);
	assert.equal(scope.mainFolder, '/main');
	assert.equal(scope.sessionFolder, '/main/sub');
	assert.equal(scope.title, 'Workspace');
});

test('resolveWorkspaceScope：环境缺失时回退工作区 path；工作区缺失时回退单目录', () => {
	const noEnv = { list: ws.list, environments: { getSnapshot: () => [], subscribe: () => () => {} } };
	const scope = scopeMod.resolveWorkspaceScope({ sessionId: 's1', sessions, workspaces: noEnv });
	assert.deepEqual(scope.folders, ['/main']);
	const legacy = scopeMod.resolveWorkspaceScope({ sessionId: 's2', sessions: { list: { getSnapshot: () => ({ byId: { s2: { cwd: '/old' } } }), subscribe: () => () => {} } }, workspaces: undefined });
	assert.equal(legacy.key, pathMod.normalizePath('/old'));
	assert.equal(legacy.workspaceId, null);
	assert.deepEqual(legacy.folders, ['/old']);
});

test('activeWorkspaceOf：workingDirectory 投影优先于创建时的 cwd', () => {
	const active = preloadMod.activeWorkspaceOf([
		{ id: 's1', cwd: '/main', workingDirectory: '/main/sub', retain: { retainedBy: { mainView: 1 } } },
	]);
	assert.deepEqual(active, { sessionId: 's1', cwd: '/main/sub' });
});

test('flattenFolderTree：多个文件夹按展开态带出仓库行，单一文件夹不显示文件夹行', () => {
	const repoA = { id: '/main/a', path: '/main/a', name: 'a', kind: 'repo', branch: 'main', head: null, available: true, children: [] };
	const repoB = { id: '/main/b', path: '/main/b', name: 'b', kind: 'repo', branch: 'main', head: null, available: true, children: [] };
	const repoC = { id: '/extra/c', path: '/extra/c', name: 'c', kind: 'repo', branch: 'main', head: null, available: true, children: [] };
	const groups = [
		{ folder: '/main', nodes: [repoA, repoB], error: null },
		{ folder: '/extra', nodes: [repoC], error: null },
	];
	const tree = treeMod.buildFolderTree(groups);
	const collapsed = treeMod.flattenFolderTree(tree, new Set());
	assert.equal(collapsed.length, 2);
	assert.equal(collapsed[0].node, null);
	assert.equal(collapsed[1].node, null);
	const expanded = treeMod.flattenFolderTree(tree, new Set([treeMod.folderGroupId('/main')]));
	assert.equal(expanded.length, 4);
	const repoRow = expanded.find((row) => row.node?.id === repoA.id);
	assert.ok(repoRow, '已展开的文件夹列出其仓库');
	assert.equal(repoRow.depth, 1);
	assert.ok(expanded.some((row) => row.node?.id === repoC.id) === false, '未展开的文件夹不列出其仓库');
	// 全部仓库都在同一个文件夹（无论几个仓库）时不显示文件夹行，仓库行直接从顶层开始。
	const singleMany = treeMod.flattenFolderTree(treeMod.buildFolderTree([{ folder: '/main', nodes: [repoA, repoB], error: null }]), new Set());
	assert.deepEqual(singleMany.map((row) => row.node?.id ?? null), [repoA.id, repoB.id]);
	assert.ok(singleMany.every((row) => row.kind === 'repo' && row.depth === 0));
	const single = treeMod.flattenFolderTree(treeMod.buildFolderTree([{ folder: '/main', nodes: [repoA], error: null }]), new Set());
	assert.deepEqual(single.map((row) => row.node?.id ?? null), [repoA.id]);
	assert.equal(single[0].kind, 'repo');
	// 空文件夹与空分组不产生行。
	assert.deepEqual(treeMod.flattenFolderTree(treeMod.buildFolderTree([{ folder: '/main', nodes: [], error: null }, { folder: '/extra', nodes: [], error: null }]), new Set()), []);
	// 嵌套文件夹但只有一处有仓库时也不显示文件夹行。
	const nested = treeMod.flattenFolderTree(treeMod.buildFolderTree([{ folder: '/main', nodes: [], error: null }, { folder: '/main/inner', nodes: [repoA], error: null }]), new Set());
	assert.deepEqual(nested.map((row) => row.node?.id ?? null), [repoA.id]);
});
test('预加载：多文件夹工作区按文件夹分别发现并合并去重节点', async () => {
	const { installLegacyClientConnection } = await import('../client-remote.mjs');
	const root = '/work/multi';
	const calls = [];
	installLegacyClientConnection({
		rpc: {
			async call(_channel, endpoint, payload) {
				const body = { ...payload, command: endpoint };
				calls.push(body);
				if (endpoint === 'discoverRepositories') {
					const folder = body.repo;
					const repo = folder === '/work/multi' ? '/work/multi/a' : '/work/extra/b';
					return { command: 'discoverRepositories', nodes: [{ id: repo.toLowerCase(), path: repo, name: repo.split('/').pop(), kind: 'repo', branch: 'main', head: null, available: true, children: [] }], truncated: false, usedCache: false };
				}
				if (endpoint === 'enrichRepositories') return { command: 'enrichRepositories', nodes: body.repos.map((path) => ({ id: path.toLowerCase(), path, name: path.split('/').pop(), kind: 'repo', branch: 'main', head: null, available: true, children: [] })) };
				if (endpoint === 'loadReposSync') return { command: 'loadReposSync', results: body.repos.map((path) => ({ path, branch: 'main', upstream: null, ahead: 0, behind: 0 })) };
				return { error: 'unknown' };
			},
		},
	});
	const scope = { key: 'w1', workspaceId: 'w1', folders: ['/work/multi', '/work/extra'], mainFolder: '/work/multi' };
	try {
		preloadMod.preloadWorkspace(scope);
		for (let i = 0; i < 200 && preloadMod.getWorkspaceSnapshot(scope)?.status !== 'ready'; i += 1) await new Promise((done) => setImmediate(done));
		const snapshot = preloadMod.getWorkspaceSnapshot(scope);
		assert.equal(snapshot.status, 'ready');
		assert.deepEqual(snapshot.groups.map((group) => group.folder), ['/work/multi', '/work/extra']);
		assert.deepEqual(snapshot.nodes.map((node) => node.path), ['/work/multi/a', '/work/extra/b']);
		assert.deepEqual(calls.filter((call) => call.command === 'discoverRepositories').map((call) => call.repo), ['/work/multi', '/work/extra']);
	} finally {
		installLegacyClientConnection(undefined);
		preloadMod.dropWorkspace(scope);
	}
});