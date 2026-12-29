/**
 * 规范设置页：注册到 `plugins.bundle.config` 的「源代码管理」组合包设置页。
 *
 * 复用设置数据 hook 与分区内容；没有仓库上下文时隐藏「仓库设置」页签并默认落在「全局设置」。
 */
import React from 'react';
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { exportRepoConfig } from '../../api/index.ts';
import { saveConfigFile } from '../use-repo-commands.ts';
import { useSettingsData, type RepoContext } from './use-settings-data.ts';
import { PANEL_ID_OF, renderSettingsSections, settingsTabItems, type SettingsSectionsProps } from './settings-sections.ts';
import type { SettingsTab } from './settings-types.ts';
import { t } from '../../i18n.ts';
import { useLocaleRevision } from '../../i18n.ts';
import css from '../../css/settings.module.css';

/** 规范设置页属性：宿主传入 `id` 与 `close`；仓库上下文为可选项，缺席时隐藏仓库页签。 */
export interface SourceControlSettingsPageProps {
	readonly id?: string;
	readonly close?: () => void;
	readonly repoContext?: RepoContext | null;
	readonly pluginVersion?: string;
}

/**
 * 规范设置页组件。
 *
 * @param props - 见 {@link SourceControlSettingsPageProps}。
 * @returns 设置页元素。
 */
export function SourceControlSettingsPage({ repoContext = null, pluginVersion = '' }: SourceControlSettingsPageProps): React.ReactElement {
	useLocaleRevision();
	const context: RepoContext | null = repoContext ?? null;
	const data = useSettingsData(context);
	const hasRepoContext = context !== null && ((context.workingTreePath ?? null) !== null || (context.cwd ?? null) !== null);
	const [tab, setTab] = React.useState<SettingsTab>(() => (hasRepoContext ? 'repo' : 'global'));
	React.useEffect(() => {
		if (!hasRepoContext && tab === 'repo') setTab('global');
	}, [hasRepoContext, tab]);
	const items = settingsTabItems(hasRepoContext);
	const active: SettingsTab = !hasRepoContext && tab === 'repo' ? 'global' : tab;
	const exportConfig = React.useCallback(async (): Promise<void> => {
		const repo = context?.workingTreePath ?? context?.cwd ?? null;
		if (repo === null) return;
		try {
			const config = await exportRepoConfig(repo);
			if (config !== null) saveConfigFile(config);
		} catch { /* 导出失败不打断设置页 */ }
	}, [context]);
	const tabs = React.createElement(SegmentedTabs<SettingsTab>, {
			label: t('设置范围'),
			value: active,
			onChange: (value) => { setTab(value); },
			items,
		});
	const sections: SettingsSectionsProps = {
		...data,
		tab: active,
		remotes: data.remotes,
		cwd: context?.workingTreePath ?? context?.cwd ?? null,
		pluginVersion,
		onDeleteRemote: () => {},
		onExportConfig: exportConfig,
	};
	return React.createElement('div', { className: css.specSettings },
		React.createElement('div', { className: css.specSettingsHead }, t('源代码管理')),
		tabs,
		React.createElement('div', {
			className: css.specSettingsBody,
			id: PANEL_ID_OF[active],
			role: 'tabpanel',
			'aria-labelledby': `ggg-set-tab-${active}`,
		},
			...renderSettingsSections(sections),
		),
	);
}
