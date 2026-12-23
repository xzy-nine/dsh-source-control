/**
 * 提交图的兜底轮询：覆盖事件与目录句柄都发现不了的写入（编辑器保存、终端里的 git 命令）。
 *
 * 只有慢档。快档已删除：宿主侧的上下文事件（`fs/*-intent`）与仓库目录句柄已经覆盖 agent 自身
 * 的写入和绝大多数 git 操作，再按 10 秒一轮跑 `git status` 只是重复付出同一份代价。
 *
 * 页签不可见、上一次未结束、面板正忙时跳过。
 */
import React from 'react';
import { loadWorkingTreeSnapshot, type WorkingTreeSnapshot } from '../../api/index.ts';
import { entriesSignature } from '../optimistic.ts';
import { fallbackPollMs, shouldFallbackRefresh } from '../../shared/change-events.ts';
import { isReadBlocked } from '../busy.ts';
import { beginOwnedBackground, endBackground } from './refresh-status.ts';
import { mergeSnapshot } from './graph-state.ts';
import { nextRefreshId } from '../graph-window-cache.ts';
import type { BusyEntry, PanelState, Settings } from '../../shared/types.ts';

/** 兜底轮询的入参。 */
export interface UseGraphPollingOptions {
	/** 当前工作树路径；未选中时为 null。 */
	readonly workingTreePath: string | null;
	/** 当前设置；只读取自动刷新开关与慢档间隔。 */
	readonly settings: Settings;
	/** 进行中的操作记录：面板正忙时跳过该轮。 */
	readonly busyRef: React.RefObject<readonly BusyEntry[]>;
	/** 面板状态写入器。 */
	readonly setState: React.Dispatch<React.SetStateAction<PanelState>>;
	/** 已加载提交图的 HEAD；取自最近一轮快照。 */
	readonly loadedHeadRef: React.RefObject<string | null>;
	/** 只重取提交图并合并进现有状态。 */
	readonly reloadGraphOnly: (repo: string, snapshot: WorkingTreeSnapshot) => Promise<void>;
	/** 已加载的工作区签名：签名未变即不必重载。 */
	readonly loadedSignature: string;
	/**
	 * 本面板是否在屏幕上。
	 *
	 * 切走的会话与切走的页签都算不在屏幕上：此时停掉轮询，回到屏幕上时由面板做一次重载。
	 * 只按 `document.visibilityState` 判断会让切走的每个会话面板继续按周期读自己的仓库。
	 */
	readonly active: boolean;
}

/**
 * 订阅兜底轮询。
 *
 * 连续两次读到同一份签名才重载，避免克隆等长时间写盘期间反复拉取整棵目录树。
 *
 * 签名取自工作区快照：它与随后的重载读同一份数据，命中宿主侧同一份结果缓存。
 *
 * @param options - 见 {@link UseGraphPollingOptions}。
 * @returns 无。
 */
export function useGraphPolling({
	workingTreePath, settings, busyRef, setState, loadedHeadRef, reloadGraphOnly, loadedSignature, active,
}: UseGraphPollingOptions): void {
	/** 已加载签名的当前值：effect 只在间隔变化时重建，读它必须走 ref。 */
	const loadedSigRef = React.useRef(loadedSignature);
	loadedSigRef.current = loadedSignature;

	React.useEffect(() => {
		if (!settings.autoRefresh || workingTreePath === null || !active) return undefined;
		const cancelled = { current: false };
		let polling = false;
		let lastSeen = '';
		let seenCount = 0;

		/** 已加载提交图的 HEAD：取自最近一轮快照。 */
		const loadedHead = (): string | null => loadedHeadRef.current;

		const poll = (): void => {
			// 联网操作不算阻塞：推送与抓取期间轮询照常读，读到的是本地一致状态。
			if (cancelled.current || polling || document.visibilityState !== 'visible' || isReadBlocked(busyRef.current, workingTreePath)) return;
			polling = true;
			/*
			 * 轮询读的也是工作区快照：与其它后台刷新同一套指示，取数期间给出反馈。
			 *
			 * 登记带发起者令牌：面板隐藏又显示会清掉旧 effect 并启动一轮 reconcile，旧快照回来时
			 * 已不持有登记，收尾因此不能摘掉新一轮的。
			 */
			const owner = beginOwnedBackground(setState, 'entries');
			void (async () => {
				try {
					// 轮询必须读当前值：命中宿主快照缓存会让签名永远不变，外部改动再也发现不了。
					const snapshot = await loadWorkingTreeSnapshot(workingTreePath, undefined, true, nextRefreshId());
					if (cancelled.current) return;
					const signature = entriesSignature(snapshot.entries);
					const previous = lastSeen;
					seenCount = signature === previous ? seenCount + 1 : 1;
					lastSeen = signature;
					if (!shouldFallbackRefresh(signature, previous, loadedSigRef.current, seenCount)) return;
					/*
					 * 轮询读到的是**工作区**签名，它只说明有文件改动，不说明引用或提交历史变了。
					 * 区分两者的是 HEAD：只有 HEAD 移动（提交、检出、重置等）才需要重取提交图。
					 *
					 * 外部进程的提交不经过本插件的执行层，宿主收不到写事件、缓存不会自动作废，
					 * 因此这里显式请宿主作废该仓库的缓存。宿主缓存键已含 HEAD，作废是为覆盖
					 * 「HEAD 未动但引用变了」的情形（fetch、打标签等）。
					 *
					 * 只重取提交图：该轮快照已在手，再走一次全量刷新会把它重读一遍。
					 *
					 * 纯文件改动只更新变更区：一律作废缓存会让每次保存都重取整页提交
					 * （大仓库数百毫秒），并让图形区整体重渲染。
					 */
					if (snapshot.head !== null && snapshot.head !== loadedHead()) {
						// 取数自带作废：宿主在该次请求里先清该仓库的缓存，省掉单独一趟往返。
						await reloadGraphOnly(workingTreePath, snapshot);
						return;
					}
					setState((state) => mergeSnapshot(endBackground(state, 'entries', Date.now(), owner), snapshot));
				} catch { /* 忽略兜底轮询失败 */ } finally {
					setState((state) => endBackground(state, 'entries', Date.now(), owner));
					polling = false;
				}
			})();
		};

		const interval = fallbackPollMs(settings.pollIdleSeconds, false);
		const timerId = window.setInterval(poll, interval);
		return () => {
			cancelled.current = true;
			window.clearInterval(timerId);
		};
	}, [workingTreePath, reloadGraphOnly, settings.autoRefresh, settings.pollIdleSeconds, busyRef, setState, loadedHeadRef, active]);
}
