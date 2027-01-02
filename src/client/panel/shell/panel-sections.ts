/**
 * 面板的分区组装：把存储库、更改与图形三个分区按状态拼成侧栏页。
 *
 * 只接收面板已算好的数据与回调；状态持有与数据加载留在 `../index.ts`。
 */
import React from 'react';
import { PLUGIN_VERSION } from '../../version.ts';
import { RefFilterDialog } from '../graph/ref-filter-dialog.ts';
import { ChangesSection } from '../sections/changes.ts';
import { GraphSection } from '../sections/graph.ts';
import { RepoSection } from '../sections/repo.ts';
import { SettingsPanel } from '../settings/settings.ts';
import { openPluginSettings } from '../settings/settings-ai.ts';
import { CancelDialog, CancelRow } from '../cancel-banner.ts';
import { DEFAULT_REF_FILTER } from '../graph/refs.ts';
import { MotionRoot } from '../../ui/motion.ts';
import { WorkspaceEmpty as WorkspaceEmptyView } from '../sections/empty-state.ts';
import type { ScrollToRowRequest } from '../../graph/use-graph-windowing.ts';
import type { CancellableEntry } from '../busy.ts';
import type { RefFilter } from '../graph/refs.ts';
import type { RepoMenuDeps } from '../repo-tree/repo-menu.ts';
import type { PanelStateAccess } from '../panel-state-access.ts';
import type { CommitComposer } from '../commit/use-commit-composer.ts';
import type { PanelStore } from './use-panel-store.ts';
import type { ChangesSectionProps } from '../sections/changes.ts';
import type { GraphSectionProps } from '../sections/graph.ts';
import type { RepoSectionProps } from '../sections/repo.ts';
import type { RemoteSync } from '../use-remote-sync.ts';
import type { RepoCommands } from '../use-repo-commands.ts';
import type { WorkspaceEmpty } from '../repo-tree/workspace-empty.ts';
import type {
	BackgroundFlags, BusyFlags, CommitCacheMaps, ConflictAction, ConflictReport, ConflictStages,
	DiscardReport, PanelRun, RefItem, RepoNode, RepoOperation, RepoSync, WorkingTreeEntry,
} from '../../shared/types.ts';
import css from '../../css/panel.module.css';

/** 面板分区组装的负载：面板已算好的数据、回调与 UI 开关状态。 */
export interface PanelSectionsPayload extends PanelStateAccess, CommitCacheMaps,
	Pick<PanelStore, 'settings' | 'setSettings' | 'settingsOpen' | 'setSettingsOpen' | 'settingsTab' | 'settingsAnchor' | 'layout' | 'graphScrollRef'>,
	Pick<RepoSectionProps, 'treeStatus' | 'treeNote' | 'visibleRows' | 'selectedId' | 'expandedIds' | 'syncById' | 'folderGroups' | 'onFolderToggle'>,
	Pick<ChangesSectionProps, 'collapsedByGroup' | 'groupExpanded' | 'toggleChange' | 'toggleGroup' | 'stagePaths' | 'unstagePaths' | 'openDiff'> {
	readonly repoNodes: RepoNode[];
	readonly selectedNode: RepoNode | null;
	readonly selectNodeAndReset: (node: RepoNode) => void;
	readonly toggleNode: (node: RepoNode) => void;
	readonly toggleFolder: (folder: string, id: string) => void;
	readonly rescan: () => void;
	readonly refreshTree: () => void;
	readonly rescanTree: () => void;
	readonly treeRefreshing: boolean;
	readonly workingTreePath: string | null;
	readonly selectedSync: RepoSync;
	readonly headCommitHash: string | null;
	readonly busyFlags: BusyFlags;
	readonly composer: CommitComposer;
	readonly remoteSync: RemoteSync;
	readonly repoCommands: RepoCommands;
	readonly handleCancelOperation: (cancelKey: string) => void;
	readonly cancelDialogDismissed: string | null;
	readonly setCancelDialogDismissed: React.Dispatch<React.SetStateAction<string | null>>;
	readonly showSyncButton: boolean;
	readonly showPublishButton: boolean;
	readonly refreshAll: () => void;
	readonly overwriteChoicesAvailable: boolean;
	readonly loadMoreCommits: () => void;
	readonly handleContextMenu: GraphSectionProps['onContextMenu'];
	readonly resolveConflictCommand: (repo: string, paths: readonly string[], action: ConflictAction) => Promise<ConflictReport>;
	readonly handleResolveConflict: (paths: readonly string[], action: ConflictAction) => void;
	readonly unresolvedConflicts: number;
	readonly conflictStages: ReadonlyMap<string, ConflictStages>;
	readonly handleOpenConflict: (entry: WorkingTreeEntry) => void;
	readonly handleDiscardPaths: (cwd: string, paths: readonly string[], untracked: boolean) => Promise<DiscardReport>;
	readonly onInsertText?: ((text: string) => boolean) | undefined;
	readonly handleAddToChat: (path: string, folder: boolean) => void;
	readonly handleAbortOperation: (operation: RepoOperation) => void;
	readonly backgroundFlags: BackgroundFlags;
	readonly lastRefreshText: string;
	readonly workspaceEmpty: WorkspaceEmpty | null;
	readonly emptyActionBusy: boolean;
	readonly runEmptyAction: (empty: { readonly actionKind: string; readonly path: string }) => void;
	readonly scrollTo: ScrollToRowRequest | null;
	readonly syncMarkers: { ahead: Set<string>; behind: Set<string>; baseHash: string | null; localTip: string | null; remoteTip: string | null };
	readonly translatingHash: string | null;
	readonly translateReady: boolean;
	readonly translateCommit: (hash: string, text: string) => void;
	readonly cancelTranslateCommit: (hash: string) => void;
	readonly graphTranslated: boolean;
	readonly graphTranslating: { done: number; total: number } | null;
	readonly translateCommits: (items: readonly { hash: string; text: string }[]) => void;
	readonly cancelTranslateCommits: () => void;
	readonly toggleCommit: (hash: string, additive?: boolean) => void;
	readonly hoverCommit: (hash: string | null) => void;
	readonly openFilterDialog: () => void;
	readonly filterSummary: string;
	readonly goToHead: () => void;
	readonly fetchAll: () => void;
	readonly dateFmt: (seconds: number) => string;
	readonly dateDetail: (seconds: number) => string;
	readonly issueLinking: unknown;
	readonly blockingCancellable: CancellableEntry | null;
	readonly handleStash: () => void;
	readonly filterOpen: boolean;
	readonly setFilterOpen: React.Dispatch<React.SetStateAction<boolean>>;
	readonly dialogRefs: RefItem[];
	readonly checkedIds: Set<string>;
	readonly filterSearch: string;
	readonly setFilterSearch: React.Dispatch<React.SetStateAction<string>>;
	readonly patchFilter: (next: RefFilter) => void;
	readonly refFilter: RefFilter;
	readonly run: PanelRun;
	readonly refresh: (mode?: 'full' | 'reconcile', options?: { fresh?: boolean }) => Promise<void>;
	readonly setSelectedId: React.Dispatch<React.SetStateAction<string | null>>;
	readonly openLogFile: (path: string) => void;
	readonly onRevealPath?: ((path: string) => void | Promise<unknown>) | undefined;
	readonly openRepoMenu: (deps: RepoMenuDeps, node: RepoNode, event: React.MouseEvent<HTMLElement>) => void;
	readonly openRepoBranchMenu: (deps: RepoMenuDeps, node: RepoNode, event: React.MouseEvent<HTMLElement>) => void;
	readonly openSettingsPanel: () => void;
	readonly openFeedbackPanel: () => void;
	readonly openAiSettings: () => void;
}

/**
 * 面板的分区组装。
 *
 * @param payload - 面板已算好的数据、回调与 UI 开关状态。
 * @returns 侧栏页元素。
 */
export function PanelSections(payload: PanelSectionsPayload): React.ReactElement {
	const {
		state,
		setState,
		settings,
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
		graphScrollRef,
	} = payload;

	/** 仓库区之后的内容：没有仓库时只渲染一块面板级空态，取代更改区与图形区。 */
	const repoBody = workspaceEmpty !== null
		? React.createElement(WorkspaceEmptyView, {
			empty: workspaceEmpty, busy: emptyActionBusy,
			onAction: () => { runEmptyAction(workspaceEmpty); },
		})
		: React.createElement(React.Fragment, null,
			// ── 更改 ──────────────────────────────────────────────
			React.createElement(ChangesSection, {
				entries: state.entries, entriesTruncated: state.entriesTruncated, busy: busyFlags, phase: state.entriesPhase,
				workingTreePath, head: state.head,
				message: composer.message, onMessageChange: composer.setMessage, amend: composer.amend, onToggleAmend: composer.toggleAmend, onStash: handleStash,
				// 任一类钩子存在即显示：同一个勾选项同时决定提交与推送是否带 --no-verify。
				hooksActive: composer.hooksActive, runHooks: composer.runHooks, onToggleRunHooks: composer.setRunHooks,
				showTranslate: composer.showTranslate, translateBusy: composer.translateBusy, onTranslate: composer.handleTranslate,
				aiBusy: composer.aiBusy, aiWarning: composer.aiWarning, aiStats: composer.aiStats, onAiCommit: composer.handleAiCommit,
				onOpenAiSettings: openAiSettings,
				showSyncButton,
				syncBehind: state.behind,
				syncAhead: state.ahead,
				onSync: remoteSync.handleSync,
				showPublishButton, onPublish: remoteSync.handlePublish,
				canSubmit: composer.canSubmit, onSubmit: composer.submit, onRefresh: refreshAll,
				onSyncContextMenu: overwriteChoicesAvailable ? remoteSync.handleSyncContextMenu : undefined,
				collapsedByGroup, groupExpanded, toggleChange, toggleGroup, run,
				resolveConflict: (repo: string, paths: readonly string[], action: ConflictAction) => resolveConflictCommand(repo, paths, action),
				onResolveConflict: handleResolveConflict,
				unresolvedConflicts: unresolvedConflicts,
				conflictStages,
				onOpenConflict: handleOpenConflict,
				stagePaths, unstagePaths, discardPaths: handleDiscardPaths, openDiff,
				onAddToGitignore: repoCommands.handleAddToGitignore, onAddToLocalExclude: repoCommands.handleAddToLocalExclude,
				onAddToChat: onInsertText === undefined ? undefined : handleAddToChat,
				hasLocalExclude: (repoCommands.localExclude?.entries.length ?? 0) > 0, onShowLocalExclude: repoCommands.handleShowLocalExclude,
				operation: state.operation, onAbortOperation: handleAbortOperation,
				refreshing: backgroundFlags.entries, lastRefresh: lastRefreshText,
			}),
			// ── 图形 ────────────────────────────────────────────────
			React.createElement(GraphSection, {
				open: layout.graphSecOpen, height: layout.graphHeight, busy: busyFlags, phase: state.phase,
				commitCount: state.commits.length, selectedNode, graphScrollRef,
				commits: state.commits,
				head: state.head, selectedHash: state.selectedHash, remotes: state.remotes, scrollTo,
				localTip: syncMarkers.localTip, remoteTip: syncMarkers.remoteTip, baseTip: syncMarkers.baseHash,
				upstream: state.upstream,
				moreCommitsAvailable: state.more, statsByHash, messageByHash, containingRemotesByHash,
				translatedByHash, translatedFromByHash, translatingHash, translateReady, onTranslateCommit: translateCommit,
				onCancelTranslateCommit: cancelTranslateCommit,
				graphTranslated, graphTranslating,
				onTranslateVisible: translateCommits, onCancelTranslate: cancelTranslateCommits,
				detail: state.detail, detailCollapsed: collapsedByGroup.detail, settings,
				onToggleSection: layout.toggleGraphSec,
				onToggleChange: toggleChange,
				onOpenDiff: openDiff,
				onToggleCommit: toggleCommit,
				// 触底追加一个窗口：宿主按 offset 返回下一段，客户端不持有完整历史。
				onLoadMore: loadMoreCommits,
				onContextMenu: handleContextMenu,
				onHoverCommit: hoverCommit,
				onOpenFilter: openFilterDialog,
				filterSummary,
				filterActive: refFilter.mode !== 'all',
				onGoToHead: goToHead,
				onFetch: fetchAll,
				onRefresh: refreshAll,
				onResizeStart: layout.startGraphResize,
				formatDate: dateFmt, formatDetail: dateDetail,
				issueLinking,
				refreshing: backgroundFlags.graph, lastRefresh: lastRefreshText,
			}),
		);
	
	return React.createElement(MotionRoot, null,
		React.createElement('div', { className: css.root },

		React.createElement(SettingsPanel, {
			open: settingsOpen, onClose: () => { setSettingsOpen(false); }, initialTab: settingsTab,
		scrollTo: settingsAnchor?.id ?? null, scrollSerial: settingsAnchor?.serial ?? 0,
			cwd: workingTreePath, pluginVersion: PLUGIN_VERSION,
			onOpenFile: openLogFile, onRevealPath,
			settings, onChange: repoCommands.changeSettings, remotes: state.remotes, onDeleteRemote: repoCommands.deleteRemoteByName,
			onAddRemote: repoCommands.handleAddRemote, onEditRemote: repoCommands.handleEditRemote, onExportConfig: repoCommands.handleExportConfig,
			onCheckSsh: remoteSync.handleCheckSsh,
			userDetails: repoCommands.userDetails, onEditUserDetails: repoCommands.handleEditUserDetails, onDeleteUserDetails: repoCommands.handleDeleteUserDetails,
			onOpenPluginSettings: () => { setSettingsOpen(false); openPluginSettings(); },
		}),

		filterOpen && React.createElement(RefFilterDialog, {
			refs: dialogRefs,
			selected: checkedIds, search: filterSearch,
			onSearch: setFilterSearch,
			/*
			 * 勾选一处即转为手选：从当前生效集合出发增删；集合清空时回退自动
			 * （VS Code 的手选没有「空集合」状态）。
			 */
			onToggle: (id: string) => {
				const next = new Set(checkedIds);
				if (next.has(id)) next.delete(id);
				else next.add(id);
				const ids = dialogRefs.filter((ref) => next.has(ref.id)).map((ref) => ref.id);
				patchFilter(ids.length === 0 ? DEFAULT_REF_FILTER : { mode: 'manual', ids });
			},
			onSelectAll: (checked: boolean) => { patchFilter(checked ? { mode: 'all', ids: [] } : DEFAULT_REF_FILTER); },
			// 勾选态一律由模式决定，不看勾选内容反推：模式是唯一事实来源。
			allChecked: refFilter.mode === 'all',
			autoChecked: refFilter.mode === 'auto',
			// 「自动」与「全部」互斥：取消其中一个即落到另一个，不留未选状态。
			onToggleAuto: (checked: boolean) => { patchFilter(checked ? DEFAULT_REF_FILTER : { mode: 'all', ids: [] }); },
			onClose: () => { setFilterOpen(false); },
		}),

		// ── 存储库 ──────────────────────────────────────────────
		React.createElement(RepoSection, {
			open: layout.repoSecOpen, height: layout.repoHeight, busy: busyFlags,
			treeStatus, treeNote, visibleRows, nodes: repoNodes, selectedId, expandedIds, syncById,
			/*
			 * 选中行用快照值；但快照属于**已加载的那个仓库**，选中节点不是它时不得借用。
			 *
			 * 未检出的子模块没有可读数据，取数目标为 null，快照仍是上一个仓库的；照搬会让该行显示
			 * 父仓库的分支。
			 */
			selectedSync: selectedNode === null || workingTreePath !== selectedNode.path ? null : selectedSync,
			loadedPath: workingTreePath,
			headHash: headCommitHash,
			onToggleSection: layout.toggleRepoSec,
			onOpenSettings: openSettingsPanel,
			onOpenFeedback: openFeedbackPanel,
			onClone: repoCommands.handleClone, cloneBusy: repoCommands.cloneBusy,
			refreshing: treeRefreshing, onRescanTree: rescanTree,
			folderGroups,
			onSelect: selectNodeAndReset,
			onToggle: toggleNode,
			onFolderToggle: toggleFolder,
			onMoreActions: (node, event) => { openRepoMenu({ workingTreePath, state, settings, pushHookActive: composer.hooksState.push, runHooks: composer.runHooks, setRunHooks: composer.setRunHooks, setState, selectNodeAndReset, setSelectedId, run, refresh, rescan, refreshTree, pushCurrentBranch: remoteSync.pushCurrentBranch }, node, event); },
			onBranchClick: (node, event) => { openRepoBranchMenu({ workingTreePath, state, settings, pushHookActive: composer.hooksState.push, runHooks: composer.runHooks, setRunHooks: composer.setRunHooks, setState, selectNodeAndReset, setSelectedId, run, refresh, rescan, refreshTree, pushCurrentBranch: remoteSync.pushCurrentBranch }, node, event); },
			onResizeStart: layout.startRepoResize,
		}),

		// ── 可停止操作的行内入口（非阻塞型）──────────────
		React.createElement(CancelRow, {
			busy: state.busy, onCancel: handleCancelOperation,
			// 弹窗被「继续等待」收起时改由行内入口承载，停止入口始终可见。
			extraRowKeys: cancelDialogDismissed === null ? [] : [cancelDialogDismissed],
		}),

		// ── 更改与图形：空态只渲染一块，取代两个分区 ──────────────
		repoBody,

		// ── 阻塞型可停止操作的弹窗：只覆盖插件面板，不干预 DSH 本体 ──
		blockingCancellable !== null && cancelDialogDismissed !== blockingCancellable.cancelKey
			? React.createElement(CancelDialog, {
				busy: state.busy, onCancel: handleCancelOperation,
				onClose: () => { setCancelDialogDismissed(blockingCancellable.cancelKey); },
			})
			: null,
		),
	);
}
