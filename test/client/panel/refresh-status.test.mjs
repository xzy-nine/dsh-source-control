/**
 * 后台刷新的状态与提示：登记/移除、进行中标志、相对时间文案与告知判据。
 *
 * 纯函数层，无 React 依赖。面板状态只构造本模块用到的字段。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const {
	backgroundFlagsOf, beginBackground, endBackground, refreshNoticeOf, refreshNoticeSince, refreshTextOf,
	REFRESH_TEXT,
} = await artifactOf("src/client/panel/graph/refresh-status");

/**
 * 按文案表拼出期望值。
 *
 * 断言取同一份常量：文案改动不该让测试变红，被守护的是分档与计数计算。
 *
 * @param template - 文案表里的模板，含 `{n}`。
 * @param n - 代入的数量。
 * @returns 代入后的文本。
 */
const withCount = (template, n) => template.replace('{n}', String(n));

/** 构造一个只含本模块所需字段的面板状态。 */
const stateOf = (background = [], lastRefreshAt = 0) => ({
	phase: 'ready', error: null, commits: [], head: null, more: false, nextSkip: 0,
	entries: [], selectedHash: null, detail: null, busy: [], remotes: [], foreignBranches: [],
	operation: null, background, lastRefreshAt,
});


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('刷新状态与提示', (t) => {
	t.test('登记后台刷新：同一作用面只保留最新发起者的那一份', () => {
		const once = beginBackground(stateOf(), 'graph', 1000);
		assert.equal(once.background.length, 1);
		assert.equal(once.background[0].scope, 'graph');
		assert.equal(once.background[0].at, 1000);
		// 同一作用面再登记一次：仍只有一份，且换成新发起者持有。
		const replaced = beginBackground(once, 'graph', 2000);
		assert.equal(replaced.background.length, 1);
		assert.equal(replaced.background[0].at, 2000);
		assert.notEqual(replaced.background[0].owner, once.background[0].owner, '新一轮持有登记');
		// 不同作用面各记一份。
		const both = beginBackground(replaced, 'entries', 3000);
		assert.equal(both.background.length, 2);
	});

	t.test('收尾只释放自己持有的登记：被取代的取数摘不掉新一轮的', () => {
		const state = beginBackground(stateOf(), 'entries', 1000);
		const first = state.background[0].owner;
		const replaced = beginBackground(state, 'entries', 2000);
		const second = replaced.background[0].owner;
		assert.notEqual(first, second);
		// 旧那一路回来收尾：界面必须继续显示刷新中。
		assert.equal(endBackground(replaced, 'entries', 3000, first), replaced);
		// 新那一路收尾才摘掉。
		assert.deepEqual(endBackground(replaced, 'entries', 4000, second).background, []);
	});

	t.test('移除后台刷新：按作用面移除并写入完成时刻', () => {
		const state = beginBackground(beginBackground(stateOf(), 'graph', 1000), 'entries', 1000);
		const settled = endBackground(state, 'graph', 5000);
		assert.deepEqual(settled.background.map((entry) => entry.scope), ['entries']);
		assert.equal(settled.lastRefreshAt, 5000);
		// 完成时刻不回退：乱序完成时保留较晚的一个。
		const later = endBackground(settled, 'entries', 4000);
		assert.equal(later.lastRefreshAt, 5000);
	});

	t.test('移除后台刷新：该作用面未在刷新时仍写入完成时刻', () => {
		const settled = endBackground(stateOf(), 'entries', 7000);
		assert.deepEqual(settled.background, []);
		assert.equal(settled.lastRefreshAt, 7000);
	});

	t.test('进行中标志：按作用面分别给出', () => {
		assert.deepEqual(backgroundFlagsOf([]), { graph: false, entries: false });
		assert.deepEqual(backgroundFlagsOf([{ scope: 'graph', at: 1, owner: 1 }]), { graph: true, entries: false });
		assert.deepEqual(
			backgroundFlagsOf([{ scope: 'graph', at: 1, owner: 1 }, { scope: 'entries', at: 2, owner: 2 }]),
			{ graph: true, entries: true },
		);
	});

	t.test('相对时间文案：按分档代入模板', () => {
		assert.equal(refreshTextOf({ unit: 'now', n: 0 }), REFRESH_TEXT.justNow);
		assert.equal(refreshTextOf({ unit: 'minutes', n: 1 }), withCount(REFRESH_TEXT.minutesAgo, 1));
		assert.equal(refreshTextOf({ unit: 'hours', n: 3 }), withCount(REFRESH_TEXT.hoursAgo, 3));
		assert.equal(refreshTextOf({ unit: 'days', n: 2 }), withCount(REFRESH_TEXT.daysAgo, 2));
		assert.equal(refreshTextOf({ unit: 'months', n: 4 }), withCount(REFRESH_TEXT.monthsAgo, 4));
		assert.equal(refreshTextOf({ unit: 'years', n: 1 }), withCount(REFRESH_TEXT.yearsAgo, 1));
	});

	/** 构造一轮后台刷新的基线。 */
	const baselineOf = (overrides = {}) => ({
		at: 1000, scope: 'repo|main|200', ready: true, entries: 3, commits: 10, ...overrides,
	});

	t.test('告知判据：只在计数变化时给出文案', () => {
		const same = { entries: 3, commits: 10 };
		const prefix = REFRESH_TEXT.noticePrefix;
		const entries = (delta) => `${REFRESH_TEXT.entriesLabel} ${delta > 0 ? '+' : ''}${String(delta)} ${REFRESH_TEXT.entriesUnit}`;
		const commits = (delta) => `${REFRESH_TEXT.commitsLabel} ${delta > 0 ? '+' : ''}${String(delta)} ${REFRESH_TEXT.commitsUnit}`;
		assert.equal(refreshNoticeOf(same, same), '');
		assert.equal(refreshNoticeOf(same, { entries: 5, commits: 10 }), `${prefix}${entries(2)}`);
		assert.equal(refreshNoticeOf(same, { entries: 3, commits: 15 }), `${prefix}${commits(5)}`);
		assert.equal(refreshNoticeOf(same, { entries: 3, commits: 7 }), `${prefix}${commits(-3)}`);
		assert.equal(
			refreshNoticeOf(same, { entries: 1, commits: 20 }),
			`${prefix}${entries(-2)}，${commits(10)}`,
		);
	});

	t.test('告知基线：同范围的相邻两轮按变化量给出文案', () => {
		assert.equal(
			refreshNoticeSince(baselineOf(), baselineOf({ at: 2000, entries: 4 })),
			`${REFRESH_TEXT.noticePrefix}${REFRESH_TEXT.entriesLabel} +1 ${REFRESH_TEXT.entriesUnit}`,
		);
		assert.equal(refreshNoticeSince(baselineOf(), baselineOf({ at: 2000 })), '');
	});

	t.test('告知基线：换仓库、换引用起点、换窗口与未就绪的轮次不比较', () => {
		// 首次进入没有上一轮基线。
		assert.equal(refreshNoticeSince(null, baselineOf()), '');
		// 换仓库或换引用起点：两份提交列表不是同一批数据。
		assert.equal(refreshNoticeSince(baselineOf(), baselineOf({ scope: 'other|main|200' })), '');
		// 加载更多后窗口不同：提交数差值来自翻页，不是新提交。
		assert.equal(refreshNoticeSince(baselineOf(), baselineOf({ scope: 'repo|main|400', commits: 410 })), '');
		// 任一轮仍在加载：计数是中间态。
		assert.equal(refreshNoticeSince(baselineOf({ ready: false }), baselineOf({ commits: 12 })), '');
		assert.equal(refreshNoticeSince(baselineOf(), baselineOf({ ready: false, commits: 12 })), '');
	});
});
