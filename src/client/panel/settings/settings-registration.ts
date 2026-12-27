/**
 * 规范设置页注册：把「源代码管理」设置页贡献到组合包「设置」页签。
 *
 * `plugins.bundle.config` 按组合包名认领，供「插件 → 源代码管理」的「设置」页签直接渲染。
 */
import React from 'react';
import { SourceControlSettingsPage } from './settings-page.ts';
import { PLUGIN_VERSION } from '../../version.ts';

/** 席位服务中注册设置页用到的最小面。 */
export interface SettingsSectionSlots {
	inject(name: string, register: () => unknown): () => void;
	register(meta: Record<string, unknown>, component: (props: Record<string, unknown>) => React.ReactElement | null): unknown;
}

/**
 * 注册规范设置页；返回撤销注册的函数。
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
	return () => {
		if (typeof disposeBundleConfig === 'function') disposeBundleConfig();
	};
}
