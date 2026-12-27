/**
 * AI 提交信息生成的模型配置区。
 */
import React from 'react';
import { fetchAiModels, type AiModelCatalog } from '../../api/index.ts';
import { DropdownRow } from './settings-rows.ts';
import css from '../../css/settings.module.css';
import { t } from '../../i18n.ts';

/** 模型目录读取结果；失败状态用于区分读取中与无法获取。 */
export interface AiModelCatalogRead {
	readonly catalog: AiModelCatalog | null;
	readonly failed: boolean;
}

/**
 * 取模型目录并归类失败。
 *
 * @returns 目录或失败状态。
 */
export async function readAiModelCatalog(): Promise<AiModelCatalogRead> {
	try {
		return { catalog: await fetchAiModels(), failed: false };
	} catch {
		return { catalog: null, failed: true };
	}
}

/**
 * 组件内读取模型目录并为卸载后落定的读取丢弃结果。
 *
 * @returns 当前读取结果；未完成时为 null。
 */
export function useAiModelCatalog(): AiModelCatalogRead | null {
	const [read, setRead] = React.useState<AiModelCatalogRead | null>(null);
	React.useEffect(() => {
		let active = true;
		void readAiModelCatalog().then((result) => { if (active) setRead(result); });
		return () => { active = false; };
	}, []);
	return read;
}

/**
 * 取目录中的供应商显示名称。
 *
 * @param catalog - 模型目录。
 * @param provider - 供应商 id。
 * @returns 目录名称；缺失时保留 id。
 */
export function providerDisplayNameOf(catalog: AiModelCatalog | null, provider: string): string {
	if (provider === '') return '';
	const found = catalog?.providers.find((item) => item.id === provider);
	return found !== undefined && found.name !== '' ? found.name : provider;
}

/**
 * AI 提交信息生成的模型配置区。
 *
 * @param props.provider - 当前保存的供应商 id（空串 = 未配置）。
 * @param props.model - 当前保存的模型 id。
 * @param props.rules - 自定义规则提示词。
 * @param props.onChange - 供应商与模型变更回调。
 * @param props.onRulesChange - 规则变更回调。
 * @param props.read - 共享的模型目录读取结果；省略时自行读取。
 * @returns 区元素。
 */
export function AiModelConfigSection({ provider, model, rules, onChange, onRulesChange, read: sharedRead }: {
	provider: string;
	model: string;
	rules: string;
	onChange: (provider: string, model: string) => void;
	onRulesChange: (rules: string) => void;
	read?: AiModelCatalogRead | null | undefined;
}): React.ReactElement {
	const ownRead = useAiModelCatalog();
	const resolved = sharedRead !== undefined ? sharedRead : ownRead;
	const catalog = resolved?.catalog ?? null;
	const providers = catalog?.providers ?? [];
	const modelsByProvider = catalog?.modelsByProvider ?? {};
	const fallback = catalog?.fallback ?? null;
	const defaultMode = catalog?.defaultMode ?? null;
	const models = modelsByProvider[provider] ?? [];
	return React.createElement(
		'div',
		{ className: css.setAiModel },
		provider === '' && resolved?.failed === true
			? React.createElement('div', { className: css.setNote }, t("未配置专用模型，且无法获取当前会话模型。"))
			: provider === '' && defaultMode !== null
				? React.createElement('div', { className: css.setNote }, t("未配置专用模型，将使用辅助模型（{__p0__}/{__p1__}）。", { __p0__: defaultMode.provider, __p1__: defaultMode.model }))
				: provider === '' && fallback !== null
					? React.createElement('div', { className: css.setNote }, t("未配置专用模型，将使用当前会话模型（{__p0__}/{__p1__}）。", { __p0__: fallback.provider, __p1__: fallback.model }))
					: null,
		React.createElement(DropdownRow, {
			label: t("供应商"),
			value: provider,
			options: [
				{ value: '', label: t("（使用辅助模型）") },
				...providers.map((p) => ({ value: p.id, label: p.name || p.id })),
			],
			onChange: (next: string) => { onChange(next, ''); },
		}),
		provider !== '' && React.createElement(DropdownRow, {
			label: t("模型"),
			value: model,
			options: models.map((m) => ({ value: m, label: m })),
			onChange: (next: string) => { onChange(provider, next); },
		}),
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
