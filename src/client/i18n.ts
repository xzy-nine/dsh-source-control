/**
 * Client locale 接入：向宿主的 `locale` 服务注册本插件字典并绑定翻译函数。
 */
import React from 'react';
import { createListenerSet, subscribeIn } from '../shared/listener-set.ts';
import enLocale from '../../locale/en.json' with { type: 'json' };
import zhLocale from '../../locale/zh.json' with { type: 'json' };

/** 英文界面文案表。 */
const MESSAGES_EN: Readonly<Record<string, string>> = enLocale.messages;
/** 中文界面文案表。 */
const MESSAGES_ZH: Readonly<Record<string, string>> = zhLocale.messages;

/** 字典命名空间。 */
export const LOCALE_NAMESPACE = 'dsh-source-control';

/** 宿主 Client locale 服务的最小面。 */
export interface LocaleServiceLike {
	register(namespace: string, locale: string, dictionary: Record<string, string>): () => void;
	bind(namespace: string): (key: string, params?: Record<string, unknown>) => string;
	getSnapshot(): { readonly active: string; readonly revision: number };
	subscribe(listener: () => void): () => void;
}

let activeLocale: LocaleServiceLike | undefined;
let translateFn: ((key: string, params?: Record<string, unknown>) => string) | undefined;
let revision = 0;
const listeners = createListenerSet<() => void>();

/**
 * 替换模板中的 `{name}` 占位符。
 *
 * @param template - 文案模板。
 * @param params - 占位符取值。
 * @returns 替换后的文本。
 */
function interpolate(template: string, params?: Record<string, unknown>): string {
	if (params === undefined) return template;
	return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/**
 * 安装本插件的 locale 字典。
 *
 * @param locale - 页面 locale 服务。
 * @returns 卸载函数。
 */
export function installClientLocale(locale: LocaleServiceLike): () => void {
	const disposeZh = locale.register(LOCALE_NAMESPACE, 'zh', MESSAGES_ZH);
	const disposeEn = locale.register(LOCALE_NAMESPACE, 'en', MESSAGES_EN);
	activeLocale = locale;
	translateFn = locale.bind(LOCALE_NAMESPACE);
	const notify = (): void => {
		revision += 1;
		for (const listener of listeners.snapshot()) listener();
	};
	notify();
	const off = locale.subscribe(notify);
	return () => {
		off();
		disposeZh();
		disposeEn();
		if (activeLocale === locale) {
			activeLocale = undefined;
			translateFn = undefined;
		}
		notify();
	};
}

/**
 * 翻译一条界面文案。
 *
 * @param key - 中文源文案。
 * @param params - 占位符取值。
 * @returns 活动语言下的文案。
 */
export function t(key: string, params?: Record<string, unknown>): string {
	if (translateFn !== undefined) return translateFn(key, params);
	return interpolate(MESSAGES_ZH[key] ?? key, params);
}

/**
 * 当前界面语言标签。
 *
 * @returns 宿主 locale 的活动语言；未安装服务时取文档语言。
 */
export function interfaceLocale(): string {
	if (activeLocale !== undefined) return activeLocale.getSnapshot().active;
	if (typeof document === 'undefined') return 'en';
	const lang = document.documentElement.lang;
	return lang === '' ? 'en' : lang;
}

const subscribeLocale = (listener: () => void): (() => void) => subscribeIn(listeners, listener);

/** 返回 locale 版本号，供 React 订阅重渲染。 */
export function useLocaleRevision(): number {
	return React.useSyncExternalStore(subscribeLocale, () => revision);
}
