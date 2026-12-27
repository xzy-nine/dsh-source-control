/**
 * AI 提交信息生成的自定义规则区与插件设置跳转入口。
 *
 * 模型与推理等级由官方辅助模型任务控件提供；自绘弹窗给出说明并跳转到组合包「设置」页签。
 */
import React from 'react';
import css from '../../css/settings.module.css';
import { t } from '../../i18n.ts';

/** 读取 `pluginNavigation` 服务的入口；由客户端入口在 apply 时登记。 */
let pluginNavigationSource: (() => unknown) | undefined;

/**
 * 登记取 `pluginNavigation` 服务的函数。
 *
 * @param source - 返回 `pluginNavigation` 服务的函数；undefined 归零。
 */
export function installPluginNavigationSource(source: (() => unknown) | undefined): void {
	pluginNavigationSource = source;
}

/**
 * 取可用的插件导航服务。
 *
 * @returns 带 `openBundle` 的服务；缺席或无权时为 undefined。
 */
function pluginNavigation(): { openBundle: (packageName: string) => void } | undefined {
	try {
		const service = pluginNavigationSource?.() as { openBundle?: (packageName: string) => void } | undefined;
		return service !== undefined && typeof service.openBundle === 'function'
			? service as { openBundle: (packageName: string) => void }
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * 当前环境能否打开插件设置视图。
 *
 * @returns 可打开时为 true。
 */
export function canOpenPluginSettings(): boolean {
	return pluginNavigation() !== undefined;
}

/**
 * 打开插件页的「源代码管理」组合包「设置」页签。
 *
 * @returns 已发起跳转时为 true。
 */
export function openPluginSettings(): boolean {
	const navigation = pluginNavigation();
	if (navigation === undefined) return false;
	try {
		navigation.openBundle('dsh-source-control');
		return true;
	} catch {
		return false;
	}
}

/**
 * AI 提交信息生成的自定义规则区。
 *
 * @param props.rules - 自定义规则提示词。
 * @param props.onRulesChange - 规则变更回调。
 * @param props.onOpenPluginSettings - 跳转到插件设置视图；仅自绘弹窗传入，规范设置页省略。
 * @returns 区元素。
 */
export function AiModelConfigSection({ rules, onRulesChange, onOpenPluginSettings }: {
	rules: string;
	onRulesChange: (rules: string) => void;
	onOpenPluginSettings?: (() => void) | undefined;
}): React.ReactElement {
	const showJump = onOpenPluginSettings !== undefined && canOpenPluginSettings();
	return React.createElement(
		'div',
		{ className: css.setAiModel },
		onOpenPluginSettings !== undefined
			? React.createElement('div', { className: css.setNote },
				t("模型与推理等级由官方辅助模型设置提供，可在「插件 → 源代码管理 → 设置」中配置。"))
			: null,
		showJump
			? React.createElement('div', { className: css.setRow },
				React.createElement('button', {
					type: 'button',
					className: css.linkBtn,
					onClick: onOpenPluginSettings,
				}, t("前往插件设置")))
			: null,
		React.createElement('div', { className: css.setRow },
			React.createElement('label', { className: css.setLabel }, t("规则")),
			React.createElement('textarea', {
				className: css.setTextarea,
				value: rules,
				placeholder: t("自定义规则提示词，追加到系统提示词末尾。例如：使用中文；提交信息不超过 50 字符。"),
				onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => { onRulesChange(e.currentTarget.value); },
				rows: 3,
			}),
		),
	);
}
