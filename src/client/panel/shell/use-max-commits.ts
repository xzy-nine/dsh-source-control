/**
 * 已加载提交数上限的状态：切换仓库时回到该仓库上次的值。
 */
import React from 'react';
import { rememberedMaxCommits } from '../graph/use-graph-data.ts';

/** 初始加载的提交数；切换仓库时回到该值。 */
export const INITIAL_MAX_COMMITS = 200;

/**
 * 持有已加载提交数上限，并在切换仓库时按记忆值复位。
 *
 * 另一端在面板的加载更多处累加；切回同一仓库时回到上次的值，提交图窗口缓存的键因此不变。
 *
 * @param workingTreePath - 当前取数目标；为 null 时用初始值。
 * @returns 上限值。
 */
export function useMaxCommits(workingTreePath: string | null): number {
	const [maxCommits, setMaxCommits] = React.useState(
		() => (workingTreePath === null ? INITIAL_MAX_COMMITS : (rememberedMaxCommits(workingTreePath) ?? INITIAL_MAX_COMMITS)),
	);
	React.useEffect(() => {
		setMaxCommits(workingTreePath === null
			? INITIAL_MAX_COMMITS
			: (rememberedMaxCommits(workingTreePath) ?? INITIAL_MAX_COMMITS));
	}, [workingTreePath]);
	return maxCommits;
}
