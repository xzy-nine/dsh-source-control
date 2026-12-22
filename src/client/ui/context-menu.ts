/**
 * 右键菜单入口：菜单项定义与弹出调用，弹窗由宿主的共享菜单渲染。
 *
 * 承载提交、分支、远程、标签、贮藏等目标的右键菜单项；带 children 的项成为二级菜单。
 * 弹窗、键盘导航与视口夹取在宿主侧，动作贡献的登记与注销见 `context-menu-host.ts`。
 *
 * 对菜单包只有类型依赖：实体导入会让不装该包的宿主在加载插件时失败。
 */
import type { ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client';
import { showSharedContextMenu } from './context-menu-host.ts';
import type { ShowContextMenuOptions } from './menu-items.ts';

export type { ContextMenuItem, ShowContextMenuOptions } from './menu-items.ts';

/**
 * 在新标签页打开链接。
 *
 * 与宿主打开外链的方式一致：走浏览器窗口能力并声明 noopener/noreferrer。
 *
 * @param url - 目标地址。
 * @returns 无。
 */
export function openExternal(url: string): void {
	window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * 宿主共享菜单服务；未装载时为 null。
 *
 * 由插件入口在 `ctx.inject(['contextMenus'])` 里装入。该服务是菜单弹窗唯一的承载，
 * 缺席时右键不弹出菜单（引擎下限已保证宿主提供它）。
 */
let sharedMenus: ContextMenus | null = null;

/**
 * 接入宿主共享菜单服务。
 *
 * @param menus - `ctx.contextMenus`；宿主卸载该服务时传 null。
 * @returns 无。
 */
export function useSharedContextMenu(menus: ContextMenus | null): void {
	sharedMenus = menus;
}

/**
 * 在光标位置弹出右键菜单。
 *
 * @param options - 见 {@link ShowContextMenuOptions}。
 * @returns 无。
 */
export function showContextMenu({ items, pendingItems, x, y, onClose }: ShowContextMenuOptions): void {
	if (sharedMenus === null) return;
	showSharedContextMenu(sharedMenus, items, pendingItems, x, y, onClose);
}
