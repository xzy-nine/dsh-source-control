/**
 * 提交图的滚动窗口化：可视区测量、起始行换算、触底续取、按哈希定位与滚动期间的悬停推迟。
 *
 * 行偏移与可视窗口委托给 `@tanstack/react-virtual`：每行按 `ROW_HEIGHT` 估算，展开详情的
 * 那一行额外加上它的实测高度；未渲染部分由虚拟化器按总高度撑起滚动条。
 */
import React from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ROW_HEIGHT, type LaneRow } from './lanes.ts';
import { shouldLoadMore } from './auto-load.ts';

/** 可视区之外额外渲染的行数：滚动时留出缓冲，避免边缘出现空白。 */
const OVERSCAN_ROWS = 12;

/**
 * 滚动停止判定的静默时长。
 *
 * 悬浮卡片的改动统计与完整提交信息按哈希单独取回，滚动期间行在变、取了也多半用不上；
 * 因此滚动停止这段时间之后才真正发起请求。
 */
const SCROLL_SETTLE_MS = 160;

/** 取下一页后等待新数据的上限；超时未到则解除占用，允许重试。 */
const LOAD_MORE_SETTLE_MS = 10000;

/**
 * 定位请求：把某个提交所在的行滚到可视区顶部。
 *
 * 提交在提交列表里的下标不等于行下标（领先/落后指示行与未提交行都插在行数组里），因此按哈希
 * 给出目标，由提交图自己换算行下标。
 */
export interface ScrollToRowRequest {
	/** 目标行的提交哈希。 */
	readonly hash: string;
	/** 请求序号；同一目标重复定位时靠它再触发一次。 */
	readonly serial: number;
}

/** 滚动窗口化的入参。 */
export interface UseGraphWindowingOptions {
	/** 泳道布局给出的行。 */
	readonly rows: readonly LaneRow[];
	/** 选中行下标；无选中为 -1。 */
	readonly selectedIndex: number;
	/** 提交列表，用于识别「确实取回了新数据」。 */
	readonly commits: readonly unknown[];
	/** 是否还有更早的提交可取。 */
	readonly moreCommitsAvailable: boolean;
	/** 取下一页。 */
	readonly onLoadMore: () => void;
	/** 悬停取数回调：进入传哈希，离开传 null。 */
	readonly onHoverCommit?: ((hash: string | null) => void) | undefined;
	/** 定位请求：把该哈希所在行滚到可视区顶部；无请求时为 null。 */
	readonly scrollTo?: ScrollToRowRequest | null | undefined;
}

/** 滚动窗口化的返回值。 */
export interface UseGraphWindowingResult {
	/** 滚动容器。 */
	readonly graphRef: React.RefObject<HTMLDivElement | null>;
	/** 虚拟化器算出的行区间与总高度；`range.first/last` 是左闭右开的应挂载行区间。 */
	readonly range: { readonly first: number; readonly last: number };
	/** 虚拟化器给出的总内容高度。 */
	readonly totalSize: number;
	/** 各虚拟项：`index`、`start`、`size`。 */
	readonly virtualItems: readonly { readonly index: number; readonly start: number; readonly size: number }[];
	/** 是否正在等待下一页。 */
	readonly loadingMore: boolean;
	/** 滚动事件处理。 */
	readonly handleScroll: () => void;
	/** 展开详情块的 ref 回调：交给虚拟化器实测高度。 */
	readonly measureDetail: (node: HTMLDivElement | null) => void;
	/** 提交行子树（行 + 展开块）的 ref 回调：交给虚拟化器实测整行高度。 */
	readonly measureRow: (node: HTMLDivElement | null) => void;
	/** 悬停回调：滚动期间只记住哈希，停止后补取。 */
	readonly hoverOrDefer: (hash: string | null) => void;
}

/**
 * 提交图的滚动与窗口化状态。
 *
 * @param options - 见 {@link UseGraphWindowingOptions}。
 * @returns 见 {@link UseGraphWindowingResult}。
 */
export function useGraphWindowing({
	rows, selectedIndex, commits, moreCommitsAvailable, onLoadMore, onHoverCommit, scrollTo,
}: UseGraphWindowingOptions): UseGraphWindowingResult {
	const graphRef = React.useRef<HTMLDivElement | null>(null);
	/** 最近一次渲染的行列表；定位按它把哈希换成行下标。 */
	const rowsRef = React.useRef(rows);
	rowsRef.current = rows;
	/** 展开详情的实测高度；没有展开时为 0。 */
	const [detailHeight, setDetailHeight] = React.useState(0);
	/** 详情块的尺寸观察者。 */
	const detailObserverRef = React.useRef<ResizeObserver | null>(null);
	/** 一次加载完成前不重复请求下一页。 */
	const loadPendingRef = React.useRef(false);
	/** 兜底解除占用的定时器：失败时提交列表不变，靠它恢复可重试。 */
	const settleTimerRef = React.useRef<number | null>(null);
	/** 上一次触发取数时的滚动位置：同一位置只触发一次，避免惯性滚动连锁取数。 */
	const lastLoadedAtRef = React.useRef<number | null>(null);
	/** 上次请求时的提交列表：引用变化说明确实取回了新数据。 */
	const requestedForRef = React.useRef<readonly unknown[]>(commits);
	const [loadingMore, setLoadingMore] = React.useState(false);
	// 回调与标志经 ref 读取：调用方每次渲染都会传新的函数，直接进依赖会让下方 effect 每帧重跑。
	const moreRef = React.useRef(moreCommitsAvailable);
	moreRef.current = moreCommitsAvailable;
	const onLoadMoreRef = React.useRef(onLoadMore);
	onLoadMoreRef.current = onLoadMore;
	/** 滚动期间最近一次悬停的哈希，静默后补取。 */
	const pendingHoverRef = React.useRef<string | null>(null);
	/** 滚动静默判定的定时器。 */
	const scrollSettleRef = React.useRef<number | null>(null);

	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => graphRef.current,
		// 展开详情的那一行额外加上实测高度，其余行按固定行高估算。
		estimateSize: (index) => ROW_HEIGHT + (index === selectedIndex ? detailHeight : 0),
		overscan: OVERSCAN_ROWS,
	});

	/** 悬停回调：滚动期间只记住哈希，停止后由 handleScroll 补取。 */
	const hoverOrDefer = React.useCallback((hash: string | null) => {
		pendingHoverRef.current = hash;
		if (scrollSettleRef.current !== null) return;
		onHoverCommit?.(hash);
	}, [onHoverCommit]);

	/**
	 * 解除占用，允许下一次滚动再取。
	 *
	 * @param allowRetry - 是否清掉「上次触发位置」。成功取回时不清：位置未变说明用户还停在原处，
	 * 惯性滚动的后续事件不该再触发一页。超时兜底时清，让同一位置在失败后仍能重试。
	 * @returns 无。
	 */
	const releasePending = React.useCallback((allowRetry: boolean) => {
		if (settleTimerRef.current !== null) {
			clearTimeout(settleTimerRef.current);
			settleTimerRef.current = null;
		}
		loadPendingRef.current = false;
		if (allowRetry) lastLoadedAtRef.current = null;
		setLoadingMore(false);
	}, []);

	/**
	 * 滚动到距底部 `AUTO_LOAD_THRESHOLD` 以内时取下一页。
	 *
	 * 判定见 `auto-load.ts` 的 `shouldLoadMore`。
	 *
	 * @param chain - 是否为「上一页刚取回」之后的自动续取。
	 * @returns 无。
	 */
	const maybeLoadMore = React.useCallback((chain: boolean) => {
		const element = graphRef.current;
		const metrics = element === null
			? null
			: { scrollHeight: element.scrollHeight, scrollTop: element.scrollTop, clientHeight: element.clientHeight };
		if (!shouldLoadMore({
			hasMore: moreRef.current, pending: loadPendingRef.current, metrics, chain,
			lastLoadedAt: lastLoadedAtRef.current,
		})) return;
		lastLoadedAtRef.current = metrics === null ? null : metrics.scrollTop;
		loadPendingRef.current = true;
		setLoadingMore(true);
		// 失败时提交列表不变，超时兜底解除，避免一次失败后自动加载永久停摆。
		settleTimerRef.current = setTimeout(() => { releasePending(true); }, LOAD_MORE_SETTLE_MS);
		onLoadMoreRef.current();
	}, [releasePending]);

	/** 记录展开详情的实测高度，并交给虚拟化器重测该行。 */
	const measureDetail = React.useCallback((node: HTMLDivElement | null) => {
		if (detailObserverRef.current !== null) {
			detailObserverRef.current.disconnect();
			detailObserverRef.current = null;
		}
		if (node === null) { setDetailHeight(0); return; }
		setDetailHeight(node.clientHeight);
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(() => { setDetailHeight(node.clientHeight); });
		observer.observe(node);
		detailObserverRef.current = observer;
	}, [virtualizer]);

	/** 提交行子树的 ref：虚拟化器按整行实测高度更新行偏移。 */
	const measureRow = React.useCallback((node: HTMLDivElement | null) => {
		virtualizer.measureElement(node);
	}, [virtualizer]);

	React.useEffect(() => () => {
		if (detailObserverRef.current !== null) detailObserverRef.current.disconnect();
	}, []);

	/** 记录滚动位置、触发窗口重算，并推迟滚动期间的悬停请求。 */
	const handleScroll = React.useCallback(() => {
		const element = graphRef.current;
		if (element === null) return;
		// 用户滚动：不限制续取，只要到了底部就取。
		maybeLoadMore(false);
		if (scrollSettleRef.current !== null) clearTimeout(scrollSettleRef.current);
		scrollSettleRef.current = window.setTimeout(() => {
			scrollSettleRef.current = null;
			const hash = pendingHoverRef.current;
			if (hash !== null) onHoverCommit?.(hash);
		}, SCROLL_SETTLE_MS);
	}, [maybeLoadMore, onHoverCommit]);

	React.useEffect(() => () => {
		if (scrollSettleRef.current !== null) clearTimeout(scrollSettleRef.current);
	}, []);

	/*
	 * 取回新数据后解除占用，并在内容仍未填满容器时续取下一页。
	 *
	 * 续取只补「首屏填不满」这一种情形：容器已可滚动时不续取，等用户再滚动触发，
	 * 否则停在底部会一页接一页地连锁加载。
	 */
	React.useEffect(() => {
		if (commits === requestedForRef.current) return;
		requestedForRef.current = commits;
		// 成功取回：保留「上次触发位置」，使惯性滚动的后续事件不会再多取一页。
		releasePending(false);
		maybeLoadMore(true);
	}, [commits, moreCommitsAvailable, releasePending, maybeLoadMore]);

	React.useEffect(() => () => { if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current); }, []);

	/*
	 * 定位：按哈希找行下标，再让虚拟化器滚到该行顶部。
	 *
	 * 目标行可能尚未挂载（窗口化只渲染可视区附近），因此不能按 DOM 找行：滚到它的位置后，窗口
	 * 随之把该行渲染出来。只认 `scrollTo` 本身——把行列表纳入依赖，会让展开详情引起的重算把
	 * 视图又拉回目标行。
	 */
	React.useEffect(() => {
		if (scrollTo === null || scrollTo === undefined) return;
		const index = rowsRef.current.findIndex((row) => row.hash === scrollTo.hash);
		if (index < 0) return;
		virtualizer.scrollToIndex(index, { align: 'start', behavior: 'smooth' });
	}, [scrollTo, virtualizer]);

	const virtualItems = virtualizer.getVirtualItems();
	const range = React.useMemo(
		() => (virtualItems.length === 0
			? { first: 0, last: 0 }
			: { first: virtualItems[0].index, last: virtualItems[virtualItems.length - 1].index + 1 }),
		[virtualItems],
	);

	return {
		graphRef,
		range,
		totalSize: virtualizer.getTotalSize(),
		virtualItems,
		loadingMore,
		handleScroll,
		measureDetail,
		measureRow,
		hoverOrDefer,
	};
}
