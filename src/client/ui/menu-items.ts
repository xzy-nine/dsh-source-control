/**
 * 菜单项契约：一条菜单项与弹出选项的形状。
 *
 * 菜单入口与共享菜单承载都依赖这里，两者因此不互相导入。
 */

/** 一条菜单项。 */
export interface ContextMenuItem {
	/** `divider` 为分隔线，其余为可点击项。 */
	readonly type?: 'divider';
	/** 显示文案。 */
	readonly title?: string;
	/** 为 false 时该项不渲染。 */
	readonly visible?: boolean;
	/** 是否禁用。 */
	readonly disabled?: boolean;
	/** 是否使用危险样式。 */
	readonly danger?: boolean;
	/** 二级菜单项；非空时该项作为二级菜单入口。 */
	readonly children?: readonly ContextMenuItem[];
	/** 点击回调。 */
	readonly onClick?: () => void;
}

/** 弹出右键菜单的选项。 */
export interface ShowContextMenuOptions {
	/** 菜单项列表；菜单打开后仍可被 {@link ShowContextMenuOptions.pendingItems} 替换。 */
	readonly items: readonly ContextMenuItem[];
	/**
	 * 稍后补齐的菜单项。
	 *
	 * 需要向 git 查询才完整的菜单（如「包含该提交的分支」）先用已算好的部分弹出，再把
	 * 查询结果整体替换进来：菜单无需等子进程往返，用户看到的是立刻响应。返回 null 表示
	 * 放弃替换（菜单已关闭或查询失败）。
	 */
	readonly pendingItems?: Promise<readonly ContextMenuItem[] | null>;
	/** 触发点横坐标。 */
	readonly x: number;
	/** 触发点纵坐标。 */
	readonly y: number;
	/** 菜单关闭（选中或点击外部）后的回调。 */
	readonly onClose?: () => void;
}
