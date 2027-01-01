/**
 * 调试信息命令 `debugInfo` 的契约：免仓库可用、字段形状固定、取数不产生 git 子进程。
 *
 * 被测模块有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此从 `lib/` 产物导入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeRouteCaller } from '../../helpers/route-caller.mjs';
import { makeRepo } from '../../helpers/repo-maker.mjs';
import { importHostModule } from '../../lib-import.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const hostRuntimePath = join(root, 'lib', 'src', 'source-control', 'runtime', 'host-runtime.js');

/* 本文件替换宿主能力面（进程级单例）并依赖 setup.mjs 装好的那套，用例串行执行 */

/** 建一个隔离仓库；本文件只用它的路径。 */
function makeDebugRepo() {
	return makeRepo({ prefix: 'gg-debug-', email: 'debug@example.com', name: 'Debug' }).repo;
}

test('未选中仓库时也能读，且不要求 repo 参数', async () => {
	const call = await makeRouteCaller('');
	const payload = await call({ command: 'debugInfo' });
	assert.equal(payload.command, 'debugInfo');
	assert.equal(payload.error ?? null, null);
	assert.equal(typeof payload.repositories, 'number');
	assert.equal(typeof payload.watchedWorkspaces, 'number');
	assert.ok(Array.isArray(payload.workspaces), '工作区列表是数组');
	assert.ok(Array.isArray(payload.operations), '在跑操作列表是数组');
	assert.ok(Array.isArray(payload.unsafe), '被拒绝仓库列表是数组');
});

test('子进程、闸门与缓存字段形状固定', async () => {
	const repo = makeDebugRepo();
	try {
		const call = await makeRouteCaller(repo);
		const payload = await call({ command: 'debugInfo' });
		assert.equal(typeof payload.children.total, 'number');
		assert.ok(Array.isArray(payload.children.groups));
		assert.equal(payload.children.longestMs, null, '没有被监视的子进程时最长时长为 null');
		assert.ok(payload.gate.limit > 0, '闸门上限为正');
		assert.equal(typeof payload.gate.running, 'number');
		assert.equal(typeof payload.gate.waiting, 'number');
		assert.equal(typeof payload.idle, 'boolean');
		assert.ok(Array.isArray(payload.cache.stores));
		for (const store of payload.cache.stores) {
			assert.equal(typeof store.name, 'string');
			assert.equal(typeof store.size, 'number');
			assert.equal(typeof store.limit, 'number');
			assert.ok(store.limit > 0, `存储 ${store.name} 的上限为正`);
		}
		assert.equal(typeof payload.cache.oversized, 'number');
		assert.equal(typeof payload.logDir, 'string');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('取数不产生 git 子进程：连读两次，累计启动次数不变', async () => {
	const fixture = await import('../../host-fixture.mjs');
	const { installHostCapabilities, resetHostCapabilities } = await import(pathToFileURL(hostRuntimePath).href);
	const realSubprocess = fixture.nodeBackedSubprocess();
	let spawns = 0;
	/** 计数的子进程能力面：其余行为与测试进程一致。 */
	const counting = {
		spawn(spec) {
			spawns += 1;
			return realSubprocess.spawn(spec);
		},
	};
	installHostCapabilities(fixture.nodeBackedFs(), counting);
	// 夹具初始化放在计数区间之外：建仓库自己会起 git，那不算诊断的开销。
	const repo = makeDebugRepo();
	const call = await makeRouteCaller(repo);
	try {
		const before = spawns;
		const first = await call({ command: 'debugInfo' });
		const second = await call({ command: 'debugInfo' });
		// 累计次数：先起子进程再等它跑完的实现，结束时在跑数同样是 0。
		assert.equal(spawns - before, 0, '诊断本身不起子进程');
		assert.equal(first.children.total, 0);
		assert.equal(second.children.total, 0);
		assert.deepEqual(second.cache.stores.map((store) => store.name), first.cache.stores.map((store) => store.name), '存储清单稳定');
	} finally {
		// 还原 setup.mjs 装好的那套能力面：后续用例仍要有宿主能力。
		resetHostCapabilities();
		installHostCapabilities(fixture.nodeBackedFs(), fixture.nodeBackedSubprocess());
		rmSync(repo, { recursive: true, force: true });
	}
});

/** 调试信息实时推送的变更合并窗口与退订。 */
const { notifyDebugChanged, onDebugChanged } = await importHostModule('source-control/runtime/debug-events.js');

test('变更通知在合并窗口内只触发一次', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let calls = 0;
	const off = onDebugChanged(() => { calls += 1; });
	try {
		notifyDebugChanged();
		notifyDebugChanged();
		notifyDebugChanged();
		t.mock.timers.tick(200);
		assert.equal(calls, 1, '窗口内的多次通知合并为一次');
		notifyDebugChanged();
		t.mock.timers.tick(200);
		assert.equal(calls, 2, '下一窗口再触发一次');
	} finally {
		off();
	}
});

test('退订后不再收到通知', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let calls = 0;
	const off = onDebugChanged(() => { calls += 1; });
	off();
	notifyDebugChanged();
	t.mock.timers.tick(300);
	assert.equal(calls, 0, '退订后不触发');
});
