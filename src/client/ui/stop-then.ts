/**
 * 阻止冒泡后执行：行内按钮的点击处理函数。
 *
 * 面板里的行与分组本身也带点击与右键手势，不阻止冒泡会让一次点击同时触发按钮与行的动作。
 */
import type React from 'react';

/**
 * 阻止冒泡后执行。
 *
 * @param act - 点击后执行的动作。
 * @returns 点击处理函数。
 */
export function stopThen(act: () => void): (event: React.MouseEvent<HTMLElement>) => void {
	return (event) => {
		event.stopPropagation();
		act();
	};
}
