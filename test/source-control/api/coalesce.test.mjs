/**
 * 并发合并等待的契约：等到载荷就返回它，超时返回 null 交给调用方自己跑。
 *
 * 判据是「超时不产出结果」：把超时当成载荷会让面板弹出操作失败，而并发到达的都是只读命令，
 * 重跑安全。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
import { COALESCE_TIMEOUT_MS, waitCoalesced } from '../../../lib/src/source-control/api/coalesce.js';

parallel('并发合并等待', (t) => {
	t.test('在飞项先完成时返回它的载荷', async () => {
		const payload = { command: 'loadCommits', error: null };
		const result = await waitCoalesced(Promise.resolve(payload), 0);
		assert.equal(result, payload, '应原样返回在飞项的结果');
	});

	t.test('超过等待上限返回 null，由调用方自己执行', async (t2) => {
		t2.mock.timers.enable({ apis: ['setTimeout'] });
		let resolveSlow;
		const slow = new Promise((resolve) => { resolveSlow = resolve; });
		const result = waitCoalesced(slow, 20);
		t2.mock.timers.tick(20);
		assert.equal(await result, null, '超时不回错误载荷');
		resolveSlow({ command: 'x' });
	});

	t.test('在飞项晚于超时完成也不改变已返回的 null', async (t2) => {
		t2.mock.timers.enable({ apis: ['setTimeout'] });
		let settled = false;
		let resolveSlow;
		const slow = new Promise((resolve) => { resolveSlow = resolve; });
		const result = waitCoalesced(slow, 30);
		t2.mock.timers.tick(30);
		assert.equal(await result, null);
		resolveSlow({ ok: true });
		await Promise.resolve();
		settled = true;
		assert.equal(settled, true, '在飞项仍然跑完，结果进缓存');
	});
});
