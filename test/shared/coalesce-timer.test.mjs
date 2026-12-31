/**
 * 合并窗口定时器测试：窗口内重复调度不延长、取消后不再触发、pending 状态准确。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoalesceTimer } from '../../lib/src/shared/coalesce-timer.js';

/** 等待若干毫秒。 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('合并窗口：窗口内重复 schedule 不延长窗口', async () => {
	let runs = 0;
	const timer = createCoalesceTimer(50, () => { runs += 1; });
	assert.equal(timer.pending(), false);
	timer.schedule();
	assert.equal(timer.pending(), true, '调度后进入排队');
	await sleep(25);
	timer.schedule();
	await sleep(35);
	assert.equal(runs, 1, '首次窗口到期即触发一次');
	assert.equal(timer.pending(), false, '触发后 pending 清零');
	await sleep(60);
	assert.equal(runs, 1, '重复调度不产生第二次触发');
});

test('合并窗口：cancel 撤掉排队且可再次调度', async () => {
	let runs = 0;
	const timer = createCoalesceTimer(30, () => { runs += 1; });
	timer.schedule();
	timer.cancel();
	assert.equal(timer.pending(), false, '取消后 pending 清零');
	await sleep(50);
	assert.equal(runs, 0, '取消后窗口到期不触发');
	timer.schedule();
	await sleep(50);
	assert.equal(runs, 1, '取消后可重新调度并触发');
});

test('合并窗口：unref 路径同样不延长窗口且可取消', async () => {
	let runs = 0;
	const timer = createCoalesceTimer(30, () => { runs += 1; }, true);
	timer.schedule();
	await sleep(15);
	timer.schedule();
	await sleep(25);
	assert.equal(runs, 1, 'unref 路径窗口到期触发一次');
	assert.equal(timer.pending(), false);
	timer.schedule();
	timer.cancel();
	await sleep(40);
	assert.equal(runs, 1, 'unref 路径取消后不触发');
});
