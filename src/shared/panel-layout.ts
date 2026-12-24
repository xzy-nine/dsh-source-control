/**
 * 面板布局：分区展开态与高度。宿主持久化与客户端状态快照共用同一形状。
 */

/** 面板布局：分区展开态与高度。 */
export interface PanelLayout {
	readonly repoOpen: boolean;
	readonly graphOpen: boolean;
	readonly graphHeight: number;
	readonly repoHeight: number;
}
