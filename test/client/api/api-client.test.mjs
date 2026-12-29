/**
 * 宿主 API 客户端的错误处理与首屏取数命令的参数透传。
 *
 * 约定：命令级失败（载荷的 `error`、`errors`）与传输层故障一律抛出 {@link ApiError}；
 * 命令域封装只处理成功值，不再有「返回错误文本」的形态。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {
	discoverRepositories, enrichRepositories,
} = await artifactOf("src/client/api/index");
const { ApiError, callApi } = await artifactOf("src/client/api/http");
import { installLegacyClientConnection as installClientConnection } from '../../client-remote.mjs';

/* 本文件的用例必须串行执行：用例逐个安装 connection 替身，进程级单例无法并发共享 */

/**
 * 以给定的命令载荷替换传输层跑一次调用。
 *
 * `rpc.call` 的返回值是 Connection 的结果信封，这里按信封包好再交给被测代码。
 *
 * @param payload - 命令载荷，即宿主回投的内容。
 * @param run - 实际发起的调用。
 * @returns 调用结果或抛出的错误。
 */
async function withReply(payload, run = () => callApi('/repo', { command: 'x' })) {
	installClientConnection({ rpc: { call: async () => ({ ok: true, value: payload }) } });
	try {
		return { value: await run() };
	} catch (error) {
		return { error };
	} finally {
		installClientConnection(undefined);
	}
}

/**
 * 以传输层故障跑一次调用。
 *
 * @param failure - 传输层抛出的值。
 * @param run - 实际发起的调用。
 * @returns 调用结果或抛出的错误。
 */
async function withTransportFailure(failure, run = () => callApi('/repo', { command: 'x' })) {
	installClientConnection({ rpc: { call: async () => { throw failure; } } });
	try {
		return { value: await run() };
	} catch (error) {
		return { error };
	} finally {
		installClientConnection(undefined);
	}
}

test('传输层故障一律抛出，不带命令级文本', async () => {
	const result = await withTransportFailure(new Error('connection lost'));
	assert.equal(result.error.message, 'connection lost');
});

test('通道级拒绝（ok: false）作为错误抛出', async () => {
	installClientConnection({
		rpc: {
			async call() {
				return { ok: false, error: { code: 'source-control/forbidden', message: '源代码管理命令仅对宿主 owner 开放', details: {} } };
			},
		},
	});
	try {
		await assert.rejects(() => callApi('/repo', { command: 'x' }), /owner/);
	} finally {
		installClientConnection(undefined);
	}
});

test('未安装传输层时抛出可读原因', async () => {
	installClientConnection(undefined);
	await assert.rejects(() => callApi('/repo', { command: 'x' }), /没有可用的 Remote 服务/);
});

test('载荷里的错误文本在 callApi 中抛成 ApiError', async () => {
	const result = await withReply({ command: 'x', error: '操作失败' });
	assert.ok(result.error instanceof ApiError);
	assert.equal(result.error.message, '操作失败');
});

test('载荷里的逐条失败（errors）在 callApi 中抛出并汇总文本', async () => {
	const result = await withReply({ command: 'x', errors: ['第一条', '第二条'] });
	assert.ok(result.error instanceof ApiError);
	assert.match(result.error.message, /第一条/);
	assert.match(result.error.message, /第二条/);
});

test('partialErrors 豁免逐条失败，由调用方读取结构化结果', async () => {
	const result = await withReply(
		{ command: 'resolveConflict', resolved: ['a.txt'], errors: ['nope.txt'] },
		() => callApi('/repo', { command: 'resolveConflict' }, undefined, { partialErrors: true }),
	);
	assert.equal(result.error, undefined);
	assert.deepEqual(result.value.errors, ['nope.txt']);
});

test('resultError 豁免结构化 error 字段，由调用方读取失败分类', async () => {
	const result = await withReply(
		{ command: 'submitFeedback', error: '失败原因', kind: 'forbidden' },
		() => callApi('/repo', { command: 'submitFeedback' }, undefined, { resultError: true }),
	);
	assert.equal(result.error, undefined);
	assert.equal(result.value.error, '失败原因');
	assert.equal(result.value.kind, 'forbidden');
});

test('错误码随 ApiError 带出，供调用方按稳定判别值分支', async () => {
	const result = await withReply({ command: 'x', error: '选中的分支不存在。', code: 'no-branch' });
	assert.equal(result.error.code, 'no-branch');
});

/**
 * 以给定的载荷替换传输层跑一次调用，并记录请求体。
 *
 * 通道在这里断言而不是交给各用例：命令名错写成别的 channel 时，宿主那里没有通道可分发，
 * 每条用例都该先失败。期望值是字面量而非客户端常量，同一次误改不会同时改掉实际值与期望值。
 *
 * @param payload - 命令载荷。
 * @param run - 实际发起的调用。
 * @returns 调用结果与最后一次请求体。
 */
async function withCapturedReply(payload, run) {
	let body = null;
	installClientConnection({
		rpc: {
			async call(channel, endpoint, request) {
				assert.equal(channel, '/source-control', '命令走宿主注册的 RPC 通道');
				body = { ...request, command: endpoint };
				return { ok: true, value: payload };
			},
		},
	});
	try {
		return { value: await run(), body };
	} finally {
		installClientConnection(undefined);
	}
}

test('发现仓库透传 shallow 与 fullScan，并读出 usedCache', async () => {
	const result = await withCapturedReply(
		{ command: 'discoverRepositories', nodes: [], truncated: false, usedCache: true },
		() => discoverRepositories('/root', { shallow: true, fullScan: true }),
	);
	assert.equal(result.body.command, 'discoverRepositories');
	assert.equal(result.body.shallow, true);
	assert.equal(result.body.fullScan, true);
	assert.equal(result.value.usedCache, true);
	assert.deepEqual(result.value.nodes, []);
});

test('usedCache 缺失时按 false 处理', async () => {
	const result = await withCapturedReply(
		{ command: 'discoverRepositories', nodes: [], truncated: false },
		() => discoverRepositories('/root', { shallow: true }),
	);
	assert.equal(result.value.usedCache, false);
});

test('补齐仓库：空列表不发请求，非空列表按路径下发并读出节点', async () => {
	let calls = 0;
	installClientConnection({
		rpc: {
			async call() {
				calls += 1;
				return { ok: true, value: { command: 'enrichRepositories', nodes: [] } };
			},
		},
	});
	try {
		assert.deepEqual(await enrichRepositories('/root', []), []);
		assert.equal(calls, 0);
	} finally {
		installClientConnection(undefined);
	}

	const node = { id: '/root/a', path: '/root/a', name: 'a', kind: 'repo', branch: 'main', head: null, available: true, children: [] };
	const result = await withCapturedReply(
		{ command: 'enrichRepositories', nodes: [node] },
		() => enrichRepositories('/root', ['/root/a']),
	);
	assert.equal(result.body.command, 'enrichRepositories');
	assert.deepEqual(result.body.repos, ['/root/a']);
	assert.deepEqual(result.value, [node]);
});
