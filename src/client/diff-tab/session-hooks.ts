/**
 * 席位 hook 的回退：面板与差异页共用。
 */
import type { SessionRetain } from '../panel/repo-tree/repo-preload.ts';

/** 会话列表快照中本插件读取的字段。 */
export interface SessionsSnapshotLike {
	readonly byId?: Readonly<Record<string, { readonly cwd?: unknown } | undefined>>;
}

/** 会话列表 selector hook 的最小面。 */
export type SessionsSelectorHook = <T>(selector: (sessions: SessionsSnapshotLike) => T) => T;

/** 保留信息 hook 的最小面：入参为会话 id 与取保留信息快照的回调，或只给回调。 */
export type RetainInfoHook = (
	sessionIdOrSelector: string | ((retain: SessionRetain | undefined) => unknown),
	maybeSelector?: (retain: SessionRetain | undefined) => unknown,
) => unknown;

/** 页签导航参数：宿主与插件按任意键值对携带。 */
export interface TabNavigationLike {
	readonly address?: string;
	readonly params?: Record<string, unknown>;
}

/** 页签动作的最小面：按资源地址打开页面，可带导航参数。 */
export interface TabActionsLike {
	openResource(address: string, options?: { readonly params?: Record<string, unknown> }): void;
}

/** 页签快照中本插件读取的字段。 */
export interface TabInfoLike {
	readonly tab?: {
		readonly visible?: boolean;
		readonly actions?: TabActionsLike;
		readonly navigation?: TabNavigationLike;
	};
}

/** 页签信息 hook 的最小面。 */
export type TabInfoHook = () => TabInfoLike | null;

/** 输入框插入位置的快照。 */
export interface InsertionSpanLike {
	readonly start: number;
}

/** 输入框动作的最小面：`insertText` 插普通文本，`insertQuote` 插定位引用。 */
export interface InputActionsLike {
	captureInsertion(): InsertionSpanLike;
	insertText?(text: string, span: InsertionSpanLike): boolean;
	insertQuote?(text: string): boolean;
}

/** 布局身份在渲染期保持稳定，供 Panel 内部的 memo 复用。 */
export const EMPTY_SESSIONS: SessionsSelectorHook = (selector) => selector({ byId: {} });

/** 席位未提供保留信息 hook 时的回退：任何会话都没有保留信息。 */
export const EMPTY_RETAIN_INFO: RetainInfoHook = (sessionIdOrSelector, maybeSelector) => {
	const selector = typeof sessionIdOrSelector === 'function' ? sessionIdOrSelector : maybeSelector;
	return typeof selector === 'function' ? selector(undefined) : undefined;
};
