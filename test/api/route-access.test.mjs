/**
 * 接入面的准入与信封契约：命令通道只对 owner Peer 开放，返回值是 Connection 的 RPC 结果信封。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeConnection } from '../command-client.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 注册接入面并取命令处理器。
 *
 * @returns 替身与通道处理器。
 */
async function register() {
	const { registerGgRoutes, API_CHANNEL } = await import(pathToFileURL(routesPath).href);
	const fake = fakeConnection();
	registerGgRoutes(fake.connection);
	return { fake, handler: fake.rpcHandlers.get(API_CHANNEL) };
}

test('非 owner Peer 的命令请求被拒，且不进入命令域', async () => {
	const { handler } = await register();
	assert.equal(typeof handler, 'function', '应注册命令通道');
	const reply = await handler('debugInfo', { repo: '' }, new AbortController().signal, { principal: { kind: 'viewer' } });
	assert.equal(reply.ok, false, '通道级拒绝走 ok: false 信封');
	assert.equal(reply.error.code, 'source-control/forbidden');
	assert.match(reply.error.message, /owner/);
	assert.deepEqual(reply.error.details, {});
});

test('owner Peer 的命令以 ok: true 信封返回载荷', async () => {
	const { handler } = await register();
	const reply = await handler('debugInfo', { repo: '' }, new AbortController().signal, { principal: { kind: 'owner' } });
	assert.equal(reply.ok, true, '成功必须是 ok: true 信封，不能直接回载荷');
	assert.equal(reply.value.error ?? null, null);
	assert.equal(reply.value.command, 'debugInfo');
});

test('缺少 Peer 时按非 owner 处理', async () => {
	const { handler } = await register();
	const reply = await handler('debugInfo', { repo: '' }, new AbortController().signal, undefined);
	assert.equal(reply.ok, false);
	assert.equal(reply.error.code, 'source-control/forbidden');
});

test('命令级失败仍是 ok: true 信封，错误文本在载荷里', async () => {
	const { handler } = await register();
	// repo 缺失也是命令级失败：通道照样回 ok: true，错误文本留在载荷里。
	const reply = await handler('loadCommits', { repo: '' }, new AbortController().signal, { principal: { kind: 'owner' } });
	assert.equal(reply.ok, true, '命令级失败不是通道级拒绝');
	assert.match(String(reply.value.error), /缺少 repo/);
});
