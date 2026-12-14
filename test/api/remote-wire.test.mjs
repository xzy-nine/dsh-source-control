/**
 * Typert Remote 请求边界回归：生成器按请求类型生成的严格 schema 必须接受客户端实际发送的载荷。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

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
