/**
 * 可停止操作的停止入口。
 *
 * 只覆盖插件自己的面板范围：非阻塞操作在更改区顶上一行，阻塞操作用插件自己的覆盖层弹窗，
 * 二者都不触及 DSH 本体的界面与交互。
 */
import React from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { primaryButton, showConfirmation } from '../ui/dialog.ts';
import { cancellableEntriesOf } from './busy.ts';
import type { CancellableEntry } from './busy.ts';
import type { BusyEntry } from '../shared/types.ts';
import css from '../css/dialog.module.css';
import { t } from '../i18n.ts';
import { useModalFocus } from '../ui/modal-focus.ts';
import { IndeterminateProgress } from '../ui/progress.ts';

/** 停止入口的属性。 */
export interface CancelBannerProps {
	/** 当前仓库的忙碌记录。 */
	readonly busy: readonly BusyEntry[];
	/** 停止一次操作。 */
	readonly onCancel: (cancelKey: string) => void;
	/**
	 * 需要额外用行内形式呈现的停止键。
	 *
	 * 阻塞型操作收起弹窗后归到这里：操作仍在运行，行内必须保留可见的停止入口。
	 */
	readonly extraRowKeys?: readonly string[];
}

/**
 * 确认后停止一次操作。
 *
 * @param entry - 待停止的可停止项。
 * @param onCancel - 停止回调。
 * @returns 无。
 */
async function confirmCancel(entry: CancellableEntry, onCancel: (cancelKey: string) => void): Promise<void> {
	const ok = await showConfirmation({
		title: t("停止操作"),
		message: t(`要停止「{__p0__}」吗？\n\n该操作起的 git 进程会被终止，已经取回的数据保留，未完成的部分需要重新执行。`, { __p0__: entry.label }),
		confirmLabel: t("停止"), cancelLabel: t("继续等待"), danger: true,
	});
	if (ok) onCancel(entry.cancelKey);
}

/**
 * 非阻塞操作的一行停止入口。
 *
 * @param props - 见 {@link CancelBannerProps}。
 * @returns 行元素；没有可停止的非阻塞操作时返回 null。
 */
export function CancelRow({ busy, onCancel, extraRowKeys = [] }: CancelBannerProps): React.ReactElement | null {
	const rows = cancellableEntriesOf(busy).filter((entry) => entry.surface === 'row' || extraRowKeys.includes(entry.cancelKey));
	if (rows.length === 0) return null;
	return React.createElement(
		React.Fragment,
		null,
		...rows.map((entry) => React.createElement(
			'div',
			{ key: entry.cancelKey, className: css.cancelRow },
			React.createElement('div', { className: css.cancelRowMain },
				React.createElement('span', { className: css.cancelRowText }, t(`{__p0__} 进行中…`, { __p0__: entry.label })),
				React.createElement(IndeterminateProgress, { label: t(`{__p0__} 进行中…`, { __p0__: entry.label }) })),
			React.createElement(Button, {
				variant: 'ghost', size: 'sm', onClick: () => { void confirmCancel(entry, onCancel); },
			}, t("停止")),
		)),
	);
}

/** 阻塞操作停止弹窗的属性。 */
export interface CancelDialogProps extends CancelBannerProps {
	/** 关闭弹窗。 */
	readonly onClose: () => void;
}

/**
 * 阻塞操作的停止弹窗。
 *
 * 只在操作本身挡住其他功能时出现，说明界面为何不可用，并给出停止入口。
 *
 * @param props - 见 {@link CancelDialogProps}。
 * @returns 弹窗元素；没有可停止的阻塞操作时返回 null。
 */
export function CancelDialog({ busy, onCancel, onClose }: CancelDialogProps): React.ReactElement | null {
	const entry = cancellableEntriesOf(busy).find((item) => item.surface === 'dialog');
	const dialogRef = useModalFocus<HTMLDialogElement>(entry !== undefined, onClose);
	if (entry === undefined) return null;
	return React.createElement(
		'dialog',
		{ className: css.cancelDialog, open: true, 'aria-modal': 'true', 'aria-label': t("正在执行"), tabIndex: -1, ref: dialogRef },
		React.createElement('div', { className: css.dialogTitle }, t("正在执行")),
		React.createElement('div', { className: css.dialogHint }, t(`{__p0__} 需要一段时间，期间面板的部分功能不可用。`, { __p0__: entry.label })),
		React.createElement(IndeterminateProgress, { label: t(`{__p0__} 进行中…`, { __p0__: entry.label }) }),
		primaryButton({ label: t("停止"), onClick: () => { void confirmCancel(entry, onCancel).then(onClose); } }),
		React.createElement(Button, { variant: 'ghost', size: 'sm', onClick: onClose }, t("继续等待")),
	);
}
