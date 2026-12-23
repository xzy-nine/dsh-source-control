/**
 * 设置模块共用的类型：用户身份、设置页签与外部打开入口。
 */
/** 用户身份（本地与全局）。 */
export interface UserDetails {
	readonly userName?: { local?: string | null; global?: string | null } | null;
	readonly userEmail?: { local?: string | null; global?: string | null } | null;
}

/** 设置页签。 */
export type SettingsTab = 'repo' | 'global' | 'feedback' | 'debug';

/**
 * 打开外部目标的两个可选入口；由宿主能力面提供，未装载时两者都为 undefined。
 */
export interface ExternalOpenHandlers {
	/** 按绝对路径打开一个文件（复用更改区的文件打开接线）。 */
	readonly onOpenFile?: ((path: string) => void) | undefined;
	/** 在系统文件管理器中定位一个路径；返回的 promise 用于排定打开顺序。 */
	readonly onRevealPath?: ((path: string) => void | Promise<unknown>) | undefined;
}
