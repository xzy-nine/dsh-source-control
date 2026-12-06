/**
 * 由 JS 动态切换、并与样式共用的全局名字。
 *
 * 这个名字不能随 CSS 模块作用域化：目标行分属不同模块的元素，样式侧写同一份字面量。
 */

/** 右键菜单打开时高亮目标行。 */
export const MENU_TARGET_CLASS = 'ggg-menu-target';

/**
 * 文件夹行正被吸住。
 *
 * 吸顶显隐只有滚动时才变，改走 DOM 类而不是 React 状态：滚动期间不重渲染，
 * 行名换成完整路径这一步只由样式完成。
 */
export const STUCK_FOLDER_CLASS = 'ggg-stuck-folder';
