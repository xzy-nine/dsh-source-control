/**
 * dsh-source-control 客户端入口：把源代码管理面板注册为内置右侧栏的一个页类型。
 *
 * 内容面为 sidebar.right.pane.tab（键为该类型 id），chip 标题注册到
 * sidebar.right.pane.tab.title；会话 header 的图标按钮是第二个打开入口。
 * 面板本身是主文档内的 React 树，控件全部来自 DSH 的 ui-primitives。
 *
 * 另注册 git-diff 页类型：点击提交改动文件的差异按钮时，在侧边栏打开
 * 带行号的差异视图，地址为 dsh-resource://git-diff/session/<id>/<hash>/<path>。
 */
import React from 'react';
import { errorText } from '../shared/error-text.ts';
import { stringListOf } from '../shared/record-list.ts';
import {
	FileTypeIcon, IconChevronDownOutlineRegular, IconChevronsUpDownOutlineRegular, IconChevronUpOutlineRegular, IconInspectOutlineRegular,
	IconNowrapFillRegular, IconWrapFillRegular, Menu, PathLabel, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { GitGraphPanel } from './panel/index.ts';
import { ForgeDiffView, toForgeHunks, type DiffFileState } from './diff/forge-adapter.tsx';
import type { GapReveal } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/diff-rows.ts';
import { SectionReach } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/section-reach.ts';
import { diffStats } from './diff/diff-stats.ts';
import { useDiffView } from './diff/use-diff-view.ts';
import {
	diffFileAddress, gitDiffAddress, gitDiffRequest, gitDiffTitle, parseGitDiffAddress, type GitDiffScope,
} from './diff/resource-path.ts';
import { NativeOpenControl } from './ui/native-open.ts';
import { installOverlay } from './ui/overlay-host.ts';
import { useSharedContextMenu } from './ui/context-menu.ts';
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client';
import {
	applyHunk as applyHunkCommand, applyMergeChoices, fileDiffContent, installClientLog, installClientRemote,
	loadMergeContents, logClient, resolveConflict, setActiveWorkspaces,
	type ClientRemoteService, type FileDiffContent, type FileHunk, type MergeContentsPayload, type SourceControlRemoteNamespace,
} from './api/index.ts';
import { MergeView } from './diff/merge-view.ts';
import { DiffRenderGuard } from './diff/render-guard.ts';
import { formatMergeComment } from './diff/comment-reference.ts';
import { setShownSide, subscribeShownSide, titleScopeOf } from './diff/shown-side.ts';
import { isCurrentDiffRequest, nextDiffRequest, type DiffPageKey, type DiffRequest } from './diff/request-identity.ts';
import type { LineRange } from './diff/line-range.ts';
import { HunkLane } from './diff/hunk-bar.ts';
import { hunkSlots, sameSlots, scrollToHunk, type HunkSlot } from './diff/hunk-lane.ts';
import { HUNK_LANE_VARS } from './diff/hunk-lane-width.ts';
import { analyzeMerge, type MergeChoice } from '../shared/merge-ranges.ts';
import { showMessage } from './ui/dialog.ts';
import { MotionRoot } from './ui/motion.ts';
import { runInTerminal as runInTerminalCommand } from './git/terminal-run.ts';
import { PluginLogoIcon } from './ui/plugin-icon.ts';
import {
	WorkspaceDirtyController,
	WorkspaceStatusOption,
} from './panel/workspace-status.ts';
import { activeWorkspaceOf, getWorkspaceSnapshot, isSessionDisplayed, preloadWorkspace } from './panel/repo-preload.ts';
import { installClientLocale, t, useLocaleRevision } from './i18n.ts';
import css from './css/index.module.css';
import shared from './css/shared.module.css';
/** 没有补丁块时的稳定空表：避免每次渲染新建数组让下游按引用记忆化失效。 */
const NO_HUNKS: FileHunk[] = [];

/** 页类型身份：正文与标题席位都用它当键。 */
const TAB_ID = 'dsh-source-control/panel';
/** 页类型 kind：`ctx.sidebarRight.openTab` 用它打开。 */
const TAB_KIND = 'devGitGraph';
/** 会话 header 入口的席位 id 与位置（-5 位于更多操作菜单左侧）。 */
const HEADER_ACTION_ID = 'source-control';
const HEADER_ACTION_ORDER = -5;
/** 新建对话框右上角工作区状态入口的席位 id 与位置。 */
const HERO_OPTION_ID = 'dsh-source-control.workspace-status';
const HERO_OPTION_ORDER = 10;

/** git-diff 页类型身份。 */
const DIFF_TAB_ID = 'dsh-source-control/diff';
const DIFF_TAB_KIND = 'devGitGraphDiff';

/**
 * 把一次失败报成标题为「操作失败」的弹窗。
 *
 * 差异页里多处动作只关心「成功就重取、失败就说清原因」，错误文案的整理因此收在一处。
 *
 * @param error - 捕获到的异常。
 * @returns 无。
 */
async function reportFailure(error: unknown): Promise<void> {
	await showMessage({ title: t('操作失败'), message: errorText(error) });
}

/** 布局身份在渲染期保持稳定，供 Panel 内部的 memo 复用。 */
const EMPTY_SESSIONS = (selector) => selector({ byId: {} });

/** 席位未提供保留信息 hook 时的回退：任何会话都没有保留信息。 */
const EMPTY_RETAIN_INFO = (sessionIdOrSelector, maybeSelector) => {
	const selector = typeof sessionIdOrSelector === 'function' ? sessionIdOrSelector : maybeSelector;
	return typeof selector === 'function' ? selector(undefined) : undefined;
};

/**
 * 侧栏页正文：从会话快照取工作区，缺失时面板自己显示提示。
 *
 * @param props.sessionId - 席位给出的会话 id。
 * @param props.useSessions - session 作用域席位的标准快照 hook。
 * @param props.useSessionRetainInfo - 席位标准 hook，读一个会话的官方保留信息。
 * @param props.useTabInfo - 席位标准 hook，提供 tab.actions.openResource。
 * @returns 面板元素。
 */
function GitGraphTab(props) {
	useLocaleRevision();
	const { sessionId, useSessions, useSessionRetainInfo, useTabInfo, inputActions } = props;
	/**
	 * 变更区的 `@` 引用终点：把官方文件引用写进当前会话输入框，不发送。
	 *
	 * 走 `insertText`，插入的是普通文本：`@` 加路径就是输入框认的文件引用，用户在其后继续
	 * 编辑。两侧各留一个空格：引用前面没有空白时不会被识别成引用，引用与后续文字之间
	 * 也要分开，免得下一次输入接在路径尾巴上。光标已在草稿开头时不加前导空格。
	 */
	const insertText = React.useCallback((text: string): boolean => {
		if (inputActions === undefined || typeof inputActions.insertText !== 'function') return false;
		const span = inputActions.captureInsertion();
		const lead = span.start === 0 ? '' : ' ';
		return inputActions.insertText(`${lead}${text} `, span);
	}, [inputActions]);
	const hook = typeof useSessions === 'function' ? useSessions : EMPTY_SESSIONS;
	const cwd = hook((sessions) => {
		const entry = sessions?.byId?.[sessionId];
		return entry?.cwd;
	});
	/*
	 * 本面板是否在屏幕上：所在会话是当前会话，且本侧栏页可见。
	 *
	 * 两个条件都要：会话被切走时侧栏可能仍记住这一页，页签被切走时会话仍在。只有同时成立
	 * 才算「用户看得见提交框」，异步结果才写进去。会话判定取官方保留信息，与
	 * `activeWorkspaceOf` 同一判据（`retainedBy.mainView` 是引用计数，不是布尔）；
	 * 侧栏页可见性取宿主算好的 `tab.visible`。
	 */
	const retainInfoHook = typeof useSessionRetainInfo === 'function' ? useSessionRetainInfo : EMPTY_RETAIN_INFO;
	const sessionDisplayed = retainInfoHook(sessionId, (retain) => isSessionDisplayed(retain));
	const tabInfoForVisibility = typeof useTabInfo === 'function' ? useTabInfo() : null;
	const tabVisible = tabInfoForVisibility?.tab?.visible === true;
	const onScreen = sessionDisplayed === true && tabVisible;
	// 上屏条件变化记一条：生成结果不上屏时，日志里要能看出是哪一半不成立。
	React.useEffect(() => {
		logClient('D', 'panel', t(`上屏条件：会话显示={__p0__}、侧栏页可见={__p1__}、合计={__p2__}`, { __p0__: String(sessionDisplayed === true), __p1__: String(tabVisible), __p2__: String(onScreen) }));
	}, [sessionDisplayed, tabVisible, onScreen]);
	// 目录选择器由 ui-workspace 提供；未装载时克隆流程在选目录处说明原因。
	const pickDirectory = React.useMemo(() => {
		const service = props.uiWorkspace;
		return service === undefined || typeof service.pickDirectory !== 'function'
			? undefined
			: () => service.pickDirectory() as Promise<string | null>;
	}, [props.uiWorkspace]);
	// 终端由 ui-sidebar-terminal 与 terminal-controller 提供；未装载时提示手动克隆。
	const runInTerminal = React.useMemo(() => {
		if (props.terminals === undefined || props.sidebarRightService === undefined) return undefined;
		return (targetSessionId: string, command: string) => runInTerminalCommand(
			{ sidebarRight: props.sidebarRightService, terminals: props.terminals }, targetSessionId, command,
		);
	}, [props.terminals, props.sidebarRightService]);
	// 在系统文件管理器中定位一个路径：走宿主 Remote 的 desktopFiles.open(reveal)。
	// 返回的 promise 在定位结束后兑现，供需要按完成顺序执行的调用方使用；失败一律吞掉。
	const revealPath = React.useCallback((path: string): Promise<void> => {
		if (typeof props.revealPath !== 'function') return Promise.resolve();
		try {
			return Promise.resolve(props.revealPath(path)).then(() => undefined, () => undefined);
		} catch {
			return Promise.resolve();
		}
	}, [props.revealPath]);
	const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
	const tabActions = tabInfo?.tab?.actions;
	const onOpenDiff = React.useCallback((tab) => {
		if (tabActions === undefined) return;
		const diff = tab?.diff ?? {};
		const path = String(diff.path ?? '');
		// 未跟踪的新文件没有可比差异：交给普通文件页打开，地址为 dsh-resource://file/…。
		if (diff.kind === 'file') {
			const address = diffFileAddress(sessionId, String(diff.repoRoot ?? cwd ?? ''), path);
			if (address === null) return;
			try {
				tabActions.openResource(address);
			} catch (error) {
				void error;
			}
			return;
		}
		const hash = diff.kind === 'worktree' ? '*' : (diff.hashFull ?? diff.hash ?? '*');
		const staged = diff.kind === 'worktree' && diff.staged === true;
		const repoRoot = typeof diff.repoRoot === 'string' ? diff.repoRoot : null;
		// 两提交对比：旧侧哈希随参数传递，差异页据此取 `baseHash → hash` 的内容。
		const baseHash = typeof diff.baseHash === 'string' && diff.baseHash !== '' ? diff.baseHash : undefined;
		// 作用域进地址，文件与文件列表进参数：同一作用域共用一个页，下拉框就地切换。
		const scope: GitDiffScope = baseHash !== undefined
			? { kind: 'compare', baseHash, hash }
			: hash === '*'
				? { kind: 'worktree', staged }
				: { kind: 'commit', hash };
		const address = gitDiffAddress(sessionId, scope);
		const files = stringListOf(diff.files);
		try {
			tabActions.openResource(address, { params: { path, files, repoRoot } });
		} catch (error) {
			void error;
		}
	}, [tabActions, sessionId, cwd]);
	return React.createElement(GitGraphPanel, {
		sessionId,
		onInsertText: insertText,
		cwd: typeof cwd === 'string' ? cwd : null,
		onOpenDiff,
		onRevealPath: revealPath,
		pickDirectory,
		runInTerminal,
		onScreen,
	});
}

/** chip 标题：图标 + 文案。 */
function GitGraphTitle() {
	useLocaleRevision();
	return React.createElement(
		'span',
		{ className: css.chip },
		// 标签页头上的图标：与宿主标签条里同类图标（16）等大。
		React.createElement(PluginLogoIcon, { size: 18 }),
		React.createElement('span', null, t('源代码管理')),
	);
}

/** 会话 header 图标按钮。 */
function GitGraphHeaderAction(props) {
	useLocaleRevision();
	return React.createElement(
		'button',
		{
			type: 'button', className: css.open, title: t('源代码管理'), 'aria-label': t('源代码管理'),
			onClick: props.open,
		},
		React.createElement(PluginLogoIcon, { size: 20 }),
	);
}

/**
 * git-diff 侧栏页正文：解析地址，取差异内容，渲染文件差异视图。
 *
 * 视图用 DSH forge 变更视图的 DiffFile（见 ./forge-adapter.tsx）：它与 DSH 面板
 * 共用同一份实现，因此行号、hunk 头、并排/单栏、代码高亮、未变更行折叠都随 DSH
 * 一起演进，本插件不维护副本。
 *
 * @param props.sessionId - 席位给出的会话 id。
 * @param props.useSessions - session 作用域席位的标准快照 hook。
 * @param props.useTabInfo - 席位标准 hook，提供 tab.navigation.address。
 * @returns 差异视图元素。
 */
function GitDiffTab(props) {
	const { sessionId, useSessions, useTabInfo, clientContext, inputActions } = props;
	// 评论的终点是当前会话的输入框：插入一条定位引用，用户编辑后发送。
	const addToInput = React.useCallback((text: string): boolean => {
		if (inputActions === undefined || typeof inputActions.insertQuote !== 'function') return false;
		return inputActions.insertQuote(text);
	}, [inputActions]);
	const hook = typeof useSessions === 'function' ? useSessions : EMPTY_SESSIONS;
	const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
	const tabActions = tabInfo?.tab?.actions;
	const address = tabInfo?.tab?.navigation?.address ?? '';
	const navParams = tabInfo?.tab?.navigation?.params;
	const parsed = React.useMemo(() => parseGitDiffAddress(address), [address]);
	// 作用域来自地址；当前文件与文件列表来自导航参数，下拉框就地切换文件而不换页。
	const scope = parsed?.scope ?? null;
	const request = scope === null ? null : gitDiffRequest(scope);
	// 取数坐标拆成原始值：依赖里出现每次渲染新建的对象会让加载反复重跑。
	const commitHash = request?.commitHash ?? '*';
	const stagedScope = request?.staged === true;
	const baseHash = request?.baseHash ?? '';
	// 作用域身份：同一地址里的文件可以在提交、对比与工作区之间切换，取数结果只在同域内可用。
	const scopeKey = `${parsed?.sessionId ?? ''}|${commitHash}|${baseHash}`;
	/**
	 * 当前实际显示哪一侧，以及它属于哪个文件。
	 *
	 * 通常就是地址所指的那一侧；一侧被搬空后页面会就地切到对侧，此时这里是切过去之后
	 * 的那一侧。暂存、取消暂存与分段取块按它决定动作方向。
	 *
	 * 切换文件时这一侧与文件同时失效：重置发生在提交后的副作用里，而这一轮渲染已经把侧别写进
	 * `stagedRef` 并发了取数，只重置状态会让新文件先按旧文件的那一侧取一次。归属对不上就当作
	 * 没有切换过。
	 */
	const [followed, setFollowed] = React.useState<{ path: string; side: boolean } | null>(null);
	const files = React.useMemo<readonly string[]>(
		() => stringListOf(navParams?.files),
		[navParams],
	);
	const currentPath = typeof navParams?.path === 'string' && navParams.path !== ''
		? navParams.path
		: (parsed?.legacyPath ?? '');
	const followedSide = followed !== null && followed.path === currentPath ? followed.side : null;
	const staged = followedSide ?? stagedScope;
	const repoRoot = typeof navParams?.repoRoot === 'string' ? navParams.repoRoot : null;
	const cwd = hook((sessions) => {
		if (parsed === null) return null;
		const entry = sessions?.byId?.[parsed.sessionId];
		return entry?.cwd ?? null;
	});
	const gitCwd = repoRoot ?? cwd;
	const [menuOpen, setMenuOpen] = React.useState(false);
	const [diffData, setDiffData] = React.useState<FileDiffContent | null>(null);
	const [loading, setLoading] = React.useState(true);
	// forge 的 DiffFile 要展开状态、已展开的未变更行区段与行绘制观察器；单文件页各自持有。
	const [fileState, setFileState] = React.useState<DiffFileState>({ expanded: true, revealed: false, open: new Map() });
	const reach = React.useMemo(() => new SectionReach(), []);
	const scrollRoot = React.useRef<HTMLDivElement | null>(null);
	React.useEffect(() => {
		reach.attach(scrollRoot.current);
		return () => { reach.attach(null); };
	}, [reach]);
	// 换文件时重置该文件的展开状态与已展开区段，避免把上一个文件的下标带过来。
	React.useEffect(() => {
		setFileState({ expanded: true, revealed: false, open: new Map() });
		setFollowed(null);
		// 换文件后重新与地址对齐，标题回到地址对应的一侧。
		setShownSide(address, null);
	}, [currentPath, commitHash, stagedScope, baseHash, address]);
	// 视图选择是面板设置的一部分：默认自动换行与左右并排，改动写回设置并随宿主持久化。
	const diffView = useDiffView(typeof cwd === 'string' ? cwd : null);
	const wrap = diffView.choice.wrap;
	/** 在同一页里切到另一个文件：只改导航参数，页身份不变。 */
	const switchFile = React.useCallback((path: string) => {
		if (tabActions === undefined || path === currentPath) return;
		try {
			tabActions.openResource(address, { params: { path, files, repoRoot } });
		} catch (error) {
			void error;
		}
	}, [tabActions, address, currentPath, files, repoRoot]);
	/**
	 * 当前实际显示的一侧，供取数读取。
	 *
	 * `load` 按显示侧取数，且不把 `staged` 放进依赖：切侧自行填好数据，动作后的重取
	 * 也按当前显示侧走。
	 */
	const stagedRef = React.useRef(staged);
	stagedRef.current = staged;
	/**
	 * 最近一次差异取数的身份。
	 *
	 * 同一页切换文件会连发两条请求且都不取消；较早那条晚回时其结果属于另一个文件，装进来会让
	 * 分段暂存按当前文件的补丁去算旧文件的块号。
	 */
	const diffRequestRef = React.useRef<DiffRequest | null>(null);
	/** 页面当前的内容坐标。 */
	const pageKey: DiffPageKey = { path: currentPath, scope: scopeKey };
	/**
	 * 取一条新身份。
	 *
	 * @param side - 该次取数读的是哪一侧。
	 * @returns 本次请求的身份。
	 */
	const beginDiffRequest = (side: boolean): DiffRequest => {
		diffRequestRef.current = nextDiffRequest(diffRequestRef.current, pageKey, side);
		return diffRequestRef.current;
	};
	/**
	 * 该身份是否仍对得上当前页面。
	 *
	 * @param request - 发起时的身份。
	 * @returns 仍是最后发出的那条且页面内容未变时为 true。
	 */
	const isLatestDiffRequest = (request: DiffRequest): boolean => {
		const latest = diffRequestRef.current;
		return latest !== null && isCurrentDiffRequest(latest, request, pageKey);
	};
	/**
	 * 按当前实际显示的一侧重取本页。
	 *
	 * 读 {@link stagedRef}：正文与分段块取同一侧。
	 */
	const load = React.useCallback(() => {
		if (parsed === null || currentPath === '' || typeof gitCwd !== 'string') return;
		const side = stagedRef.current;
		const request = beginDiffRequest(side);
		setLoading(true);
		setDiffData(null);
		fileDiffContent(gitCwd, commitHash, currentPath, side, baseHash)
			.then((data) => {
				if (!isLatestDiffRequest(request)) return;
				setDiffData(data);
				setLoading(false);
			})
			.catch((error: unknown) => {
				if (!isLatestDiffRequest(request)) return;
				setDiffData(null);
				setLoading(false);
				logClient('E', 'diff', t(`打开差异页失败，文件 {__p0__}（{__p1__}）：{__p2__}`, { __p0__: request.path, __p1__: t(side ? "暂存区" : "工作区"), __p2__: errorText(error) }));
			});
	}, [parsed, commitHash, currentPath, gitCwd, baseHash]);
	/**
	 * 取另一个作用域的内容。
	 *
	 * 用于切到另一侧的同一文件：工作区与暂存区互为对侧，提交与对比作用域没有对侧。
	 *
	 * 过期与取数失败分开回报：过期说明已有更新的请求接管本页，调用方不该再改任何页面状态；
	 * 失败则是这一条自己没拿到内容。
	 *
	 * @param toStaged - 对侧是否取暂存区。
	 * @returns 取数结果。
	 */
	const loadOtherSide = React.useCallback(
		async (toStaged: boolean): Promise<{ kind: 'stale' } | { kind: 'failed' } | { kind: 'ok'; data: FileDiffContent }> => {
			if (typeof gitCwd !== 'string') return { kind: 'failed' };
			const request = beginDiffRequest(toStaged);
			try {
				const data = await fileDiffContent(gitCwd, commitHash, request.path, toStaged, baseHash);
				return isLatestDiffRequest(request) ? { kind: 'ok', data } : { kind: 'stale' };
			} catch {
				return isLatestDiffRequest(request) ? { kind: 'failed' } : { kind: 'stale' };
			}
		},
		[gitCwd, commitHash, currentPath, baseHash],
	);
	React.useEffect(() => {
		load();
	}, [load]);

	/** 逐段动作进行中：禁用全部段落按钮，避免两次点击撞在一起。 */
	const [resolving, setResolving] = React.useState(false);
	/**
	 * 该次取数是否由本页的暂存动作引起。
	 *
	 * 用于区分「取数把内容搬空」与「打开时本就无改动」：只有前者切到另一侧。
	 */
	const emptiedSide = React.useRef(false);
	/** 分段暂存进行中。 */
	const [hunkBusy, setHunkBusy] = React.useState(false);
	/**
	 * 执行一次冲突处理并重取本页。
	 *
	 * 逐段与整文件两种粒度共用这条收尾：动作只改工作区文件，重取才能看到剩余段落。
	 *
	 * @param operation - 要执行的处理。
	 * @returns 无。
	 */
	const runResolve = React.useCallback((operation: () => Promise<unknown>): void => {
		setResolving(true);
		operation()
			.then(() => { load(); })
			.catch(reportFailure)
			.finally(() => { setResolving(false); setHunkBusy(false); });
	}, [load]);
	/*
	 * 三方内容与区间取舍：冲突文件不读工作区里的冲突标记，而是把基线 / 当前更改 /
	 * 传入的更改三份文本取来、在页面里算区间，再按选择表把结果写回。这与 VS Code
	 * 合并编辑器一致，也避免标记被人手工改过之后整份视图失真。
	 */
	const [mergePayload, setMergePayload] = React.useState<MergeContentsPayload | null>(null);
	const [mergeError, setMergeError] = React.useState<string | null>(null);
	const mergeRequestRef = React.useRef(0);
	const [choices, setChoices] = React.useState<ReadonlyMap<number, MergeChoice>>(new Map());
	const [mergeBusy, setMergeBusy] = React.useState(false);
	const analysis = React.useMemo(
		() => (mergePayload === null
			? null
			: analyzeMerge(mergePayload.base ?? '', mergePayload.ours ?? '', mergePayload.theirs ?? '')),
		[mergePayload],
	);
	const loadMerge = React.useCallback(() => {
		if (typeof gitCwd !== 'string' || currentPath === '') return;
		const request = mergeRequestRef.current + 1;
		mergeRequestRef.current = request;
		setMergeError(null);
		loadMergeContents(gitCwd, currentPath)
			.then((payload) => {
				if (mergeRequestRef.current !== request) return;
				setMergePayload(payload);
				setMergeError(null);
			})
			.catch((error: unknown) => {
				if (mergeRequestRef.current !== request) return;
				setMergePayload(null);
				setMergeError(errorText(error));
			});
	}, [gitCwd, currentPath]);
	React.useEffect(() => {
		if (diffData === null || !diffData.conflict) {
			mergeRequestRef.current += 1;
			setMergePayload(null);
			setMergeError(null);
			setChoices(new Map());
			return undefined;
		}
		setChoices(new Map());
		loadMerge();
		return () => { mergeRequestRef.current += 1; };
	}, [diffData, loadMerge]);
	/**
	 * 选择一处区间的取舍：只更新本地选择表，写回由提交时统一做。
	 *
	 * 与 VS Code 合并编辑器一样，结果文档是选择表的纯映射，因此连续选择不会反复读写文件。
	 *
	 * @param index - 区间序号。
	 * @param choice - 取舍。
	 * @returns 无。
	 */
	const handleChoose = React.useCallback((index: number, choice: MergeChoice): void => {
		setChoices((previous) => {
			const next = new Map(previous);
			next.set(index, choice);
			return next;
		});
	}, []);
	/**
	 * 把合并视图里的一段行选区插进对话输入框。
	 *
	 * 引用带着「哪一份内容第几行」的定位：模型据此能自己去读对应版本，不必把代码抄进消息。
	 *
	 * @param range - 选区（当前更改或传入的更改的行号）。
	 * @returns 无。
	 */
	const handleMergeComment = React.useCallback((range: LineRange): void => {
		addToInput(formatMergeComment(currentPath, range.side === 'R' ? 'theirs' : 'ours', range.startLine, range.endLine));
	}, [addToInput, currentPath]);
	/**
	 * 把当前选择表写回工作区，并在没有任何冲突残留时标记为已解决。
	 *
	 * @returns 无。
	 */
	const handleApplyMerge = React.useCallback((): void => {
		if (typeof gitCwd !== 'string' || parsed === null) return;
		setMergeBusy(true);
		applyMergeChoices(gitCwd, currentPath, choices)
			.then(async (unresolved) => {
				if (unresolved === 0) {
					// 全部处理完：落索引，冲突条目随之离开「合并冲突」分组。
					const report = await resolveConflict(gitCwd, [currentPath], 'markResolved');
					if (report.errors.length > 0) await showMessage({ title: t("标记已解决失败"), message: report.errors.join('\n') });
				}
				load();
				loadMerge();
			})
			.catch(reportFailure)
			.finally(() => { setMergeBusy(false); });
	}, [gitCwd, parsed, currentPath, choices, load, loadMerge]);
	/*
	 * 文件当前的补丁块；分段暂存轨道据此列出可处理的块。
	 *
	 * 块表随 `fileDiffContent` 一并回投：单独发一次 `fileHunks` 要多一趟往返，而两者读的
	 * 是同一个文件的同一侧。提交与对比作用域没有「暂存这一块」的语义，宿主回投 null。
	 */
	const hunks: FileHunk[] = diffData?.hunkList ?? NO_HUNKS;
	/**
	 * 一侧被搬空后就地切到另一侧并继续看同一个文件。
	 *
	 * 工作区与暂存区是同一份文件的两个视图：一侧取空意味着改动整体已在另一侧。
	 * 打开新地址会把当前页留在「没有改动」上，因此这里在同一页里换内容——页地址仍是原地那一侧，
	 * 差别只在于显示哪一侧。
	 *
	 * 切过去之后地址与实际显示的一侧可以不一致；页身份按进入时的作用域算。
	 *
	 * 对侧也没有内容时不切：两侧都空说明这个文件的改动已经全部落定，页面停在原作用域
	 * 的「没有改动」上才是实情。
	 *
	 * @returns 无。
	 */
	const switchScopeSide = React.useCallback((): void => {
		if (scope === null || scope.kind !== 'worktree') return;
		const toStaged = !staged;
		setLoading(true);
		void loadOtherSide(toStaged).then((result) => {
			// 已过期：新一轮取数接管本页的加载态与数据，这里不碰。
			if (result.kind === 'stale') return;
			if (result.kind === 'failed') {
				setLoading(false);
				return;
			}
			const data = result.data;
			// 对侧也没有补丁块：两侧都空，留在原地说明没有改动。
			if (data.binary || data.hunks.length === 0) {
				setLoading(false);
				return;
			}
			setFollowed({ path: currentPath, side: toStaged });
			// 标题按地址算、读不到页内状态，因此把实际显示侧登记到共享快照里。
			setShownSide(address, toStaged === stagedScope ? null : toStaged);
			setDiffData(data);
			setLoading(false);
		});
	}, [scope, staged, stagedScope, address, loadOtherSide]);
	/**
	 * 当前作用域是否已没有内容。
	 *
	 * 只有工作区与暂存区两个作用域会互相搬动改动：一侧取空后另一侧必然有内容，因此只有
	 * 它们需要自动切过去。提交与对比作用域没有对侧，取空就是取空。
	 */
	const emptyNow = !loading && diffData !== null && !diffData.binary && diffData.hunks.length === 0;
	React.useEffect(() => {
		if (!emptyNow || scope === null || scope.kind !== 'worktree') return;
		// 只在取数确实把内容搬空后才切：打开一个本就无改动的文件时停在原作用域。
		if (!emptiedSide.current) return;
		emptiedSide.current = false;
		switchScopeSide();
	}, [emptyNow, scope, switchScopeSide]);
	/**
	 * 暂存或取消暂存若干补丁块。
	 *
	 * @param indexes - 块下标；空数组表示全部块。
	 * @returns 无。
	 */
	const handleApplyHunk = React.useCallback((indexes: readonly number[]): void => {
		if (typeof gitCwd !== 'string') return;
		// 记下来源：内容若被搬空，取数完成后要切到另一侧。
		emptiedSide.current = true;
		setHunkBusy(true);
		// 分段命令把失败原因放在返回值里（逐块处理允许部分成功），因此这里额外判一次。
		runResolve(async () => {
			const error = await applyHunkCommand(gitCwd, currentPath, indexes, staged ? 'unstage' : 'stage');
			if (error !== null) throw new Error(error);
		});
	}, [gitCwd, currentPath, staged, runResolve]);
	/** 各补丁块在正文里的落位；分段暂存轨道据此把按钮竖排到对应的块旁。 */
	const [slots, setSlots] = React.useState<HunkSlot[]>([]);
	/**
	 * 正文元素放进状态：轨道要靠它量位置与标高亮，而 `ref.current` 变化不触发重渲染。
	 *
	 * 用回调 ref 写入状态：元素挂上或卸下时各重渲染一次。
	 */
	const [bodyElement, setBodyElement] = React.useState<HTMLDivElement | null>(null);
	const bodyRoot = React.useCallback((node: HTMLDivElement | null) => { setBodyElement(node); }, []);
	/**
	 * 分段列是否出现。
	 *
	 * 三件事同时成立才画：两侧都有内容（单侧改动只有一栏，没有中间缝）、拿到补丁块
	 * （提交与对比作用域没有「暂存这一块」的语义）、正文处于展开状态（折叠的文件段里
	 * 没有行，按钮无处可站）。不出现时这一列也不占宽度。
	 */
	const laneVisible = diffData !== null && !diffData.binary && !diffData.conflict
		&& diffData.oldText !== null && diffData.newText !== null
		&& hunks.length > 0 && slots.length > 0
		&& fileState.expanded;
	// 轨道按绝对定位贴在正文上，因此量算的原点取正文元素——它与轨道一起滚动。
	React.useLayoutEffect(() => {
		if (hunks.length === 0 || bodyElement === null) { setSlots([]); return undefined; }
		const body = bodyElement;
		/**
		 * 量一次并写回。
		 *
		 * 落位相等时不写状态。写入触发重渲染，重渲染再量一次落位。
		 */
		const measure = (): void => {
			const next = hunkSlots(body, hunks);
			setSlots((previous) => (sameSlots(previous, next) ? previous : next));
		};
		measure();
		/*
		 * 正文尺寸变化后重排：展开折叠区、切换换行、重新取数都会改变块的位置。
		 *
		 * 观察正文，不观察轨道（轨道是正文的子元素）。写入已有等价判断兜底。
		 */
		const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { measure(); }) : null;
		observer?.observe(body);
		window.addEventListener('resize', measure);
		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', measure);
		};
	}, [hunks, diffData, wrap, bodyElement]);
	/** 已展开的未变更区段；页头的按钮据此在「全部展开」与「全部折叠」之间切换。 */
	const openGaps = fileState.open;
	/**
	 * 全部展开或全部折叠未变更区段。
	 *
	 * 区段数由 forge 实际收到的块数决定，而非宿主给出的块数：`toForgeHunks` 会把超过行数
	 * 上限的块切成若干小块，切分后的块数多于 `diffData.hunks.length`。按宿主块数算会让
	 * 末尾那些区段拿不到下标、展不开。越界下标不会画出任何行，因此宁可多算。
	 *
	 * 全部展开按区段下标一次建表，不逐段调 `revealGap`：那个函数每次调用都复制整份映射，逐段调用
	 * 的复制量按平方增长，区段多时阻塞主线程。
	 *
	 * @returns 无。
	 */
	const toggleGaps = React.useCallback((): void => {
		setFileState((previous) => {
			if (previous.open.size > 0) return { ...previous, open: new Map() };
			const count = diffData === null ? 0 : toForgeHunks(diffData).length + 1;
			const all: GapReveal = { top: Number.POSITIVE_INFINITY, bottom: 0 };
			const open: ReadonlyMap<number, GapReveal> = new Map(
				Array.from({ length: count }, (_, at): [number, GapReveal] => [at, all]),
			);
			return { ...previous, open };
		});
	}, [diffData]);
	/**
	 * 跳到上一处或下一处改动。
	 *
	 * 按滚动位置推出当前停在哪一块，再前后各走一步；到头后回绕，因此反复按同一个键
	 * 能在整份差异里循环。跳转只滚正文，不改选中状态。
	 *
	 * @param step - 1 为下一处，-1 为上一处。
	 * @returns 无。
	 */
	const jumpHunk = React.useCallback((step: 1 | -1): void => {
		if (hunks.length === 0 || bodyElement === null) return;
		const offsets = slots.map((slot) => slot.top);
		const at = bodyElement.scrollTop;
		// 当前块取「上沿不超过滚动位置」的那一块；全在下方时从头算。
		let current = -1;
		for (const [index, top] of offsets.entries()) {
			if (top <= at + 1) current = index;
		}
		const next = current < 0
			? (step === 1 ? 0 : offsets.length - 1)
			: (current + step + offsets.length) % offsets.length;
		scrollToHunk(bodyElement, hunks, slots[next].index);
	}, [hunks, slots, bodyElement]);
	React.useEffect(() => {
		// 快捷键只在焦点不在输入控件上时生效，免得把文字输入里的方向键抢走。
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (event.key !== 'j' && event.key !== 'k') return;
			const target = event.target;
			if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]') !== null) return;
			if (hunks.length === 0) return;
			event.preventDefault();
			jumpHunk(event.key === 'j' ? 1 : -1);
		};
		window.addEventListener('keydown', onKeyDown);
		return () => { window.removeEventListener('keydown', onKeyDown); };
	}, [jumpHunk, hunks.length]);
	if (parsed === null) {
		return React.createElement('div', { className: shared.empty }, t("无效的差异地址"));
	}
	const counts = diffData !== null && !diffData.binary ? diffStats(diffData.hunks) : null;
	/** 原生打开使用的绝对路径：仓库根（或会话工作区根）加仓库相对路径。 */
	const absoluteDiffPath = (() => {
		const root = (repoRoot ?? (typeof cwd === 'string' ? cwd : '')).replace(/\\/g, '/').replace(/\/+$/, '');
		if (root === '') return currentPath;
		return currentPath.startsWith('/') || /^[a-zA-Z]:\//.test(currentPath) ? currentPath : `${root}/${currentPath}`;
	})();
	/** 在侧边栏打开整个文件：地址按仓库根换算，交给宿主右侧栏认领。 */
	const openWholeFile = () => {
		if (tabActions === undefined) return;
		const address = diffFileAddress(sessionId, repoRoot ?? (typeof cwd === 'string' ? cwd : ''), currentPath);
		if (address === null) return;
		try {
			tabActions.openResource(address);
		} catch (error) {
			void error;
		}
	};
	/**
	 * 绘制正文：读取中、读取失败、二进制各给一行说明，文本比较交给 forge 的 DiffFile。
	 *
	 * 这几条状态文案与 DSH 差异视图一致，因此与 forge 面板里同样的失败看起来没有差别。
	 * 返回值由 {@link DiffRenderGuard} 收容：这里抛出的渲染错误只影响正文这一段。
	 *
	 * @returns 正文元素。
	 */
	const renderDiffBody = () => {
		if (loading) return React.createElement('p', { className: css.status, role: 'status' }, t("正在读取改动…"));
		if (diffData === null) {
			return React.createElement('div', { className: css.status },
				React.createElement('span', null, t("无法读取改动")),
				React.createElement('button', { type: 'button', className: css.tool, onClick: load }, t("重试")));
		}
		if (diffData.binary) return React.createElement('p', { className: css.status }, t("二进制文件，无法显示改动"));
		/*
		 * 冲突走逐段左右对照：处理粒度是「这一段取哪边」，动作在中间一列，而不是在顶栏
		 * 对整个文件取一边。非冲突文件交给 forge 的 DiffFile，分段按钮站它两栏之间的窄列。
		 */
		if (diffData.conflict) {
			if (analysis === null) {
				if (mergeError !== null) {
					return React.createElement('div', { className: css.status, role: 'alert' },
						React.createElement('span', null, t('无法读取三方内容：{__p0__}', { __p0__: mergeError })),
						React.createElement('button', { type: 'button', className: css.tool, onClick: loadMerge }, t("重试")));
				}
				return React.createElement('p', { className: css.status, role: 'status' }, t("正在读取三方内容…"));
			}
			const conflicting = analysis.ranges.filter((range) => range.conflicting).length;
			const handled = analysis.ranges.filter((range) => range.conflicting && choices.has(range.index)).length;
			return React.createElement(React.Fragment, null,
				React.createElement(MergeView, {
					analysis, choices, wrap, busy: mergeBusy, onChoose: handleChoose,
					onComment: handleMergeComment,
				}),
				React.createElement('div', { className: css.mergeFooter },
					React.createElement('span', { className: css.mergeFooterText },
						conflicting === 0
							? t("双方改动没有重叠，可直接写回。")
							: t(`已处理 {__p0__} / {__p1__} 处冲突`, { __p0__: String(handled), __p1__: String(conflicting) })),
					React.createElement('button', {
						type: 'button', className: css.primaryButton, disabled: mergeBusy,
						title: t("把当前取舍写成结果文件"), 'data-sc-apply-merge': '',
						onClick: handleApplyMerge,
					}, t("写回结果")),
				));
		}
		/*
		 * 分段列只在三件事同时成立时出现：两侧都有内容（单侧改动只有一栏，没有缝）、
		 * 拿到补丁块（提交与对比作用域没有「暂存这一块」的语义）、正文处于展开状态。
		 * 其余时候这一列既不该画按钮，也不该让出宽度。
		 */

		return React.createElement(
			'div',
			{
				className: css.diffBody, 'data-sc-diff-body': '', ref: bodyRoot,
				'data-sc-lane': laneVisible ? '' : undefined,
				style: HUNK_LANE_VARS,
			},
			React.createElement(ForgeDiffView, {
				path: currentPath,
				content: diffData,
				scope: scope ?? { kind: 'worktree', staged: false },
				wrap,
				state: fileState,
				setState: setFileState,
				reach,
				addToInput,
			}),
			laneVisible && React.createElement(HunkLane, {
				hunks, slots, host: bodyElement, staged, busy: hunkBusy || resolving, onApply: handleApplyHunk,
			}),
		);
	};
	return React.createElement(MotionRoot, null,
		React.createElement('div', { className: css.diffTab },
		React.createElement('div', { className: css.header },
			// 左侧是文件下拉：列出该次比较涉及的同类文件，选中即在同一页里切换。
			files.length > 1
				? React.createElement(Menu, {
					className: css.fileMenu,
					open: menuOpen, autoFocus: true, portal: true, dense: true, align: 'start',
					onClose: () => { setMenuOpen(false); },
					items: files.map((item) => ({ id: item, label: item })),
					selectedId: currentPath,
					onSelect: (id: string) => { setMenuOpen(false); switchFile(id); },
					anchor: React.createElement('button', {
						type: 'button', className: css.fileButton, 'aria-haspopup': 'menu',
						'aria-expanded': menuOpen, 'aria-label': t("选择要查看的文件"), title: currentPath,
						'data-diff-file': currentPath,
						onClick: () => { setMenuOpen((value) => !value); },
					},
					React.createElement(PathLabel, { path: currentPath }),
					React.createElement(IconChevronDownOutlineRegular, { size: 12 })),
				})
				: React.createElement('span', { className: css.fileButton, 'data-diff-file': currentPath, title: currentPath },
					React.createElement(PathLabel, { path: currentPath })),
			React.createElement('span', { className: css.diffTabHash }, gitDiffTitle(scope ?? { kind: 'worktree', staged: false })),
			counts !== null && React.createElement('span', { className: css.counts },
				diffData?.binary === true
					? React.createElement('span', { className: css.label }, t("二进制"))
					: React.createElement(React.Fragment, null,
						React.createElement('span', { className: css.added }, `+${counts.added}`),
						React.createElement('span', { className: css.deleted }, `-${counts.deleted}`),
						/*
						 * 全部块的动作跟在增减行数后面：它作用于整个文件，与这两个数字同一处，
						 * 因此分段列里不必再为它留位置，那一列只放逐块的方块图标。
						 */
						laneVisible && hunks.length > 1 && React.createElement('button', {
							type: 'button', className: css.hunkAll, disabled: hunkBusy || resolving,
							title: t(staged ? "取消暂存全部块" : "暂存全部块"),
							'aria-label': t(staged ? "取消暂存全部块" : "暂存全部块"),
							'data-sc-hunk': 'all', 'data-sc-hunk-action': staged ? 'unstage' : 'stage',
							onClick: () => { handleApplyHunk([]); },
						}, t('全部')))),
			React.createElement('span', { className: css.tools },

				hunks.length > 0 && React.createElement(React.Fragment, null,
					React.createElement(Tooltip, {
						label: t("上一处改动（K）"), side: 'bottom', delayMs: 500,
						children: React.createElement('button', {
							type: 'button', className: css.tool, 'aria-label': t("上一处改动"),
							'data-review-tool': 'prev-hunk', disabled: hunkBusy,
							onClick: () => { jumpHunk(-1); },
						}, React.createElement(IconChevronUpOutlineRegular)),
					}),
					React.createElement(Tooltip, {
						label: t("下一处改动（J）"), side: 'bottom', delayMs: 500,
						children: React.createElement('button', {
							type: 'button', className: css.tool, 'aria-label': t("下一处改动"),
							'data-review-tool': 'next-hunk', disabled: hunkBusy,
							onClick: () => { jumpHunk(1); },
						}, React.createElement(IconChevronDownOutlineRegular)),
					}),
				),
				React.createElement(Tooltip, {
					label: wrap ? t("关闭自动换行") : t("开启自动换行"), side: 'bottom', delayMs: 500,
					children: React.createElement('button', {
						type: 'button', className: css.tool, 'aria-pressed': wrap, 'aria-label': t("自动换行"),
						'data-review-tool': 'wrap',
						onClick: () => { diffView.patch({ wrap: !wrap }); },
					}, wrap ? React.createElement(IconNowrapFillRegular) : React.createElement(IconWrapFillRegular)),
				}),
				React.createElement(Tooltip, {
					label: openGaps.size > 0 ? t("折叠全部未变更区段") : t("展开全部未变更区段"), side: 'bottom', delayMs: 500,
					children: React.createElement('button', {
						type: 'button', className: css.tool, 'aria-pressed': openGaps.size > 0,
						'aria-label': openGaps.size > 0 ? t("折叠全部未变更区段") : t("展开全部未变更区段"),
						'data-review-tool': 'fold-gaps',
						onClick: toggleGaps,
					}, React.createElement(IconChevronsUpDownOutlineRegular)),
				}),
				React.createElement(Tooltip, {
					label: t("在侧边栏打开整个文件"), side: 'bottom', delayMs: 500,
					children: React.createElement('button', {
						type: 'button', className: css.tool, 'aria-label': t(`在侧边栏打开 {__p0__}`, { __p0__: currentPath }),
						'data-review-tool': 'open-file',
						onClick: openWholeFile,
					}, React.createElement(IconInspectOutlineRegular)),
				}),
				React.createElement(NativeOpenControl, {
					ctx: clientContext,
					path: absoluteDiffPath,
				}),
			),
		),
		React.createElement(
			'div',
			{ className: css.diffTabBody, ref: scrollRoot },
			/*
			 * 正文外面套一层渲染守卫：单个文件渲染失败只让正文画成说明，页头、文件切换与
			 * 本页其它控件照常可用。换文件或换作用域时换 key 重新挂载，上一份的失败不跟到
			 * 下一个文件。
			 */
			React.createElement(
				DiffRenderGuard,
				{ key: `${commitHash}\0${String(staged)}\0${baseHash}\0${currentPath}` },
				renderDiffBody(),
			),
		),
		),
	);
}

/** git-diff 页正文入口：订阅 locale 变化触发重渲染，保留组件身份与局部选择状态。 */
function GitDiffTabEntry(props) {
	useLocaleRevision();
	return React.createElement(GitDiffTab, { ...props });
}

/** git-diff 页标题：当前文件的类型图标与比较作用域。 */
function GitDiffTitle(props) {
	useLocaleRevision();
	// `useTabInfo` 是 hook，必须每次渲染直接调用：把它的返回值存进 state 会把快照冻在旧引用上。
	const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null;
	const [, refresh] = React.useReducer((count: number) => count + 1, 0);
	// 显示侧一变更就要重算标题：地址不变，但本页可能已切到对侧内容。
	React.useEffect(() => subscribeShownSide(refresh), []);
	const address = tabInfo?.tab?.navigation?.address ?? '';
	const parsed = parseGitDiffAddress(address);
	// 页标题给比较作用域（跟随本页实际显示的一侧）；文件名在正文首行单独给出。
	const scope = parsed === null ? null : titleScopeOf(address, parsed.scope);
	const name = scope !== null ? gitDiffTitle(scope) : t('差异');
	// 图标取本页当前显示的文件：它在导航参数里，与地址里的作用域分开携带。
	const params = tabInfo?.tab?.navigation?.params;
	const path = typeof params?.path === 'string' && params.path !== '' ? params.path : (parsed?.legacyPath ?? '');
	return React.createElement(
		'span',
		{ className: css.chip },
		path !== '' && React.createElement(FileTypeIcon, { path, size: 16 }),
		React.createElement('span', { className: css.chipText }, name),
	);
}

/**
 * 按主视图当前会话的工作区后台预加载仓库树。
 *
 * 预加载与面板是否打开无关：面板打开时直接呈现已取回的树。只取当前会话的那一个工作区，
 * 不遍历会话列表里的其它工作区。
 *
 * 会话信息全部来自官方来源：会话列表取 `ctx.sessions.list`，每个会话的保留信息取
 * `ctx.sessions.retainInfo(id)`，两者都是可订阅的快照，因此这条路径不需要 React。
 * 列表与「哪些会话被主视图持有」任一变化时重放，切到别的工作区才取下一份。
 *
 * @param ctx - Cordis 上下文。
 * @returns 取消订阅的函数；服务缺失时为空操作。
 */
function startWorkspacePreload(ctx) {
	const sessions = ctx.get?.('sessions');
	const list = sessions?.list;
	if (list === undefined || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') return () => {};
	if (typeof sessions.retainInfo !== 'function') return () => {};
	/** 失败后已重试过的工作区根：同一工作区只重试一次，避免失败状态下反复取数。 */
	const retried = new Set();
	/** 已订阅的会话 id -> 取消订阅；列表变化时增删，只留仍在列表里的会话。 */
	const retainSubscriptions = new Map();
	/** 最近一次重放时被主视图持有的会话 id。 */
	let retainedIds = new Set();
	/** 最近一次声明给宿主的工作区集合；按内容去重，避免每次会话变动都发一条命令。 */
	let declaredRoots = null;
	/** 声明序号：每次真正发出递增，宿主据此丢弃后到的旧声明。 */
	let declarationSeq = 0;
	/**
	 * 本页面实例的标识。
	 *
	 * 序号只在同一实例内可比：浏览器重载后序号从 1 重新计数，宿主若只比序号，新实例的首版声明
	 * 会被旧实例留下的值挡掉，活动集合再也回不到它，后台扫描随之停摆。
	 */
	const declarationOwner = `${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;
	let disposed = false;

	/** 读一个会话的保留信息快照。 */
	const retainSnapshot = (id) => {
		try {
			return sessions.retainInfo(id).getSnapshot();
		} catch {
			return undefined;
		}
	};
	/** 读会话列表快照；缺失时为 null。 */
	const listSnapshot = () => {
		try {
			const snapshot = list.getSnapshot();
			return snapshot !== null && typeof snapshot === 'object' ? snapshot : null;
		} catch {
			return null;
		}
	};
	/**
	 * 按列表顺序列出会话信息。
	 *
	 * 按 `ids` 的顺序取会话，其后补上 `byId` 里不在 `ids` 的保留会话（子代理回退行等）：
	 * 后者同样可能被主视图持有，排在列表成员之后。
	 */
	const sessionsOf = (snapshot) => {
		const byId = snapshot?.byId ?? {};
		const infos = [];
		const seen = new Set();
		const push = (id) => {
			if (typeof id !== 'string' || seen.has(id)) return;
			const row = byId[id];
			if (row === undefined || row === null) return;
			seen.add(id);
			infos.push({ id, cwd: row.cwd, origin: row.origin, retain: retainSnapshot(id) });
		};
		for (const id of Array.isArray(snapshot?.ids) ? snapshot.ids : []) push(id);
		for (const id of Object.keys(byId)) push(id);
		return infos;
	};
	/** 让保留信息订阅覆盖当前被主视图持有的会话。 */
	const syncRetainSubscriptions = (infos) => {
		const next = new Set();
		for (const info of infos) if (isSessionDisplayed(info.retain)) next.add(info.id);
		if (next.size === retainedIds.size && [...next].every((id) => retainedIds.has(id))) return;
		retainedIds = next;
		for (const [id, unsubscribe] of retainSubscriptions) {
			if (next.has(id)) continue;
			unsubscribe();
			retainSubscriptions.delete(id);
		}
		for (const id of next) {
			if (retainSubscriptions.has(id)) continue;
			try {
				const unsubscribe = sessions.retainInfo(id).subscribe(apply);
				retainSubscriptions.set(id, unsubscribe);
			} catch {
				/* 订阅不上时不影响列表订阅 */
			}
		}
	};

	/**
	 * 声明当前被会话显示的工作区。
	 *
	 * 宿主据此只对这些工作区做后台扫描；切走的会话因此停止被轮询，回到前台由面板重载一次。
	 * 声明按内容去重，并发的会话变动只发一条命令；失败时清掉记录，下一轮重发。
	 *
	 * 每条声明带递增序号且不等待完成：两次声明各自成请求，早发的可能后到，宿主按序号丢弃
	 * 已被取代的那一条，最后生效的集合因此总是客户端最后发出的那一版。
	 *
	 * @param infos - 当前会话信息。
	 * @returns 无。
	 */
	function syncActiveWorkspaces(infos) {
		const roots = [];
		for (const info of infos) {
			if (!isSessionDisplayed(info.retain)) continue;
			if (typeof info.cwd !== 'string' || info.cwd === '') continue;
			if (!roots.includes(info.cwd)) roots.push(info.cwd);
		}
		const signature = JSON.stringify(roots);
		if (declaredRoots === signature) return;
		declaredRoots = signature;
		declarationSeq += 1;
		void setActiveWorkspaces(roots[0] ?? '', roots, declarationSeq, declarationOwner).catch(() => {
			// 声明失败按未声明处理：下一轮会话变动时重发。
			declaredRoots = null;
		});
	}

	function apply() {
		if (disposed) return;
		const snapshot = listSnapshot();
		if (snapshot === null) return;
		const infos = sessionsOf(snapshot);
		syncRetainSubscriptions(infos);
		syncActiveWorkspaces(infos);
		let active = null;
		try {
			active = activeWorkspaceOf(infos);
		} catch {
			return;
		}
		if (active === null) return;
		const existing = getWorkspaceSnapshot(active.cwd);
		if (existing === null) {
			preloadWorkspace(active.cwd);
			return;
		}
		if (existing.status !== 'error' || retried.has(active.cwd)) return;
		retried.add(active.cwd);
		preloadWorkspace(active.cwd);
	}

	apply();
	const unsubscribeList = list.subscribe(apply);
	return () => {
		disposed = true;
		unsubscribeList();
		for (const unsubscribe of retainSubscriptions.values()) unsubscribe();
		retainSubscriptions.clear();
	};
}

/**
 * 注册插件。
 *
 * @param ctx - Cordis 上下文。
 * @returns 无。
 */
export function apply(ctx) {
	// 浏览器半边的日志走宿主：转报钩子与合并定时器跟随插件生命周期清理。
	if (typeof ctx.effect === 'function') ctx.effect(() => installClientLog());
	else installClientLog();
	// 样式节点由 apply 拥有：卸载时移除，HMR 重装时由新实例重建。
	if (typeof document !== 'undefined' && typeof __DSH_SOURCE_CONTROL_CSS__ === 'string' && typeof ctx.effect === 'function') {
		ctx.effect(() => {
			const style = document.createElement('style');
			style.textContent = __DSH_SOURCE_CONTROL_CSS__;
			style.setAttribute('data-dsh-source-control-style', '');
			document.head.appendChild(style);
			return () => { style.remove(); };
		});
	}
	/*
	 * 传输层经页面 remote 服务挂载本包的 Host-for-Client 贡献；服务或命名空间缺席时由命令调用报出原因。
	 */
	if (typeof ctx.inject === 'function') {
		ctx.inject(['remote'], (scope) => {
			const remote = scope.get('remote') as ClientRemoteService | undefined;
			if (remote === undefined || typeof remote.$mount !== 'function') return;
			scope.effect(() => installClientRemote(remote, () => {
				const namespaced = (scope.get as (name: string) => unknown)('remote.sourceControl') as SourceControlRemoteNamespace | undefined;
				return namespaced ?? remote.sourceControl;
			}));
		});
	}
	if (typeof ctx.inject === 'function') {
		ctx.inject(['locale'], (scope) => {
			const locale = scope.get('locale');
			if (locale !== undefined) scope.effect(() => installClientLocale(locale));
		});
	}
	logClient('I', 'panel', t("源代码管理面板已装载，命令通道 remote.sourceControl"));
	// ── 后台预加载仓库树 ───────────────────────────────────────
	// 与页签是否打开无关：页签打开时直接呈现已取回的树。
	if (typeof ctx.effect === 'function') ctx.effect(() => startWorkspacePreload(ctx));

	const slots = ctx.slots ?? ctx.get?.('slots');
	if (slots === undefined) return;

	// 覆盖层：弹窗与轻量提示渲染进根级席位，不直接挂到 document.body。
	ctx.effect(() => installOverlay(slots));

	/*
	 * 右键菜单：经宿主共享菜单弹出。
	 *
	 * 用 ctx.inject 而不是 ctx.get 探测：只有服务就位时这段才启动，服务缺席时不注册、
	 * 也不影响插件其余部分；服务卸载时作用域回到这里清空。
	 */
	if (typeof ctx.inject === 'function') {
		ctx.inject(['contextMenus'], (scope: { contextMenus?: ContextMenus; effect?: (run: () => () => void) => void }) => {
			const menus = scope.contextMenus;
			if (menus === undefined) return;
			useSharedContextMenu(menus);
			// 作用域销毁时清空：服务没了就不能再弹菜单，不能留着失效引用。
			scope.effect?.(() => () => { useSharedContextMenu(null); });
		});
	}

	// ── 右侧栏页类型：定义与正文两阶段注册 ──────────────────────
	const rightTabs = ctx.sidebarRightTabs;
	if (rightTabs !== undefined && typeof rightTabs.register === 'function') {
		ctx.effect(() => rightTabs.register({
			id: TAB_ID,
			kind: TAB_KIND,
			// 切到别的侧栏页或工作区再回来时保留挂载：否则面板会重新挂载，
			// 存储库、更改、图形三区都要从空白重新加载，展开状态也随之丢失。
			keepMounted: true,
			title: () => t('源代码管理'),
			guide: [{
				id: TAB_ID,
				order: 30,
				title: () => t('源代码管理'),
				description: () => t('当前会话工作区的提交图'),
				icon: PluginLogoIcon,
			}],
		}));
		ctx.effect(() => rightTabs.register({
			id: DIFF_TAB_ID,
			kind: DIFF_TAB_KIND,
			patterns: ['dsh-resource://git-diff/**'],
			title: (address) => {
				const parsed = parseGitDiffAddress(address);
				if (parsed === null) return t('差异');
				// 与标题组件同一判据：本页可能已切到对侧内容。
				return gitDiffTitle(titleScopeOf(address, parsed.scope));
			},
		}));
	}

	// 目录选择器来自 ui-workspace、终端来自 ui-sidebar-terminal；都可能未装载，
	// 因此在渲染期按需读取，缺失时由面板提示。
	/** 在系统文件管理器中定位一个路径；宿主不具备桌面能力时返回 false。 */
	const revealPath = async (path: string): Promise<boolean> => {
		try {
			const remote = ctx.get?.('remote') as { desktopFiles?: { open?: (request: { path: string; action?: 'reveal' }, signal: AbortSignal) => Promise<{ ok?: boolean; value?: { opened: true }; error?: { code?: string } }> } } | undefined;
			const desktopFiles = remote?.desktopFiles;
			if (desktopFiles === undefined || typeof desktopFiles.open !== 'function') {
				logClient('W', 'open-in-app', t(`宿主未提供文件管理器能力，无法定位路径 {__p0__}`, { __p0__: path }));
				return false;
			}
			const answer = await desktopFiles.open({ path, action: 'reveal' }, new AbortController().signal);
			if (answer.ok === true) {
				logClient('I', 'open-in-app', t(`已在文件管理器中打开路径 {__p0__}`, { __p0__: path }));
				return true;
			}
			logClient('W', 'open-in-app', t(`宿主拒绝在文件管理器中打开路径 {__p0__}：{__p1__}`, { __p0__: path, __p1__: answer.error?.code ?? 'unknown' }));
			return false;
		} catch (error) {
			logClient('W', 'open-in-app', t(`在文件管理器中打开路径失败 {__p0__}：{__p1__}`, { __p0__: path, __p1__: errorText(error) }));
			return false;
		}
	};
	const gitGraphTab = (props) => React.createElement(GitGraphTab, {
		...props,
		revealPath,
		uiWorkspace: ctx.get?.('uiWorkspace'),
		terminals: ctx.get?.('webTerminals'),
		sidebarRightService: ctx.get?.('sidebarRight'),
	});
	ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
		{ name: 'sidebar.right.pane.tab', key: TAB_ID },
		gitGraphTab,
	)));
	ctx.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register(
		{ name: 'sidebar.right.pane.tab.title', key: TAB_ID },
		GitGraphTitle,
	)));
	ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
		{ name: 'sidebar.right.pane.tab', key: DIFF_TAB_ID },
		(props) => React.createElement(GitDiffTabEntry, { ...props, clientContext: ctx }),
	)));
	ctx.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register(
		{ name: 'sidebar.right.pane.tab.title', key: DIFF_TAB_ID },
		GitDiffTitle,
	)));

	// ── 会话 header 打开入口 ───────────────────────────────────
	const sidebarRight = ctx.sidebarRight;
	if (sidebarRight !== undefined && typeof sidebarRight.openTab === 'function') {
		ctx.effect(() => slots.inject('conversation.session.header.utilities', () => slots.register(
			{
				name: 'conversation.session.header.utilities',
				id: HEADER_ACTION_ID,
				order: HEADER_ACTION_ORDER,
				label: () => t('源代码管理'),
				inject: () => ({
					open: () => {
						try {
							sidebarRight.openTab(TAB_KIND);
						} catch (error) {
							void error;
						}
					},
				}),
			},
			GitGraphHeaderAction,
		)));
	}

	// ── 新建对话框右上角工作区状态入口 ────────────────────────
	if (sidebarRight !== undefined && typeof sidebarRight.openTab === 'function') {
		const controllers = new Map();
		ctx.effect(() => () => {
			for (const controller of controllers.values()) controller.dispose();
			controllers.clear();
		});
		/** 取一个会话的状态控制器；与席位实例同生命周期。 */
		const controllerOf = (sessionId) => {
			let found = controllers.get(sessionId);
			if (found === undefined) {
				found = new WorkspaceDirtyController(ctx, sessionId, () => { sidebarRight.openTab(TAB_KIND); });
				controllers.set(sessionId, found);
			}
			return found;
		};
		ctx.effect(() => slots.inject('conversation.hero.options', () => slots.register(
			{
				name: 'conversation.hero.options',
				id: HERO_OPTION_ID,
				order: HERO_OPTION_ORDER,
				label: () => t('源代码管理'),
				inject: (sessionId) => controllerOf(sessionId).face(),
			},
			WorkspaceStatusOption,
		)));
	}
}

/*
 * `remote` 与 `remote.desktopFiles` 是宿主 Remote 命名空间，"在文件管理器中打开"走它。
 * 两项都要：Cordis 会按 inject 列表校验嵌套属性访问（`ctx.get('remote').desktopFiles`），
 * 缺一项会抛 `cannot get property "remote.desktopFiles" without inject`。
 */
export const inject = ['sessions', 'slots', 'sidebarRight', 'sidebarRightTabs', 'remote', 'remote.desktopFiles'];
export { __forgeAdapter } from './diff/forge-adapter.tsx';
/**
 * 合并视图与分段轨道的可测面。
 *
 * 客户端测试跑在 Node 里，而 Node 的类型剥离不处理 TSX/JSX 之外的部分也要走产物，
 * 因此这两份实现从构建产物取，断言的就是页面会跑的那份。
 */
export { MergeView, rowsOfAnalysis } from './diff/merge-view.ts';
/** 变更树的建树与渲染：Node 里的渲染测试要按真实组件挂载，取的就是这两份实现。 */
export { changeRowsOf, nestedRowsOf } from './panel/change-tree.ts';
export { changeTreeNodes, changesStyles } from './panel/changes.ts';
export { CommitGraph, graphStyles } from './graph/index.ts';

export { HunkLane } from './diff/hunk-bar.ts';
export { hunkSlots } from './diff/hunk-lane.ts';
