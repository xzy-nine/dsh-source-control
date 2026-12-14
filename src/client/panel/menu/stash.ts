/**
 * 贮藏类操作：应用、弹出、从贮藏创建分支、丢弃、复制选择器。
 */
import { applyStash, branchFromStash, dropStash, popStash, throwIfError } from '../../api/index.ts';
import {
	copyRefNameItem, dangerConfirmItem, runHistory, textThenRun, withRefName, type MenuBuilder, type MenuBuilders, type MenuContext,
} from './shared.ts';
import { t } from '../../i18n.ts';

/**
 * 对贮藏执行一次 git 操作。
 *
 * 应用与弹出只差调用的命令，前置的引用名判定与后续的失败提示同构。
 *
 * @param act - 拿到选择器后的执行体。
 * @returns 菜单构建器。
 */
function stashAction(act: (ctx: MenuContext, selector: string) => Promise<string>): MenuBuilder {
	return withRefName((ctx, meta, selector) => ({
		title: meta.title, danger: meta.danger,
		onClick: runHistory(ctx, () => act(ctx, selector)),
	}));
}

export const BUILDERS: MenuBuilders = {
	applyStash: stashAction((ctx, selector) => applyStash(ctx.repo, selector, false)),
	popStash: stashAction((ctx, selector) => popStash(ctx.repo, selector, false)),
	branchFromStash: withRefName((ctx, meta, selector) => ({
		title: meta.title,
		onClick: textThenRun({ title: t("从贮藏创建分支"), label: t("新分支名"), placeholder: 'feature/xxx' }, (newName) => {
			void ctx.deps.run('history', async () => { throwIfError(await branchFromStash(ctx.repo, selector, newName)); });
		}),
	})),
	dropStash: withRefName((ctx, meta, selector) => dangerConfirmItem(
		meta,
		{ title: t("丢弃贮藏"), message: t(`确定丢弃贮藏 {__p0__}？`, { __p0__: selector }), checkboxLabel: t("我已知晓并继续") },
		() => { void ctx.deps.run('history', async () => { throwIfError(await dropStash(ctx.repo, selector)); }); },
	)),
	copyStashSelector: copyRefNameItem,
};
