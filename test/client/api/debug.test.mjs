/**
 * 客户端调试信息解析：实时帧载荷收窄为 DebugInfo，含子进程时长起点 longestSince。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const { debugInfoOf } = await artifactOf("src/client/api/debug");

parallel('调试信息解析', (t) => {
	t.test('完整载荷收窄且保留 longestSince 与 null 值', () => {
		const info = debugInfoOf({
			children: { total: 2, groups: [{ command: 'git', count: 2 }], longestMs: 1500, longestSince: 1700000000000 },
			gate: { limit: 8, running: 1, waiting: 2 },
			operations: [{ kind: 'fetch', readOnly: false, repo: '/repo' }],
			idle: false,
			workspaces: [{ root: '/repo', active: true, repos: ['/repo/a'] }],
			repositories: 3, watchedWorkspaces: 1,
			unsafe: [{ repo: '/bad', directory: 'D:/bad' }],
			cache: { stores: [{ name: '提交图窗口', size: 1, limit: 8 }], oversized: 0 },
			logDir: '/logs', currentLogFile: null,
		});
		assert.equal(info.children.total, 2);
		assert.equal(info.children.longestSince, 1700000000000);
		assert.equal(info.gate.waiting, 2);
		assert.equal(info.operations.length, 1);
		assert.equal(info.workspaces[0].active, true);
		assert.equal(info.unsafe[0].repo, '/bad');
		assert.equal(info.cache.stores[0].limit, 8);
		assert.equal(info.currentLogFile, null);
	});

	t.test('缺省字段收敛为安全默认值', () => {
		const info = debugInfoOf({});
		assert.equal(info.children.total, 0);
		assert.equal(info.children.longestSince, null);
		assert.equal(info.gate.limit, 0);
		assert.equal(info.idle, false);
		assert.equal(info.operations.length, 0);
		assert.equal(info.currentLogFile, null);
	});
});
