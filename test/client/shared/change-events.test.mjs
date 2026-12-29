/**
 * 刷新节拍判据的测试：冷却、抓取间隔与退避、缓存清理周期、兜底轮询的收敛与稳定判定。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const {
	AUTO_FETCH_BACKOFF_MAX_SECONDS, AUTO_FETCH_PERIOD_SECONDS_MAX,
	AUTO_REFRESH_COOLDOWN_MS, CLEANUP_INTERVAL_MS, FALLBACK_POLL_INTERVAL_MS,
	FALLBACK_POLL_SECONDS_MAX, FALLBACK_POLL_SECONDS_MIN,
	autoFetchPeriodMs, clampSeconds, fallbackPollMs, isAutoRefreshDue, isCacheExpired,
	nextAutoFetchPeriodMs, shouldFallbackRefresh, stableObservationsRequired,
} = await artifactOf("src/client/shared/change-events");

/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('刷新节拍判据', (t) => {
	t.test('冷却时间未满时不刷新，满后放行', () => {
		assert.equal(isAutoRefreshDue(0, AUTO_REFRESH_COOLDOWN_MS), true);
		assert.equal(isAutoRefreshDue(1, AUTO_REFRESH_COOLDOWN_MS), false);
		assert.equal(isAutoRefreshDue(0, 0), false);
	});

	t.test('抓取间隔收拢到区间内，非有限数用默认值', () => {
		assert.equal(autoFetchPeriodMs(180), 180000);
		assert.equal(autoFetchPeriodMs(1), 10000);
		assert.equal(autoFetchPeriodMs(999999), 3600000);
		assert.equal(autoFetchPeriodMs(Number.NaN), 180000);
	});

	t.test('抓取退避：无新引用翻倍，封顶后不再涨，有变化复位', () => {
		const base = autoFetchPeriodMs(180);
		assert.equal(nextAutoFetchPeriodMs(base, base, false), base * 2, '无变化时翻倍');
		assert.equal(nextAutoFetchPeriodMs(base * 2, base, false), base * 4, '继续翻倍');
		assert.equal(nextAutoFetchPeriodMs(base * 8, base, false), AUTO_FETCH_BACKOFF_MAX_SECONDS * 1000, '封顶到 30 分钟');
		assert.equal(nextAutoFetchPeriodMs(base * 64, base, false), AUTO_FETCH_BACKOFF_MAX_SECONDS * 1000, '超过上限不再增长');
		assert.equal(nextAutoFetchPeriodMs(base * 8, base, true), base, '拉到新引用即复位');
	});

	t.test('抓取退避：基础周期已超过上限时按设置走，不压低', () => {
		const longBase = autoFetchPeriodMs(AUTO_FETCH_PERIOD_SECONDS_MAX);
		assert.ok(longBase > AUTO_FETCH_BACKOFF_MAX_SECONDS * 1000, '前提：上限设置大于退避封顶');
		assert.equal(nextAutoFetchPeriodMs(longBase, longBase, false), longBase, '不因退避把用户设置压小');
	});

	t.test('缓存未到清理周期时保留，到达后过期', () => {
		assert.equal(isCacheExpired(0, CLEANUP_INTERVAL_MS - 1), false);
		assert.equal(isCacheExpired(0, CLEANUP_INTERVAL_MS), true);
	});

	t.test('秒数收敛：越界收拢、非有限数取默认值', () => {
		assert.equal(clampSeconds(30, 5, 600, 10), 30);
		assert.equal(clampSeconds(1, 5, 600, 10), 5);
		assert.equal(clampSeconds(9999, 5, 600, 10), 600);
		assert.equal(clampSeconds(Number.NaN, 5, 600, 10), 10);
		assert.equal(clampSeconds(12.6, 5, 600, 10), 13);
	});

	t.test('兜底轮询间隔收敛到区间内', () => {
		assert.equal(fallbackPollMs(1, false), FALLBACK_POLL_SECONDS_MIN * 1000, '低于下限时收拢到下限');
		assert.equal(fallbackPollMs(30, false), 30_000);
		assert.equal(fallbackPollMs(9999, false), FALLBACK_POLL_SECONDS_MAX * 1000);
		assert.equal(fallbackPollMs(Number.NaN, false), FALLBACK_POLL_INTERVAL_MS, '非有限数用默认值');
	});

	t.test('兜底轮询间隔明显低于事件响应节拍', () => {
		assert.ok(FALLBACK_POLL_INTERVAL_MS >= AUTO_REFRESH_COOLDOWN_MS * 10);
	});

	t.test('兜底轮询慢档要求连续两次读到同一签名', () => {
		assert.equal(stableObservationsRequired(false), 2);
	});

	t.test('兜底轮询首次读取不重载', () => {
		assert.equal(shouldFallbackRefresh('a', '', 'b', 1), false);
	});

	t.test('兜底轮询在签名仍在变化时不重载', () => {
		assert.equal(shouldFallbackRefresh('b', 'a', 'c', 1), false);
	});

	t.test('兜底轮询连续两次读到同一签名才重载', () => {
		assert.equal(shouldFallbackRefresh('a', 'a', 'b', 1), false);
		assert.equal(shouldFallbackRefresh('a', 'a', 'b', 2), true);
	});

	t.test('兜底轮询在签名与已加载一致时不重载', () => {
		assert.equal(shouldFallbackRefresh('a', 'a', 'a', 5), false);
	});
});
