/**
 * 日志桥契约：记录经 `ctx.logger` 同时进入统一通道与本插件文件，且只写一份。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../../harness.mjs';

/* 本文件改动 process.env 并真实落盘，用例串行执行 */

/** 本进程启动时 setup.mjs 注入的隔离根；文件结束时还原回它。 */
const ISOLATED_HOME = process.env.DSH_SOURCE_CONTROL_HOME;

/** 本文件创建的隔离 home。 */
const homes = [];

/** 已安装的卸载函数。 */
let uninstall = null;

test.after(async () => {
	uninstall?.();
	uninstall = null;
	const module = await import('../../../lib/src/source-control/log/logger.js');
	module.resetLogStateForTests();
	for (const home of homes) rmSync(home, { recursive: true, force: true });
	if (ISOLATED_HOME === undefined) delete process.env.DSH_SOURCE_CONTROL_HOME;
	else process.env.DSH_SOURCE_CONTROL_HOME = ISOLATED_HOME;
});

/**
 * 造一个宿主 logger 替身：`ctx.logger(name)` 返回四个级别方法，`exporter` 收集注册。
 *
 * 级别方法同步遍历已注册的 exporter，与 cordis 的实现一致。
 *
 * @returns 替身与观察面。
 */
function fakeLoggerHost() {
	const exporters = [];
	const received = [];
	const service = (name) => {
		const emit = (type) => (...args) => {
			received.push({ name, type, args });
			const message = { name, type, ts: Date.now(), args };
			for (const exporter of exporters) exporter.export(message);
		};
		return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error') };
	};
	service.exporter = (exporter) => { exporters.push(exporter); return () => { exporters.splice(exporters.indexOf(exporter), 1); }; };
	return { ctx: { logger: service }, received, exporters };
}

/**
 * 每个用例用独立 home 并重新打开日志文件。
 *
 * @returns 日志模块。
 */
async function freshLogger() {
	const home = tempPath('dsh-log-bridge-');
	homes.push(home);
	process.env.DSH_SOURCE_CONTROL_HOME = home;
	const module = await import('../../../lib/src/source-control/log/logger.js');
	module.resetLogStateForTests();
	module.initLog();
	return module;
}

test('安装日志桥后记录进入统一通道，并仍写进本插件文件且只写一份', async () => {
	const module = await freshLogger();
	const { installLogBridge } = await import('../../../lib/src/source-control/log/log-bridge.js');
	const host = fakeLoggerHost();
	uninstall = installLogBridge(host.ctx, module.writeRecord);
	module.logInfo('panel', 'bridged line');
	module.flushSync();
	assert.equal(host.received.length, 1, '统一通道应收到一条');
	assert.equal(host.received[0].name, 'dsh-source-control');
	assert.equal(host.received[0].type, 'info');
	assert.deepEqual(host.received[0].args, ['%s', '[panel] bridged line']);
	const text = readFileSync(module.currentLogFile(), 'utf8');
	const hits = text.split('\n').filter((line) => line.includes('bridged line'));
	assert.equal(hits.length, 1, '文件里只应有一条，不能既走通道又直写');
	assert.match(hits[0], / I panel: bridged line$/);
	uninstall();
	uninstall = null;
});

test('exporter 只写本插件 logger 的记录', async () => {
	const module = await freshLogger();
	const { installLogBridge } = await import('../../../lib/src/source-control/log/log-bridge.js');
	const host = fakeLoggerHost();
	uninstall = installLogBridge(host.ctx, module.writeRecord);
	// 别的插件用自己的 logger 名写日志：不应进本插件的日志文件。
	const foreign = host.ctx.logger('other-plugin');
	foreign.warn('unrelated line');
	module.flushSync();
	assert.equal(host.received.length, 1, '统一通道照常收到别的来源');
	// 文件由第一条真实记录创建：本插件没写过，文件可能根本不存在。
	const file = module.currentLogFile();
	const text = file === null || !existsSync(file) ? '' : readFileSync(file, 'utf8');
	assert.equal(text.includes('unrelated line'), false, '别的插件日志不进本插件文件');
	uninstall();
	uninstall = null;
});

test('通道抛错时记录仍落盘', async () => {
	const module = await freshLogger();
	const { installLogBridge } = await import('../../../lib/src/source-control/log/log-bridge.js');
	const host = fakeLoggerHost();
	uninstall = installLogBridge(host.ctx, module.writeRecord);
	// 让统一通道在导出期间抛错：落盘不能因此丢失。
	host.exporters[0].export = () => { throw new Error('exporter boom'); };
	module.logError('panel', 'survives boom');
	module.flushSync();
	const text = readFileSync(module.currentLogFile(), 'utf8');
	assert.ok(text.includes('survives boom'), '通道故障不应让记录丢失');
	uninstall();
	uninstall = null;
});

test('文件导出之后的其它 exporter 抛错时不再补写第二份', async () => {
	const module = await freshLogger();
	const { installLogBridge } = await import('../../../lib/src/source-control/log/log-bridge.js');
	const host = fakeLoggerHost();
	uninstall = installLogBridge(host.ctx, module.writeRecord);
	// 文件 exporter 已写出该记录，其后的 exporter 抛错：记录不能再经直写路径落第二份。
	host.exporters.push({ levels: { default: 3 }, export: () => { throw new Error('downstream boom'); } });
	module.logInfo('panel', 'once only');
	module.flushSync();
	const text = readFileSync(module.currentLogFile(), 'utf8');
	const hits = text.split('\n').filter((line) => line.includes('once only'));
	assert.equal(hits.length, 1, '同一条记录只落一份');
	uninstall();
	uninstall = null;
});

test('卸载后恢复直写，不再进统一通道', async () => {
	const module = await freshLogger();
	const { installLogBridge } = await import('../../../lib/src/source-control/log/log-bridge.js');
	const host = fakeLoggerHost();
	const stop = installLogBridge(host.ctx, module.writeRecord);
	stop();
	module.logInfo('panel', 'after uninstall');
	module.flushSync();
	assert.equal(host.received.length, 0, '卸载后不再进统一通道');
	const text = readFileSync(module.currentLogFile(), 'utf8');
	assert.ok(text.includes('after uninstall'));
});
