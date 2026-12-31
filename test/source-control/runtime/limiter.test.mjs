/**
 * 并发上限执行器的测试：调度顺序、占用统计与失败后归还额度。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../../../lib/src/source-control/runtime/limiter.js';

test('并发上限执行器：按提交顺序启动、占用统计准确、失败后归还额度', async () => {
	let changed = 0;
	const limiter = createLimiter(2, () => { changed += 1; });
	const started = [];
	const releases = [];
	const task = (name, fail = false) => limiter(async () => {
		started.push(name);
		await new Promise((resolve) => { releases.push(resolve); });
		if (fail) throw new Error('boom');
		return name;
	});
	const p1 = task('a');
	const p2 = task('b', true);
	const p3 = task('c');
	await Promise.resolve();
	assert.deepEqual(started, ['a', 'b'], '前两个任务立即启动');
	assert.deepEqual(limiter.stats(), { running: 2, waiting: 1 }, '统计正在运行与排队数量');
	assert.ok(changed > 0, '占用变化时调用 onChange');
	releases.shift()();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(started, ['a', 'b', 'c'], '归还的额度交给排队中的下一个任务');
	assert.deepEqual(limiter.stats(), { running: 2, waiting: 0 }, '排队数量随额度转交减少');
	assert.equal(await p1, 'a', '成功任务返回结果');
	releases.shift()();
	await assert.rejects(p2, /boom/, '失败任务原样抛出错误');
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.deepEqual(limiter.stats(), { running: 1, waiting: 0 }, '失败后归还额度');
	releases.shift()();
	assert.equal(await p3, 'c', '后续任务照常完成');
	assert.deepEqual(limiter.stats(), { running: 0, waiting: 0 }, '全部结束后占用归零');
});
