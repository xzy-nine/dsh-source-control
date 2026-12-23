/**
 * 会话空闲判定：单定时器在「回合静默」与「持续工作保底」两个截止时刻里取较早者。
 *
 * 扫描由 `setRepositoryScanForTest` 换成计数替身，时长收窄到毫秒级；用例不读文件系统。
 * 用例必须串行执行：登记表与定时器都是模块级单例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { importHostModule } from '../../lib-import.mjs';
import { serial } from '../../harness.mjs';

const {
	closeRepositoryWatchers, noteSessionIdleSoon, noteToolActivity,
	setRepositoryScanForTest, setSessionIdleDelayForTest, setSessionWorkIdleForTest, setToolScanThrottleForTest,
} = await importHostModule('source-control/repo-watcher.js');
const { registerWorkspace } = await importHostModule('source-control/repo/repo-watch-registry.js');

/** 回合静默时长（毫秒）。 */
const IDLE_MS = 30;

/** 持续工作保底间隔（毫秒）。 */
const WORK_IDLE_MS = 150;

/** 等待定时器到期的余量。 */
const SLACK_MS = 40;

/** 截止时刻之前的等待时长：取静默时长的三分之一，保证为正且落在静默窗口内。 */
const BEFORE_IDLE_MS = Math.floor(IDLE_MS / 3);

/** 让测试进程活到定时器到期。 */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * 装一个只记扫描次数的替身。
 *
 * 节流窗口设得远大于保底间隔：本文件的触发只经空闲判定，工具调用自身的扫描不参与计数。
 *
 * @returns 扫描调用记录。
 */
function installCounter() {
	const calls = [];
	setRepositoryScanForTest(async (root, options) => {
		calls.push({ root, options });
		return { nodes: [], truncated: false, usedCache: options.knownRepos !== undefined };
	});
	setSessionIdleDelayForTest(IDLE_MS);
	setSessionWorkIdleForTest(WORK_IDLE_MS);
	setToolScanThrottleForTest(100_000);
	return calls;
}

/** 恢复监视模块的初始状态。 */
function reset() {
	closeRepositoryWatchers();
	setRepositoryScanForTest(null);
	setSessionIdleDelayForTest(5000);
	setSessionWorkIdleForTest(30_000);
	setToolScanThrottleForTest(3000);
}

serial('回合静默到期后做一次全局刷新', async () => {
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

serial('重复排空闲判定会重置回合截止时刻', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteSessionIdleSoon();
		await sleep(BEFORE_IDLE_MS);
		noteSessionIdleSoon();
		await sleep(BEFORE_IDLE_MS);
		assert.equal(calls.length, 0, '重置后从新的静默起点计时');
		await sleep(SLACK_MS);
		assert.equal(calls.length, 1, '第二次静默到期才扫描');
	} finally {
		reset();
	}
});

serial('持续工作中的工具调用不推迟回合截止时刻', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteSessionIdleSoon();
		await sleep(BEFORE_IDLE_MS);
		// 两次工具调用都落在回合静默期内；旧实现会把截止时刻推后，新实现不会。
		noteToolActivity();
		await sleep(20);
		noteToolActivity();
		await sleep(40);
		assert.equal(calls.length, 1, '回合静默仍到期，不受工具调用影响');
	} finally {
		reset();
	}
});

serial('持续工作没有回合结束事件时按保底间隔刷新', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		for (let index = 0; index < 10; index += 1) {
			noteToolActivity();
			await sleep(5);
		}
		assert.equal(calls.length, 0, '保底间隔未到时不扫描');
		await sleep(WORK_IDLE_MS + SLACK_MS);
		assert.equal(calls.length, 1, '保底到期扫描一次');
	} finally {
		reset();
	}
});

serial('两个截止时刻都在时只刷新一次', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		noteToolActivity();
		noteSessionIdleSoon();
		await sleep(WORK_IDLE_MS + SLACK_MS);
		assert.equal(calls.length, 1, '单定时器到期消费两个候选');
	} finally {
		reset();
	}
});

serial('没有排过空闲判定时不扫描', async () => {
	const calls = installCounter();
	try {
		registerWorkspace(join('root', 'ws'));
		await sleep(WORK_IDLE_MS + SLACK_MS);
		assert.equal(calls.length, 0, '空闲判定只在显式排过之后成立');
	} finally {
		reset();
	}
});
