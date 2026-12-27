/**
 * 规范设置页注册：把「源代码管理」设置页贡献到组合包设置页、宿主 `settings.section` 与导航图标席位。
 *
 * `plugins.bundle.config` 按组合包名认领，供「插件 → 源代码管理」的「设置」页签直接渲染；
 * `settings.section` 供 DSH 设置导航使用，两者共用同一设置页组件。
 */
import React from 'react';
import { SourceControlSettingsPage } from './settings-page.ts';
import { PluginLogoIcon } from '../../ui/plugin-icon.ts';
import { t } from '../../i18n.ts';
import { PLUGIN_VERSION } from '../../version.ts';

/** 席位服务中注册设置页用到的最小面。 */
export interface SettingsSectionSlots {
	inject(name: string, register: () => unknown): () => void;
	register(meta: Record<string, unknown>, component: (props: Record<string, unknown>) => React.ReactElement | null): unknown;
}

/**
 * 注册规范设置页与导航图标；返回撤销注册的函数。
 *
 * @param slots - 席位服务。
 * @returns 撤销函数。
 */
export function installSettingsSection(slots: SettingsSectionSlots): () => void {
	const bundleConfig = (props: Record<string, unknown>) => {
		const { close } = props as { readonly close?: () => void };
		return React.createElement(SourceControlSettingsPage, { close, pluginVersion: PLUGIN_VERSION });
	};
	const disposeBundleConfig = slots.inject('plugins.bundle.config', () => slots.register(
		{ name: 'plugins.bundle.config', key: 'dsh-source-control' },
		bundleConfig,
	));
	const disposeSection = slots.inject('settings.section', () => slots.register(
		{
			name: 'settings.section',
			id: 'source-control',
			order: 80,
			label: () => t('源代码管理'),
		},
		(props) => {
			const { id, close } = props as { readonly id?: string; readonly close?: () => void };
			return React.createElement(SourceControlSettingsPage, { id, close, pluginVersion: PLUGIN_VERSION });
		},
	));
	const disposeIcon = slots.inject('settings.section.icon', () => slots.register(
		{ name: 'settings.section.icon', id: 'source-control', order: 80 },
		(props) => {
			const { size } = props as { readonly size?: unknown };
			return React.createElement(PluginLogoIcon, { size: typeof size === 'number' ? size : 16 });
		},
	));
	return () => {
		if (typeof disposeBundleConfig === 'function') disposeBundleConfig();
		if (typeof disposeSection === 'function') disposeSection();
		if (typeof disposeIcon === 'function') disposeIcon();
	};
}
