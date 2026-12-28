/**
 * 调试信息实时推送：变更合并窗口与退订。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { importHostModule } from '../../lib-import.mjs';

const { notifyDebugChanged, onDebugChanged } = await importHostModule('source-control/runtime/debug-events.js');

test('变更通知在合并窗口内只触发一次', async () => {
	let calls = 0;
	const off = onDebugChanged(() => { calls += 1; });
	try {
		notifyDebugChanged();
		notifyDebugChanged();
		notifyDebugChanged();
		await new Promise((resolve) => setTimeout(resolve, 350));
		assert.equal(calls, 1, '窗口内的多次通知合并为一次');
		notifyDebugChanged();
		await new Promise((resolve) => setTimeout(resolve, 350));
		assert.equal(calls, 2, '下一窗口再触发一次');
	} finally {
		off();
	}
});

test('退订后不再收到通知', async () => {
	let calls = 0;
	const off = onDebugChanged(() => { calls += 1; });
	off();
	notifyDebugChanged();
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(calls, 0, '退订后不触发');
});
