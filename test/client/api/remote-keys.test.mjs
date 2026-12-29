/**
 * 宿主 Remote 关联服务的冒号键读取：`remote:<namespace>`。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const { REMOTE_DESKTOP_FILES_KEY, REMOTE_SOURCE_CONTROL_KEY, remoteServiceOf } = await artifactOf("src/client/api/remote-keys");

/* 用例只构造局部替身，不共享进程级状态，因此并发执行。 */
parallel('关联服务键名读取', (t) => {
	t.test('冒号键命中时返回该服务', () => {
		const calls = [];
		const value = remoteServiceOf({ get(name) { calls.push(name); return name === 'remote:desktopFiles' ? { open() {} } : undefined; } }, REMOTE_DESKTOP_FILES_KEY);
		assert.equal(typeof value.open, 'function');
		assert.deepEqual(calls, ['remote:desktopFiles']);
	});

	t.test('冒号键缺席或抛错时为 undefined', () => {
		assert.equal(remoteServiceOf({ get(name) { if (name === 'remote:sourceControl') throw new Error('absent'); return undefined; } }, REMOTE_SOURCE_CONTROL_KEY), undefined);
		assert.equal(remoteServiceOf({ get() { return undefined; } }, REMOTE_SOURCE_CONTROL_KEY), undefined);
		assert.equal(remoteServiceOf(null, REMOTE_SOURCE_CONTROL_KEY), undefined);
	});
});
