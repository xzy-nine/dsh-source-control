/**
 * 事件驱动刷新调度器：运行期间收到的对账请求在冷却后补跑一次。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { createRefreshScheduler } = await artifactOf('src/client/panel/graph/refresh-scheduler');

test('刷新运行期间收到 scheduleRefresh 时在当前刷新结束后补跑一次', async () => {
	const originalNow = Date.now;
	const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	let now = 1_000_000;
	Date.now = () => now;
	const timers = [];
	globalThis.window = {
		setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
		clearTimeout: () => {},
	};
	try {
		let calls = 0;
		const gates = [];
		const scheduler = createRefreshScheduler({
			canRefresh: () => true,
			isBusy: () => false,
			refresh: () => {
				calls += 1;
				return new Promise((resolve) => { gates.push(resolve); });
			},
		});
		scheduler.runRefresh();
		assert.equal(calls, 1);
		scheduler.scheduleRefresh();
		assert.equal(calls, 1, '在途期间不并发执行');
		gates[0]();
		await new Promise((resolve) => setTimeout(resolve, 0));
		assert.equal(calls, 1, '冷却未满时等待定时器');
		assert.equal(timers.length, 1);
		assert.equal(timers[0].delay, 5000);
		now += 5000;
		timers[0].callback();
		assert.equal(calls, 2, '冷却结束后补跑一次');
		gates[1]();
		await new Promise((resolve) => setTimeout(resolve, 0));
		scheduler.dispose();
	} finally {
		Date.now = originalNow;
		if (savedWindow === undefined) delete globalThis.window;
		else Object.defineProperty(globalThis, 'window', savedWindow);
	}
});
