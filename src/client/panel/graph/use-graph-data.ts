/**
 * 提交图数据：按选中仓库加载提交图与工作区，并对外暴露重载函数。
 *
 */
import React from 'react';
import { loadGraph, loadWorkingTreeSnapshot, logClient, type WorkingTreeSnapshot } from '../../api/index.ts';
import { reportCaught, reportRefreshFailure } from '../errors.ts';
import { entriesSignature } from '../optimistic.ts';
import { beginBackground, beginOwnedBackground, endBackground, newBackgroundOwner } from './refresh-status.ts';
import { branchFieldsOf, mergeSnapshot } from './graph-state.ts';
import { useGraphPolling } from './use-graph-polling.ts';
import {
	branchNamesEqual, commitsListEqual, commitsWithUncommitted, entriesEqual, mergeCommits, mergeEntries,
	remotesListEqual,
} from './commit-diff.ts';
import { DEFAULT_REF_FILTER, filterBranchesOf } from './refs.ts';
import type { RefFilter } from './refs.ts';

import type { BusyEntry, Commit, PanelState, Settings } from '../../shared/types.ts';
import type { PanelStateAccess } from '../panel-state-access.ts';
import type { GraphData } from '../../api/index.ts';
import {
	dropGraphWindows, dropRenderedGraph, getActiveGraphRepo, nextRefreshId, rememberPanelState, rememberedFieldsOf,
	rememberRepoInfo, rememberedPanelState, rememberedRepoInfo, setActiveGraphRepo,
} from '../graph-window-cache.ts';
import type { KnownRepoInfo } from '../graph-window-cache.ts';
import { t } from '../../i18n.ts';

export { dropGraphWindows, dropRenderedGraph, rememberedMaxCommits } from '../graph-window-cache.ts';

/** 提交图数据 hook 的入参。 */
export interface UseGraphDataOptions {
	/** 当前工作树路径；未选中时为 null。 */
	readonly workingTreePath: string | null;
	/** 会话是否有工作区。 */
	readonly hasWorkspace: boolean;
	/** 已加载的提交数上限。 */
	readonly maxCommits: number;
	/** 当前设置。 */
	readonly settings: Settings;
	/** 选中节点 id，用于回写领先/落后。 */
	readonly selectedId: string | null;
	/** 回写某个节点的领先/落后。 */
	/** 引用筛选：决定提交图的取数起点，与 VS Code 图形视图同一模型；省略时按自动。 */
	readonly filter?: RefFilter;
	/** 自动筛选的分叉来源：带所属仓库与分支，供本 hook 校验是否与当前仓库和分支匹配。 */
	readonly branchBase?: {
		readonly repo: string;
		readonly branch: string;
		readonly base: string | null;
		readonly baseRef?: string | null;
	} | null;
	/**
	 * 本面板是否在屏幕上。
	 *
	 * 不在屏幕上时不跑兜底轮询：切走的会话与页签不该继续按周期读自己的仓库。
	 */
	readonly active?: boolean;
	/** 首帧可用的当前分支与上游（仓库树快照提供），避免首次进入少带筛选条件多取一次。 */
	readonly headHint?: string | null;
	readonly upstreamHint?: string | null;
	/** 上游的完整引用，与 `upstreamHint` 同源；据此判定上游是本地分支还是远程跟踪引用。 */
	readonly upstreamRefHint?: string | null;
}

/** 提交图数据 hook 的返回值。 */
export interface UseGraphDataResult extends PanelStateAccess {
	/** 重新加载选中仓库的提交图与工作区。 */
	/**
	 * 重载选中仓库的提交图与工作区。
	 *
	 * `fresh` 表示这一轮要读当前值而不是宿主缓存里的旧值；它与 `mode` 正交，不改变渲染态处置，
	 * 也不改动后台扫描节拍。
	 */
	readonly refresh: (mode?: 'full' | 'reconcile', options?: { fresh?: boolean }) => Promise<void>;
	/** 只重取工作区快照；供不改动引用与提交历史的工作区操作使用。 */
	readonly refreshEntries: () => Promise<void>;
	/** 追加下一个提交窗口。 */
	readonly loadMore: () => Promise<void>;
	/** 进行中的操作记录；后台刷新据此判断目标仓库是否繁忙。 */
	readonly busyRef: React.RefObject<readonly BusyEntry[]>;
	/** 取数范围：仓库、引用起点、提交窗口与影响提交行的设置项。范围相同的两轮提交列表才可比。 */
	readonly graphScope: string;
	/** 引用代次：每轮提交图取数成功后递增，供依赖引用包含关系的缓存作废。 */
	readonly refsEpoch: number;
}

/**
 * 组装一次提交图取数请求。
 *
 * @param repo - 仓库路径。
 * @param maxCommits - 已加载的提交数上限。
 * @param settings - 当前设置。
 * @param skip - 要跳过的提交数；省略时取第一页。
 * @param branches - 引用起点；null 表示全部引用。
 * @returns 取数请求。
 */
function graphRequest(
	repo: string,
	maxCommits: number,
	settings: Settings,
	skip?: number,
	branches: readonly string[] | null = null,
): Parameters<typeof loadGraph>[1] {
	const known = rememberedRepoInfo(repo);
	return {
		branches,
		maxCommits,
		commitOrdering: settings.commitOrdering,
		showStashes: settings.showStashes,
		showTags: settings.showTags,
		showRemoteBranches: settings.showRemoteBranches,
		onlyFollowFirstParent: settings.onlyFollowFirstParent,
		includeCommitsMentionedByReflogs: settings.includeCommitsMentionedByReflogs,
		// 首次进入该仓库时随本批取回仓库信息；此后把已知值传回，宿主跳过仓库信息批。
		withRepoInfo: known === undefined,
		...(known === undefined ? {} : { remotes: known.remotes, stashes: known.stashes }),
		...(skip === undefined ? {} : { skip }),
	};
}

/**
 * 把一轮提交图与工作区快照并入面板状态。
 *
 * `keep` 为真时按各项是否变化保持原数组引用：图形区与更改区按引用记忆化，换引用会让泳道
 * 布局与变更树整体重算。`settled` 是这一轮之前的状态（可能已摘掉后台刷新标记）。
 *
 * @param previous - 上一份状态。
 * @param next - 这一轮的数据。
 * @returns 合并后的状态。
 */
function mergedGraphState(
	previous: PanelState,
	next: {
		readonly graph: GraphData;
		readonly snapshot: WorkingTreeSnapshot;
		readonly commits: readonly Commit[];
		readonly keep: boolean;
		readonly settled: PanelState;
		readonly detail: PanelState['detail'];
	},
): PanelState {
	const { graph, snapshot, commits, keep, settled } = next;
	const commitsSame = keep
		&& settled.head === graph.head && settled.more === graph.moreCommitsAvailable
		&& commitsListEqual(settled.commits, commits);
	const entriesSame = keep && entriesEqual(settled.entries, snapshot.entries);
	const remotesSame = keep && remotesListEqual(settled.remotes, graph.remotes);
	const foreignSame = keep && branchNamesEqual(settled.foreignBranches, graph.foreignBranches);
	return {
		...settled, phase: 'ready', entriesPhase: 'ready', error: null,
		operation: snapshot.operation, entriesTruncated: snapshot.truncated,
		commits: commitsSame ? settled.commits : mergeWithTail(settled.commits, commits),
		head: graph.head,
		...branchFieldsOf(snapshot),
		more: graph.moreCommitsAvailable, nextSkip: graph.nextSkip,
		remotes: remotesSame ? settled.remotes : graph.remotes,
		foreignBranches: foreignSame ? settled.foreignBranches : graph.foreignBranches,
		entries: entriesSame ? settled.entries : mergeEntries(settled.entries, snapshot.entries),
		detail: next.detail,
	};
}

/**
 * 把一轮取回的窗口并入已有提交列表，保留窗口之外已加载的尾部。
 *
 * @param previous - 上一份列表。
 * @param window - 本轮取回的窗口。
 * @returns 合并后的列表；未变化的提交复用上一份的对象。
 */
function mergeWithTail(previous: readonly Commit[], window: readonly Commit[]): Commit[] {
	const windowed = mergeCommits(previous, window);
	if (previous.length <= window.length) return windowed;
	const isPrefix = window.every((commit, index) => previous[index]?.hash === commit.hash);
	if (!isPrefix) return windowed;
	return [...windowed, ...previous.slice(window.length)];
}

/**
 * 记一条刷新耗时。
 *
 * @param level - 日志级别。
 * @param label - 刷新的种类描述。
 * @param repo - 仓库路径。
 * @param startedAt - 开始时刻（毫秒）。
 * @returns 无。
 */
function logRefreshDone(level: 'I' | 'D', label: string, repo: string, startedAt: number): void {
	logClient(level, 'refresh', `${label}，仓库 ${repo}，耗时 ${String(Date.now() - startedAt)} ms`);
}

/**
 * 一次整窗取数的提交数上限。
 *
 * 与宿主 `api/graph.ts` 的 `MAX_WINDOW` 同值：上限内按整窗替换取数，超过它的部分按增量追加取。
 * 整窗替换让缓存条目数不随翻页增长；超过上限后继续整窗会让每次触底的代价随滚动线性上升。
 */
const WINDOW_MAX = 2000;

/** 增量追加时一页的条数。 */
const PAGE_SIZE = 200;

/**
 * 对账刷新与轮询补取要请求的提交窗口。
 *
 * @param maxCommits - 已加载的提交数上限。
 * @param nextSkip - 宿主给出的下一页偏移，即已加载的日志记录数。
 * @returns 本次请求的提交数上限。
 */
function reconcileWindow(maxCommits: number, nextSkip: number): number {
	return Math.min(WINDOW_MAX, Math.max(maxCommits, nextSkip));
}

/**
 * 记下取回的远程与贮藏。
 *
 * @param repo - 仓库路径。
 * @param known - 取数前是否已有已知值；已有则无需重记。
 * @param graph - 取回的提交图数据。
 * @returns 无。
 */
function rememberFromGraph(repo: string, known: KnownRepoInfo | undefined, graph: GraphData): void {
	if (known !== undefined) return;
	if (!graph.infoKnown) return;
	rememberRepoInfo(repo, { remotes: graph.remotes, stashes: graph.stashes });
}

/**
 * 加载提交图与工作区。
 *
 * @param options - 见 {@link UseGraphDataOptions}。
 * @returns 面板状态与刷新函数。
 */
export function useGraphData({
	workingTreePath, hasWorkspace, maxCommits, settings, selectedId,
	filter = DEFAULT_REF_FILTER, branchBase = null, headHint = null, upstreamHint = null, upstreamRefHint = null,
	active = true,
}: UseGraphDataOptions): UseGraphDataResult {
	/*
	 * 初始状态取该仓库上一次渲染的标量字段。
	 *
	 * 侧栏页签按会话存储，切换会话会让面板整体重新挂载；从空占位开始会先闪一次占位，
	 * 表现为「切换会话要重新加载」。
	 *
	 * 只复用标量：提交与条目列表不进客户端缓存（那是整份数据副本），因此重新挂载时列表从空开始，
	 * 由首轮取数填充；分支、HEAD 与选中项直接沿用，界面不会退回占位。
	 *
	 * 没有渲染态时用调用方给出的分支与上游作为首帧取值：自动筛选据此在第一轮就带上起点，
	 * 无需先取全部引用即可取数。
	 */
	const [state, setState] = React.useState<PanelState>(() => {
		const remembered = workingTreePath === null ? undefined : rememberedPanelState(workingTreePath);
		if (remembered !== undefined) {
			return {
				...remembered,
				phase: 'loading', entriesPhase: 'loading', error: null,
				commits: [], entries: [], entriesTruncated: false, detail: null, busy: [],
				remotes: [], foreignBranches: [], background: [],
			};
		}
		return {
			phase: 'loading', entriesPhase: 'loading', error: null, commits: [], head: headHint, headHash: null, upstream: upstreamHint, upstreamRef: upstreamRefHint,
			ahead: 0, behind: 0,
			more: false, nextSkip: 0,
			entries: [], entriesTruncated: false, selectedHash: null, detail: null, busy: [], remotes: [], foreignBranches: [],
			operation: null,
			background: [], lastRefreshAt: 0,
		};
	});
	const generationRef = React.useRef(0);
	const controllerRef = React.useRef<AbortController | null>(null);
	/** 引用代次：每轮提交图取数成功后递增。 */
	const [refsEpoch, setRefsEpoch] = React.useState(0);
	/** 只取快照那一路的控制器；与提交图的控制器分开，避免作废在途的提交图请求。 */
	const entriesControllerRef = React.useRef<AbortController | null>(null);
	const busyRef = React.useRef<readonly BusyEntry[]>([]);

	/** 当前状态的引用：loadMore 在回调里读取已加载条数，避免把它列入依赖。 */
	const stateRef = React.useRef(state);
	stateRef.current = state;

	/*
	 * 取数起点由筛选与当前分支/上游/分叉来源派生。
	 *
	 * 分支与上游取自快照：换分支后先按快照里的值取，快照返回使起点变化时再取一次。
	 * 渲染态里留有上次的取值，同一仓库的重复刷新因此不触发重取。
	 */
	const headName = state.head ?? headHint;
	const upstreamName = state.upstream ?? upstreamHint;
	/*
	 * 仓库与分支都要对上：分叉来源只对产生它的那个仓库的当前分支成立，换仓库后沿用会把上一个
	 * 仓库的来源当成这一轮取数的起点。
	 */
	const matchedBase = branchBase !== null && branchBase.repo === workingTreePath && branchBase.branch === headName
		? branchBase
		: null;
	const baseRef = matchedBase?.base ?? null;
	// 完整引用一并交给筛选：短名撞名时按它取数会被解析到别的引用上。
	const baseRefFull = matchedBase?.baseRef ?? null;
	const graphBranches = React.useMemo(
		() => filterBranchesOf(filter, {
			head: headName, headHash: state.headHash ?? null,
			upstream: upstreamName, upstreamRef: state.upstreamRef, base: baseRef, baseRef: baseRefFull,
		}),
		[filter, headName, state.headHash, upstreamName, state.upstreamRef, baseRef, baseRefFull],
	);
	/** 取数起点的稳定编码：作为依赖与「起点是否变化」的判据。 */
	const branchesKey = graphBranches === null ? '*' : JSON.stringify(graphBranches);
	const branchesRef = React.useRef(graphBranches);
	branchesRef.current = graphBranches;
	/** 换仓库时的起点要按新仓库的分支提示重算，不能沿用上一个仓库的起点。 */
	const hintRef = React.useRef({ filter, head: headHint, upstream: upstreamHint, upstreamRef: upstreamRefHint });
	hintRef.current = { filter, head: headHint, upstream: upstreamHint, upstreamRef: upstreamRefHint };
	/** 上一次取数使用的起点，用于判断筛选或分支变化后是否要按新窗口重取。 */
	const loadedBranchesRef = React.useRef<string | null>(null);
	/**
	 * 取数范围：仓库、引用起点、提交窗口与影响提交行的设置项。
	 *
	 * 后台刷新告知只在范围相同的两轮之间比较计数：换仓库、换引用起点或加载更多之后，
	 * 两份提交列表不是同一批数据，差值没有意义。
	 */
	const graphScope = React.useMemo(() => JSON.stringify([
		workingTreePath, branchesKey, reconcileWindow(maxCommits, state.nextSkip),
		settings.commitOrdering, settings.showStashes, settings.showTags, settings.showRemoteBranches,
		settings.onlyFollowFirstParent, settings.includeCommitsMentionedByReflogs,
	]), [workingTreePath, branchesKey, maxCommits, state.nextSkip, settings]);

	/**
	 * 选中节点的引用。
	 *
	 * `refresh` 只把领先/落后写回选中节点，同仓库内改变选中不改变取数结果；把 `selectedId`
	 * 放进依赖会让每次改选都触发一次整页取数。
	 */
	const selectedIdRef = React.useRef<string | null>(selectedId);
	selectedIdRef.current = selectedId;

	/**
	 * 上一次取图的仓库；与当前不同时渲染态与请求参数一并重置。
	 *
	 * 初值取模块级记录：重新挂载时不能把「同一个仓库」误判成换了仓库。
	 */
	const loadedRepoRef = React.useRef<string | null>(getActiveGraphRepo());
	/** 已加载提交图对应的 HEAD：取自同一轮快照，兜底轮询据此判断 HEAD 是否移动。 */
	const loadedHeadRef = React.useRef<string | null>(null);

	/**
	 * 重新加载选中仓库的提交图与工作区。
	 *
	 * `full` 用于用户主动刷新与进入仓库：置加载态、清空该仓库的窗口缓存并重新取数。
	 * `reconcile` 用于写操作后的对账与后台自动刷新：保留现有数据、复用同参数的窗口，
	 * 避免列表闪烁与滚动位置丢失。
	 *
	 * @param mode - 刷新模式。
	 * @returns 无。
	 */
	/**
	 * 重新加载选中仓库的提交图与工作区。
	 *
	 * `mode` 决定数据与渲染态怎么处置，`options.fresh` 只决定要不要请宿主先作废缓存：上屏补齐要
	 * 读当前值（宿主可能在这段时间里命中旧图与旧仓库信息），但不该把界面收回占位，也不该改动
	 * 后台扫描的节拍。
	 *
	 * @param mode - 刷新模式。
	 * @param options - 见上；省略时按 `mode` 决定。
	 * @returns 无。
	 */
	const refresh = React.useCallback(async (mode: 'full' | 'reconcile' = 'reconcile', options: { fresh?: boolean } = {}) => {
		if (workingTreePath === null) {
			setState((previous) => ({
				...previous, phase: hasWorkspace ? 'loading' : 'no-workspace', entriesPhase: hasWorkspace ? 'loading' : 'ready', error: null,
			}));
			return;
		}
		const generation = generationRef.current + 1;
		generationRef.current = generation;
		const startedAt = Date.now();
		// 刷新编号随请求带给宿主：宿主据此把同一次刷新的几条命令归成一组记耗时，不按时间窗口猜边界。
		const refreshId = nextRefreshId();
		controllerRef.current?.abort();
		const controller = new AbortController();
		controllerRef.current = controller;
		// 换仓库与主动全量刷新都丢弃渲染态。
		const repoChanged = loadedRepoRef.current !== workingTreePath;
		/*
		 * 取数起点：换仓库时上一个仓库的分支名在新仓库里可能不存在，不能沿用；按新仓库的
		 * 分支提示重算（提示来自仓库树，切换时已同步更新），拿不到提示时退回全部引用。
		 */
		const requestBranches = repoChanged
			? filterBranchesOf(hintRef.current.filter, {
				head: hintRef.current.head, headHash: null,
				upstream: hintRef.current.upstream, upstreamRef: hintRef.current.upstreamRef, base: null,
			})
			: branchesRef.current;
		const requestKey = requestBranches === null ? '*' : JSON.stringify(requestBranches);
		/*
		 * 取数起点变化（筛选切换、换分支、分叉来源就绪）：窗口与渲染态都要作废。
		 * 只在已取过数时算变化，首次进入按初始状态处理；换仓库由 repoChanged 负责。
		 */
		const branchesChanged = !repoChanged && loadedBranchesRef.current !== null && loadedBranchesRef.current !== requestKey;
		loadedBranchesRef.current = requestKey;
		// 同一仓库同一取数起点的对账保留已加载的分页；换仓库或换起点按初始窗口重取。
		// 主动刷新同样按已加载的记录数取窗口：它要重读当前视图，不是把视图收回初始一页。
		const requestMax = !repoChanged && !branchesChanged
			? reconcileWindow(maxCommits, stateRef.current.nextSkip)
			: maxCommits;
		if (mode === 'full' || repoChanged) {
			dropGraphWindows(workingTreePath);
		} else if (branchesChanged) {
			dropRenderedGraph(workingTreePath);
		}
		setActiveGraphRepo(workingTreePath);
		// 换仓库时清掉缓存的 HEAD；同仓库沿用旧值，直到快照返回后写入。
		if (repoChanged) loadedHeadRef.current = null;
		loadedRepoRef.current = workingTreePath;
		/*
		 * 后台刷新登记：reconcile 模式的两路都在进行中时给出界面指示，结束后移除。
		 * full 模式沿用 phase：用户主动刷新要看占位，不需要额外指示。
		 */
		const background = mode === 'reconcile';
		/*
		 * 两路共用一个发起者令牌：同一作用面只保留最新发起者的登记，收尾时也只有它摘得掉。
		 * 没有它，一次被取代的刷新会在自己的收尾里摘掉新一轮的登记，界面于请求完成前显示空闲。
		 */
		const owner = newBackgroundOwner();
		/** 两路一起收尾：只有仍持有登记的那一路摘得掉。 */
		const settleBoth = (previous: PanelState): PanelState => {
			const at = Date.now();
			return endBackground(endBackground(previous, 'graph', at, owner), 'entries', at, owner);
		};
		if (background) {
			const at = Date.now();
			setState((previous) => beginBackground(beginBackground(previous, 'graph', at, owner), 'entries', at, owner));
		}
		/**
		 * 清空取数结果。
		 *
		 * `entries` 为真时连条目、分支与上游一起清（换仓库与全量刷新）；为假时只清提交列表，
		 * 分支与上游保持原值 —— 它们正是取数起点的输入，清掉会让起点翻转、再触发一轮多余刷新。
		 */
		const clearGraph = (entries: boolean): void => {
			setState((previous) => ({
				...previous, phase: 'loading', error: null,
				commits: [], detail: null, selectedHash: null, more: false, nextSkip: 0,
				...(entries ? { entriesPhase: 'loading', entries: [], head: null, headHash: null, upstream: null, upstreamRef: null } : {}),
			}));
		};
		if (mode === 'full') {
			/*
			 * 全量刷新只清提交列表与条目，不动分支与上游：它们不会因为一次刷新而变化，清掉会让
			 * 取数起点从「当前分支」翻成「全部引用」，从而再发一轮请求。
			 */
			setState((previous) => ({
				...previous, phase: 'loading', entriesPhase: 'loading', error: null,
				commits: [], entries: [], detail: null, selectedHash: null, more: false, nextSkip: 0,
			}));
		} else if (repoChanged) {
			/*
			 * 换到另一个仓库：先清空旧仓库的数据，只保留不随条目变化的部分。重新挂载时
			 * `repoChanged` 为 false、初始状态已是上次结果，因此不进这里。
			 *
			 * 条目与提交列表必须清空：保留会让更改区与图形区在取数返回前一直显示上一个仓库的
			 * 内容，用户会把它当成新仓库的数据。分支、上游与 HEAD 一并清掉：它们是上一个仓库
			 * 的事实，取数起点已按新仓库的提示单独算过。
			 */
			clearGraph(true);
		} else if (branchesChanged) {
			/*
			 * 换筛选或换分支：提交列表按新的引用起点重取，旧列表对新起点没有意义。
			 * 只清图形区，更改区与条目不受筛选影响，保留可省一次重绘；分支与上游要保持原值，
			 * 它们正是取数起点的输入。
			 */
			clearGraph(false);
		} else {
			setState((previous) => ({ ...previous, error: null }));
		}
		/*
		 * 主动刷新要求宿主在取数前作废该仓库的缓存（缓存有效期按后台节奏定：图窗口 30s、
		 * 钩子路径 60s、布局 10s、子进程结果 200ms）。
		 */
		/*
		 * 主动刷新和上屏补齐都要读当前值（`fresh`），但只有前者恢复扫描节拍：工具调用扫描退避到
		 * 上限后，用户点一次刷新就该按初始间隔重算，而轮询、对账与上屏补齐不该顺带改动后台节奏。
		 */
		const fresh = mode === 'full' || options.fresh === true;
		const resetScanBackoff = mode === 'full';
		try {
			/*
			 * 提交图与工作区快照互不依赖，两路并行：串行要等两组请求依次结束，并行只等最慢的一组。
			 *
			 * 两路各自就绪即写入：工作区快照通常先回，更改区因此不必等提交图就能画出变更列表。
			 * 只写 `entries`，不改 `phase` —— 图形区按 `phase === 'loading'` 显示占位，提前置
			 * ready 会让它误显示「这个仓库还没有提交」。
			 *
			 * 只取第一个窗口：完整提交集驻留宿主，客户端按窗口分页取。窗口缓存也在宿主，
			 * 命中与否由宿主决定，客户端不另存一份。
			 */
			/*
			 * 仓库信息（远程与贮藏）只在某仓库首次取数时随本批取回（`withRepoInfo`），此后把已知值
			 * 传回宿主：宿主据此跳过仓库信息批，一次刷新少起一组子进程。写操作与主动刷新会作废
			 * 已知值（`dropGraphWindows`），下一次取数因此重新带回。
			 */
			const known = rememberedRepoInfo(workingTreePath);
			const graphSource = loadGraph(workingTreePath, {
				...graphRequest(workingTreePath, requestMax, settings, undefined, requestBranches),
				refreshId, fresh, resetScanBackoff,
				signal: controller.signal,
			});
			const snapshotSource = loadWorkingTreeSnapshot(workingTreePath, controller.signal, fresh, refreshId, fresh).then((snapshot) => {
				if (generation !== generationRef.current || controller.signal.aborted) return snapshot;
				// 提交列表与快照同轮写入：HEAD 以快照为准，不从提交列表首条推导。
				loadedHeadRef.current = snapshot.head;
				/*
				 * 条目未变时保持原引用：更改区的树计算按 `entries` 记忆化。用户主动刷新不做短路，
				 * 它必须真正重建。
				 *
				 * 快照先回即把变更列表那一路置为就绪：提交图被慢操作挡住时，已经取到的变更列表
				 * 不该继续显示占位。
				 */
				setState((previous) => ({
					...previous, error: null, entriesPhase: 'ready',
					entries: mode === 'reconcile' && entriesEqual(previous.entries, snapshot.entries)
						? previous.entries
						: mergeEntries(previous.entries, snapshot.entries),
				}));
		
				return snapshot;
			});
			const [graph, snapshot] = await Promise.all([graphSource, snapshotSource]);
			if (generation !== generationRef.current) return;
			rememberFromGraph(workingTreePath, known, graph);
			/*
			 * 未提交伪提交行由这里补出：宿主不为它单独读一次工作区，提交图的返回时刻因此不取决于
			 * `git status`。条目数取同一轮的快照，与该行需要的父提交（HEAD）同源。
			 *
			 * 补出的行必须挂在提交列表里真实存在的父提交上：宿主列表与快照可能读自不同的时刻，
			 * HEAD 已移动时该行会指向一个不在列表里的哈希，泳道图在该处断线。
			 */
			const commits = commitsWithUncommitted(graph, snapshot);
			/*
			 * 对账刷新时数据未变则保持原数组引用：图形区与更改区按引用记忆化，换引用会让泳道布局
			 * 与变更树整体重算。用户主动刷新（`full`）不做短路：它必须真正重建。
			 */
			const keep = mode === 'reconcile';
			setState((previous) => mergedGraphState(previous, {
				graph, snapshot, commits, keep,
				settled: background ? settleBoth(previous) : previous,
				detail: mode === 'full' ? null : previous.detail,
			}));
			logRefreshDone('I', mode === 'full' ? t("主动刷新完成") : t("对账刷新完成"), workingTreePath, startedAt);
			setRefsEpoch((previous) => previous + 1);
		} catch (error) {
			if (generation !== generationRef.current || controller.signal.aborted) return;
			// 完整刷新两路都走过，两处分区一并收回。
			reportRefreshFailure(setState, (previous) => (background ? settleBoth(previous) : previous), { graph: true, entries: true }, error);
		}
	}, [workingTreePath, maxCommits, settings, hasWorkspace, branchesKey]);

	/**
	 * 只重取工作区快照并写入条目。
	 *
	 * 供不改动引用与提交历史的工作区操作（暂存、取消暂存、丢弃、忽略规则）使用：这类操作后提交
	 * 图必然不变，重取整页提交只是白等一次 git log。提交图窗口缓存因此保持有效。
	 *
	 * 未提交伪提交行上的改动数由条目数决定，这里按同一判据就地修正（含条目数由零变正时补出该行），
	 * 避免该行缺失或显示过期的数字。
	 *
	 * 不递增 `generationRef`、不 abort 在途请求：在途的提交图请求可能正把 `phase` 从 loading 推向
	 * ready，作废它会让图形区永久停在 loading（`phase` 只由 {@link refresh} 写入）。快照请求自带
	 * 控制器，只中止上一次快照。
	 *
	 * 与 {@link refresh} 的 `reconcile` 同一语义：不改 `phase`，不触碰 `detail` 与 `selectedHash`。
	 *
	 * @returns 无。
	 */
	const refreshEntries = React.useCallback(async () => {
		if (workingTreePath === null) return;
		// 只替换快照请求的控制器：提交图那一路（若有）继续跑完并自行收敛 phase。
		entriesControllerRef.current?.abort();
		const controller = new AbortController();
		entriesControllerRef.current = controller;
		const repo = workingTreePath;
		const startedAt = Date.now();
		const owner = beginOwnedBackground(setState, 'entries');
		try {
			const snapshot = await loadWorkingTreeSnapshot(repo, controller.signal, false, nextRefreshId());
			// 换仓库后该结果作废；同仓库的并发快照以最后一次为准。
			if (controller.signal.aborted || repo !== loadedRepoRef.current) return;
			setState((previous) => mergeSnapshot(endBackground(previous, 'entries', Date.now(), owner), snapshot));
	
			logRefreshDone('D', t("只取工作区快照完成"), repo, startedAt);
		} catch (error) {
			// 与成功分支同一判据：换仓库后该失败属于旧请求，不影响当前仓库。
			if (controller.signal.aborted || repo !== loadedRepoRef.current) return;
			// 这一路只取快照，提交图可能仍在跑，因此只收回条目分区。
			reportRefreshFailure(setState, (previous) => endBackground(previous, 'entries', Date.now(), owner), { graph: false, entries: true }, error);
		}
	}, [workingTreePath, selectedId]);

	/**
	 * 只重取提交图并合并进现有状态。
	 *
	 * 供兜底轮询在 HEAD 移动时使用：那一轮已经读到工作区快照，再走 {@link refresh} 会把同一份
	 * 快照重读一次。提交图与快照两路里只剩提交图要取。
	 *
	 * 不递增 `generationRef`、不 abort 在途请求：与 {@link refreshEntries} 同理，作废在途的
	 * 提交图请求会让图形区停在 loading。
	 *
	 * @param repo - 仓库路径。
	 * @param snapshot - 已读到的工作区快照。
	 * @returns 无。
	 */
	const reloadGraphOnly = React.useCallback(async (repo: string, snapshot: WorkingTreeSnapshot) => {
		const generation = generationRef.current;
		const owner = beginOwnedBackground(setState, 'graph');
		try {
			const known = rememberedRepoInfo(repo);
			const graph = await loadGraph(repo, {
				...graphRequest(repo, reconcileWindow(maxCommits, stateRef.current.nextSkip), settings, undefined, branchesRef.current),
				refreshId: nextRefreshId(), fresh: true,
			});
			if (generation !== generationRef.current || repo !== loadedRepoRef.current) return;
			loadedHeadRef.current = snapshot.head;
			const commits = commitsWithUncommitted(graph, snapshot);
			setState((previous) => mergedGraphState(previous, {
				graph, snapshot, commits, keep: true,
				settled: endBackground(endBackground(previous, 'graph', Date.now(), owner), 'entries', Date.now(), owner),
				detail: previous.detail,
			}));
			setRefsEpoch((previous) => previous + 1);
			rememberFromGraph(repo, known, graph);
		} catch (error) {
			if (generation !== generationRef.current) return;
			setState((previous) => endBackground(previous, 'graph', Date.now(), owner));
			reportCaught(setState, error);
		}
	}, [maxCommits, settings, branchesKey]);

	/**
	 * 在途翻页请求所属的代次；没有在途请求时为 null。
	 *
	 * 记代次而不是布尔值：换仓库或换筛选会让代次前进，旧代次的在途请求不该继续挡着新列表
	 * 分页，它结束时也只释放自己那一次占用。
	 */
	const loadMorePendingRef = React.useRef<number | null>(null);

	/**
	 * 追加下一页。
	 *
	 * 两种取数路径按窗口大小切换：
	 * - 窗口未超过 {@link WINDOW_MAX}：从起点重取整个更大的窗口并整窗替换。宿主缓存因此只有
	 *   一仓库一条整窗条目，条目数不随翻页增长。
	 * - 窗口已超过它：按宿主给出的 `nextSkip` 增量追加一页，响应不写宿主缓存。
	 *
	 * 两条路径都保留从最新提交开始的完整前缀，因此向上滚动不需要再取数。客户端不自建数据缓存，
	 * 整窗命中与失效由宿主决定。
	 *
	 * @returns 无。
	 */
	const loadMore = React.useCallback(async () => {
		if (workingTreePath === null) return;
		// 在途期间不发起第二次请求：触底续取与「转到当前历史」的补齐可能同时要下一页，
		// 两次请求的偏移取自同一份状态，会取回同一页，后回来的那次把 `more` 收成 false、分页就此停摆。
		if (loadMorePendingRef.current === generationRef.current) return;
		loadMorePendingRef.current = generationRef.current;
		/*
		 * 偏移量用宿主上一窗口给出的 `nextSkip`。
		 *
		 * 不能按已加载列表长度算：列表里除了 `git log` 记录，还可能插入贮藏行与未提交伪提交行，
		 * 它们都不是日志记录，计入会让偏移虚高、下一页跳过真实提交，或停在原地反复请求同一窗口。
		 */
		const skip = stateRef.current.nextSkip;
		const generation = generationRef.current;
		/** 是否走增量追加：已加载的日志记录数已超过整窗上限，再整窗重取只会重复付出更大的代价。 */
		const appending = skip >= WINDOW_MAX;
		try {
			// 翻页同样复用已知的远程与贮藏：宿主因此不必为标注远程分支与插入贮藏行补取仓库信息。
			const graph = await loadGraph(workingTreePath, appending
				? graphRequest(workingTreePath, PAGE_SIZE, settings, skip, branchesRef.current)
				: graphRequest(workingTreePath, Math.min(WINDOW_MAX, skip + PAGE_SIZE), settings, undefined, branchesRef.current));
			if (generation !== generationRef.current) return;
			setState((current) => {
				const known = new Set(current.commits.map((commit) => commit.hash));
				const fresh = graph.commits.filter((commit) => !known.has(commit.hash));
				/*
				 * 没有取回任何新提交时保持原引用并收敛 `more`。
				 *
				 * 图形区按 `commits` 引用判断「是否取回了新数据」并据此再补取一次；无条件新建数组
				 * 会让「这一页全是已加载提交」也被判成有进展，于是反复请求同一偏移，表现为页末
				 * 不停翻页。偏移没有推进时不可能再取到新内容。
				 */
				if (fresh.length === 0) {
					if (!current.more) return current;
					return { ...current, more: false, nextSkip: graph.nextSkip };
				}
				/*
				 * 整窗路径用响应整份替换（窗口本身就是完整前缀，`fresh` 只用于判断是否真有新数据）；
				 * 增量路径把新页接到已加载前缀之后。
				 *
				 * 未提交伪提交行由客户端补出，宿主不会回投，因此整窗替换时要把它留在列表首位。
				 * 两条路径都用 `mergeCommits` 让未变化的提交复用上一份对象，泳道布局因此不重算。
				 */
				const pseudo = current.commits.filter((commit) => commit.hash === '*');
				const merged = appending
					? mergeCommits(current.commits, [...current.commits, ...fresh])
					: mergeCommits(current.commits, [...pseudo, ...graph.commits]);
				return {
					...current,
					commits: merged,
					// 窗口被宿主夹到上限即停止继续翻页：再往下取只会重复同样的代价。
					more: graph.moreCommitsAvailable && !graph.windowLimitReached,
					nextSkip: graph.nextSkip,
					// 翻页同样带回当前工作树的占用分支：新增提交上可能挂着这些分支。
					foreignBranches: branchNamesEqual(current.foreignBranches, graph.foreignBranches)
						? current.foreignBranches
						: graph.foreignBranches,
				};
			});
		} catch (error) {
			reportCaught(setState, error);
		} finally {
			// 只释放自己那一次占用：代次已前进时，占用可能已被新列表的请求接管。
			if (loadMorePendingRef.current === generation) loadMorePendingRef.current = null;
		}
	}, [workingTreePath, maxCommits, settings, branchesKey]);

	React.useEffect(() => { void refresh(); }, [refresh]);
	React.useEffect(() => { busyRef.current = state.busy; }, [state.busy]);

	/*
	 * 记下最近一次渲染的标量状态：切换会话会让面板重新挂载，下次进入同一仓库时先呈现它。
	 * 只在有仓库且已有数据时记，避免把占位状态写进缓存。
	 *
	 * 依赖取标量而不是整个 `state`：`state` 每次刷新都换引用，按它触发会让这里每轮都执行一次
	 * 无意义的写入。
	 */
	const rememberedFields = React.useMemo(() => rememberedFieldsOf(state),
		[state.head, state.headHash, state.upstream, state.upstreamRef, state.ahead, state.behind, state.more,
			state.nextSkip, state.selectedHash, state.operation, state.lastRefreshAt]);
	React.useEffect(() => {
		if (workingTreePath === null || state.phase !== 'ready') return;
		rememberPanelState(workingTreePath, rememberedFields, maxCommits);
	}, [workingTreePath, rememberedFields, maxCommits, state.phase]);

	/*
	 * 已加载条目的签名：兜底轮询只按它比较。按 `entries` 引用记忆化 —— 上万条路径逐条拼接
	 * 的结果是兆级字符串，每次渲染重算既费 CPU 又制造垃圾。
	 */
	const loadedSignature = React.useMemo(() => entriesSignature(state.entries), [state.entries]);
	useGraphPolling({
		active,
		workingTreePath, settings, busyRef, setState, loadedHeadRef, reloadGraphOnly, loadedSignature,
	});

	return { state, setState, refresh, refreshEntries, loadMore, busyRef, graphScope, refsEpoch };

}
