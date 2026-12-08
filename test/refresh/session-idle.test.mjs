/**
 * 会话空闲判定：静默到期才做全局刷新，期间的任何触发都重置静默计时。
 *
 * 扫描由 `setRepositoryScanForTest` 换成计数替身，静默时长收窄到毫秒级；用例不读文件系统。
 * 用例必须串行执行：登记表与定时器都是模块级单例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { importHostModule } from '../lib-import.mjs';
import { serial } from '../harness.mjs';

const {
	closeRepositoryWatchers, noteSessionIdleSoon, noteToolActivity,
	setRepositoryScanForTest, setSessionIdleDelayForTest, setToolScanThrottleForTest,
} = await importHostModule('source-control/repo-watcher.js');
const { registerWorkspace } = await importHostModule('source-control/repo-watch-registry.js');

/** 静默时长（毫秒）。 */
const IDLE_MS = 150;

/** 收窄节流窗口后等待的余量。 */
const SLACK_MS = 120;

/** 让测试进程活到定时器到期。 */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 装一个只记扫描次数的替身。
 *
 * 节流窗口设得远大于静默时长：本文件的触发只经会话空闲判定，工具调用自身的扫描不参与计数。
 *
 * @returns 扫描计数读取器与扫描调用记录。
 */
function installCounter() {
	const calls = [];
	setRepositoryScanForTest(async (root, options) => {
		calls.push({ root, options });
		return { nodes: [], truncated: false, usedCache: options.knownRepos !== undefined };
	});
	setSessionIdleDelayForTest(IDLE_MS);
	setToolScanThrottleForTest(IDLE_MS * 100);
	return calls;
}

/** 恢复监视模块的初始状态。 */
function reset() {
	closeRepositoryWatchers();
	setRepositoryScanForTest(null);
	setSessionIdleDelayForTest(5000);
	setToolScanThrottleForTest(3000);
}

serial('静默到期后做一次全局刷新', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteSessionIdleSoon();
		assert.equal(calls.length, 0, '静默期内不扫描');
		await sleep(IDLE_MS + SLACK_MS);
		assert.equal(calls.length, 1, '静默到期扫描一次');
	} finally {
		reset();
	}
});

serial('静默期内再排一次空闲判定会重置计时', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteSessionIdleSoon();
		await sleep(IDLE_MS - 40);
		const restarted = Date.now();
		noteSessionIdleSoon();
		await sleep(IDLE_MS - 40);
		assert.equal(calls.length, 0, '重置后从新的静默起点计时');
		assert.ok(Date.now() - restarted < IDLE_MS + SLACK_MS, '重置后的等待仍在同一档内');
		await sleep(SLACK_MS);
		assert.equal(calls.length, 1, '第二次静默到期才扫描');
	} finally {
		reset();
	}
});

serial('静默期内的工具调用结算重置计时', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteSessionIdleSoon();
		await sleep(IDLE_MS - 40);
		noteToolActivity();
		await sleep(IDLE_MS - 40);
		assert.equal(calls.length, 0, '工具调用把静默起点推后');
		await sleep(SLACK_MS);
		assert.equal(calls.length, 1, '最后一次工具调用之后静默到期才扫描');
	} finally {
		reset();
	}
});

serial('没有排过空闲判定时不扫描', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		await sleep(IDLE_MS + SLACK_MS);
		assert.equal(calls.length, 0, '空闲判定只在显式排过之后成立');
	} finally {
		reset();
	}
});
