/**
 * forge 变更视图的文案适配：把它的 `t` 契约接到它的字典上。
 *
 * `DiffFile` 要求一个 `t(key, params?)`，键是 `forgePanel` 命名空间的
 * `ForgePanelKey`。字典按当前界面语言取 forge 发布的中文或英文表。
 */

import { en, zh, type ForgePanelKey } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/locales.ts';
import { interfaceLocale } from '../i18n.ts';

/** `DiffFile` 期望的翻译函数形状；参数表与 `Translate` 契约一致，取值由占位符插值转成文本。 */
export type ForgeTranslate = (key: ForgePanelKey, params?: Readonly<Record<string, unknown>>) => string;

/**
 * 取当前应使用的字典。
 *
 * 英文界面用 `en`，其余语言用 `zh`；两张表都是 `ForgePanelKey` 的全量映射。
 *
 * @returns 翻译函数。
 */
export function forgePanelCopy(): ForgeTranslate {
	const dictionary = interfaceLocale().toLowerCase().startsWith('en') ? en : zh;
	return (key, params) => {
		let text: string = dictionary[key];
		if (params !== undefined) {
			for (const [name, value] of Object.entries(params)) {
				text = text.replaceAll(`{${name}}`, String(value));
			}
		}
		return text;
	};
}
