/**
 * 席位 hook 的回退：面板与差异页共用。
 */

/** 布局身份在渲染期保持稳定，供 Panel 内部的 memo 复用。 */
export const EMPTY_SESSIONS = (selector) => selector({ byId: {} });

/** 席位未提供保留信息 hook 时的回退：任何会话都没有保留信息。 */
export const EMPTY_RETAIN_INFO = (sessionIdOrSelector, maybeSelector) => {
	const selector = typeof sessionIdOrSelector === 'function' ? sessionIdOrSelector : maybeSelector;
	return typeof selector === 'function' ? selector(undefined) : undefined;
};
