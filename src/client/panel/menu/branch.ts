/**
 * 本地分支类操作：检出、创建、重命名、合并到、变基、复制引用名、删除。
 */
import {
	checkoutBranch, createBranch, deleteBranch, mergeIntoBranch, rebase, renameBranch,
} from '../../api/index.ts';
import { errorText } from '../../../shared/error-text.ts';
import type { MergeMode } from '../../shared/types.ts';
import { showConfirmation } from '../../ui/dialog.ts';
import type { ContextMenuItem } from '../../ui/context-menu.ts';
import { checkoutFailureText, withDescribedFailure } from '../git-messages.ts';
import { fillText } from '../menu-actions.ts';
import { localNameForRemoteBranch, remoteNameOfBranch } from '../../shared/github.ts';
import {
	copyRefNameItem, deleteRemoteBranchClick, isUnmergedRefusal, localBranchItem, refNameOf, remoteRefOf, runHistory, textThenRun, titledItem, withRefName, type MenuBuilders, type MenuContext,
} from './shared.ts';
import type { MenuActionMeta } from '../menu-actions.ts';
import { t } from '../../i18n.ts';

/** 合并方式，按菜单里的排列顺序。 */
const MERGE_MODES: readonly MergeMode[] = ['default', 'no-ff', 'squash'];

/** 每种合并方式的菜单项文案。 */
const MERGE_MODE_TITLES: Readonly<Record<MergeMode, string>> = {
	default: "默认合并",
	'no-ff': "强制合并提交",
	squash: "压缩为一次改动",
};

/** 每种合并方式在确认框里的动作描述。 */
const MERGE_MODE_ACTIONS: Readonly<Record<MergeMode, string>> = {
	default: "合并过去",
	'no-ff': "以合并提交的方式合并过去",
	squash: "压缩合并过去",
};

/**
 * 提交行右键的二级菜单：列出该提交尖端的本地与远程分支。
 *
 * 两份构建体（检出、删除）的差异只在文案与每项的动作，因此列项规则收在一处：远程分支名自带
 * 远程名前缀；没有可列的分支时不显示整项。
 *
 * @param meta - 菜单动作声明。
 * @param local - 要列出的本地分支名；为空且没有远程分支时不显示。
 * @param remote - 要列出的远程分支名。
 * @param itemOf - 每个分支的菜单项。
 * @param root - 菜单项上是否带危险色。
 * @returns 菜单项；两侧都没有分支时为 null。
 */
function tipBranchMenu(
	meta: MenuActionMeta,
	local: readonly string[],
	remote: readonly string[],
	itemOf: (name: string, isRemote: boolean) => ContextMenuItem,
	root: { readonly danger?: boolean } = {},
): ContextMenuItem | null {
	if (local.length === 0 && remote.length === 0) return null;
	return {
		title: meta.commitTitle, ...root,
		children: [
			...local.map((name) => itemOf(name, false)),
			...remote.map((name) => itemOf(name, true)),
		],
	};
}
/**
 * 一条检出本地分支的菜单项；当前分支上置灰，因为它已经检出。
 *
 * @param ctx - 构建上下文。
 * @param name - 本地分支名。
 * @param title - 菜单项文案。
 * @returns 菜单项。
 */
function localCheckoutItem(ctx: MenuContext, name: string, title: string): ContextMenuItem {
	return localBranchItem(ctx, name, { title, disabled: name === ctx.deps.head, onClick: checkoutClick(ctx, name) });
}
/**
 * 检出某个本地分支的点击处理函数。
 *
 * @param ctx - 构建上下文。
 * @param name - 要检出的本地分支名。
 * @returns 点击处理函数。
 */
function checkoutClick(ctx: MenuContext, name: string): () => void {
	return runHistory(ctx, () => withDescribedFailure(checkoutFailureText, () => checkoutBranch(ctx.repo, name, null)));
}
export const BUILDERS: MenuBuilders = {
	checkoutBranch: (ctx, meta) => {
		const { deps } = ctx;
		if (ctx.ref !== null) return localCheckoutItem(ctx, ctx.ref.name, meta.title);
		/*
		 * 提交行右键：本地尖端分支与远程尖端分支都列。远程分支按它自己的远程引用检出，新建的本地
		 * 分支名由 {@link localNameForRemoteBranch} 决定（`origin` 用短名，其余远程用全名）；本地
		 * 已有同名尖端分支时不重复列出。
		 */
		const localNames = new Set(ctx.tipBranches);
		const remoteTips = ctx.tipRemoteBranches.filter((name) => !localNames.has(localNameForRemoteBranch(name)));
		return tipBranchMenu(meta, ctx.tipBranches, remoteTips, (name, isRemote) => (isRemote
			? {
				title: fillText(meta.commitRemoteTitle, { name }),
				onClick: () => { void deps.run('history', () => withDescribedFailure(checkoutFailureText, () => checkoutBranch(ctx.repo, localNameForRemoteBranch(name), name))); },
			}
			: localCheckoutItem(ctx, name, name === deps.head ? fillText(meta.commitCurrentTitle, { name }) : name)));
	},
	createBranchFromRef: withRefName((ctx, meta, name) => titledItem(meta.title,
		textThenRun({ title: t("创建分支"), label: t("新分支名"), value: name, placeholder: 'feature/xxx' },
			(newName) => { runHistory(ctx, () => createBranch(ctx.repo, newName, `refs/heads/${name}`, true))(); }))),
	renameBranch: (ctx, meta) => {
		const name = refNameOf(ctx);
		if (name === null) return null;
		return localBranchItem(ctx, name, {
			title: meta.title, disabled: name === ctx.deps.head,
			onClick: textThenRun({ title: t("重命名分支"), label: t("新分支名"), value: name }, (newName) => {
				if (newName === name) return;
				runHistory(ctx, () => renameBranch(ctx.repo, name, newName))();
			}),
		});
	},
	mergeIntoBranch: (ctx, meta) => {
		const { deps } = ctx;
		/* 目标必须是该提交所在的分支尖端：非尖端时合并位置无法确定。 */
		const mergeInto = (name: string, mode: MergeMode) => (): void => {
			void (async () => {
				const titleText = t(MERGE_MODE_TITLES[mode]);
				const actionText = t(MERGE_MODE_ACTIONS[mode]);
				const ok = await showConfirmation({ title: titleText, message: t(`检出 {__p0__}，把当前分支{__p1__}，保持未提交状态？`, { __p0__: name, __p1__: actionText }), confirmLabel: t("合并"), danger: true });
				if (!ok) return;
				// 冲突提示放在刷新之后：run 内部先刷新面板，提示框不应挡住刷新。
				const conflicted = { current: false };
				await deps.run('history', async () => {
					const result = await mergeIntoBranch(ctx.repo, name, ctx.commit.hash, '', mode);
					if (result.mergeMessage !== null) deps.setCommitMessage(result.mergeMessage);
					conflicted.current = result.conflicted;
			}, `${t(MERGE_MODE_TITLES[mode])} ${name}`);
				if (conflicted.current) {
					await deps.announce(t("已检出到该分支并保持待合并状态，请在变更列表中解决冲突后再提交。"));
				}
			})();
		};
		/* 同一目标分支的三种合并方式做成二级菜单，默认方式排在最前。 */
		const modeItems = (name: string): ContextMenuItem[] => MERGE_MODES.map((mode) => ({
			title: t(MERGE_MODE_TITLES[mode]),
			onClick: mergeInto(name, mode),
		}));
		if (ctx.ref !== null) {
			const name = ctx.ref.name;
			if (name === deps.head || !ctx.tipBranches.includes(name)) return null;
			return localBranchItem(ctx, name, { title: meta.title, children: modeItems(name) });
		}
		const tips = ctx.tipBranches.filter((name) => name !== deps.head);
		if (tips.length === 0) return null;
		if (tips.length === 1) {
			return localBranchItem(ctx, tips[0], {
				title: fillText(meta.commitItemTitle, { name: tips[0] }),
				children: modeItems(tips[0]),
			});
		}
		return {
			title: meta.commitTitle,
			children: tips.map((name) => localBranchItem(ctx, name, { title: name, children: modeItems(name) })),
		};
	},
	rebaseOnto: (ctx, meta) => {
		/* 远程标记用完整引用：本地分支与它同名时短名会被 git 解析到本地分支。 */
		const obj = ctx.ref === null ? ctx.commit.hash
			: ctx.ref.type === 'remote' ? remoteRefOf(ctx.ref.name) : ctx.ref.name;
		const label = ctx.ref !== null ? ctx.ref.name : ctx.commit.hash.slice(0, 7);
		return {
			title: meta.title, disabled: ctx.isUncommitted,
			onClick: () => {
				void (async () => {
					const ok = await showConfirmation({ title: t("变基"), message: t(`把当前分支变基到 {__p0__}？`, { __p0__: label }), confirmLabel: t("变基"), danger: true });
					if (ok) runHistory(ctx, () => rebase(ctx.repo, obj))();
				})();
			},
		};
	},
	copyBranchName: (ctx, meta) => copyRefNameItem(ctx, meta),
	deleteBranch: (ctx, meta) => {
		const { deps } = ctx;
		const remove = (name: string) => (): void => {
			void (async () => {
				// 当前分支不可删除：直接说明原因，而不是置灰等 git 报错。
				if (name === deps.head) {
					await deps.notify(t(`分支 {__p0__} 是当前检出的分支，不能删除。请先切换到其他分支再删除。`, { __p0__: name }));
					return;
				}
				/*
				 * 两步删除：
				 * 1. 先问一次是否删除，确认后按非强制删除 —— 已合并的分支到此结束；
				 * 2. git 以「未合并」拒绝时，再弹一次说明后果并问是否强制删除；
				 *    其余拒绝原因（被别的工作树检出等）直接给出原因，不提供强删。
				 *
				 * 两次删除都走 `run`：忙碌状态、失败提示与删除后的刷新由它负责。拒绝原因在
				 * 操作体里接收、不抛错，由外层决定下一步。
				 */
				const confirmed = await showConfirmation({
					title: t("删除本地分支"), message: t(`确定删除本地分支 {__p0__}？`, { __p0__: name }),
					danger: true,
					confirmLabel: t("删除"),
				});
				if (!confirmed) return;
				const first = { refusal: null as string | null };
				await deps.run('history', async () => {
					try {
						await deleteBranch(ctx.repo, name, false);
					} catch (error) {
						// 拒绝原因由外层决定下一步：未合并时询问是否强删，其余直接提示。
						first.refusal = errorText(error);
					}
				});
				if (first.refusal === null) return;
				if (!isUnmergedRefusal(first.refusal)) {
					await deps.notify(t(`删除分支 {__p0__} 失败：{__p1__}`, { __p0__: name, __p1__: first.refusal }));
					return;
				}
				const force = await showConfirmation({
					title: t("分支尚未合并"),
					message: t(`分支 {__p0__} 还有未合并到其他分支的提交，删除后无法通过该分支找回。\n\n确定要强制删除吗？`, { __p0__: name }),
					confirmLabel: t("强制删除"), danger: true,
				});
				if (!force) return;
				void deps.run('history', async () => { await deleteBranch(ctx.repo, name, true); });
			})();
		};
		const removeRemote = (name: string) => (): void => {
			const remote = remoteNameOfBranch(name);
			if (remote !== '') deleteRemoteBranchClick(ctx, name, remote)();
		};
		if (ctx.ref !== null) {
			const name = ctx.ref.name;
			// 被别的工作树检出的分支同样不可删除：git 会以 `used by worktree` 拒绝。
			return localBranchItem(ctx, name, { title: meta.title, danger: meta.danger, onClick: remove(name) });
		}
		/*
		 * 提交行右键只列以该提交为尖端的本地与远程分支：包含该提交的分支（在其之上的分支）
		 * 删除后不影响此提交，列入会让「删除分支」指向与所选提交无关的分支。
		 * 远程分支名自带远程名前缀，无需另加后缀。
		 */
		const localTips = ctx.tipBranches.filter((name) => name !== deps.head);
		return tipBranchMenu(meta, localTips, ctx.tipRemoteBranches, (name, isRemote) => (isRemote
			? { title: name, onClick: removeRemote(name) }
			: localBranchItem(ctx, name, { title: name, onClick: remove(name) })), { danger: meta.danger });
	},
};
