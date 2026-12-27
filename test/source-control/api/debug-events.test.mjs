/**
 * 调试信息实时推送：变更合并窗口、首帧快照与子进程时长起点。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { importHostModule } from '../../lib-import.mjs';

const { notifyDebugChanged, onDebugChanged } = await importHostModule('source-control/runtime/debug-events.js');
const { debugSnapshot } = await importHostModule('source-control/api/debug-info.js');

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

test('快照包含子进程时长起点与字段形状', () => {
	const info = debugSnapshot();
	assert.equal(typeof info.children.total, 'number');
	assert.ok('longestSince' in info.children, '快照带最长时长起点');
	assert.equal(typeof info.gate.limit, 'number');
	assert.equal(typeof info.logDir, 'string');
});
