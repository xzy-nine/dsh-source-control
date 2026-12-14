/**
 * 宿主 API 客户端的错误处理与首屏取数命令的参数透传。
 *
 * 两条约定：载荷里的 `error` 文本由封装层交给调用方（`callApi` 抛出、`callApiRaw` 留在返回值），
 * 传输层故障一律抛出；签名声明「返回错误文本」的函数必须把文本交给调用方。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	callApi, callApiRaw, discoverRepositories, enrichRepositories, installClientConnection, pushUpstream, resetToCommit,
} from '../../src/client/api/index.ts';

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

test('载荷里的错误文本被采用', async () => {
	const result = await withReply({ command: 'x', error: '未知命令: no-such-cmd' });
	assert.match(result.error.message, /未知命令/);
});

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

test('信封的字段不被当成命令载荷', async () => {
	// 回归：曾把整个信封当载荷用，discoverRepositories 因此读不到 nodes。
	const result = await withReply({ command: 'discoverRepositories', nodes: [{ path: '/r' }], truncated: false, usedCache: true });
	assert.deepEqual(result.value.nodes, [{ path: '/r' }], 'value 里的载荷原样交给调用方');
	assert.equal(result.value.ok, undefined, '信封字段不泄漏进载荷');
});

test('未安装传输层时抛出可读原因', async () => {
	installClientConnection(undefined);
	await assert.rejects(() => callApi('/repo', { command: 'x' }), /没有可用的 connection 服务/);
});

test('200 响应正常返回载荷', async () => {
	const result = await withReply({ command: 'x', value: 1 });
	assert.deepEqual(result.value, { command: 'x', value: 1 });
});

test('载荷里的错误文本在 callApi 中抛出', async () => {
	const result = await withReply({ command: 'x', error: '操作失败' });
	assert.equal(result.error.message, '操作失败');
});

test('callApiRaw 把错误文本留在返回值里', async () => {
	const result = await withReply({ command: 'x', error: '原始错误' }, () => callApiRaw('/repo', { command: 'x' }));
	assert.equal(result.value.error, '原始错误');
});

test('返回错误文本的封装函数把文本交给调用方而非抛出', async () => {
	// 这些函数的签名声明「错误文本，无错误时返回 null」；若内部走抛错版本，返回值恒为
	// null，需要按错误内容分支的调用方会静默失效。
	const upstream = await withReply(
		{ error: 'fatal: No configured push destination.' },
		() => pushUpstream('/repo'),
	);
	assert.equal(upstream.value, 'fatal: No configured push destination.');

	const reset = await withReply(
		{ error: '重置失败' },
		() => resetToCommit('/repo', 'abc'),
	);
	assert.equal(reset.value, '重置失败');
});

/**
 * 以给定的载荷替换传输层跑一次调用，并记录请求体。
 *
 * @param payload - 命令载荷。
 * @param run - 实际发起的调用。
 * @returns 调用结果、最后一次请求体与调用的通道。
 */
async function withCapturedReply(payload, run) {
	let body = null;
	let channel = null;
	installClientConnection({
		rpc: {
			async call(calledChannel, endpoint, request) {
				channel = calledChannel;
				body = { ...request, command: endpoint };
				return { ok: true, value: payload };
			},
		},
	});
	try {
		return { value: await run(), body, channel };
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
	// 字面量而非客户端常量：同一次误改会同时改变实际值与期望值。
	assert.equal(result.channel, '/source-control', '命令走宿主注册的 RPC 通道');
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
	assert.equal(result.channel, '/source-control', '命令走宿主注册的 RPC 通道');
});
