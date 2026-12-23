/**
 * 引用筛选弹窗：搜索、快捷勾选、多选列表。
 */
import React from 'react';
import {
	Button, Checkbox,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { RemoteRefIcon, TagRefIcon } from '../../ui/ref-icons.ts';
import { GitGraphIcon } from '../../ui/plugin-icon.ts';
import type { RefItem } from '../../shared/types.ts';
import css from '../../css/ref-filter-dialog.module.css';
import { cx } from '../../css/cx.ts';
import { t } from '../../i18n.ts';
import { REF_KIND_LABEL } from '../../api/index.ts';
import { useModalFocus } from '../../ui/modal-focus.ts';

/**
 * 一条快捷选项：勾选框 + 名称 + 说明。
 *
 * @param checked - 是否勾选。
 * @param onToggle - 勾选变更回调，入参为勾选控件给出的新状态。
 * @param label - 选项名称。
 * @param hint - 选项说明。
 * @returns 选项元素。
 */
function quickFilterItem(checked: boolean, onToggle: (next: boolean) => void, label: string, hint: string): React.ReactElement {
	return React.createElement('label', { className: css.filterQuickItem },
		React.createElement(Checkbox, { checked, onChange: onToggle, label: '' }),
		React.createElement('span', { className: css.filterQuickLabel }, label),
		React.createElement('span', { className: css.filterQuickHint }, hint));
}
/** 引用筛选弹窗的属性。 */
export interface RefFilterDialogProps {
	readonly refs: readonly RefItem[];
	/** 勾选的引用 id 集合：手动筛选与两种规则模式共用一个展示口径。 */
	readonly selected: ReadonlySet<string>;
	readonly search: string;
	readonly onSearch: (search: string) => void;
	readonly onToggle: (id: string) => void;
	readonly onSelectAll: (checked: boolean) => void;
	/** 「全部」的勾选态：由筛选模式给出，不按列表反推。 */
	readonly allChecked: boolean;
	readonly autoChecked: boolean;
	readonly onToggleAuto: (checked: boolean) => void;
	readonly onClose: () => void;
}

/**
 * 引用筛选弹窗：搜索、快捷勾选、多选列表。
 *
 * @param props - 见 {@link RefFilterDialogProps}。
 * @returns 弹窗元素。
 */
export function RefFilterDialog({ refs, selected, search, onSearch, onToggle, onSelectAll, allChecked, autoChecked, onToggleAuto, onClose }: RefFilterDialogProps): React.ReactElement {
	const dialogRef = useModalFocus<HTMLDivElement>(true, onClose);
	const filtered = refs.filter((ref) => search === '' || ref.name.includes(search) || ref.hash.includes(search));
	return React.createElement(
		'div',
		{ className: css.filterBackdrop, onClick: onClose },
		React.createElement(
			'div',
			{
				className: css.filterDialog, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('筛选分支与标签'),
				tabIndex: -1, ref: dialogRef, onClick: (event: React.MouseEvent<HTMLDivElement>) => { event.stopPropagation(); },
			},
			// 顶部：搜索框 + 已选徽章 + 确定按钮
			React.createElement(
				'div',
				{ className: css.filterTop },
				React.createElement('input', {
					type: 'text', className: css.filterSearch, placeholder: t("搜索分支、标签…"),
					value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { onSearch(event.currentTarget.value); },
				}),
				React.createElement('span', { className: css.filterBadge }, `${selected.size}`),
				React.createElement(Button, { variant: 'primary', size: 'sm', onClick: onClose }, t("确定")),
			),
			// 快捷选项
			React.createElement(
				'div',
				{ className: css.filterQuick },
				quickFilterItem(allChecked, () => { onSelectAll(!allChecked); }, t("全部"), t("显示所有分支与标签")),
				quickFilterItem(autoChecked, onToggleAuto, t("自动"), t("当前分支、上游与分叉来源分支")),
			),
			// 引用列表
			React.createElement(
				'div',
				{ className: css.filterList },
				...filtered.map((ref) => {
					const isChecked = selected.has(ref.id);
					return React.createElement(
						'label',
						{ key: ref.id, className: cx(css.filterRow, isChecked && css.isChecked) },
						React.createElement(Checkbox, { checked: isChecked, onChange: () => { onToggle(ref.id); }, label: '' }),
						ref.type === 'branch' && React.createElement(GitGraphIcon, { size: 14, className: css.filterIcon }),
						ref.type === 'remote' && React.createElement(RemoteRefIcon),
						ref.type === 'tag' && React.createElement(TagRefIcon),
						React.createElement('span', { className: css.filterName }, ref.name),
						React.createElement('span', { className: css.filterHash }, ref.hash.slice(0, 7)),
						React.createElement('span', { className: css.filterKind }, t(REF_KIND_LABEL[ref.type])),
					);
				}),
			),
		),
	);
}
