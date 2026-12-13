/**
 * 调试信息命令 `debugInfo` 的契约：免仓库可用、字段形状固定、取数不产生 git 子进程。
 *
 * 被测模块有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此从 `lib/` 产物导入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 建一个隔离仓库。
 *
 * @returns 仓库路径。
 */
function makeRepo() {
	const repo = mkdtempSync(join(tmpdir(), 'gg-debug-'));
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'debug@example.com');
	git('config', 'user.name', 'Debug');
	return repo;
}

/**
 * 取一条经真实路由 handler 发请求的调用函数。
 *
 * @param repo - 请求体里的仓库路径；空串表示没有选中仓库。
 * @returns 发送命令并解析响应的函数。
 */
async function makeCaller(repo) {
	const { registerGgRoutes } = await import(pathToFileURL(routesPath).href);
	const routes = new Map();
	registerGgRoutes({
		register(spec) {
			routes.set(spec.path, spec.handler);
			return () => {};
		},
	});
	const handler = routes.get('/dsh-source-control/gg/api');
	return (message) => new Promise((resolve, reject) => {
		const body = JSON.stringify({ repo, ...message });
		const req = {
			method: 'POST',
			on(event, callback) {
				if (event === 'data') callback(Buffer.from(body, 'utf8'));
				if (event === 'end') callback();
				return req;
			},
		};
		const res = {
			writeHead() {},
			end(text) {
				try { resolve(JSON.parse(text)); } catch { reject(new Error(`非 JSON 响应：${text}`)); }
			},
		};
		Promise.resolve(handler(req, res)).catch(reject);
	});
}

test('未选中仓库时也能读，且不要求 repo 参数', async () => {
	const call = await makeCaller('');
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
	const repo = makeRepo();
	try {
		const call = await makeCaller(repo);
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

test('取数不产生 git 子进程：连读两次，在跑数与登记数都不变', async () => {
	const repo = makeRepo();
	try {
		const call = await makeCaller(repo);
		const first = await call({ command: 'debugInfo' });
		const second = await call({ command: 'debugInfo' });
		assert.equal(first.children.total, 0, '诊断本身不起子进程');
		assert.equal(second.children.total, 0);
		assert.deepEqual(second.cache.stores.map((store) => store.name), first.cache.stores.map((store) => store.name), '存储清单稳定');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});