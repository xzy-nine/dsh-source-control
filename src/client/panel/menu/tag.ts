/**
 * 标签类操作：检出、从标签创建分支、复制标签名、删除。
 */
import { checkoutCommit, createBranch, deleteTag } from '../../api/index.ts';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { checkoutFailureText } from '../git-messages.ts';
import { dangerConfirmItem, runHistory, tagItem, tagTargets, textThenRun, titledItem, type MenuBuilders } from './shared.ts';
import { t } from '../../i18n.ts';

export const BUILDERS: MenuBuilders = {
	checkoutTag: (ctx, meta) => tagItem(tagTargets(ctx), t("检出标签"), () => ({
		title: meta.title,
		onClick: runHistory(ctx, () => checkoutCommit(ctx.repo, ctx.commit.hash), checkoutFailureText),
	})),
	createBranchFromTag: (ctx, meta) => tagItem(tagTargets(ctx), t("从标签创建分支…"), () => titledItem(meta.title,
		textThenRun({ title: t("创建分支"), label: t("新分支名"), placeholder: 'feature/xxx' },
			(newName) => { runHistory(ctx, () => createBranch(ctx.repo, newName, ctx.commit.hash, true))(); }))),
	copyTagName: (ctx, meta) => tagItem(tagTargets(ctx), t("复制标签名"), (tagName) => ({
		title: meta.title,
		onClick: () => { void writeClipboard(tagName); },
	})),
	deleteTag: (ctx, meta) => tagItem(tagTargets(ctx), t("删除标签"), (tagName) => dangerConfirmItem(
		meta,
		{ title: t("删除标签"), message: t(`确定删除标签 {__p0__}？`, { __p0__: tagName }), checkboxLabel: t("同时删除远程标签") },
		runHistory(ctx, () => deleteTag(ctx.repo, tagName, ctx.deps.remotes.length > 0 ? ctx.deps.remotes[0].name : null)),
	)),
};
