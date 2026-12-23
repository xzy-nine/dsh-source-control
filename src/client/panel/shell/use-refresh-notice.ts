/**
 * 后台刷新完成后的轻量告知：只在条目数或已加载提交数变化时给一次。
 */
import React from 'react';
import { refreshNoticeSince, type RefreshBaseline } from '../graph/refresh-status.ts';
import { showToast } from '../toast.ts';

/** 告知所需的面板快照。 */
export interface RefreshNoticeInput {
	readonly lastRefreshAt: number;
	readonly phase: string;
	readonly entriesCount: number;
	readonly nextSkip: number;
	readonly graphScope: string;
}

/**
 * 观察后台刷新完成并弹出变化告知。
 *
 * 判据是 `lastRefreshAt` 推进——它只由后台刷新写入，用户主动刷新（`full`）不经过
 * 后台登记，因此不会被告知「结果就在眼前的那一次刷新」。
 *
 * 只有取数范围相同且两轮都已就绪时才比较计数：换仓库、换引用起点、加载更多与加载中
 * 的计数不是同一批数据，差值会被误报成「提交图 ±全部提交数」。
 *
 * @param input - 告知所需的面板快照。
 * @returns 无。
 */
export function useRefreshNotice({ lastRefreshAt, phase, entriesCount, nextSkip, graphScope }: RefreshNoticeInput): void {
	const noticeBaselineRef = React.useRef<RefreshBaseline | null>(null);
	React.useEffect(() => {
		if (lastRefreshAt <= 0) return;
		if (noticeBaselineRef.current?.at === lastRefreshAt) return;
		const current: RefreshBaseline = {
			at: lastRefreshAt,
			scope: graphScope,
			ready: phase === 'ready',
			entries: entriesCount,
			// 已加载的日志记录数：宿主给出的下一页偏移，不含贮藏行与未提交伪提交行。
			commits: nextSkip,
		};
		const notice = refreshNoticeSince(noticeBaselineRef.current, current);
		noticeBaselineRef.current = current;
		if (notice !== '') showToast(notice);
	}, [lastRefreshAt, phase, entriesCount, nextSkip, graphScope]);
}
