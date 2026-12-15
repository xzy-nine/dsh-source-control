/**
 * Typert Remote 请求边界回归：生成器按请求类型生成的严格 schema 必须接受客户端实际发送的载荷。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { TYPERT } = await import('../../lib/typert.host.js');

/**
 * 取一条 Remote 方法的严格输入 schema。
 *
 * @param method - 方法名。
 * @returns Zod schema。
 */
function strictSchemaOf(method) {
	const entry = TYPERT.invocations.find((item) => item.method === method);
	assert.ok(entry !== undefined, `应生成 ${method} 的描述符`);
	return entry.input({ strict: true }).create();
}

/**
 * 取一条 Remote 方法的结果 zod schema。
 *
 * @param service - 服务名。
 * @param method - 方法名。
 * @returns zod schema。
 */
function resultSchemaOf(service, method) {
	const entry = TYPERT.invocations.find((item) => item.service === service && item.method === method);
	assert.ok(entry !== undefined, `应生成 ${service}.${method} 的描述符`);
	return entry.result.create();
}

test('loadCommits：接受条件字段、null 分支与刷新包装字段，拒绝残留 command', () => {
	const schema = strictSchemaOf('loadCommits');
	const payload = {
		repo: '/tmp/example', branches: null, skip: 0, limit: 200,
		showTags: true, showRemoteBranches: true, includeCommitsMentionedByReflogs: false, onlyFollowFirstParent: false,
		commitOrdering: 'topo', showStashes: true, withRepoInfo: true, hideRemotes: [],
		remotes: [], stashes: [], resetScanBackoff: true, fresh: true, refreshId: 1,
	};
	assert.equal(schema.safeParse({ request: payload }).success, true);
	assert.equal(schema.safeParse({ request: { ...payload, command: 'loadCommits' } }).success, false);
});

test('writeWorkspace：接受可选 selectedRepo 与 expandedRepos', () => {
	const schema = strictSchemaOf('writeWorkspace');
	const payload = { repo: '/tmp/example', cwd: '/tmp/example', selectedRepo: null, expandedRepos: ['/tmp/example'] };
	assert.equal(schema.safeParse({ request: payload }).success, true);
	assert.equal(schema.safeParse({ request: { ...payload, command: 'writeWorkspace' } }).success, false);
});

test('readState：结果类型声明四个非空快照字段', () => {
	const decl = readFileSync(new URL('../../lib/src/remote-types.d.ts', import.meta.url), 'utf8');
	const match = /interface ReadStateResult \{([\s\S]*?)\n\}/.exec(decl);
	assert.ok(match !== null, '应生成 ReadStateResult 声明');
	for (const field of ['settings', 'layout', 'refFilters', 'workspaces']) {
		assert.match(match[1], new RegExp('\\b' + field + '\\??:'), '结果类型应声明 ' + field);
	}
});

test('readState：四字段齐全的成功快照经 wire 解码不丢字段', async () => {
	const { installLegacyClientConnection: installClientConnection } = await import('../../test/client-remote.mjs');
	const { readState } = await import('../../src/client/api/state.ts');

	const snapshot = {
		command: 'readState',
		error: null,
		settings: { theme: 'dark' },
		layout: { repoOpen: true, graphOpen: false, graphHeight: 320, repoHeight: 200 },
		refFilters: { '/repo': 'all' },
		workspaces: {
			'/repo': {
				selectedRepo: '/repo/sub',
				expandedRepos: ['/repo/sub'],
				repos: [{ path: '/repo/sub', name: 'sub' }],
				updatedAt: 1,
			},
		},
	};
	const wireValue = resultSchemaOf('sourceControl', 'readState').parse(snapshot);
	installClientConnection({ rpc: { call: async () => ({ ok: true, value: wireValue }) } });
	try {
		const decoded = await readState('/repo');
		assert.deepEqual(decoded.settings, snapshot.settings);
		assert.deepEqual(decoded.layout, snapshot.layout);
		assert.deepEqual(decoded.refFilters, snapshot.refFilters);
		assert.deepEqual(decoded.workspaces, snapshot.workspaces);
	} finally {
		installClientConnection(undefined);
	}
});
