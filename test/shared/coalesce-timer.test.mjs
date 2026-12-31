/**
 * 合并窗口定时器测试：窗口内重复调度不延长、取消后不再触发、pending 状态准确。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoalesceTimer } from '../../lib/src/shared/coalesce-timer.js';

test('合并窗口：窗口内重复 schedule 不延长窗口', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const timer = createCoalesceTimer(50, () => { runs += 1; });
	assert.equal(timer.pending(), false);
	timer.schedule();
	assert.equal(timer.pending(), true, '调度后进入排队');
	t.mock.timers.tick(25);
	timer.schedule();
	t.mock.timers.tick(25);
	assert.equal(runs, 1, '首次窗口到期即触发一次');
	assert.equal(timer.pending(), false, '触发后 pending 清零');
	t.mock.timers.tick(60);
	assert.equal(runs, 1, '重复调度不产生第二次触发');
});

test('合并窗口：cancel 撤掉排队且可再次调度', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const timer = createCoalesceTimer(30, () => { runs += 1; });
	timer.schedule();
	timer.cancel();
	assert.equal(timer.pending(), false, '取消后 pending 清零');
	t.mock.timers.tick(50);
	assert.equal(runs, 0, '取消后窗口到期不触发');
	timer.schedule();
	t.mock.timers.tick(50);
	assert.equal(runs, 1, '取消后可重新调度并触发');
});

test('合并窗口：unref 路径同样不延长窗口且可取消', (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let runs = 0;
	const timer = createCoalesceTimer(30, () => { runs += 1; }, true);
	timer.schedule();
	t.mock.timers.tick(15);
	timer.schedule();
	t.mock.timers.tick(15);
	assert.equal(runs, 1, 'unref 路径窗口到期触发一次');
	assert.equal(timer.pending(), false);
	timer.schedule();
	timer.cancel();
	t.mock.timers.tick(40);
	assert.equal(runs, 1, 'unref 路径取消后不触发');
});
