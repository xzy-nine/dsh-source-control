/**
 * 更改分区：提交框 + 变更列表。
 *
 * 只接收已算好的数据与回调，状态与数据加载由面板主体持有。
 */
import React from 'react';
import { t } from '../../i18n.ts';
import {
	Button, Checkbox, IconArchiveOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular,
	IconCloseOutlineRegular, IconSparkleRegular, FileTypeIcon, Menu, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { PublishIcon, TranslateIcon } from '../../ui/ref-icons.ts';
import { ChangeGroup } from '../changes/changes.ts';
import { REPO_OPERATION_TEXT } from '../../../shared/repo-operation.ts';
import type { RepoOperation } from '../../../shared/repo-operation.ts';
import { anyBusy } from '../busy.ts';
import { commitButtonDisabledOf } from '../commit/submit-state.ts';
import type { AiStats, BusyFlags, ChangeActions, CollapsedGroups, ConflictAction, ConflictStages, SectionPhase, Settings, WorkingTreeEntry } from '../../shared/types.ts';
import { ConflictGroup } from '../changes/conflict-group.ts';
import { indexGroupOf } from '../conflicts.ts';
import { absolutePathOf } from '../changes/change-tree.ts';
import { useStuckFolders } from '../../shared/use-stuck-folders.ts';
import type { ChangeMenuDeps } from '../changes/change-menu.ts';
import { WorkspaceEmpty } from './empty-state.ts';
import type { SectionEmptyFields } from './empty-state.ts';
import { refreshButton } from './refresh-button.ts';
import { SectionHead } from './section-head.ts';
import css from '../../css/sections.module.css';
import shared from '../../css/shared.module.css';
import { cx } from '../../css/cx.ts';


export interface ChangesSectionProps extends ChangeActions, SectionEmptyFields {
	readonly entries: readonly WorkingTreeEntry[];
	/** 工作区条目是否已在上限处截断：为 true 时计数只是下限。 */
	readonly entriesTruncated: boolean;
	readonly busy: BusyFlags;
	/** 变更列表那一路的就绪阶段；与提交图分开，快照先回即就绪。 */
	readonly phase: SectionPhase;
	readonly workingTreePath: string | null;
	readonly head: string | null;
	readonly message: string;
	readonly onMessageChange: (message: string) => void;
	readonly amend: boolean;
	readonly onToggleAmend: (checked: boolean) => void;
	/**
	 * 钩子处于激活状态时为 true：此时提交框显示 githook 勾选项。
	 *
	 * 提交钩子与推送钩子任一存在即显示：同一个勾选项同时决定提交与推送是否带 `--no-verify`。
	 */
	readonly hooksActive: boolean;
	/** 该提交与推送是否运行钩子。 */
	readonly runHooks: boolean;
	readonly onToggleRunHooks: (checked: boolean) => void;
	/** 把当前改动存入贮藏。 */
	readonly onStash: () => void;
	/** AI 生成完成且内容以非当前语言为主时，显示翻译按钮。 */
	readonly showTranslate: boolean;
	readonly translateBusy: boolean;
	readonly onTranslate: () => void;
	readonly aiBusy: boolean;
	/** 当前设置所用供应商的显示名称；未配置时为空串。 */
	readonly aiProviderName: string;
	/** 默认模式将使用的辅助模型路由；回退会话模型或目录未加载时为 null。 */
	readonly aiDefaultRoute: { readonly provider: string; readonly model: string } | null;
	/** 当前设置；用于读取所选模型 id。 */
	readonly settings: Settings;
	readonly aiWarning: string;
	readonly aiStats: AiStats | null;
	readonly onAiCommit: () => void;
	/** 打开全局设置并滚动到 AI 提交信息分区。 */
	readonly onOpenAiSettings: () => void;
	readonly showSyncButton: boolean;
	readonly syncBehind: number;
	readonly syncAhead: number;
	readonly onSync: () => void;
	/** 当前分支是纯本地分支（无上游）且无改动时，提交按钮显示为发布。 */
	readonly showPublishButton: boolean;
	readonly onPublish: () => void;
	/** 提交按钮是否可用：有暂存改动，或勾选修补（此时可只改提交信息）。 */
	readonly canSubmit: boolean;
	readonly onSubmit: () => void;
	readonly onRefresh: () => void;
	/** 同步按钮的右键菜单；双向分叉时给出覆盖入口，其余情形为 undefined。 */
	readonly onSyncContextMenu?: ((event: React.MouseEvent<HTMLElement>) => void) | undefined;
	readonly collapsedByGroup: CollapsedGroups;
	readonly groupExpanded: { staged: boolean; unstaged: boolean; conflict: boolean };
	readonly toggleChange: (key: string, path: string) => void;
	readonly toggleGroup: (key: string) => void;
	/** 当前工作树是否有本地排除条目；有才显示查看入口。 */
	readonly hasLocalExclude: boolean;
	/** 查看本地排除的条目。 */
	readonly onShowLocalExclude: () => void;
	/** 未解决的冲突条目数：大于零时提交按钮禁用。 */
	readonly unresolvedConflicts: number;
	/** 各冲突路径的阶段；冲突分组的动作可用性据此判定。 */
	readonly conflictStages: ReadonlyMap<string, ConflictStages>;
	/** 打开冲突文件的差异页。 */
	readonly onOpenConflict: (entry: WorkingTreeEntry) => void;
	/** 执行一个冲突解决动作并给出失败原因。 */
	readonly onResolveConflict: (paths: readonly string[], action: ConflictAction) => void;
	/**
	 * 停在工作区里等待收尾的操作；没有时为 null。
	 *
	 * 非 null 时提交框右侧给出对应的中止入口，提示行说明当前停在哪一步。
	 */
	readonly operation: RepoOperation | null;
	/** 中止一个停下的操作。 */
	readonly onAbortOperation: (operation: RepoOperation) => void;
	/** 工作区快照是否正在后台刷新；标题栏据此给出进行中指示。 */
	readonly refreshing: boolean;
	/** 「上次刷新」文案；为空串时不显示。 */
	readonly lastRefresh: string;
	/** 把文件或文件夹写成 `@` 引用插进对话输入框；不可用时为 undefined。 */
	readonly onAddToChat?: ((path: string, folder: boolean) => void) | undefined;
	/**
	 * 读不到仓库数据时的空态；为 null 时照常渲染提交框与变更列表。
	 *
	 * 非空时提交框与变更列表都不渲染：此时提交、暂存与丢弃都无处落地。
	 */
}

/** 提交框的属性：更改分区属性中与提交信息、AI 与主按钮有关的部分。 */
export type CommitBoxProps = Pick<ChangesSectionProps,
	| 'entries' | 'busy' | 'phase' | 'head' | 'message' | 'onMessageChange' | 'amend' | 'onToggleAmend' | 'settings' | 'aiProviderName' | 'aiDefaultRoute'
	| 'hooksActive' | 'runHooks' | 'onToggleRunHooks' | 'onStash' | 'onAbortOperation'
	| 'showTranslate' | 'translateBusy' | 'onTranslate' | 'aiBusy' | 'aiWarning' | 'aiStats' | 'onAiCommit' | 'onOpenAiSettings'
	| 'showSyncButton' | 'syncBehind' | 'syncAhead' | 'onSync' | 'showPublishButton' | 'onPublish'
	| 'canSubmit' | 'onSubmit' | 'hasLocalExclude' | 'onShowLocalExclude' | 'operation' | 'unresolvedConflicts' | 'onSyncContextMenu'>;

/**
 * 提交框：提交信息、AI 入口与主按钮；只随这些属性重渲染。
 *
 * @param props - 见 {@link CommitBoxProps}。
 * @returns 提交框元素。
 */
function CommitBoxView({
	entries, busy, phase, head, message, onMessageChange, amend, onToggleAmend, hooksActive, runHooks, onToggleRunHooks,
	onStash, onAbortOperation, showTranslate, translateBusy, onTranslate, aiBusy, aiWarning, aiStats, onAiCommit,
	onOpenAiSettings, showSyncButton, syncBehind, syncAhead, onSync, showPublishButton, onPublish, canSubmit, onSubmit,
	hasLocalExclude, onShowLocalExclude, operation, unresolvedConflicts, onSyncContextMenu, settings, aiProviderName, aiDefaultRoute,
}: CommitBoxProps): React.ReactElement {
	const hasDedicatedModel = settings.aiCommitProvider !== '' && settings.aiCommitModel !== '';
	const aiTooltip = hasDedicatedModel
		? t('使用{__p0__}的{__p1__}生成变更内容', { __p0__: aiProviderName || settings.aiCommitProvider, __p1__: settings.aiCommitModel })
		: aiDefaultRoute === null
			? t('使用当前会话模型生成变更内容')
			: t('使用辅助模型生成变更内容');
	/** 停着的合并：此时提交是结束合并的唯一动作，提交框据此放宽信息为空与主按钮的判据。 */
	const merging = operation === 'merge';
	/** AI 生成设置菜单的展开状态；两项都跳到全局设置里的同一分区。 */
	const [aiMenuOpen, setAiMenuOpen] = React.useState(false);
	/** 供读屏播报的 AI 生成状态；区域常驻，只更新文本。 */
	const [aiStatus, setAiStatus] = React.useState('');
	const previousAiBusy = React.useRef(false);
	React.useEffect(() => {
		if (aiBusy) setAiStatus(t('AI 正在生成提交信息'));
		else if (previousAiBusy.current) setAiStatus(t('AI 提交信息生成已结束'));
		previousAiBusy.current = aiBusy;
	}, [aiBusy]);
	/*
	 * 右侧动作组：贮藏固定在最右端，其余按出现顺序追加，不占固定位置。
	 *
	 * 每项只在自己条件成立时追加，因此同时出现时先追加的靠左，缺项不会留下空档。
	 */
	const rightActions: React.ReactNode[] = [];
	if (hasLocalExclude) {
		// 本地排除有内容时给出打开入口：图标取 .gitignore 的文件图标。
		rightActions.push(React.createElement(Button, {
			key: 'local-exclude',
			variant: 'ghost', size: 'sm',
			className: css.stashBtn, onClick: onShowLocalExclude,
			title: t('打开本地排除文件'), 'aria-label': t('本地排除'),
		}, React.createElement(FileTypeIcon, { path: '.gitignore', size: 14 }), t('本地排除')));
	}
	if (showTranslate) {
		// AI 生成的内容不是当前语言时提供翻译：仅图标。
		rightActions.push(React.createElement(Button, {
			key: 'translate',
			variant: 'ghost', size: 'sm', disabled: translateBusy,
			className: css.stashBtn, onClick: onTranslate,
			title: t('把提交信息翻译为当前语言'), 'aria-label': t('翻译'),
		}, React.createElement(TranslateIcon)));
	}
	if (operation !== null) {
		// 入口文案按停在哪一步给出，动作照操作名落到对应的 `--abort`。
		const name = t(REPO_OPERATION_TEXT[operation]);
		rightActions.push(React.createElement(Button, {
			key: 'abort-operation',
			variant: 'ghost', size: 'sm', disabled: busy.commit || busy.history,
			className: css.abortMergeBtn, onClick: () => { onAbortOperation(operation); },
			title: t(`中止当前{__p0__}，恢复到{__p1__}前的状态`, { __p0__: name, __p1__: name }), 'aria-label': t(`取消{__p0__}`, { __p0__: name }),
		}, React.createElement(IconCloseOutlineRegular, { size: 14 }), t(`取消{__p0__}`, { __p0__: name })));
	}
	rightActions.push(React.createElement(Button, {
		key: 'stash',
		variant: 'ghost', size: 'sm', disabled: busy.commit || entries.length === 0,
		className: css.stashBtn, onClick: onStash, title: t('把当前改动存入贮藏'),
	}, React.createElement(IconArchiveOutlineRegular, { size: 14 }), t('贮藏')));
	return React.createElement(
		'div',
		{ className: css.commitBox },
			React.createElement('span', { className: css.srOnly, role: 'status', 'aria-live': 'polite' }, aiStatus),
			(aiBusy || anyBusy(busy) || phase === 'loading') && React.createElement('div', {
				className: css.aiLoadingBar, role: 'progressbar', 'aria-label': t('正在执行'),
			}),
		React.createElement('div', { className: css.commitInputWrap },
			React.createElement('textarea', {
				className: css.commitInput,
				placeholder: aiBusy ? t('AI 正在生成…') : t('提交变更内容(Ctrl+Enter 在 {head} 提交)', { head: head ?? 'master' }),
				value: message,
				disabled: aiBusy,
				onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => { onMessageChange(event.currentTarget.value); },
				onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
					if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
						event.preventDefault();
						onSubmit();
					}
				},
			}),
			React.createElement('div', { className: css.commitInputActions },
				React.createElement('button', {
					type: 'button', className: cx(css.commitInputBtn, aiBusy && css.isBusy), title: aiTooltip,
					disabled: aiBusy || busy.commit,
					onClick: onAiCommit,
				}, React.createElement(IconSparkleRegular, { size: 14 })),
				React.createElement(Menu, {
					open: aiMenuOpen,
					align: 'end', side: 'bottom', dense: true, portal: true, autoFocus: true,
					onClose: () => { setAiMenuOpen(false); },
					items: [
						{ id: 'rules', label: t('配置自定义规则') },
						{ id: 'model', label: t('选择生成模型') },
					],
					onSelect: () => {
						setAiMenuOpen(false);
						onOpenAiSettings();
					},
					anchor: React.createElement('button', {
						type: 'button', className: css.commitInputBtn, title: t('AI 生成设置'),
						'aria-haspopup': 'menu', 'aria-expanded': aiMenuOpen, 'aria-label': t('AI 生成设置'),
						onClick: () => { setAiMenuOpen((value) => !value); },
					}, React.createElement(IconChevronDownOutlineRegular, { size: 14 })),
				}),
			),
		),
		aiWarning !== '' && React.createElement('div', { className: css.commitAiWarning }, aiWarning),
		/*
		 * 冲突提示优先于操作提示：各操作停下时都会有未解决条目，只留一条说明就不必并列。
		 * 冲突清零后回到当前停在哪一步那条说明。
		 */
		unresolvedConflicts > 0
			? React.createElement('div', { className: css.mergeHint }, t('还有 {count} 个冲突未解决：解决后才能提交。', { count: unresolvedConflicts }))
			: merging
				? React.createElement('div', { className: css.mergeHint }, t('合并中：提交即结束合并，提交信息留空时沿用 git 生成的合并信息。'))
				: operation !== null && React.createElement('div', { className: css.mergeHint },
					t(`{__p0__}中：解决冲突并提交后由 git 接着走下一步；右侧可中止这一步。`, { __p0__: REPO_OPERATION_TEXT[operation] })),
		aiStats !== null && React.createElement('div', { className: css.commitAiStats },
			String(aiStats.tps) + ' tok/s',
			t(" · 输入 ") + String(aiStats.inputTokens),
			t(" · 输出 ") + String(aiStats.outputTokens),
			t(" · 缓存读 ") + String(aiStats.cacheReadTokens),
			t(" · 缓存写 ") + String(aiStats.cacheWriteTokens),
			' · ' + aiStats.elapsed + '+' + aiStats.ttft,
		),
		React.createElement('div', { className: css.commitActionsRow },
			React.createElement('span', { className: css.commitActionsLeft },
				React.createElement(Checkbox, { checked: amend, onChange: onToggleAmend, label: t('修补上一次提交') }),
				// 一个勾选项同时管提交与推送：主按钮无论落在提交、同步还是发布上，它都在同一处。
				hooksActive && React.createElement('span', { className: css.githookSlot },
					React.createElement(Checkbox, {
						checked: runHooks, onChange: onToggleRunHooks,
						label: 'githook', title: t('取消后本次提交与推送跳过 pre-commit / pre-push 等钩子（--no-verify），下次恢复'),
					}),
				),
			),
			React.createElement('span', { className: css.commitActionsRight }, ...rightActions),
		),
		showSyncButton
			? React.createElement(Button, {
				variant: 'primary', size: 'sm', disabled: busy.network || busy.history,
				onClick: onSync, onContextMenu: onSyncContextMenu,
			}, t('同步更改'),
				syncBehind > 0 && React.createElement('span', null, ' ↓' + String(syncBehind)),
				syncAhead > 0 && React.createElement('span', null, ' ↑' + String(syncAhead)),
			)
			: showPublishButton
				? React.createElement(Button, {
					variant: 'primary', size: 'sm', disabled: busy.network,
					title: t('把当前分支推送到远程并建立跟踪'),
					onClick: onPublish,
				}, React.createElement(PublishIcon), t('发布'))
				: React.createElement(Button, {
					variant: 'primary', size: 'sm',
					disabled: commitButtonDisabledOf({ busy: busy.commit, canSubmit, messageEmpty: message.trim() === '', merging }),
					onClick: onSubmit,
				}, React.createElement(IconCheckOutlineRegular, { size: 15 }), t('提交 Ctrl+Enter')),
	);
}

const CommitBox = React.memo(CommitBoxView);

/**
 * 更改分区：标题栏 + 提交框 + 变更列表。
 *
 * 提交框与变更列表是两个独立子树：输入提交信息只重渲染提交框，条目与折叠状态变化只重渲染列表。
 *
 * @param props - 见 {@link ChangesSectionProps}。
 * @returns 分区元素。
 */
export function ChangesSection(props: ChangesSectionProps): React.ReactElement {
	const { entries, busy, phase, refreshing, lastRefresh, onRefresh, empty, emptyBusy, onEmptyAction } = props;
	// 变更列表的滚动容器：吸顶显隐按它的上沿判定。
	const scrollRef = React.useRef<HTMLDivElement | null>(null);
	/** 行集合签名：条目或折叠状态变化后重新挂上判定。 */
	const stuckSignature = React.useMemo(
		() => `${String(entries.length)}|${[...props.collapsedByGroup.staged, ...props.collapsedByGroup.unstaged, ...props.collapsedByGroup.conflict].sort().join(',')}|${String(props.groupExpanded.staged)}|${String(props.groupExpanded.unstaged)}|${String(props.groupExpanded.conflict)}`,
		[entries.length, props.collapsedByGroup, props.groupExpanded],
	);
	useStuckFolders(scrollRef, stuckSignature);
	return React.createElement(
		'div',
		{ className: cx(css.sec, css.workspace) },
		React.createElement(SectionHead, {
			title: t('更改'),
			open: true,
			refreshing,
			lastRefresh,
			actions: refreshButton(busy.read, refreshing, lastRefresh, onRefresh),
		}),
		React.createElement(
			'div',
			{ className: css.workspaceBody },
			// 空态整体取代提交框与变更列表：没有仓库时这两个控件无处落地。
			empty !== null
				? React.createElement(WorkspaceEmpty, { empty, busy: emptyBusy, onAction: onEmptyAction, fill: true })
				: React.createElement(React.Fragment, null,
					React.createElement(CommitBox, {
				entries, busy, phase,
				head: props.head, message: props.message, onMessageChange: props.onMessageChange,
				amend: props.amend, onToggleAmend: props.onToggleAmend,
				hooksActive: props.hooksActive, runHooks: props.runHooks, onToggleRunHooks: props.onToggleRunHooks,
				onStash: props.onStash, onAbortOperation: props.onAbortOperation,
				showTranslate: props.showTranslate, translateBusy: props.translateBusy, onTranslate: props.onTranslate,
				aiBusy: props.aiBusy, aiWarning: props.aiWarning, aiStats: props.aiStats, onAiCommit: props.onAiCommit,
				onOpenAiSettings: props.onOpenAiSettings,
				showSyncButton: props.showSyncButton, syncBehind: props.syncBehind, syncAhead: props.syncAhead, onSync: props.onSync,
				showPublishButton: props.showPublishButton, onPublish: props.onPublish,
				canSubmit: props.canSubmit, onSubmit: props.onSubmit,
				hasLocalExclude: props.hasLocalExclude, onShowLocalExclude: props.onShowLocalExclude,
				operation: props.operation, onSyncContextMenu: props.onSyncContextMenu,
				unresolvedConflicts: props.unresolvedConflicts, settings: props.settings, aiProviderName: props.aiProviderName,
				aiDefaultRoute: props.aiDefaultRoute ?? null,
				}),
				// 提交框与两个分组分开：提交框固定，只有变更列表滚动。
				React.createElement(
					'div',
					{ className: css.changesScroll, ref: scrollRef },
					/*
					 * 加载占位：切换仓库时条目已清空，快照返回前显示占位，避免空白一片。
					 * 有条目时不显示——刷新期间保留旧数据正是 reconcile 模式的目的。
					 */
					phase === 'loading' && entries.length === 0
						&& React.createElement('div', { className: shared.hint, style: { padding: '12px 10px' } }, t('正在读取工作区…')),
					React.createElement(ChangeLists, props),
				),
			),
		),
	);
}

/** 变更分组列表的属性：更改分区属性中与变更列表有关的部分。 */
export type ChangeListsProps = Pick<ChangesSectionProps,
	| 'entries' | 'entriesTruncated' | 'busy' | 'workingTreePath' | 'collapsedByGroup' | 'groupExpanded'
	| 'toggleChange' | 'toggleGroup' | 'run' | 'stagePaths' | 'unstagePaths' | 'discardPaths'
	| 'openDiff' | 'onAddToGitignore' | 'onAddToLocalExclude' | 'onAddToChat'
	| 'resolveConflict' | 'conflictStages' | 'onOpenConflict' | 'onResolveConflict'>;

/**
 * 变更分组列表：两个分组的折叠状态与条目。
 *
 * @param props - 见 {@link ChangeListsProps}。
 * @returns 两个分组元素。
 */
function ChangeListsView({
	entries, entriesTruncated, busy, workingTreePath, collapsedByGroup, groupExpanded, toggleChange, toggleGroup, run,
	stagePaths, unstagePaths, discardPaths, openDiff, onAddToGitignore, onAddToLocalExclude, onAddToChat,
	resolveConflict, conflictStages, onOpenConflict, onResolveConflict,
}: ChangeListsProps): React.ReactElement {
	/** 「插入对话引用」可用时给出回调；宿主未提供输入框时不出现该入口。 */
	const addToChat = React.useCallback((path: string, folder: boolean): void => {
		onAddToChat?.(path, folder);
	}, [onAddToChat]);
	// 已暂存一侧有条目时，未暂存分组即使为空也显示：折叠标题上的分组菜单仍需可达。
	const forceShow = React.useMemo(() => entries.some(indexGroupOf), [entries]);
	const toggleStaged = React.useCallback(() => { toggleGroup('staged'); }, [toggleGroup]);
	const toggleUnstaged = React.useCallback(() => { toggleGroup('unstaged'); }, [toggleGroup]);
	const toggleConflict = React.useCallback(() => { toggleGroup('conflict'); }, [toggleGroup]);
	/** 暂存与未暂存两个分组共用的属性：两者只差分组键、折叠状态与强制显示。 */
	const groupFields = {
		truncated: entriesTruncated, entries, busy: busy.commit, workingTreePath: workingTreePath as string, toggleChange,
		run, stagePaths, unstagePaths, discardPaths, openDiff,
		onAddToGitignore, onAddToLocalExclude, onAddToChat: addToChat, resolveConflict,
	};
	/**
	 * 冲突行的右键菜单依赖面。
	 *
	 * 冲突分组不走暂存与丢弃（两者对未合并路径都失败），因此这份依赖面只提供解决入口；
	 * 打开文件、复制路径与忽略规则照常。菜单按阶段判定动作可用性。
	 */
	const conflictMenu = React.useMemo<ChangeMenuDeps>(() => ({
		busy: busy.commit,
		staged: false,
		truncated: entriesTruncated,
		onStage: () => { /* 冲突条目不能直接暂存 */ },
		onUnstage: () => { /* 冲突条目不能取消暂存 */ },
		onStageAll: () => { /* 冲突条目不能直接暂存 */ },
		onUnstageAll: () => { /* 冲突条目不能取消暂存 */ },
		onDiscard: () => { /* 丢弃对未合并路径不成立 */ },
		onDiscardFolder: () => { /* 丢弃对未合并路径不成立 */ },
		onDiscardGroup: () => { /* 丢弃对未合并路径不成立 */ },
		onOpenFile: (entry) => { onOpenConflict(entry); },
		onAddToGitignore,
		onAddToLocalExclude,
		// 菜单里的路径相对仓库根；复制时给出绝对路径。
		onCopyPath: (path) => { void writeClipboard(absolutePathOf(workingTreePath as string, path)); },
		onAddToChat: addToChat,
		conflictStages,
		onResolveConflict: (paths, action) => {
			if (workingTreePath !== null) void resolveConflict(workingTreePath, paths, action);
		},
	}), [busy, entriesTruncated, onOpenConflict, onAddToGitignore, onAddToLocalExclude, addToChat, workingTreePath, conflictStages, resolveConflict]);
	return React.createElement(
		React.Fragment,
		null,
		React.createElement(ConflictGroup, {
			entries, busy: busy.commit,
			groupKey: 'conflict', collapsed: collapsedByGroup.conflict, toggleChange,
			open: groupExpanded.conflict, onToggleGroup: toggleConflict, stagesByPath: conflictStages, onOpen: onOpenConflict,
			onResolve: onResolveConflict,
			run, stagePaths, unstagePaths, discardPaths, openDiff,
			onAddToGitignore, onAddToLocalExclude, resolveConflict, menu: conflictMenu, onAddToChat: addToChat,
		}),
		React.createElement(ChangeGroup, {
			...groupFields, staged: true, groupKey: 'staged', collapsed: collapsedByGroup.staged,
			open: groupExpanded.staged, onToggleGroup: toggleStaged,
		}),
		React.createElement(ChangeGroup, {
			...groupFields, staged: false, groupKey: 'unstaged', collapsed: collapsedByGroup.unstaged,
			open: groupExpanded.unstaged, onToggleGroup: toggleUnstaged,
			forceShow,
		}),
	);
}

const ChangeLists = React.memo(ChangeListsView);
