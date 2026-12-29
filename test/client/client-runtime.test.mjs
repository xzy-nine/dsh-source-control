/**
 * 客户端运行期归属契约：Remote 贡献、失败转报钩子与共享菜单服务都由运行期实例持有，互不串扰。
 */
import { artifactOf, loadArtifact } from '../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../harness.mjs';
const { activateClientRuntime, createClientRuntime, releaseClientRuntime } = await artifactOf("src/client/runtime");
const { currentClientRemote } = await artifactOf("src/client/api/remote");
const { currentApiTransport } = await artifactOf("src/client/api/http");
const { currentSharedContextMenu } = await artifactOf("src/client/ui/context-menu");

/* 本文件可并发：每个用例各自创建运行期实例，只有最后一个用例读写默认引用。 */

/**
 * 一份可挂载的 Remote 服务替身。
 *
 * @param namespace - 挂载后 `remote.sourceControl` 给出的命名空间。
 * @returns 最小 Remote 服务面。
 */
function fakeRemote(namespace) {
	return { $mount: async () => () => {}, sourceControl: namespace };
}

parallel('客户端运行期归属', (t) => {
	/** 两份运行期互不串扰：Remote 贡献只属安装它的那一份。 */
	t.test('Remote 贡献按运行期隔离，卸载一个不影响另一个', async () => {
		const first = createClientRuntime();
		const second = createClientRuntime();
		const namespace = { probe: async () => ({ ok: true, value: null }) };
		const dispose = first.remote.install(fakeRemote(namespace), () => namespace);
		assert.deepEqual(await first.remote.sourceControlRemote(), namespace);
		await assert.rejects(second.remote.sourceControlRemote(), /没有可用的 Remote 服务/);
		dispose();
		await assert.rejects(first.remote.sourceControlRemote(), /没有可用的 Remote 服务/);
	});

	/** 两份运行期互不串扰：失败转报钩子只归安装它的传输实例。 */
	t.test('失败转报钩子按运行期隔离', async () => {
		const first = createClientRuntime();
		const second = createClientRuntime();
		const namespace = { broken: async () => ({ ok: false, error: { code: 'x', message: '失败' } }) };
		first.remote.install(fakeRemote(namespace), () => namespace);
		second.remote.install(fakeRemote(namespace), () => namespace);
		const firstReported = [];
		const secondReported = [];
		first.api.setApiFailureReporter((level, tag, message) => { firstReported.push(`${level}:${message}`); });
		second.api.setApiFailureReporter((level, tag, message) => { secondReported.push(`${level}:${message}`); });
		await assert.rejects(first.api.callApi('', { command: 'broken' }));
		await assert.rejects(second.api.callApi('', { command: 'broken' }));
		assert.equal(firstReported.length, 1);
		assert.equal(secondReported.length, 1);
	});

	/** 两份运行期互不串扰：共享菜单服务只归接入它的那一份。 */
	t.test('共享菜单服务按运行期隔离', () => {
		const first = createClientRuntime();
		const second = createClientRuntime();
		const opened = [];
		const menus = { open: (target) => { opened.push(target); }, register: () => () => {}, active: { subscribe: () => () => {}, getSnapshot: () => null } };
		first.menu.use(menus);
		second.menu.use(null);
		first.menu.show({ items: [{ title: '提交' }], x: 0, y: 0 });
		second.menu.show({ items: [{ title: '提交' }], x: 0, y: 0 });
		assert.equal(opened.length, 1, '只有接了服务的运行期能弹出菜单');
	});

	/** 默认引用跟随插件实例启停，释放后回到未设置状态。 */
	t.test('激活与释放运行期替换默认接入实例', () => {
		const runtime = createClientRuntime();
		activateClientRuntime(runtime);
		assert.equal(currentClientRemote(), runtime.remote);
		assert.equal(currentApiTransport(), runtime.api);
		assert.equal(currentSharedContextMenu(), runtime.menu);
		releaseClientRuntime(runtime);
		assert.equal(currentClientRemote(), undefined);
		assert.equal(currentApiTransport(), undefined);
		assert.equal(currentSharedContextMenu(), undefined);
	});
});
