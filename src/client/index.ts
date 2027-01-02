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
import { sessionsListOf } from './shared/sessions.ts';
import { errorText } from '../shared/error-text.ts';
import { stringListOf } from '../shared/record-list.ts';
import { FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { GitGraphPanel } from './panel/index.ts';
import type { ConnectionHandleLike } from './panel/connection.ts';
import { diffFileAddress, gitDiffAddress, gitDiffTitle, parseGitDiffAddress, type GitDiffScope } from './diff/resource-path.ts';
import { installOverlay } from './ui/overlay-host.ts';
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client';
import {
	installClientLog, logClient, setActiveWorkspaces,
	type ClientRemoteService, type SourceControlRemoteNamespace,
} from './api/index.ts';
import { activateClientRuntime, createClientRuntime, releaseClientRuntime } from './runtime.ts';
import { REMOTE_DESKTOP_FILES_KEY, REMOTE_SOURCE_CONTROL_KEY, remoteServiceOf } from './api/remote-keys.ts';
import { subscribeShownSide, titleScopeOf } from './diff/shown-side.ts';
import { runInTerminal as runInTerminalCommand } from './git/terminal-run.ts';
import { PluginLogoIcon } from './ui/plugin-icon.ts';
import {
	WorkspaceDirtyController,
	WorkspaceStatusOption,
} from './panel/repo-tree/workspace-status.ts';
import { activeSessionOf, getWorkspaceSnapshot, isSessionDisplayed, preloadWorkspace, type SessionInfo, type SessionRetain } from './panel/repo-tree/repo-preload.ts';
import { resolveWorkspaceScope, snapshotOf, subscribeAll, workspaceEnvironmentsSourceOf, workspaceListSourceOf, type SessionsSnapshotLike, type WorkspaceScope, type WorkspaceScopeServices } from './workspace-scope.ts';
import { useWorkspaceScope } from './use-workspace-scope.ts';
import { installClientLocale, t, useLocaleRevision, type LocaleServiceLike } from './i18n.ts';
import css from './css/index.module.css';
import {
	EMPTY_RETAIN_INFO, EMPTY_SESSIONS, type InputActionsLike, type SessionsSelectorHook, type TabInfoHook,
} from './diff-tab/session-hooks.ts';
import { GitDiffTab, type GitDiffTabProps } from './diff-tab/git-diff-tab.tsx';
import { installSettingsSection } from './panel/settings/settings-registration.ts';
import { installConfigFormsSource } from './panel/settings/agent-tools-setting.ts';
import { installPluginNavigationSource } from './panel/settings/settings-ai.ts';
import type { OverlaySlots } from './ui/overlay-host.ts';
import type { SidebarRightLike, TerminalsLike } from './git/terminal-run.ts';

/** 宿主侧栏服务中本入口用到的部分。 */
interface SidebarRightServiceLike extends SidebarRightLike {
	openTab(kind: string): void;
}

/** 侧栏页类型注册表。 */
interface SidebarRightTabsLike {
	register(definition: {
		readonly id: string;
		readonly kind: string;
		readonly keepMounted?: boolean;
		readonly patterns?: readonly string[];
		readonly title: (address: string) => string;
		readonly guide?: ReadonlyArray<{ readonly id: string; readonly order: number; readonly title: () => string; readonly description: () => string; readonly icon: React.ComponentType<{ readonly size?: number }> }>;
	}): () => void;
}

/** 浏览器插件上下文：Cordis 上下文在本入口用到的切片。 */
interface ClientContextLike {
	readonly effect: (run: () => void | (() => void)) => void;
	inject(deps: readonly string[], callback: (scope: InjectScopeLike) => void): void;
	get?: (name: string) => unknown;
	readonly slots?: SlotsLike;
	readonly sidebarRightTabs?: SidebarRightTabsLike;
	readonly sidebarRight?: SidebarRightServiceLike;
}

/** `ctx.inject` 回调收到的子作用域：读取注入的服务并可登记清理。 */
interface InjectScopeLike {
	get(name: string): unknown;
	effect?: (run: () => () => void) => void;
	readonly contextMenus?: ContextMenus;
}

/** 席位服务：本入口用到的注册与注入。 */
interface SlotsLike extends OverlaySlots {
	register(meta: Record<string, unknown>, component: (...args: never[]) => React.ReactElement | null): unknown;
}

/** 会话服务：列表快照与每个会话的保留信息订阅。 */
interface SessionsServiceLike {
	retainInfo(id: string): { getSnapshot(): SessionRetain | undefined; subscribe(listener: () => void): () => void };
}

/** 侧栏正文组件收到的席位属性。 */
interface GitGraphTabProps {
	readonly sessionId: string;
	readonly connection?: ConnectionHandleLike | undefined;
	readonly useSessions?: SessionsSelectorHook | undefined;
	readonly useSessionRetainInfo?: ((sessionId: string, selector: (retain: SessionRetain | undefined) => unknown) => unknown) | undefined;
	readonly useTabInfo?: TabInfoHook | undefined;
	/** 工作区范围解析用到的客户端服务。 */
	readonly workspaceServices?: WorkspaceScopeServices | undefined;
	/** 读取 workingDirectory 投影的席位 hook；缺省时由会话列表投影读取。 */
	readonly useProjection?: ((key: string) => unknown) | undefined;
	readonly inputActions?: InputActionsLike | undefined;
	readonly uiWorkspace?: { readonly pickDirectory?: () => Promise<string | null> } | undefined;
	readonly terminals?: TerminalsLike | undefined;
	readonly sidebarRightService?: SidebarRightLike | undefined;
	readonly revealPath?: ((path: string) => Promise<unknown>) | undefined;
}

/** 会话列表快照：`ids` 给出顺序，`byId` 给出各会话记录。 */
type SessionsSnapshot = SessionsSnapshotLike & { readonly ids?: readonly unknown[]; readonly byId?: Readonly<Record<string, { readonly cwd?: unknown; readonly origin?: unknown } | null | undefined>> };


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
 * 侧栏页正文：从会话快照取工作区，缺失时面板自己显示提示。
 *
 * @param props.sessionId - 席位给出的会话 id。
 * @param props.useSessions - session 作用域席位的标准快照 hook。
 * @param props.useSessionRetainInfo - 席位标准 hook，读一个会话的官方保留信息。
 * @param props.useTabInfo - 席位标准 hook，提供 tab.actions.openResource。
 * @returns 面板元素。
 */
function GitGraphTab(props: GitGraphTabProps): React.ReactElement {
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
	const listedCwd = hook((sessions) => {
		const entry = sessions.byId?.[sessionId];
		return entry?.cwd;
	});
	const projectedCwd = typeof props.useProjection === 'function' ? props.useProjection('workingDirectory') : undefined;
	const scope = useWorkspaceScope(props.workspaceServices, sessionId, typeof listedCwd === 'string' ? listedCwd : undefined, typeof projectedCwd === 'string' ? projectedCwd : undefined);
	const cwd = scope?.sessionFolder ?? listedCwd;
	const workspaceKey = scope?.key;
	const folders = scope?.folders;
	const mainFolder = scope?.mainFolder;
	/*
	 * 本面板是否在屏幕上：所在会话是当前会话，且本侧栏页可见。
	 *
	 * 两个条件都要：会话被切走时侧栏可能仍记住这一页，页签被切走时会话仍在。只有同时成立
	 * 才算「用户看得见提交框」，异步结果才写进去。会话判定取官方保留信息，与
	 * `activeWorkspaceOf` 同一判据（`retainedBy.mainView` 是引用计数，不是布尔）；
	 * 侧栏页可见性取宿主算好的 `tab.visible`。
	 */
	const sessionDisplayed = typeof useSessionRetainInfo === 'function'
		? useSessionRetainInfo(sessionId, (retain) => isSessionDisplayed(retain))
		: EMPTY_RETAIN_INFO(sessionId, (retain) => isSessionDisplayed(retain));
	const tabInfoForVisibility = typeof useTabInfo === 'function' ? useTabInfo() : null;
	const tabVisible = tabInfoForVisibility?.tab?.visible === true;
	const onScreen = sessionDisplayed === true && tabVisible;
	// 上屏条件变化记一条：生成结果不上屏时，日志里要能看出是哪一半不成立。
	React.useEffect(() => {
		logClient('D', 'panel', `上屏条件：会话显示=${String(sessionDisplayed === true)}、侧栏页可见=${String(tabVisible)}、合计=${String(onScreen)}`);
	}, [sessionDisplayed, tabVisible, onScreen]);
	// 目录选择器由 ui-workspace 提供；未装载时克隆流程在选目录处说明原因。
	const pickDirectory = React.useMemo<(() => Promise<string | null>) | undefined>(() => {
		const service = props.uiWorkspace;
		if (service === undefined || typeof service.pickDirectory !== 'function') return undefined;
		return () => service.pickDirectory?.() ?? Promise.resolve(null);
	}, [props.uiWorkspace]);
	// 终端由 ui-sidebar-terminal 与 terminal-controller 提供；未装载时提示手动克隆。
	const runInTerminal = React.useMemo<((sessionId: string, command: string) => Promise<boolean>) | undefined>(() => {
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
	const onOpenDiff = React.useCallback((tab: unknown) => {
		if (tabActions === undefined) return;
		const diff: Record<string, unknown> = ((tab as { readonly diff?: Record<string, unknown> } | null | undefined)?.diff) ?? {};
		const path = typeof diff.path === 'string' ? diff.path : '';
		// 未跟踪的新文件没有可比差异：交给普通文件页打开，地址为 dsh-resource://file/…。
		if (diff.kind === 'file') {
			const address = diffFileAddress(sessionId, typeof diff.repoRoot === 'string' ? diff.repoRoot : (typeof cwd === 'string' ? cwd : ''), path);
			if (address === null) return;
			try {
				tabActions.openResource(address);
			} catch (error) {
				void error;
			}
			return;
		}
		const rawHash = diff.hashFull ?? diff.hash;
		const hash = diff.kind === 'worktree' ? '*' : (typeof rawHash === 'string' && rawHash !== '' ? rawHash : '*');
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
		connection: props.connection,
		onInsertText: insertText,
		cwd: typeof cwd === 'string' ? cwd : undefined,
		workspaceKey,
		folders,
		mainFolder,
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
function GitGraphHeaderAction(props: { readonly open: () => void }): React.ReactElement {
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

/** git-diff 页正文入口：订阅 locale 变化触发重渲染，保留组件身份与局部选择状态。 */
function GitDiffTabEntry(props: GitDiffTabProps): React.ReactElement {
	useLocaleRevision();
	return React.createElement(GitDiffTab, { ...props });
}

/** git-diff 页标题：当前文件的类型图标与比较作用域。 */
function GitDiffTitle(props: { readonly useTabInfo?: TabInfoHook | undefined }): React.ReactElement {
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
function startWorkspacePreload(ctx: ClientContextLike): () => void {
	const sessions = ctx.get?.('sessions');
	const list = sessionsListOf(sessions);
	const sessionService = sessions as Partial<SessionsServiceLike> | undefined;
	if (list === undefined || sessionService === undefined || typeof sessionService.retainInfo !== 'function') return () => {};
	const retainInfo = sessionService.retainInfo.bind(sessionService);
	const workspacesService = ctx.get?.('workspaces');
	/** 失败后已重试过的工作区键：同一工作区只重试一次，避免失败状态下反复取数。 */
	const retried = new Set<string>();
	/** 已订阅的会话 id -> 取消订阅；列表变化时增删，只留仍在列表里的会话。 */
	const retainSubscriptions = new Map<string, () => void>();
	/** 最近一次重放时被主视图持有的会话 id。 */
	let retainedIds = new Set<string>();
	/** 最近一次声明给宿主的工作区集合；按内容去重，避免每次会话变动都发一条命令。 */
	let declaredRoots: string | null = null;
	/** 声明序号：每次真正发出递增，宿主据此丢弃后到的旧声明。 */
	let declarationSeq = 0;
	/** 本页面实例的标识。 */
	const declarationOwner = `${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;
	let disposed = false;

	/** 读一个会话的保留信息快照。 */
	const retainSnapshot = (id: string): SessionRetain | undefined => {
		try {
			return retainInfo(id).getSnapshot();
		} catch {
			return undefined;
		}
	};
	/** 读会话列表快照；缺失时为 null。 */
	const listSnapshot = (): SessionsSnapshot | null => snapshotOf(list) as SessionsSnapshot | null;
	/** 按列表顺序列出会话信息。 */
	const sessionsOf = (snapshot: SessionsSnapshot): SessionInfo[] => {
		const byId = snapshot.byId ?? {};
		const infos: SessionInfo[] = [];
		const seen = new Set<string>();
		const projections = snapshot.projectionsBySession ?? {};
		const push = (id: unknown): void => {
			if (typeof id !== 'string' || seen.has(id)) return;
			const row = byId[id];
			if (row === undefined) return;
			seen.add(id);
			const projected = projections[id]?.values?.workingDirectory;
			const workingDirectory = typeof projected === 'string' && projected !== '' ? projected : undefined;
			infos.push({ id, cwd: typeof row.cwd === 'string' ? row.cwd : undefined, workingDirectory, origin: typeof row.origin === 'string' ? row.origin : undefined, retain: retainSnapshot(id) });
		};
		for (const id of Array.isArray(snapshot.ids) ? snapshot.ids : []) push(id);
		for (const id of Object.keys(byId)) push(id);
		return infos;
	};
	/** 让保留信息订阅覆盖当前被主视图持有的会话。 */
	const syncRetainSubscriptions = (infos: readonly SessionInfo[]): void => {
		const next = new Set<string>();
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
				const unsubscribe = retainInfo(id).subscribe(apply);
				retainSubscriptions.set(id, unsubscribe);
			} catch {
				/* 订阅不上时不影响列表订阅 */
			}
		}
	};

	/** 当前被会话显示的工作区范围（去重）。 */
	function activeScopes(infos: readonly SessionInfo[]): WorkspaceScope[] {
		const byKey = new Map<string, WorkspaceScope>();
		for (const info of infos) {
			if (!isSessionDisplayed(info.retain)) continue;
			const scope = resolveWorkspaceScope({ sessionId: info.id, sessions, workspaces: workspacesService });
			if (scope !== null && !byKey.has(scope.key)) byKey.set(scope.key, scope);
		}
		return [...byKey.values()];
	}

	/**
	 * 声明当前被会话显示的工作区范围。
	 *
	 * 每个范围展开为它全部文件夹路径交给宿主做后台扫描；空数组表示当前没有任何会话在屏幕上。
	 */
	function syncActiveWorkspaces(scopes: readonly WorkspaceScope[]): void {
		const roots: string[] = [];
		for (const scope of scopes) {
			for (const folder of scope.folders) if (folder !== '' && !roots.includes(folder)) roots.push(folder);
		}
		const signature = JSON.stringify(roots);
		if (declaredRoots === signature) return;
		declaredRoots = signature;
		declarationSeq += 1;
		void setActiveWorkspaces(roots[0] ?? '', roots, declarationSeq, declarationOwner).catch(() => {
			declaredRoots = null;
		});
	}

	function apply(): void {
		if (disposed) return;
		const snapshot = listSnapshot();
		if (snapshot === null) return;
		const infos = sessionsOf(snapshot);
		syncRetainSubscriptions(infos);
		const scopes = activeScopes(infos);
		syncActiveWorkspaces(scopes);
		const activeId = activeSessionOf(infos);
		if (activeId === null) return;
		const scope = resolveWorkspaceScope({ sessionId: activeId, sessions, workspaces: workspacesService });
		if (scope === null) return;
		const existing = getWorkspaceSnapshot(scope);
		if (existing === null) {
			preloadWorkspace(scope);
			return;
		}
		if (existing.status !== 'error' || retried.has(scope.key)) return;
		retried.add(scope.key);
		preloadWorkspace(scope);
	}

	apply();
	const unsubscribeList = list.subscribe(apply);
	const unsubscribeWorkspaces = subscribeAll([workspaceListSourceOf(workspacesService), workspaceEnvironmentsSourceOf(workspacesService)], apply);
	return () => {
		disposed = true;
		unsubscribeList();
		unsubscribeWorkspaces();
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
export function apply(ctx: ClientContextLike): void {
	// 每个插件实例持有自己的 Remote 贡献、失败转报钩子与共享菜单服务；卸载时归还默认引用。
	const runtime = createClientRuntime();
	activateClientRuntime(runtime);
	// 浏览器半边的日志走宿主：转报钩子与合并定时器跟随插件生命周期清理。
	if (typeof ctx.effect === 'function') {
		ctx.effect(() => {
			const disposeLog = installClientLog(runtime.api);
			return () => {
				disposeLog();
				releaseClientRuntime(runtime);
			};
		});
	} else {
		installClientLog(runtime.api);
	}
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
			scope.effect?.(() => runtime.remote.install(remote, () => {
				const namespaced = remoteServiceOf(scope, REMOTE_SOURCE_CONTROL_KEY) as SourceControlRemoteNamespace | undefined;
				return namespaced ?? remote.sourceControl;
			}));
		});
	}
	if (typeof ctx.inject === 'function') {
		ctx.inject(['locale'], (scope) => {
			const locale = scope.get('locale');
			if (locale !== undefined) scope.effect?.(() => installClientLocale(locale as LocaleServiceLike));
		});
	}
	logClient('I', 'panel', "源代码管理面板已装载，命令通道 remote.sourceControl");
	// ── 后台预加载仓库树 ───────────────────────────────────────
	// 与页签是否打开无关：页签打开时直接呈现已取回的树。
	ctx.effect(() => startWorkspacePreload(ctx));

	const slots = (ctx.slots ?? ctx.get?.('slots')) as SlotsLike | null | undefined;
	if (slots === undefined || slots === null) return;

	// 覆盖层：弹窗与轻量提示渲染进根级席位，不直接挂到 document.body。
	ctx.effect(() => installOverlay(slots));

	/*
	 * 右键菜单：经宿主共享菜单弹出。
	 *
	 * 用 ctx.inject 而不是 ctx.get 探测：只有服务就位时这段才启动，服务缺席时不注册、
	 * 也不影响插件其余部分；服务卸载时作用域回到这里清空。
	 */
	if (typeof ctx.inject === 'function') {
		ctx.inject(['contextMenus'], (scope) => {
			const menus = scope.contextMenus;
			if (menus === undefined) return;
			runtime.menu.use(menus);
			// 作用域销毁时清空：服务没了就不能再弹菜单，不能留着失效引用。
			scope.effect?.(() => () => { runtime.menu.use(null); });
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
			const desktopFiles = remoteServiceOf(ctx, REMOTE_DESKTOP_FILES_KEY) as { open?: (request: { path: string; action?: 'reveal' }, signal: AbortSignal) => Promise<{ ok?: boolean; value?: { opened: true }; error?: { code?: string } }> } | undefined;
			if (desktopFiles === undefined || typeof desktopFiles.open !== 'function') {
				logClient('W', 'open-in-app', `宿主未提供文件管理器能力，无法定位路径 ${path}`);
				return false;
			}
			const answer = await desktopFiles.open({ path, action: 'reveal' }, new AbortController().signal);
			if (answer.ok === true) {
				logClient('I', 'open-in-app', `已在文件管理器中打开路径 ${path}`);
				return true;
			}
			logClient('W', 'open-in-app', `宿主拒绝在文件管理器中打开路径 ${path}：${answer.error?.code ?? 'unknown'}`);
			return false;
		} catch (error) {
			logClient('W', 'open-in-app', `在文件管理器中打开路径失败 ${path}：${errorText(error)}`);
			return false;
		}
	};
	const gitGraphTab = (props: Record<string, unknown>) => React.createElement(GitGraphTab, {
		...(props as unknown as GitGraphTabProps),
		workspaceServices: { sessions: ctx.get?.('sessions'), workspaces: ctx.get?.('workspaces') },
		revealPath,
		connection: ctx.get?.('connection') as ConnectionHandleLike | undefined,
		uiWorkspace: ctx.get?.('uiWorkspace') as GitGraphTabProps['uiWorkspace'],
		terminals: ctx.get?.('webTerminals') as GitGraphTabProps['terminals'],
		sidebarRightService: ctx.get?.('sidebarRight') as GitGraphTabProps['sidebarRightService'],
	});
	/** 注册一个侧栏页类型的正文与标题席位。 */
	const registerTab = (key: string, body: (props: Record<string, unknown>) => React.ReactElement, title: (props: Record<string, unknown>) => React.ReactElement): void => {
		ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
			{ name: 'sidebar.right.pane.tab', key },
			body,
		)));
		ctx.effect(() => slots.inject('sidebar.right.pane.tab.title', () => slots.register(
			{ name: 'sidebar.right.pane.tab.title', key },
			title,
		)));
	};
	registerTab(TAB_ID, gitGraphTab, GitGraphTitle);
	registerTab(DIFF_TAB_ID, (props) => React.createElement(GitDiffTabEntry, { ...(props as unknown as GitDiffTabProps), clientContext: ctx }), GitDiffTitle);

	// ── 会话 header 打开入口 ───────────────────────────────────
	ctx.effect(() => installSettingsSection(slots));
	// Agent 工具开关经 configForms 读写宿主 source-control 的 Config；服务缺席时开关区显示说明。
	installConfigFormsSource(() => ctx.get?.('configForms'));
	ctx.effect(() => () => { installConfigFormsSource(undefined); });
	// 自绘设置弹窗经官方 pluginNavigation 跳转到组合包「设置」页签；无权限时服务缺席。
	installPluginNavigationSource(() => ctx.get?.('pluginNavigation'));
	ctx.effect(() => () => { installPluginNavigationSource(undefined); });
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
		const controllers = new Map<string, WorkspaceDirtyController>();
		ctx.effect(() => () => {
			for (const controller of controllers.values()) controller.dispose();
			controllers.clear();
		});
		/** 取一个会话的状态控制器；与席位实例同生命周期。 */
		const controllerOf = (sessionId: string): WorkspaceDirtyController => {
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
				inject: (sessionId: string) => controllerOf(sessionId).face(),
			},
			WorkspaceStatusOption,
		)));
	}
}

/*
 * `remote` 是宿主 Remote 服务；桌面文件命名空间由 remote-keys.ts 按冒号键读取。
 */
export const inject = ['sessions', 'slots', 'sidebarRight', 'sidebarRightTabs', 'remote'];
export { __forgeAdapter } from './diff/forge-adapter.tsx';
/**
 * 合并视图与分段轨道的可测面。
 *
 * 客户端测试跑在 Node 里，而 Node 的类型剥离不处理 TSX/JSX 之外的部分也要走产物，
 * 因此这两份实现从构建产物取，断言的就是页面会跑的那份。
 */
export { MergeView, rowsOfAnalysis } from './diff/merge-view.ts';
/** 变更树的建树与渲染：Node 里的渲染测试要按真实组件挂载，取的就是这两份实现。 */
export { changeRowsOf, nestedRowsOf } from './panel/changes/change-tree.ts';
export { changeTreeNodes, changesStyles } from './panel/changes/changes.ts';
export { CommitGraph, graphStyles } from './graph/index.ts';

export { HunkLane } from './diff/hunk-bar.ts';
export { hunkSlots } from './diff/hunk-lane.ts';
/** 设置分区页签的可测面：按仓库上下文给出可见页签。 */
export { settingsTabItems } from './panel/settings/settings-sections.ts';
/** 模态弹层的可测面：测试经构建产物挂载真实组件，断言 useModalLayer 的调用参数。 */
export { CancelDialog } from './panel/cancel-banner.ts';
export { RefFilterDialog } from './panel/graph/ref-filter-dialog.ts';
export { SettingsPanel } from './panel/settings/settings.ts';
/** 差异正文渲染边界的可测面：测试挂载真实组件，验证抛错说明与重试。 */
export { DiffBodyBoundary } from './diff-tab/git-diff-tab.tsx';