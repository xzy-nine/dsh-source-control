/**
 * 设置分区内容：弹窗外壳与规范设置页共用的页签内容与设置区。
 *
 * 只按传入的页签与数据渲染分区；页签状态、数据读取与外壳由调用方负责。
 */
import React from 'react';
import { Button, type SegmentedTab } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { FeedbackTab } from './feedback.ts';
import { DebugTab } from './debug.ts';
import type { Remote, Settings } from '../../shared/types.ts';
import type { SshStatusInfo } from '../../api/index.ts';
import type { AiModelCatalogRead } from './settings-ai.ts';
import type { ExternalOpenHandlers, UserDetails } from './settings-types.ts';
import { DATE_FORMAT_TYPE, ORDERING } from '../../ui/settings-model.ts';
import {
	AUTO_FETCH_PERIOD_SECONDS_MAX, AUTO_FETCH_PERIOD_SECONDS_MIN, CLEANUP_PERIOD_SECONDS_MAX, CLEANUP_PERIOD_SECONDS_MIN,
	FALLBACK_POLL_SECONDS_MAX, FALLBACK_POLL_SECONDS_MIN,
} from '../../shared/change-events.ts';
import {
	NumberRow, Section, SelectRow, ToggleRow,
} from './settings-rows.ts';
import { AiModelConfigSection } from './settings-ai.ts';
import { AgentToolsSection } from './agent-tools-setting.ts';
import { RemoteConfigSection } from './settings-remote.ts';
import { IssueLinkingForm, UserDetailsForm } from './settings-details.ts';
import type { SettingsTab } from './settings-types.ts';
import { t } from '../../i18n.ts';

/** 页签对应的面板 id。 */
export const PANEL_ID_OF: Readonly<Record<SettingsTab, string>> = {
	repo: 'ggg-set-panel-repo',
	global: 'ggg-set-panel-global',
	feedback: 'ggg-set-panel-feedback',
	debug: 'ggg-set-panel-debug',
};

/** 「AI 提交信息」分区的锚点 id：生成入口据此把设置面板滚动到该分区。 */
export const AI_SECTION_ANCHOR = 'ggg-set-ai-commit';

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

/**
 * 按仓库上下文给出可见页签项：无仓库上下文时隐藏「仓库设置」。
 *
 * @param hasRepoContext - 是否拿到仓库上下文。
 * @returns 页签项列表。
 */
export function settingsTabItems(hasRepoContext: boolean): readonly [SegmentedTab<SettingsTab>, ...SegmentedTab<SettingsTab>[]] {
	const rest: [SegmentedTab<SettingsTab>, ...SegmentedTab<SettingsTab>[]] = [
		{ value: 'global', label: t('全局设置'), id: 'ggg-set-tab-global', panelId: PANEL_ID_OF.global },
		{ value: 'feedback', label: t('反馈'), id: 'ggg-set-tab-feedback', panelId: PANEL_ID_OF.feedback },
		{ value: 'debug', label: t('调试信息'), id: 'ggg-set-tab-debug', panelId: PANEL_ID_OF.debug },
	];
	return hasRepoContext
		? [{ value: 'repo', label: t('仓库设置'), id: 'ggg-set-tab-repo', panelId: PANEL_ID_OF.repo }, ...rest]
		: rest;
}

/** 设置分区内容属性。 */
/** 弹窗、规范设置页与设置分区共用的设置属性。 */
export interface SettingsSectionCallbacks {
	readonly settings: Settings;
	readonly onChange: (next: Settings) => void;
	readonly onDeleteRemote: (name: string) => void;
	readonly onAddRemote?: (name: string, url: string, pushUrl: string | null) => void;
	readonly onEditRemote?: (nameOld: string, nameNew: string, urlOld: string | null, urlNew: string | null, pushUrlOld: string | null, pushUrlNew: string | null) => void;
	readonly onCheckSsh?: (host: string, sshUrl: string, refresh?: boolean) => Promise<SshStatusInfo | null>;
	readonly onExportConfig?: () => void | Promise<void>;
	readonly userDetails: UserDetails | null;
	readonly aiModelRead?: AiModelCatalogRead | null | undefined;
	readonly onEditUserDetails: (name: string, email: string, location: string, deleteLocalName: boolean, deleteLocalEmail: boolean) => void;
	readonly onDeleteUserDetails: (delName: boolean, delEmail: boolean, location: string) => void;
	readonly cwd?: string | null;
	readonly pluginVersion?: string;
}

/** 设置分区内容的完整属性：页签、回调与可选的仓库数据。 */
export interface SettingsSectionsProps extends SettingsSectionCallbacks, ExternalOpenHandlers {
	readonly tab: SettingsTab;
	/** 仓库分区所需的远端列表与用户身份；无仓库上下文时可为空。 */
	readonly remotes?: readonly Remote[];
}

/**
 * 渲染指定页签的分区内容。
 *
 * @param props - 见 {@link SettingsSectionsProps}。
 * @returns 分区元素列表。
 */
export function renderSettingsSections(props: SettingsSectionsProps): React.ReactElement[] {
	const {
		tab, settings, onChange, onDeleteRemote, remotes = [], onAddRemote, onEditRemote, onExportConfig, onCheckSsh,
		userDetails, onEditUserDetails, onDeleteUserDetails, cwd = null, pluginVersion = '', aiModelRead = null,
		onOpenFile, onRevealPath,
	} = props;
	const patch = (partial: Partial<Settings>): void => { onChange({ ...settings, ...partial }); };
	const userSection = (scope: SettingsTab): React.ReactElement => React.createElement(Section, { title: t('用户详情'), key: `user-${scope}` },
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
		React.createElement(Section, { title: t('Agent 工具'), key: 'agent-tools' },
			React.createElement(AgentToolsSection),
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
				onClick: () => { void onExportConfig?.(); },
			}, t('导出仓库配置')),
		),
	];
	if (tab === 'repo') return repoSections;
	if (tab === 'global') return [userSection('global'), ...generalSections];
	if (tab === 'feedback') return [React.createElement(FeedbackTab, { key: 'feedback', cwd, pluginVersion, onOpenFile, onRevealPath })];
	return [React.createElement(DebugTab, { key: 'debug', cwd })];
}
