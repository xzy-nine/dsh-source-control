/**
 * 事件流契约：连接名额在请求中止与响应体取消两条路径上都释放，心跳间隔收敛到定时器上限。
 *
 * 名额是进程级单例：每个用例自己开、自己关，不把连接留给下一个用例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const eventsPath = join(root, 'lib', 'src', 'source-control', 'api', 'events.js');

/** 默认策略，用于用例结束时还原。 */
const DEFAULT_POLICY = { maxStreams: 16, heartbeatMs: 25_000 };

/**
 * 加载事件流模块。
 *
 * @returns 模块命名空间。
 */
async function eventsModule() {
	return await import(pathToFileURL(eventsPath).href);
}

/**
 * 开一条事件流。
 *
 * @param events - 事件流模块。
 * @param signal - 请求的中止信号。
 * @returns 响应。
 */
function openStream(events, signal) {
	return events.handleEvents(new Request('http://localhost/api/source-control/events', { signal }));
}

/**
 * 在给定策略下跑一段用到事件流的断言，结束时释放本段开出的全部连接。
 *
 * @param policy - 本段生效的策略。
 * @param body - 断言主体，入参是事件流模块与「开一条流」的函数。
 * @returns 无。
 */
async function withStreams(policy, body) {
	const events = await eventsModule();
	events.setEventStreamPolicy(policy);
	const responses = [];
	const open = (signal = new AbortController().signal) => {
		const response = openStream(events, signal);
		responses.push(response);
		return response;
	};
	try {
		await body(events, open);
	} finally {
		for (const response of responses) {
			if (!response.bodyUsed) await response.body.cancel();
		}
		events.setEventStreamPolicy(DEFAULT_POLICY);
	}
}

test('取消响应体释放事件流名额', async () => {
	await withStreams({ maxStreams: 1, heartbeatMs: 60_000 }, async (events, open) => {
		const response = open();
		assert.equal(response.status, 200);
		assert.equal(open().status, 503, '名额已被占用');
		await response.body.cancel();
		// 名额只按仍在监听的连接计算：取消后新连接可以接上。
		assert.equal(open().status, 200);
	});
});

test('请求中止释放事件流名额', async () => {
	await withStreams({ maxStreams: 1, heartbeatMs: 60_000 }, async (_events, open) => {
		const controller = new AbortController();
		open(controller.signal);
		assert.equal(open().status, 503);
		controller.abort();
		assert.equal(open().status, 200);
	});
});

test('请求中止与响应体取消都触发时名额只释放一次', async () => {
	await withStreams({ maxStreams: 2, heartbeatMs: 60_000 }, async (_events, open) => {
		const controller = new AbortController();
		const response = open(controller.signal);
		await response.body.cancel();
		controller.abort();
		// 两条断开路径共用同一处清理：仍能接上两条，第三条被拒。
		assert.equal(open().status, 200);
		assert.equal(open().status, 200);
		assert.equal(open().status, 503);
	});
});

test('超过定时器上限的心跳间隔不传给 setInterval', async () => {
	const events = await eventsModule();
	const { setInterval: realSetInterval } = globalThis;
	const delays = [];
	globalThis.setInterval = (fn, delay, ...rest) => {
		delays.push(delay);
		return realSetInterval(fn, delay, ...rest);
	};
	try {
		await withStreams({ maxStreams: 1, heartbeatMs: 2_147_483_648 }, async (_events, open) => {
			assert.equal(open().status, 200);
		});
	} finally {
		globalThis.setInterval = realSetInterval;
	}
	assert.deepEqual(delays, [2_147_483_647], '间隔收敛到定时器上限');
});
