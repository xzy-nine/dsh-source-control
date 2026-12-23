/**
 * 变更区的入口：类型与动作编排的再导出。
 *
 * 条目展示与丢弃文案在 `change-rows/model.ts`，右键菜单入口在 `change-rows/menus.ts`，行组件在
 * `change-rows/rows.ts`，提交改动列表在 `change-rows/commit-detail.ts`，分组在 `change-rows/group.ts`。
 */
import css from '../../css/changes.module.css';

/** 样式映射的对外出口：渲染测试要按作用域化后的真实类名查询元素。 */
export const changesStyles = css;
export { changeOf, isUntrackedFile, splitUntracked, discardMessage } from './change-rows/model.ts';
export type { ChangeInfo } from './change-rows/model.ts';
export { openTargetMenu, openChangeTargetMenu, openFileChangeMenu, openFolderChangeMenu } from './change-rows/menus.ts';
export {
	addToChatButton, ChangeFileShell, changeFileRow, ChangeFolderRow, ChangeFolderSubtree, changeTreeNodes,
	worktreeChangeNodes,
} from './change-rows/rows.ts';
export type {
	ChangeFileShellProps, ChangeFileRowFields, ChangeFolderRowProps, FolderRowFields, TreeRenderOptions,
	WorktreeRowFields,
} from './change-rows/rows.ts';
export { CommitDetail } from './change-rows/commit-detail.ts';
export type { CommitDetailProps } from './change-rows/commit-detail.ts';
export { ChangeGroup, ChangeGroupShell } from './change-rows/group.ts';
export type { ChangeGroupProps, ChangeGroupShellProps } from './change-rows/group.ts';
