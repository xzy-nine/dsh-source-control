/**
 * 源代码管理面板主体：持有状态与数据加载，把三个分区组装成侧栏页。
 *
 * 布局为「源代码管理 + 图形」视图，控件使用 DSH 的
 * ui-primitives，因此外观与 Harness 本身一致。分区组件、纯计算与 hooks
 * 同目录按职责拆分。
 */
import React from 'react';
import { usePanelStore } from './shell/use-panel-store.ts';
import { useMaxCommits } from './shell/use-max-commits.ts';
import { useRefreshNotice } from './shell/use-refresh-notice.ts';
import { PanelSections } from './shell/panel-sections.ts';
import { openRepoBranchMenu, openRepoMenu } from './repo-tree/repo-menu.ts';
import { errorText } from '../../shared/error-text.ts';
import { unsafeRepositoryOf } from '../../shared/safe-directory.ts';
import {
	addSafeDirectory, cancelOperation, discardPaths, fetchRepo, initRepository, initSubmodule, loadBranchBase, loadRefs,
	abortOperation, pushStash, stagePaths, unstagePaths,
	resolveConflict as resolveConflictCommand, loadConflictStagesOf, CONFLICT_ACTION_TEXT,
} from '../api/index.ts';
import { REPO_OPERATION_TEXT } from '../../shared/repo-operation.ts';
import { unresolvedConflictCountOf } from './conflicts.ts';
import { showCheckbox, showError, showMessageWithLinks, showText } from '../ui/dialog.ts';
import { reportError } from './errors.ts';
import { showToast, type ToastTone } from './toast.ts';
import {
	checkedRefIds, computeSyncMarkers, currentBranchHashes, DEFAULT_REF_FILTER, filterSummaryOf,
	readStoredFilter, revalidatedFilter, sortRefs, writeStoredFilter,
} from './graph/refs.ts';
import type { AutoFilterContext, RefFilter } from './graph/refs.ts';
import { openCommitMenu, openRefMenu } from './commit/commit-menu.ts';
import { getRefFilters, setRefFilters, registerStorageFailureReporter } from '../store/storage.ts';
import { logClient } from '../api/index.ts';
import { useAutoFetch } from './graph/use-auto-fetch.ts';
import { useCommitStats } from './commit/use-commit-stats.ts';
import { useRepositoryWriteEvents } from './graph/use-repository-write-events.ts';
import { dropGraphWindows, useGraphData } from './graph/use-graph-data.ts';
import { discardNoticeOf } from './changes/discard-notice.ts';
import { backgroundFlagsOf } from './graph/refresh-status.ts';
import { lastRefreshText as relativeRefreshText } from './graph/refresh-time.ts';
import { useRepos } from './repo-tree/use-repos.ts';
import { findNodeByPath } from './repo-tree/repo-tree.ts';
import { mentionPathOf } from './changes/change-tree.ts';
import { connectionLostEmpty, workspaceEmptyOf } from './repo-tree/workspace-empty.ts';
import { useConnectionLost, type ConnectionHandleLike } from './connection.ts';
import { addBusy, busyFlagsOf, removeBusy, setBusyLabel } from './busy.ts';
import { primaryActionOf } from './commit/submit-state.ts';
import { AI_SECTION_ANCHOR, formatDate } from './settings/settings.ts';
import type { ExternalOpenHandlers } from './settings/settings-types.ts';
import { useCommitComposer, useTranslateReady } from './commit/use-commit-composer.ts';
import { upstreamPartsOf, useRemoteSync } from './use-remote-sync.ts';
import { useRepoCommands } from './use-repo-commands.ts';
import { useCommitSelection } from './commit/use-commit-selection.ts';
import { cancellableEntriesOf } from './busy.ts';
import type { BusyScope, Commit, ConflictAction, ConflictStages, PanelRun, RefInfo, RefItem, RepoNode, RepoOperation, RepoSync, Settings } from '../shared/types.ts';
import shared from '../css/shared.module.css';
import { t, useLocaleRevision } from '../i18n.ts';

/** 初始加载的提交数；切换仓库时回到该值。 */
/** 面板属性。 */
export interface GitGraphPanelProps extends Pick<ExternalOpenHandlers, 'onRevealPath'> {
	/** 会话当前工作目录；没有工作区时为 undefined。 */
	readonly cwd?: string | undefined;
	/** 工作区持久化键：有工作区 id 时为 id，否则为路径。 */
	readonly workspaceKey?: string | undefined;
	/** 工作区环境的全部文件夹；缺省时只有 cwd。 */
	readonly folders?: readonly string[] | undefined;
	/** 工作区主目录。 */
	readonly mainFolder?: string | undefined;
	/** 会话 id，用于持久化存储库选中与展开状态。 */
	readonly sessionId: string;
	/** DSH 后端连接服务；服务缺席时为 undefined。 */
	readonly connection?: ConnectionHandleLike | undefined;
	/** 打开文件差异（打开右侧栏 Diff 页）。 */
	readonly onOpenDiff?: ((target: unknown) => void) | undefined;

	/** 打开宿主目录选择器；未装载时为 undefined。 */
	readonly pickDirectory?: (() => Promise<string | null>) | undefined;
	/** 在侧边栏终端里执行命令；未装载时为 undefined。 */
	readonly runInTerminal?: ((sessionId: string, command: string) => Promise<boolean>) | undefined;
	/**
	 * 本面板当前是否在屏幕上：所在会话是当前会话，且源代码管理侧栏页可见。
	 *
	 * 异步结果（AI 生成的提交信息）只在它为真时写进提交框，否则暂存到所属仓库。
	 */
	readonly onScreen?: boolean | undefined;
	/**
	 * 把一段文本插进当前会话输入框，不发送；成功时返回 true。未装载对话时省略。
	 *
	 * 变更区的 `@` 引用走这条路径：插入的是官方的纯文本文件引用。
	 */
	readonly onInsertText?: ((text: string) => boolean) | undefined;
}

/** 提交信息中的 Issue 是否开启链接（依赖设置）。 */
function issueLinkingConfigOf(settings: Settings): unknown {
	return settings.issueLinkingConfig ?? null;
}

/**
 * 源代码管理面板。
 *
 * @param props - 见 {@link GitGraphPanelProps}。
 * @returns 面板元素。
 */
export function GitGraphPanel({ cwd, workspaceKey, folders, mainFolder, sessionId, connection, onOpenDiff, onRevealPath, pickDirectory, runInTerminal, onScreen = true, onInsertText }: GitGraphPanelProps): React.ReactElement {
	const {
		settings, setSettings, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab, settingsAnchor, setSettingsAnchor,
		rescanPending, layout, refreshClock, graphScrollRef, storageReady,
	} = usePanelStore(mainFolder ?? cwd);
	const [filterOpen, setFilterOpen] = React.useState(false);
	const [filterSearch, setFilterSearch] = React.useState('');
	/*
	 * 引用筛选按仓库持久化，模型与 VS Code 的图形视图一致：状态是「全部」「自动」或一组手选
	 * 引用；自动模式不落盘（持久化形状见 refs.ts）。
	 */
	const [refFilter, setRefFilter] = React.useState<RefFilter>(DEFAULT_REF_FILTER);
	const [refItems, setRefItems] = React.useState<{ repo: string; items: RefItem[] } | null>(null);
	/** 引用清单的作废计数：分支/标签/远程变化后递增，手选筛选据此重新校验。 */
	const [refsRevision, setRefsRevision] = React.useState(0);
	/** 自动筛选的分叉来源；记录所属仓库与分支，供取数与弹窗使用。 */
	const [branchBase, setBranchBase] = React.useState<{
		repo: string; branch: string; base: string | null; baseRef: string | null;
	} | null>(null);
	// 分组各自的「已折叠」文件夹集合（默认空＝全部展开）；窗口级、不持久化。
	// detail 是图形区内展开块的文件夹集合。
	const [collapsedByGroup, setCollapsedByGroup] = React.useState<{ staged: Set<string>; unstaged: Set<string>; conflict: Set<string>; detail: Set<string> }>(
		() => ({ staged: new Set(), unstaged: new Set(), conflict: new Set(), detail: new Set() }),
	);
	const [groupExpanded, setGroupExpanded] = React.useState<{ staged: boolean; unstaged: boolean; conflict: boolean }>(
		() => ({ staged: true, unstaged: true, conflict: true }),
	);
	/** 各冲突路径的阶段；分组的动作可用性据此判定，随条目变化重取。 */
	const [conflictStages, setConflictStages] = React.useState<ReadonlyMap<string, ConflictStages>>(new Map());
	const {
		repoNodes, folderGroups, treeStatus, treeNote, selectedId, expandedIds, visibleRows, syncById, selectedNode,
		selectNode, toggleNode, toggleFolder, setSelectedId, rescan, refreshTree, rescanTree, treeRefreshing,
	} = useRepos({ workspaceKey: workspaceKey ?? mainFolder ?? cwd, folders, mainFolder: mainFolder ?? folders?.[0] ?? cwd, cwd });

	/*
	 * 取数目标：选中节点优先，其次**当且仅当工作区根本身是仓库**时用它。
	 *
	 * 选中节点不可用（尚未检出的子模块、已被删除的工作树）时取数目标为 null，不回退到工作区根：
	 * 回退会让该目录里没有 `.git` 时 git 向上命中父仓库，把父仓库的分支与提交显示在子模块名下行。
	 * 这类节点显示空态，见 `workspace-empty.ts`。
	 *
	 * 工作区根常常只是一层目录（`E:\GitHubCode` 这类），里面才是各个仓库。对它取数会让
	 * 每一条 git 命令都以 `not a git repository` 失败：一轮刷新起五六个必然失败的子进程，
	 * 日志里全是错误。判据是树里有没有该路径的节点——发现层只产出仓库节点。
	 *
	 * 发现结束前不按工作区根加载：否则按根加载的结果会被随后到达的选中结果覆盖。路径已不存在的节点
	 * （刚被移除的工作树或子模块）按未选中处理：否则 git 子进程的工作目录不存在，
	 * 命令以 `spawn git ENOENT` 失败，而重取尚未返回时节点仍在树上。
	 */
	const workspaceIsRepo = React.useMemo(
		() => {
			const candidates = [mainFolder, ...(folders ?? []), cwd].filter((item): item is string => typeof item === 'string' && item !== '');
			return candidates.some((candidate) => findNodeByPath(repoNodes, candidate) !== null);
		},
		[repoNodes, cwd, mainFolder, folders],
	);
	const workingTreePath = selectedNode !== null
		? (selectedNode.available ? selectedNode.path : null)
		: (treeStatus === 'loading' || !workspaceIsRepo ? null : (mainFolder ?? cwd ?? null));
	const hasWorkspace = cwd !== undefined;
	/** 后端断链的空态模式；连接正常时为 null。 */
	const connectionLost = useConnectionLost(connection);
	/** 读不到仓库数据时的空态；断链时优先于仓库状态。 */
	const workspaceEmpty = React.useMemo(
		() => (connectionLost === null
			? workspaceEmptyOf({ hasWorkspace, treeLoading: treeStatus === 'loading', selectedNode, workspaceIsRepo })
			: connectionLostEmpty(connectionLost.state)),
		[connectionLost, hasWorkspace, treeStatus, selectedNode, workspaceIsRepo],
	);

	const maxCommits = useMaxCommits(workingTreePath);
	const currentSync = selectedId === null ? undefined : syncById.get(selectedId);
	/**
	 * 把筛选状态写回当前仓库。
	 *
	 * 持久化表按仓库键存：自动模式删掉该仓库的项，「全部」记字面量，手选记引用 id。
	 */
	const patchFilter = React.useCallback((next: RefFilter) => {
		setRefFilter(next);
		if (workingTreePath === null) return;
		setRefFilters(writeStoredFilter(getRefFilters(), workingTreePath, next));
	}, [workingTreePath]);

	/*
	 * 载入当前仓库的筛选状态。
	 *
	 * 等宿主持久化预取完成后再读；useState 的初值不随预取重算。
	 */
	React.useEffect(() => {
		if (!storageReady || workingTreePath === null) return;
		setRefFilter(readStoredFilter(getRefFilters(), workingTreePath));
	}, [storageReady, workingTreePath]);

	/*
	 * 弹窗与手选校验需要的全部引用。
	 *
	 * 只在打开弹窗或处于手选模式时读：刷新路径不为筛选列表额外发起 `for-each-ref`。
	 */
	React.useEffect(() => {
		if (workingTreePath === null) return undefined;
		if (!filterOpen && refFilter.mode !== 'manual') return undefined;
		const cancelled = { current: false };
		const repo = workingTreePath;
		void (async () => {
			try {
				const items = await loadRefs(repo, settings.showRemoteBranches);
				if (!cancelled.current) setRefItems({ repo, items });
			} catch {
				if (!cancelled.current) setRefItems({ repo, items: [] });
			}
		})();
		return () => { cancelled.current = true; };
	}, [workingTreePath, filterOpen, refFilter.mode, settings.showRemoteBranches, refsRevision]);

	/*
	 * 手选引用可能已被删除或改名：按刚读到的引用重新校验，全部失效即回退自动。
	 * 与 VS Code 的手选恢复同一判据。
	 */
	React.useEffect(() => {
		if (refFilter.mode !== 'manual') return;
		if (refItems === null || refItems.repo !== workingTreePath) return;
		const next = revalidatedFilter(refFilter, refItems.items);
		if (next.mode === refFilter.mode && next.ids.length === refFilter.ids.length
			&& next.ids.every((id, index) => id === refFilter.ids[index])) return;
		patchFilter(next);
	}, [refFilter, refItems, workingTreePath, patchFilter]);

	const { state, setState, refresh, refreshEntries, loadMore, busyRef, graphScope, refsEpoch } = useGraphData({
		workingTreePath, hasWorkspace, maxCommits, settings, selectedId,
		filter: refFilter, branchBase, headHint: selectedNode?.branch ?? null,
		// 仅作首轮筛选的起点提示：这是渲染态缺席时的兜底，取数结果仍以该轮快照为准。
		upstreamHint: currentSync?.upstream ?? null,
		// 完整引用一并给出：缺了它只能按远程跟踪引用猜种类，本地上游会被拼成不存在的引用。
		upstreamRefHint: currentSync?.upstreamRef ?? null,
		// 不在屏幕上时停掉兜底轮询；回到屏幕上由下面的一次重载补齐这段时间的变化。
		active: onScreen,
	});

	/*
	 * 回到屏幕上时重载一次。
	 *
	 * 切走的会话与页签期间轮询与事件订阅都停着，这一段的变化只能在回到屏幕上时补上；一次
	 * reconcile 足够，无变化的字段按引用复用，不会重渲染。
	 */
	const wasOnScreen = React.useRef(onScreen);
	React.useEffect(() => {
		if (onScreen && !wasOnScreen.current) {
			/*
			 * 离开期间取消的两类订阅都要在这里补：
			 * - 写事件订阅被取消，订阅者原本做的 `dropGraphWindows` 因此没有执行，已知的远程与
			 *   贮藏会原样回传，宿主据此跳过枚举，新增的贮藏看不到；
			 * - 结构事件订阅被取消，期间新增或删除的工作树不会重放，仓库树停在离开时的结构。
			 */
			if (workingTreePath !== null) dropGraphWindows(workingTreePath);
			refreshTree();
			// 宿主缓存可能停在离开时的图与仓库信息，这一轮要读当前值，但不复位扫描退避。
			void refresh('reconcile', { fresh: true });
		}
		wasOnScreen.current = onScreen;
	}, [onScreen, refresh, refreshTree, workingTreePath]);

	/** 连接恢复后刷新：断链期间面板不取数，恢复时补回这段变化。 */
	const wasConnectionLost = React.useRef(false);
	React.useEffect(() => {
		if (connectionLost !== null) {
			wasConnectionLost.current = true;
			return;
		}
		if (!wasConnectionLost.current) return;
		wasConnectionLost.current = false;
		refreshTree();
		void refresh('reconcile', { fresh: true });
	}, [connectionLost, refresh, refreshTree]);
	/** 选中仓库的忙碌分级；分区按控件用途取用，慢操作不会禁用无关按钮。 */
	const busyFlags = React.useMemo(() => busyFlagsOf(state.busy, workingTreePath), [state.busy, workingTreePath]);
	/** 未解决的冲突条目数：大于零时提交按钮禁用，冲突分组据此显示。 */
	const unresolvedConflicts = React.useMemo(() => unresolvedConflictCountOf(state.entries), [state.entries]);
	/** 翻译服务是否可用：提交框与图形区共用同一判据。 */
	const translateReady = useTranslateReady(workingTreePath);
	const {
		statsByHash, messageByHash, containingRemotesByHash, translatedByHash, translatedFromByHash, translatingHash,
		graphTranslated, graphTranslating,
		hoverCommit, translateCommit, cancelTranslateCommit, translateCommits, cancelTranslateCommits,
	} = useCommitStats({ workingTreePath, refsEpoch, translateReady, onTranslateError: (message: string) => { void showError(message); }, cleanupSeconds: settings.cleanupSeconds });

	/*
	 * 宿主事件流：别处的写操作、agent 经 `ctx.fs` 的写入，以及仓库目录句柄发现的引用变化，
	 * 都由宿主折算成「哪个仓库变了」后推给面板。宿主侧的 `fs/*-intent` 监听覆盖会话内写入，
	 * 不需要客户端重放事件窗口。
	 * 同一通道的结构事件（工作树登记、子模块目录、`.gitmodules`）触发仓库树重取。
	 */
	useRepositoryWriteEvents({
		workingTreePath,
		cwd: cwd ?? null,
		workspaceKey: workspaceKey ?? mainFolder ?? null,
		folders,
		// 写事件只在上屏时订阅：看不见的面板不因别处的写操作重取仓库。
		enabled: settings.autoRefresh && onScreen,
		busyRef,
		refresh,
		refreshTree,
	});

	/*
	 * 定时抓取：唯一的定时网络操作，默认关闭。启用后按周期静默抓取当前仓库的远程引用，
	 * 抓取同样受「聚焦 + 空闲」门控。
	 */
	useAutoFetch({
		workingTreePath,
		enabled: settings.autoFetch,
		active: onScreen,
		periodSeconds: settings.autoFetchPeriod,
		busyRef,
		/*
		 * 只抓当前分支的上游那一个远程分支。抓全部远程会连同无关远程的全部分支一起传输，
		 * 另起一个分支全在本地没有的远程时每轮都要整包下载，把后台抓取拖到超时。
		 */
		fetch: async (path) => {
			const parts = upstreamPartsOf({ branch: state.head, upstream: state.upstream, upstreamRef: state.upstreamRef, ahead: state.ahead, behind: state.behind });
			return parts === null
				? await fetchRepo(path, null, settings.fetchAndPrune, settings.fetchAndPruneTags)
				: await fetchRepo(path, parts.remote, false, false, parts.branch);
		},
		/*
		 * 抓取拉回了新引用才重载：面板先用本地引用渲染，抓取完成后并入远程引用与领先/落后。
		 * 远端没有新提交时不作废窗口缓存、不重取 —— 定时抓取每轮都重取一遍是纯浪费。
		 */
		onFetched: (path) => {
			dropGraphWindows(path);
			void refresh('reconcile');
		},
	});

	/*
	 * 克隆命令写入终端后置起重扫标志，窗口重新获得焦点时重扫一次仓库树。
	 *
	 * 克隆在终端里何时结束无法观测，因此不在面板里定时重扫：克隆中途目标目录还不是
	 * 仓库，外层仓库的工作区读取会把这棵正在增长的目录树整体列为未跟踪文件，定时重扫
	 * 会在克隆全程反复拉取整棵仓库树与服务端争抢资源。
	 */
	React.useEffect(() => {
		const onReturn = (): void => {
			if (!rescanPending.current) return;
			rescanPending.current = false;
			rescan();
		};
		window.addEventListener('focus', onReturn);
		document.addEventListener('visibilitychange', onReturn);
		return () => {
			window.removeEventListener('focus', onReturn);
			document.removeEventListener('visibilitychange', onReturn);
		};
	}, [rescan]);


	/**
	 * 选中一个仓库节点并重置面板状态。
	 *
	 * 进入新仓库属于「用户主动切换」：清空旧仓库的数据并置加载态，随后的加载走 full 模式。
	 */
	const selectNodeAndReset = React.useCallback((node: RepoNode) => {
		if (node.id === selectedId) return;
		selectNode(node);
		setState((previous) => ({
			...previous, phase: 'loading', entriesPhase: 'loading', commits: [], entries: [],
			detail: null, selectedHash: null, error: null,
		}));
	}, [selectedId, selectNode, setState]);

	const toggleChange = React.useCallback((key: string, path: string) => {
		setCollapsedByGroup((previous) => {
			const current = previous[key as 'staged' | 'unstaged' | 'conflict' | 'detail'];
			const next = new Set(current);
			if (next.has(path)) next.delete(path);
			else next.add(path);
			return { ...previous, [key]: next };
		});
	}, []);

	const toggleGroup = React.useCallback((key: string) => {
		setGroupExpanded((previous) => ({ ...previous, [key]: !previous[key as 'staged' | 'unstaged' | 'conflict'] }));
	}, []);

	/**
	 * 执行一次操作并刷新。
	 *
	 * 忙碌按「目标仓库 + 影响面」记录：只禁用该仓库同类用途的控件，其它仓库与其它影响面不受
	 * 影响。`read` 影响面的操作自身已经刷新；目标是别的仓库时不刷新当前仓库，
	 * 选中项变化后由提交图数据自行加载。
	 *
	 * 写操作成功后先按 git 语义就地推算新的工作区条目（乐观更新），界面立刻反映结果；随后
	 * 用一次对账刷新纠正推算误差。对账是 reconcile 模式，不会清空现有列表。
	 *
	 * `historyChanged` 决定对账的深度：可能改动引用或提交历史的操作（检出、重置、提交、贮藏、
	 * 抓取等）需作废该仓库的提交图窗口并重取提交图；纯工作区操作（暂存、取消暂存、丢弃、忽略
	 * 规则）只重取工作区快照。缺省为 true，即按可能改动引用与提交历史处理。
	 *
	 * @param scope - 操作的影响面。
	 * @param operation - 操作体。
	 * @param repo - 目标仓库路径；省略时用当前选中的工作树。
	 * @param optimistic - 写操作成功后对条目的推算；省略时不推算，只做对账刷新。
	 * @param options - 见上；省略时按可能改动引用与提交历史处理。
	 */
	const run: PanelRun = React.useCallback(async (scope, operation, repo, optimistic, options) => {
		const target = repo ?? workingTreePath;
		if (target === null) return;
		const historyChanged = options?.historyChanged !== false;
		// 用户意图：日志里只有 git 命令时，无法把「用户点了什么」和命令对上。
		const intent = options?.intent ?? t(`{__p0__} 操作`, { __p0__: scope });
		logClient('I', 'action', `用户操作：${intent}（仓库 ${target}）`);
		const startedAt = Date.now();
		// 可停止的操作各带一个键：同仓库同影响面并行时，停止其中一次不能连带另一次。
		const cancelKey = options?.cancellable === true ? `${target}\u0000${scope}\u0000${String(startedAt)}\u0000${String(Math.random()).slice(2, 10)}` : undefined;
		// 界面文案与日志文案分开：日志要精确，界面只要用户认得出的动作名。
		const label = options?.label ?? intent;
		const cancelInfo = cancelKey === undefined ? undefined : { cancelKey, label };
		setState((previous) => ({ ...previous, busy: addBusy(previous.busy, target, scope, cancelInfo), error: null }));
		/**
		 * 声明当前阶段。
		 *
		 * 不可停止的操作不进停止清单，因此没有可改写的记录，直接忽略。
		 */
		const reportPhase = (phase: string): void => {
			if (cancelKey === undefined) return;
			setState((previous) => ({ ...previous, busy: setBusyLabel(previous.busy, cancelKey, phase) }));
		};
		try {
			await operation(cancelKey ?? '', reportPhase);
			logClient('I', 'action', `操作完成：${intent}，耗时 ${String(Date.now() - startedAt)} ms`);
			if (optimistic !== undefined && target === workingTreePath) {
				setState((previous) => ({ ...previous, entries: optimistic(previous.entries) }));
			}
			if (scope === 'read') return;
			// 目标是别的仓库：只作废它的窗口缓存，当前仓库的视图不动。
			if (target !== workingTreePath) {
				if (historyChanged) dropGraphWindows(target);
				return;
			}
			if (!historyChanged) {
				await refreshEntries();
				return;
			}
			// 写操作可能改动引用与提交历史，目标仓库的提交图窗口缓存随之失效。
			dropGraphWindows(target);
			// 引用清单同样可能变化：手选筛选据此重新校验，失效的引用会回退自动。
			setRefsRevision((previous) => previous + 1);
			await refresh('reconcile');
		} catch (error) {
			const message = errorText(error);
			logClient('E', 'action', `操作失败：${intent}：${message}`);
			reportError(setState, message);
		} finally {
			setState((previous) => ({ ...previous, busy: removeBusy(previous.busy, target, scope, cancelKey) }));
		}
	}, [workingTreePath, refresh, refreshEntries, setState]);

	/**
	 * 停止一次可停止的操作。
	 *
	 * 只是把停止请求交给宿主：真正的终止发生在宿主侧的子进程登记表里，这里随即把忙碌记录
	 * 撤掉，界面不必等子进程退出。
	 */
	const handleCancelOperation = React.useCallback((cancelKey: string) => {
		/*
		 * 用记录自带的仓库发请求，而不是当前选中的工作树：仓库树里别的仓库也可能在跑可停止的
		 * 操作，选中项为空时更不该因此发不出停止请求。
		 */
		const entry = state.busy.find((item) => item.cancelKey === cancelKey);
		const target = entry?.repo ?? workingTreePath;
		if (target === null) return;
		logClient('W', 'action', `用户停止操作：${cancelKey}`);
		void cancelOperation(target, cancelKey).catch((error: unknown) => {
			logClient('E', 'action', `停止操作失败：${errorText(error)}`);
		});
	}, [state.busy, workingTreePath]);

	/**
	 * 阻塞型可停止操作的弹窗：用户可收起，收起后仍以行为单位提供停止入口。
	 */
	const [cancelDialogDismissed, setCancelDialogDismissed] = React.useState<string | null>(null);
	const blockingCancellable = React.useMemo(
		() => cancellableEntriesOf(state.busy).find((entry) => entry.surface === 'dialog') ?? null,
		[state.busy],
	);
	// 新的阻塞操作开始时重新弹出：收起只对当次有效。
	React.useEffect(() => {
		if (blockingCancellable === null) { setCancelDialogDismissed(null); return; }
		setCancelDialogDismissed((previous) => (previous !== null && previous !== blockingCancellable.cancelKey ? null : previous));
	}, [blockingCancellable]);

	/** 失败提示：说明失败原因，或当前条件下操作无法进行的原因；正文可复制。 */
	const notify = React.useCallback((message: string): Promise<void> => {
		void showError(message);
		return Promise.resolve();
	}, []);

	React.useEffect(() => {
		return registerStorageFailureReporter((reason) => {
			void showError(t('状态未能保存到宿主：{__p0__}', { __p0__: reason }));
		});
	}, []);

	/** 结果告知：动作已完成的结论与需要用户继续处理的状态，顶部轻量提示，不打断操作。 */
	const announce = React.useCallback((message: string, tone: ToastTone = 'info'): Promise<void> => {
		showToast(message, { tone });
		return Promise.resolve();
	}, []);

	/* 提交框：草稿、钩子勾选、AI 生成、翻译与提交。 */
	const composer = useCommitComposer({
		workingTreePath, settings, commits: state.commits, merging: state.operation === 'merge',
		entries: state.entries, translateReady, commitBusy: busyFlags.commit, onScreen, run,
		notify,
	});

	/** 空态动作进行中：只禁用该按钮，不触碰分区里的其它控件。 */
	const [emptyActionBusy, setEmptyActionBusy] = React.useState(false);

	/**
	 * 执行空态里的主按钮动作。
	 *
	 * 初始化仓库落在会话工作区根：那正是仓库树发现失败的那一层。初始化成功后按最新结构重取仓库树
	 * 并选中新仓库，仓库树的「工作区根即仓库」判据随之成立。
	 *
	 * 初始化子模块沿用仓库行菜单的同一条命令：宿主按路径向上找声明它的父仓库，因此子模块尚未
	 * 检出也能执行；该命令可能访问远端。
	 *
	 * @param empty - 当前显示的空态。
	 * @returns 无。
	 */
	const runEmptyAction = React.useCallback((empty: { readonly actionKind: string; readonly path: string }) => {
		if (emptyActionBusy) return;
		if (empty.actionKind === 'reconnect') {
			logClient('I', 'action', '用户操作：重新连接后端');
			connection?.reconnect();
			return;
		}
		/** 该动作的目标与执行体；两种动作只有这两项不同。 */
		let target: string;
		let perform: () => Promise<void>;
		if (empty.actionKind === 'init-workspace') {
			const initialTarget = mainFolder ?? folders?.[0] ?? cwd;
			if (initialTarget === undefined) return;
			target = initialTarget;
			perform = () => initRepository(target);
		} else if (empty.actionKind === 'init-submodule') {
			target = empty.path;
			perform = () => initSubmodule(target, target);
		} else {
			return;
		}
		setEmptyActionBusy(true);
		logClient('I', 'action', `用户操作：${empty.actionKind === 'init-workspace' ? '初始化仓库' : '初始化子模块'}（${target}）`);
		void (async () => {
			try {
				await perform();
				showToast(empty.actionKind === 'init-workspace' ? t("已初始化仓库") : t("已初始化子模块"), { tone: 'success' });
			} catch (error) {
				void showError(errorText(error));
			} finally {
				setEmptyActionBusy(false);
			}
			// 重扫会在发现完成后重算选中，新仓库因此直接成为当前仓库。
			rescan();
		})();
	}, [cwd, mainFolder, folders, emptyActionBusy, rescan, connection]);

	/**
	 * 在进度条下执行一次不刷新的预备调用。
	 *
	 * 用于弹窗打开前的远端查询（如 gh 账号与分支列表）：这类请求耗时可达数秒，
	 * 若不置 busy，顶部不定进度条不会出现，界面看起来像卡住。失败时返回 null 而不抛错，
	 * 由调用方决定降级路径。
	 *
	 * @param scope - 预备调用的影响面。
	 * @param operation - 预备操作。
	 * @returns 操作结果；失败时为 null。
	 */
	const withProgress = React.useCallback(async <T,>(scope: BusyScope, operation: () => Promise<T>): Promise<T | null> => {
		const target = workingTreePath;
		if (target !== null) setState((previous) => ({ ...previous, busy: addBusy(previous.busy, target, scope) }));
		try {
			return await operation();
		} catch {
			return null;
		} finally {
			if (target !== null) setState((previous) => ({ ...previous, busy: removeBusy(previous.busy, target, scope) }));
		}
	}, [workingTreePath, setState]);

	/*
	 * 选中仓库的同步状态：取自当前工作区快照，与图形区、更改区、提交框读同一个数。
	 *
	 * 仓库树的批量取数（loadReposSync）另走一条路，只供未选中行显示；选中行也以本值为准。
	 */
	const selectedSync = React.useMemo<RepoSync>(
		() => ({
			branch: state.head, upstream: state.upstream, upstreamRef: state.upstreamRef,
			ahead: state.ahead, behind: state.behind,
		}),
		[state.head, state.upstream, state.upstreamRef, state.ahead, state.behind],
	);

	/* 远程相关动作：SSH 校验、发布、同步、双向覆盖与同步按钮的右键菜单。 */
	const remoteSync = useRemoteSync({
		workingTreePath, selectedRepoName: selectedNode?.name ?? '', currentSync: selectedSync, remotes: state.remotes, head: state.head,
		settings, busyFlags, pushHookActive: composer.hooksState.push, runHooks: composer.runHooks,
		setRunHooks: composer.setRunHooks, actions: { run, withProgress, notify, announce },
	});

	/**
	 * 丢弃路径上的改动，并把未能完全丢弃的情形告知用户。
	 *
	 * 子模块条目只移动其指向的提交，不清理子模块内部的未提交改动；这类结局必须提示，
	 * 否则用户会以为改动已被丢弃。返回结局供变更区只移除真正丢弃的条目。
	 *
	 * @param cwd - 目标仓库路径。
	 * @param paths - 要丢弃的路径。
	 * @param untracked - 这些路径是否都是未跟踪文件。
	 * @returns 丢弃结局。
	 */
	const handleDiscardPaths = React.useCallback(async (cwd: string, paths: readonly string[], untracked: boolean) => {
		const report = await discardPaths(cwd, paths, untracked);
		const notice = discardNoticeOf(report);
		if (notice.failures.length > 0) await notify(notice.failures.join('\n'));
		if (notice.outcomes.length > 0) await announce(notice.outcomes.join('\n'));
		return report;
	}, [notify, announce]);

	/*
	 * 冲突阶段的取数：条目里出现未合并路径时按批重取一次。
	 *
	 * 阶段决定某一侧是否还有内容，只在冲突集合本身变化时重取；普通改动不影响它。
	 */
	const conflictPathsKey = React.useMemo(
		() => state.entries.filter((entry) => entry.unmerged === true).map((entry) => entry.path).join('\n'),
		[state.entries],
	);
	/**
	 * 取一组冲突路径的阶段。
	 *
	 * 阶段决定「采用我方/采用对方」是否成立：某侧在索引里没有内容时该动作对这条路径
	 * 不适用，界面据此禁用而不必先点一次看报错。
	 */
	const loadConflictStages = React.useCallback(async (repo: string, paths: readonly string[]): Promise<void> => {
		if (paths.length === 0) { setConflictStages(new Map()); return; }
		try {
			const stages = await loadConflictStagesOf(repo, paths);
			setConflictStages(stages);
		} catch {
			setConflictStages(new Map());
		}
	}, []);

	React.useEffect(() => {
		const paths = conflictPathsKey === '' ? [] : conflictPathsKey.split('\n');
		if (workingTreePath === null) { setConflictStages(new Map()); return; }
		void loadConflictStages(workingTreePath, paths);
	}, [conflictPathsKey, workingTreePath, loadConflictStages]);

	/**
	 * 对未合并条目执行一个解决动作。
	 *
	 * 解决只改索引与工作区，不动引用与提交历史，因此按 commit 影响面对账、只重取工作区快照。
	 * 未能处置的路径逐条报出原因：一批里某个种类不适用的条目不该被静默吞掉。
	 *
	 * @param paths - 文件路径，相对仓库根。
	 * @param action - 解决动作。
	 * @returns 无。
	 */
	const handleResolveConflict = React.useCallback((paths: readonly string[], action: ConflictAction): void => {
		const label = CONFLICT_ACTION_TEXT[action];
		void (async () => {
			const target = workingTreePath;
			if (target === null) return;
			await run('commit', async () => {
				const report = await resolveConflictCommand(target, paths, action);
				if (report.errors.length > 0) await notify(report.errors.join('\n'));
			}, undefined, undefined, { historyChanged: false, intent: t(`{__p0__}（{__p1__} 个路径）`, { __p0__: label, __p1__: String(paths.length) }) });
		})();
	}, [run, workingTreePath, notify]);

	/**
	 * 把变更区的一行写成 `@` 文件引用插进对话输入框。
	 *
	 * 路径按工作区根换算：工作区内的目标写相对路径，工作区外的目标写绝对路径。
	 * 插入被拒时给一条提示，避免点了没有反应。
	 *
	 * @param path - 目标路径，相对仓库根。
	 * @param folder - 目标是文件夹时为 true。
	 * @returns 无。
	 */
	const handleAddToChat = React.useCallback((path: string, folder: boolean): void => {
		const target = workingTreePath;
		if (target === null || onInsertText === undefined) return;
		const accepted = onInsertText(mentionPathOf(cwd ?? '', target, path, folder));
		if (!accepted) showToast(t("输入框当前不接受插入"), { tone: 'info' });
	}, [cwd, workingTreePath, onInsertText]);

	/** 中止停下的操作，把工作区恢复到操作前。已解决的冲突改动与未应用的拣选会一并丢弃，因此先确认。 */
	const handleAbortOperation = React.useCallback((operation: RepoOperation) => {
		void (async () => {
			const name = t(REPO_OPERATION_TEXT[operation]);
			const ok = await showCheckbox({
				title: t(`取消{__p0__}`, { __p0__: name }),
				message: t(`中止当前{__p0__}并恢复到{__p1__}前的状态。\n已解决的冲突改动会一并丢弃。`, { __p0__: name, __p1__: name }),
				checkboxLabel: t(`确认取消{__p0__}`, { __p0__: name }), danger: true,
			});
			if (!ok) return;
			await run('history', async () => {
				await abortOperation(workingTreePath as string, operation);
			}, undefined, undefined, { intent: t(`中止{__p0__}`, { __p0__: name }) });
		})();
	}, [run, workingTreePath]);

	/** 把当前改动存入贮藏；贮藏信息由用户输入，留空表示不指定。 */
	const handleStash = React.useCallback(() => {
		void (async () => {
			const label = await showText({
				title: t("贮藏改动"),
				message: t("把当前所有改动（含未跟踪文件）存入贮藏。"),
				label: t("贮藏信息（可选）"),
				placeholder: t("例如：调试到一半"),
			});
			if (label === null) return;
			await run('commit', async () => {
				await pushStash(workingTreePath as string, label, true);
			}, undefined, undefined, { intent: t("贮藏改动") });
		})();
	}, [run, workingTreePath]);
	/* 提交详情与选择：打开差异、选中提交、对比两个提交、滚动到 HEAD。 */
	const selection = useCommitSelection({
		workingTreePath, state, setState, onOpenDiff,
		scrollToHeadOnLoad: settings.onRepoLoadScrollToHead,
		loadMore,
	});
	const { openDiff, openLogFile, toggleCommit, goToHead, headCommitHash, scrollTo } = selection;
	/** 打开冲突文件的差异页：冲突恒按工作区作用域打开，暂存区那边只会给出 `* Unmerged path`。 */
	const handleOpenConflict = React.useCallback((entry: { path: string }): void => {
		void openDiff('*', entry.path, false, false);
	}, [openDiff]);
	/** 当前分支可达的提交哈希集合；重置这类改写当前分支的操作据此显示。 */
	const branchHashes = React.useMemo(() => currentBranchHashes(state.commits, state.head), [state.commits, state.head]);




	/* 仓库级动作：设置、远程与身份、忽略规则、克隆、Pull Request、导出与归档。 */
	const repoCommands = useRepoCommands({
		cwd, workingTreePath, sessionId, settings, settingsOpen, remotes: state.remotes, head: state.head,
		detail: state.detail, busyFlags, selectedNode, pickDirectory, runInTerminal, openDiff,
		actions: { run, withProgress, notify, announce }, setState, rescanPending, setSettings,
	});

	/*
	 * 后台刷新指示：两个分区各自按作用面取进行中标志，「上次刷新」文案每 30 秒重算一次，
	 * 避免每次渲染都生成新字符串、也让时间不会一直停在「刚刚」。
	 */
	const backgroundFlags = React.useMemo(() => backgroundFlagsOf(state.background), [state.background]);
	const localeRevision = useLocaleRevision();
	const lastRefreshText = React.useMemo(() => {
		if (state.lastRefreshAt <= 0) return '';
		return relativeRefreshText(state.lastRefreshAt, refreshClock);
	}, [state.lastRefreshAt, refreshClock, localeRevision]);
	const syncMarkers = React.useMemo(
		() => computeSyncMarkers(state.commits, state.head, state.upstream),
		[state.commits, state.head, state.upstream],
	);
	const workAreaEmpty = state.entries.length === 0;
	const hasRemoteDiff = state.ahead > 0 || state.behind > 0;
	/**
	 * 当前分支是纯本地分支：有分支、无上游。
	 *
	 * 无上游时 upstream 为 null；检出到游离头时分支名为 null。
	 */
	const isUnpublishedBranch = state.head !== null && state.upstream === null;
	/*
	 * 主按钮的动作：待合并状态与修补期间固定为提交，其余按有无暂存改动、领先落后与是否已发布决定。
	 */
	const primaryAction = primaryActionOf({ workAreaEmpty, hasRemoteDiff, isUnpublishedBranch, amend: composer.amend, merging: state.operation === 'merge' });
	const showSyncButton = primaryAction === 'sync';
	const showPublishButton = primaryAction === 'publish';
	/*
	 * 双向分叉：本地与上游各有对方没有的提交时，同步按钮的右键给出两种整体覆盖。
	 * 普通同步只会把两侧合并，整体覆盖只能在同步入口上单独给出。
	 */
	const overwriteChoicesAvailable = showSyncButton && remoteSync.overwriteChoicesAvailable;

	useRefreshNotice({
		lastRefreshAt: state.lastRefreshAt, phase: state.phase, entriesCount: state.entries.length, nextSkip: state.nextSkip, graphScope,
	});


	/* ── 右键菜单组装 ─────────────────────────────────────────── */

	/**
	 * 菜单用的执行入口：把意图转成 `run` 的选项。
	 *
	 * 菜单只关心「影响面 + 操作体 + 意图」，仓库与乐观更新都不由菜单给出。
	 */
	const menuRun = React.useCallback(
		(scope: BusyScope, operation: () => Promise<void>, intent?: string): Promise<void> => run(
			scope, operation, undefined, undefined, intent === undefined ? undefined : { intent },
		),
		[run],
	);

	/** 本地分支名集合：远程标记的合并与变基据此判断短名是否与本地分支撞名。 */
	/** 菜单依赖面；提交菜单与引用菜单共用。 */
	const menuDeps = React.useMemo(() => ({
		workingTreePath, run: menuRun, remotes: state.remotes, handleCreateArchive: repoCommands.handleCreateArchive, head: state.head,
		notify, announce, setCommitMessage: composer.setMessage,
		handleCreatePullRequest: repoCommands.handleCreatePullRequest, canCreatePullRequest: repoCommands.canCreatePullRequest,
		// 被别的工作树检出的分支：照常显示，但检出、删除、重命名与合并目标不可用。
		foreignBranches: state.foreignBranches,
	}), [
		workingTreePath, menuRun, state.remotes, repoCommands.handleCreateArchive, state.head, notify, announce,
		repoCommands.handleCreatePullRequest, repoCommands.canCreatePullRequest, state.foreignBranches,
	]);

	/** 提交行右键菜单。同步弹出，需要 git 查询的条目随后补齐。 */
	const openCommitMenuFor = React.useCallback(({ commit, event }: { commit: Commit; event: React.MouseEvent<HTMLElement> }) => {
		openCommitMenu(menuDeps, { commit, event, currentHashes: branchHashes });
	}, [menuDeps, branchHashes]);

	/** 引用标记（head / remote / tag / stash）右键菜单；条目按引用类型从同一注册表过滤。 */
	const openRefMenuFor = React.useCallback(({ commit, refInfo, event }: { commit: Commit; refInfo: { type: string; name: string; remote?: string | null }; event: React.MouseEvent<HTMLElement> }) => {
		openRefMenu(menuDeps, { commit, refInfo, event, currentHashes: branchHashes });
	}, [menuDeps, branchHashes]);

	/** 统一右键入口：有 ref 走 ref 菜单，否则走提交菜单。 */
	const handleContextMenu = React.useCallback(({ commit, refInfo, event }: { commit: Commit; refInfo: RefInfo | null; event: React.MouseEvent<HTMLElement> }) => {
		if (refInfo !== null && refInfo.type !== null && refInfo.name !== null) {
			openRefMenuFor({ commit, refInfo: { type: refInfo.type, name: refInfo.name, remote: refInfo.remote ?? null }, event });
		} else {
			openCommitMenuFor({ commit, event });
		}
	}, [openCommitMenuFor, openRefMenuFor]);

	const dateFmt = React.useCallback((seconds: number) => formatDate(seconds, settings.dateFormat), [settings.dateFormat]);
	// 悬停卡片的括号内始终是详细时间：与主标签同源比较，相同就不重复。
	const dateDetail = React.useCallback(
		(seconds: number) => formatDate(seconds, { type: 0, iso: settings.dateFormat.iso }),
		[settings.dateFormat.iso],
	);
	// Issue 链接配置按设置记忆化：每次渲染新建对象会击穿提交图的属性比较。
	const issueLinking = React.useMemo(() => issueLinkingConfigOf(settings), [settings]);

	/** 刷新选中仓库；更改区与图形区的标题栏共用。 */
	const refreshAll = React.useCallback(() => {
		// 主动刷新同时重读引用清单：外部增删分支或标签后，手选筛选需要重新校验。
		setRefsRevision((previous) => previous + 1);
		void run('read', () => refresh('full'), undefined, undefined, { intent: t("主动刷新") });
	}, [run, refresh]);
	/** 追加一个提交窗口。 */
	const loadMoreCommits = React.useCallback(() => {
		void loadMore();
	}, [loadMore]);
	/** 从所有远程抓取。抓取可能长时间无响应，因此允许用户手动停止。 */
	const fetchAll = React.useCallback(() => {
		const repo = workingTreePath;
		if (repo === null) return;
		void run('network', async (cancelKey) => {
			await fetchRepo(repo, null, settings.fetchAndPrune, settings.fetchAndPruneTags, null, cancelKey);
		}, undefined, undefined, { intent: t("从所有远程抓取"), cancellable: true, label: t("抓取") });
	}, [run, workingTreePath, settings.fetchAndPrune, settings.fetchAndPruneTags]);
	/** 打开设置面板。 */
	const openSettingsPanel = React.useCallback(() => { setSettingsTab('repo'); setSettingsOpen(true); }, []);
	/** 打开设置并直接落在反馈页签。 */
	const openFeedbackPanel = React.useCallback(() => { setSettingsTab('feedback'); setSettingsOpen(true); }, []);
	/** 打开全局设置并滚动到 AI 提交信息分区：生成入口的两个菜单项都走这里。 */
	const openAiSettings = React.useCallback(() => {
		setSettingsTab('global');
		setSettingsOpen(true);
		setSettingsAnchor((previous) => ({ id: AI_SECTION_ANCHOR, serial: (previous?.serial ?? 0) + 1 }));
	}, []);
	/** 打开引用筛选弹窗。 */
	const openFilterDialog = React.useCallback(() => { setFilterOpen(true); }, []);

	/** 分叉来源的当前值，供 effect 判断是否已有同名分支的结果。 */
	const branchBaseRef = React.useRef(branchBase);
	branchBaseRef.current = branchBase;
	/*
	 * 自动筛选的分叉来源（VS Code 图形视图的 base 引用）：配置、分支创建来源、默认远程分支。
	 * 只有自动筛选与打开弹窗时需要（弹窗按它排序）；同一仓库同一分支只取一次，分离头指针没有来源。
	 */
	React.useEffect(() => {
		if (workingTreePath === null || state.head === null) { setBranchBase(null); return undefined; }
		if (refFilter.mode !== 'auto' && !filterOpen) return undefined;
		const cached = branchBaseRef.current;
		if (cached !== null && cached.repo === workingTreePath && cached.branch === state.head) return undefined;
		const cancelled = { current: false };
		const repo = workingTreePath;
		const branch = state.head;
		void (async () => {
			try {
				const result = await loadBranchBase(repo);
				if (cancelled.current) return;
				setBranchBase(result.branch === branch ? { repo, branch, base: result.base, baseRef: result.baseRef } : null);
			} catch {
				if (!cancelled.current) setBranchBase(null);
			}
		})();
		return () => { cancelled.current = true; };
	}, [workingTreePath, state.head, refFilter.mode, filterOpen]);

	/**
	 * 已提示过「仓库属于其他用户」的仓库。
	 *
	 * 这是持续状态而不是一次性失败：自动刷新每轮都会读失败，同一仓库因此只提示一次，
	 * 直到用户点了弹窗里的动作或换了仓库。
	 */
	const unsafeOfferedRef = React.useRef<Set<string>>(new Set());

	/** 把目录加入 git 的 `safe.directory` 并重取该仓库。 */
	const acceptUnsafeRepository = React.useCallback((repo: string, directory: string): void => {
		void run('read', async () => {
			await addSafeDirectory(repo, directory);
			unsafeOfferedRef.current.delete(repo);
			await refresh('full');
		}, repo, undefined, { intent: t("标记仓库为安全目录") });
	}, [run, refresh]);

	// 错误以弹窗呈现：状态变化即弹一条；同时记一条错误日志。
	React.useEffect(() => {
		if (state.error === null) return;
		const unsafe = unsafeRepositoryOf(state.error);
		if (unsafe !== null && workingTreePath !== null && !unsafeOfferedRef.current.has(workingTreePath)) {
			unsafeOfferedRef.current.add(workingTreePath);
			const repo = workingTreePath;
			void showMessageWithLinks({
				title: t("仓库属于其他用户"),
				message: t(`git 拒绝读写这个仓库，因为它的目录属于其他用户：\n{__p0__}\n\n把它加入 git 的 safe.directory 之后即可继续使用。`, { __p0__: unsafe.root }),
				links: [{ label: t("标记为安全并重试"), onClick: () => { acceptUnsafeRepository(repo, unsafe.directory); } }],
			});
			logClient('W', 'panel', `仓库属于其他用户，已提示加入 safe.directory：${unsafe.root}`);
			return;
		}
		void showError(state.error);
		logClient('E', 'panel', `面板操作失败${workingTreePath === null ? '' : `，仓库 ${workingTreePath}`}：${state.error}`);
	}, [state.error, workingTreePath, acceptUnsafeRepository]);

	/*
	 * 取数已按筛选在宿主侧完成（引用起点交给 `git log`），这里只整理弹窗要用的引用与勾选态。
	 * 弹窗列出仓库的全部引用，与提交窗口无关。
	 */
	const matchedBase = branchBase !== null && branchBase.repo === workingTreePath && branchBase.branch === state.head
		? branchBase
		: null;
	const filterBase = matchedBase?.base ?? null;
	const filterBaseRef = matchedBase?.baseRef ?? null;
	const filterContext = React.useMemo<AutoFilterContext>(
		() => ({
			head: state.head, headHash: state.headHash,
			upstream: state.upstream, upstreamRef: state.upstreamRef, base: filterBase, baseRef: filterBaseRef,
		}),
		[state.head, state.headHash, state.upstream, state.upstreamRef, filterBase, filterBaseRef],
	);
	const dialogRefs = React.useMemo(() => {
		const items = refItems !== null && refItems.repo === workingTreePath ? refItems.items : [];
		return sortRefs(items, state.head, state.upstream, filterBase);
	}, [refItems, workingTreePath, state.head, state.upstream, filterBase]);
	const checkedIds = React.useMemo(
		() => checkedRefIds(refFilter, dialogRefs, filterContext),
		[refFilter, dialogRefs, filterContext],
	);
	// 标题栏按钮文案即当前模式：模式名，或选中的引用名/数量。只看模式，不按勾选内容反推。
	const filterSummary = React.useMemo(() => filterSummaryOf(refFilter), [refFilter, localeRevision]);

	// 没有工作区：所有 hook 已调用完毕，这里才提前返回，保持 hook 顺序不随加载阶段变化。
	if (state.phase === 'no-workspace') {
		return React.createElement('div', { className: shared.empty }, t("该会话没有工作区目录"));
	}

	return React.createElement(PanelSections, {
		graphScrollRef,
		state,
		setState,
		settings,
		setSettings,
		settingsOpen,
		setSettingsOpen,
		settingsTab,
		settingsAnchor,
		layout,
		repoNodes,
		folderGroups,
		treeStatus,
		treeNote,
		selectedId,
		expandedIds,
		visibleRows,
		syncById,
		selectedNode,
		selectNodeAndReset,
		toggleNode,
		toggleFolder,
		rescan,
		refreshTree,
		rescanTree,
		treeRefreshing,
		workingTreePath,
		selectedSync,
		headCommitHash,
		busyFlags,
		composer,
		remoteSync,
		repoCommands,
		handleCancelOperation,
		cancelDialogDismissed,
		setCancelDialogDismissed,
		showSyncButton,
		showPublishButton,
		refreshAll,
		overwriteChoicesAvailable,
		collapsedByGroup,
		groupExpanded,
		toggleChange,
		toggleGroup,
		resolveConflictCommand,
		handleResolveConflict,
		unresolvedConflicts,
		conflictStages,
		handleOpenConflict,
		stagePaths,
		unstagePaths,
		handleDiscardPaths,
		openDiff,
		onInsertText,
		handleAddToChat,
		handleAbortOperation,
		backgroundFlags,
		lastRefreshText,
		workspaceEmpty,
		emptyActionBusy,
		runEmptyAction,
		scrollTo,
		syncMarkers,
		statsByHash,
		containingRemotesByHash,
		messageByHash,
		translatedByHash,
		translatedFromByHash,
		translatingHash,
		translateReady,
		translateCommit,
		cancelTranslateCommit,
		graphTranslated,
		graphTranslating,
		translateCommits,
		cancelTranslateCommits,
		toggleCommit,
		handleContextMenu,
		hoverCommit,
		openFilterDialog,
		filterSummary,
		goToHead,
		fetchAll,
		dateFmt,
		dateDetail,
		issueLinking,
		blockingCancellable,
		handleStash,
		filterOpen,
		setFilterOpen,
		dialogRefs,
		checkedIds,
		filterSearch,
		setFilterSearch,
		patchFilter,
		refFilter,
		run,
		refresh,
		setSelectedId,
		openLogFile,
		onRevealPath,
		openRepoMenu,
		openRepoBranchMenu,
		openSettingsPanel,
		openFeedbackPanel,
		openAiSettings,
		loadMoreCommits,
	});
}
