/**
 * 关联服务键名读取：冒号键优先，点号键回退，父服务属性兜底。
 */
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
import { REMOTE_DESKTOP_FILES_KEYS, REMOTE_SOURCE_CONTROL_KEYS, remoteNamespaceOf, remoteServiceOf } from '../../../src/client/api/remote-keys.ts';

/* 用例只构造局部替身，不共享进程级状态，因此并发执行。 */
parallel('关联服务键名读取', (t) => {
	t.test('冒号键命中时不再读点号键', () => {
		const calls = [];
		const value = remoteServiceOf({ get(name) { calls.push(name); return name === 'remote:desktopFiles' ? { open() {} } : undefined; } }, REMOTE_DESKTOP_FILES_KEYS);
		assert.equal(typeof value.open, 'function');
		assert.deepEqual(calls, ['remote:desktopFiles']);
	});

	t.test('冒号键缺席或抛错时回退点号键', () => {
		const value = remoteServiceOf({ get(name) { if (name === 'remote:sourceControl') throw new Error('absent'); return name === 'remote.sourceControl' ? { marker: 'dot' } : undefined; } }, REMOTE_SOURCE_CONTROL_KEYS);
		assert.equal(value.marker, 'dot');
	});

	t.test('父服务属性兜底，全部缺席时为 undefined', () => {
		const parent = { get(name) { return name === 'remote' ? { desktopFiles: { marker: 'prop' } } : undefined; } };
		assert.equal(remoteNamespaceOf(parent, REMOTE_DESKTOP_FILES_KEYS, 'desktopFiles').marker, 'prop');
		assert.equal(remoteNamespaceOf({ get() { return undefined; } }, REMOTE_DESKTOP_FILES_KEYS, 'desktopFiles'), undefined);
		assert.equal(remoteServiceOf(null, REMOTE_DESKTOP_FILES_KEYS), undefined);
	});
});
