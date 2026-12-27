/**
 * 源代码管理设置面板：按页签组装各分区。
 *
 * 分区内容由 {@link renderSettingsSections} 提供，本文件只持有弹窗外壳与页签状态。
 */
import React from 'react';
import { Button, SegmentedTabs, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { ExternalOpenHandlers, SettingsTab } from './settings-types.ts';
import type { Remote } from '../../shared/types.ts';
import { PANEL_ID_OF, renderSettingsSections, settingsTabItems, type SettingsSectionCallbacks, type SettingsSectionsProps } from './settings-sections.ts';
import css from '../../css/settings.module.css';
import { t } from '../../i18n.ts';
import { useModalFocus } from '../../ui/modal-focus.ts';

export { ORDERING, DATE_FORMAT_TYPE, REMOTE_PROTOCOLS, defaultSettings, loadSettings, saveSettings, formatDate } from '../../ui/settings-model.ts';
export { AI_SECTION_ANCHOR } from './settings-sections.ts';
export type { ExternalOpenHandlers } from './settings-types.ts';
export type { UserDetails, SettingsTab } from './settings-types.ts';

/** 设置面板属性。 */
export interface SettingsPanelProps extends SettingsSectionCallbacks, ExternalOpenHandlers {
	readonly open: boolean;
	readonly onClose: () => void;
	readonly remotes: readonly Remote[];
	/** 打开设置时直接落在反馈页签。 */
	readonly initialTab?: SettingsTab;
	/** 打开后滚动到的分区锚点；换页签或重复请求时都会重新滚动。 */
	readonly scrollTo?: string | null;
	/** 定位请求序号：同一锚点再次请求时递增，用来重新触发滚动。 */
	readonly scrollSerial?: number;
}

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
	open, onClose, settings, onChange, remotes, onDeleteRemote,
	onAddRemote, onEditRemote, onExportConfig, onCheckSsh,
	userDetails, onEditUserDetails, onDeleteUserDetails, cwd = null, pluginVersion = '', initialTab = 'repo',
	onOpenFile, onRevealPath, onOpenPluginSettings, scrollTo = null, scrollSerial = 0,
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
	const sections: SettingsSectionsProps = {
		tab, settings, onChange, remotes, onDeleteRemote, onAddRemote, onEditRemote, onExportConfig, onCheckSsh,
		userDetails, onEditUserDetails, onDeleteUserDetails, cwd, pluginVersion, onOpenFile, onRevealPath, onOpenPluginSettings,
	};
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
			React.createElement(SegmentedTabs<SettingsTab>, {
				label: t('设置范围'),
				value: tab,
				onChange: (value) => { setTab(value); },
				items: settingsTabItems(true),
			}),
			React.createElement('div', {
				ref: bodyRef,
				className: css.settingsBody,
				id: PANEL_ID_OF[tab],
				role: 'tabpanel',
				'aria-labelledby': `ggg-set-tab-${tab}`,
			},
				...renderSettingsSections(sections),
			),
		),
	);
}
