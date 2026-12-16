/**
 * 源代码管理设置面板：按页签组装各分区。
 *
 * 全局分区覆盖提交图、引用标签与日期格式；仓库分区覆盖用户身份、远程仓库、
 * Issue Linking 与仓库配置导出。
 */
import React from 'react';
import { Button, SegmentedTabs, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { FeedbackTab } from './feedback.ts';
import { DebugTab } from './debug.ts';
import type { SshStatusInfo } from '../api/index.ts';
import type { Remote, Settings } from '../shared/types.ts';
import { DATE_FORMAT_TYPE, ORDERING } from './settings-model.ts';
import {
	AUTO_FETCH_PERIOD_SECONDS_MAX, AUTO_FETCH_PERIOD_SECONDS_MIN, CLEANUP_PERIOD_SECONDS_MAX, CLEANUP_PERIOD_SECONDS_MIN,
	FALLBACK_POLL_SECONDS_MAX, FALLBACK_POLL_SECONDS_MIN,
} from './change-events.ts';
import {
	NumberRow, Section, SelectRow, ToggleRow,
} from './settings-rows.ts';
import { AiModelConfigSection, type AiModelCatalogRead } from './settings-ai.ts';
import { RemoteConfigSection } from './settings-remote.ts';
import { IssueLinkingForm, UserDetailsForm } from './settings-details.ts';
import type { SettingsTab, UserDetails } from './settings-types.ts';
import css from '../css/settings.module.css';
import { t } from '../i18n.ts';
import { useModalFocus } from '../ui/modal-focus.ts';

export { ORDERING, DATE_FORMAT_TYPE, REMOTE_PROTOCOLS, defaultSettings, loadSettings, saveSettings, formatDate } from './settings-model.ts';

/**
 * 构造一行开关设置。
 *
 * @param label - 文案键。
 * @param checked - 当前值。
 * @param onChange - 变更回调。
 * @returns 设置行元素。
 */
function toggleRow(label: string, checked: boolean, onChange: (value: boolean) => void): React.ReactElement {
	return React.createElement(ToggleRow, { label: t(label), checked, onChange });
}


export type { UserDetails, SettingsTab } from './settings-types.ts';

/** 页签对应的面板 id。 */
const PANEL_ID_OF: Readonly<Record<SettingsTab, string>> = {
	repo: 'ggg-set-panel-repo',
	global: 'ggg-set-panel-global',
	feedback: 'ggg-set-panel-feedback',
	debug: 'ggg-set-panel-debug',
};

/**
 * 打开外部目标的两个可选入口；由宿主能力面提供，未装载时两者都为 undefined。
 */
export interface ExternalOpenHandlers {
	/** 按绝对路径打开一个文件（复用更改区的文件打开接线）。 */
	readonly onOpenFile?: ((path: string) => void) | undefined;
	/** 在系统文件管理器中定位一个路径；返回的 promise 用于排定打开顺序。 */
	readonly onRevealPath?: ((path: string) => void | Promise<unknown>) | undefined;
}

/** 设置面板属性。 */
export interface SettingsPanelProps extends ExternalOpenHandlers {
	readonly open: boolean;
	readonly onClose: () => void;
	readonly settings: Settings;
	readonly onChange: (next: Settings) => void;
	readonly remotes: readonly Remote[];
	readonly onDeleteRemote: (name: string) => void;
	readonly onAddRemote?: (name: string, url: string, pushUrl: string | null) => void;
	readonly onEditRemote?: (nameOld: string, nameNew: string, urlOld: string | null, urlNew: string | null, pushUrlOld: string | null, pushUrlNew: string | null) => void;
	/**
	 * 读取本地 SSH 状态；sshUrl 为该主机的 SSH 远程地址（可省略），refresh 为 true 时忽略宿主缓存，
	 * 返回 null 表示检测失败。
	 */
	readonly onCheckSsh?: (host: string, sshUrl: string, refresh?: boolean) => Promise<SshStatusInfo | null>;
	readonly onExportConfig?: () => void;
	readonly userDetails: UserDetails | null;
	/** 模型目录读取结果；面板统一读取一次，模型设置与 AI 提交悬浮提示共用。 */
	readonly aiModelRead?: AiModelCatalogRead | null | undefined;
	readonly onEditUserDetails: (name: string, email: string, location: string, deleteLocalName: boolean, deleteLocalEmail: boolean) => void;
	readonly onDeleteUserDetails: (delName: boolean, delEmail: boolean, location: string) => void;
	/** 当前会话工作区路径；反馈页签据此提交 gh 命令。 */
	readonly cwd?: string | null;
	/** 插件版本，写进反馈正文。 */
	readonly pluginVersion?: string;
	/** 打开设置时直接落在反馈页签。 */
	readonly initialTab?: SettingsTab;
	/** 打开后滚动到的分区锚点；换页签或重复请求时都会重新滚动。 */
	readonly scrollTo?: string | null;
	/** 定位请求序号：同一锚点再次请求时递增，用来重新触发滚动。 */
	readonly scrollSerial?: number;
}

/** 「AI 提交信息」分区的锚点 id：生成入口据此把设置面板滚动到该分区。 */
export const AI_SECTION_ANCHOR = 'ggg-set-ai-commit';

/**
 * 源代码管理设置面板。
 *
 * 分「仓库设置」与「全局设置」两个页签：前者作用于当前仓库（身份、远程、导出），后者作用于
 * 界面与生成行为。用户身份在两侧都显示——它既可写入单个仓库，也可写入全局配置。
 *
 * @param props - 见 {@link SettingsPanelProps}。
 * @returns 面板元素，未展开时返回 null。
 */
export function SettingsPanel({
	open, onClose, settings, onChange, remotes, onDeleteRemote, onAddRemote, onEditRemote, onExportConfig, onCheckSsh,
	userDetails, onEditUserDetails, onDeleteUserDetails, cwd = null, pluginVersion = '', initialTab = 'repo', aiModelRead = null,
	onOpenFile, onRevealPath, scrollTo = null, scrollSerial = 0,
}: SettingsPanelProps): React.ReactElement | null {
	const [tab, setTab] = React.useState<SettingsTab>(initialTab);
	const bodyRef = React.useRef<HTMLDivElement | null>(null);
	const dialogRef = useModalFocus<HTMLDivElement>(open, onClose);
	// 外部指定页签时跟随：面板打开前先设好目标页签，打开即落位。
	React.useEffect(() => { if (open) setTab(initialTab); }, [open, initialTab]);
	/*
	 * 滚动定位：分区在该次渲染后才挂到正文里，因此在渲染提交之后按 id 找元素。
	 * 页签切换会换掉正文内容，定位因此依赖 tab：目标分区在别的页签时，定位需等待页签切换完成后执行。
	 */
	React.useEffect(() => {
		if (!open || scrollTo === null) return;
		const body = bodyRef.current;
		if (body === null) return;
		const target = body.querySelector(`[data-set-anchor="${scrollTo}"]`);
		if (target instanceof HTMLElement) target.scrollIntoView({ block: 'start' });
	}, [open, scrollTo, scrollSerial, tab]);
	if (!open) return null;
	const patch = (partial: Partial<Settings>): void => { onChange({ ...settings, ...partial }); };
	const userSection = (scope: SettingsTab): React.ReactElement => React.createElement(Section, { title: t('用户详情') },
		React.createElement(UserDetailsForm, {
			userDetails,
			onEdit: onEditUserDetails,
			onDelete: onDeleteUserDetails,
			scope,
		}),
	);
	const generalSections = [
		React.createElement(Section, { title: t('常规'), key: 'general' },
			React.createElement(SelectRow, {
				label: t('提交排序'),
				options: ORDERING.map((option) => ({ value: option.value, label: option.label, title: option.title })),
				value: settings.commitOrdering,
				onChange: (value) => { patch({ commitOrdering: value }); },
			}),
			React.createElement(SelectRow, {
				label: t('日期格式'),
				options: DATE_FORMAT_TYPE,
				value: String(settings.dateFormat.type),
				onChange: (type) => { patch({ dateFormat: { ...settings.dateFormat, type: Number(type) } }); },
			}),
			toggleRow(t("使用 ISO 日期格式"), settings.dateFormat.iso, (iso) => { patch({ dateFormat: { ...settings.dateFormat, iso } }); }),
			toggleRow(t("显示贮藏"), settings.showStashes, (showStashes) => { patch({ showStashes }); }),
			toggleRow(t("显示标签"), settings.showTags, (showTags) => { patch({ showTags }); }),
			toggleRow(t("显示远程分支"), settings.showRemoteBranches, (showRemoteBranches) => { patch({ showRemoteBranches }); }),
			toggleRow(t("只跟随第一个父提交"), settings.onlyFollowFirstParent, (onlyFollowFirstParent) => { patch({ onlyFollowFirstParent }); }),
			toggleRow(t("包含 reflog 提到的提交"), settings.includeCommitsMentionedByReflogs, (includeCommitsMentionedByReflogs) => { patch({ includeCommitsMentionedByReflogs }); }),
			toggleRow(t("Markdown 渲染提交信息"), settings.markdown, (markdown) => { patch({ markdown }); }),
			toggleRow(t("显示作者头像"), settings.showAvatars, (showAvatars) => { patch({ showAvatars }); }),
			toggleRow(t("静音合并提交"), settings.muteMergeCommits, (muteMergeCommits) => { patch({ muteMergeCommits }); }),
			toggleRow(t("抓取时修剪已删除远程分支"), settings.fetchAndPrune, (fetchAndPrune) => { patch({ fetchAndPrune }); }),
			toggleRow(t("抓取时修剪远程标签"), settings.fetchAndPruneTags, (fetchAndPruneTags) => { patch({ fetchAndPruneTags }); }),
			toggleRow(t("文件改动时自动刷新"), settings.autoRefresh, (autoRefresh) => { patch({ autoRefresh }); }),
			toggleRow(t("自动抓取远程"), settings.autoFetch, (autoFetch) => { patch({ autoFetch }); }),
			React.createElement(NumberRow, {
				label: t('自动抓取间隔（秒）'),
				value: settings.autoFetchPeriod,
				min: AUTO_FETCH_PERIOD_SECONDS_MIN,
				max: AUTO_FETCH_PERIOD_SECONDS_MAX,
				onChange: (autoFetchPeriod) => { patch({ autoFetchPeriod }); },
			}),
			React.createElement(NumberRow, {
				label: t('校对间隔（秒）'),
				value: settings.pollIdleSeconds,
				min: FALLBACK_POLL_SECONDS_MIN,
				max: FALLBACK_POLL_SECONDS_MAX,
				onChange: (pollIdleSeconds) => { patch({ pollIdleSeconds }); },
			}),
			React.createElement(NumberRow, {
				label: t('提交信息缓存清理（秒）'),
				value: settings.cleanupSeconds,
				min: CLEANUP_PERIOD_SECONDS_MIN,
				max: CLEANUP_PERIOD_SECONDS_MAX,
				onChange: (cleanupSeconds) => { patch({ cleanupSeconds }); },
			}),
			toggleRow(t("加载仓库后滚动到 HEAD"), settings.onRepoLoadScrollToHead, (onRepoLoadScrollToHead) => { patch({ onRepoLoadScrollToHead }); }),
		),
		React.createElement(Section, { title: t('问题关联'), key: 'issue' },
			React.createElement(IssueLinkingForm, {
				config: settings.issueLinkingConfig,
				onChange: (issueLinkingConfig) => { patch({ issueLinkingConfig }); },
			}),
		),
		React.createElement(Section, { title: t('AI 提交信息'), key: 'ai', anchor: AI_SECTION_ANCHOR },
			React.createElement(AiModelConfigSection, {
				provider: settings.aiCommitProvider,
				model: settings.aiCommitModel,
				rules: settings.aiCommitRules,
				read: aiModelRead,
				onChange: (aiCommitProvider, aiCommitModel) => { patch({ aiCommitProvider, aiCommitModel }); },
				onRulesChange: (aiCommitRules) => { patch({ aiCommitRules }); },
			}),
		),
	];
	const repoSections = [
		userSection('repo'),
		React.createElement(Section, { title: t('远程配置'), key: 'remote' },
			React.createElement(RemoteConfigSection, {
				remotes,
				onDeleteRemote,
				onAddRemote,
				onEditRemote,
				onCheckSsh,
			}),
		),
		React.createElement(Section, { title: t('仓库配置'), key: 'export' },
			React.createElement(Button, {
				variant: 'outline', size: 'sm',
				onClick: () => { onExportConfig?.(); },
			}, t('导出仓库配置')),
		),
	];
	return React.createElement(
		React.Fragment,
		null,
		React.createElement('div', { className: css.settingsBackdrop, onClick: onClose }),
		React.createElement(
			'div',
			{ className: css.settings, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('源代码管理设置'), tabIndex: -1, ref: dialogRef },
			React.createElement('div', { className: css.settingsHead },
				t('设置'),
				React.createElement(Button, {
					variant: 'toolbar', size: 'sm', title: t('关闭'),
					onClick: onClose,
				}, React.createElement(IconCloseOutlineRegular, { size: 14 })),
			),
			React.createElement(SegmentedTabs, {
				label: t('设置范围'),
				value: tab,
				onChange: (value: SettingsTab) => { setTab(value); },
				items: [
					{ value: 'repo', label: t('仓库设置'), id: 'ggg-set-tab-repo', panelId: 'ggg-set-panel-repo' },
					{ value: 'global', label: t('全局设置'), id: 'ggg-set-tab-global', panelId: 'ggg-set-panel-global' },
					{ value: 'feedback', label: t('反馈'), id: 'ggg-set-tab-feedback', panelId: 'ggg-set-panel-feedback' },
					{ value: 'debug', label: t('调试信息'), id: 'ggg-set-tab-debug', panelId: 'ggg-set-panel-debug' },
				],
			}),
			React.createElement('div', {
				ref: bodyRef,
				className: css.settingsBody,
				id: PANEL_ID_OF[tab],
				role: 'tabpanel',
				'aria-labelledby': `ggg-set-tab-${tab}`,
			},
				...(tab === 'repo'
					? repoSections
					: tab === 'global'
						? [userSection('global'), ...generalSections]
						: tab === 'feedback'
							? [React.createElement(FeedbackTab, { key: 'feedback', cwd, pluginVersion, onOpenFile, onRevealPath })]
							: [React.createElement(DebugTab, { key: 'debug', cwd })]),
			),
		),
	);
}
