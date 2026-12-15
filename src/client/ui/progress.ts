/**
 * 不确定进度条：用于没有可测百分比的进行中操作。
 */
import React from 'react';
import css from '../css/progress.module.css';
import { t } from '../i18n.ts';

/**
 * 渲染一条不确定进度条。
 *
 * @param label - 无障碍名称；省略时取「正在执行」。
 * @returns 进度条元素。
 */
export function IndeterminateProgress({ label }: { readonly label?: string }): React.ReactElement {
	return React.createElement('div', {
		className: css.bar,
		role: 'progressbar',
		'aria-label': label ?? t('正在执行'),
	}, React.createElement('span', { className: css.fill }));
}
