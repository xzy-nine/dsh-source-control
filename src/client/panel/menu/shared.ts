/**
 * 右键菜单的构建上下文与共用构件：分支项置灰、远程分支弹名、复制引用名、确认后执行、标签二级菜单。
 */
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { deleteRemoteBranch } from '../../api/index.ts';
import { errorText } from '../../../shared/error-text.ts';
import type { ContextMenuItem } from '../../ui/context-menu.ts';
import { showCheckbox, showConfirmation, showText } from '../../ui/dialog.ts';
import type { CheckboxOptions, ConfirmationOptions, TextOptions } from '../../ui/dialog.ts';
import { refIdOf } from '../../shared/ref-id.ts';
import { localNameForRemoteBranch } from '../../shared/github.ts';
import { remotePushFailureText } from '../git-messages.ts';
import type { MenuActionMeta } from '../menu-actions.ts';
import type { BusyScope, Commit, Remote } from '../../shared/types.ts';
import type { RepoCommands } from '../use-repo-commands.ts';
import { t } from '../../i18n.ts';

/** 引用菜单识别出的目标。 */
export interface RefMenuTarget {
	/** 引用类型：head / remote / tag / stash。 */
	readonly type: string;
	/** 引用名称。 */
	readonly name: string;
	/** 远程名；远程分支时提供。 */
	readonly remote?: string | null;
}

/** 右键菜单的依赖面。 */
export interface GraphMenuDeps extends Pick<
	RepoCommands,
	'handleCreateArchive' | 'handleCreatePullRequest' | 'canCreatePullRequest'
> {
	/** 当前工作树路径。 */
	readonly workingTreePath: string | null;
	/**
	 * 执行一次仓库操作并刷新；菜单里的操作都属于 history 影响面。
	 *
	 * `intent` 是给日志用的用户意图描述（如「检出分支 dev」）：日志里只有 git 命令时
	 * 无法把「用户点了什么」和命令对上。
	 */
	readonly run: (scope: BusyScope, operation: () => Promise<void>, intent?: string) => Promise<void>;
	/** 远端列表。 */
	readonly remotes: readonly Remote[];
	/** 当前分支名。 */
	readonly head: string | null;
	/** 失败提示：说明失败原因，或当前条件下操作无法进行的原因。 */
	readonly notify: (message: string) => Promise<void>;
	/** 结果告知：动作已完成的结论与需要用户继续处理的状态。 */
	readonly announce: (message: string, tone?: 'success' | 'info') => Promise<void>;
	/** 被别的工作树检出的本地分支：照常显示，但检出、删除与重命名不可用。 */
	readonly foreignBranches?: readonly string[];
	/** 写入提交信息框；合并到选中分支后填入 git 生成的初始信息。 */
	readonly setCommitMessage: (message: string) => void;
}

/** 一次构建的上下文。 */
export interface MenuContext {
	readonly deps: GraphMenuDeps;
	readonly commit: Commit;
	/** 引用标记右键时的目标；提交行右键为 null。 */
	readonly ref: RefMenuTarget | null;
	readonly repo: string;
	readonly isUncommitted: boolean;
	/** 以该提交为尖端的本地分支。 */
	readonly tipBranches: readonly string[];
	/** 以该提交为尖端的远程分支，形态为 `远程名/分支名`。 */
	readonly tipRemoteBranches: readonly string[];
	/** 包含该提交的远程分支。 */
	readonly remoteBranches: readonly string[];
	readonly tagNames: readonly string[];
	/** 该提交是否在当前分支上；重置这类改写当前分支的操作据此显示。 */
	readonly onCurrentBranch: boolean;
	/**
	 * 被别的工作树检出的本地分支。
	 *
	 * 这类分支照常作为标签显示，但检出、删除与重命名都会失败或改变别的工作树的检出状态，
	 * 菜单项因此置为不可用并说明原因。
	 */
	readonly foreignBranches: ReadonlySet<string>;
}

/** 一个菜单构建器的签名：同一份上下文，返回菜单项或 `null`。 */
export type MenuBuilder = (ctx: MenuContext, meta: MenuActionMeta) => ContextMenuItem | null;

/** 一组按操作 id 索引的构建器。 */
export type MenuBuilders = Readonly<Record<string, MenuBuilder>>;

/** 一项引用操作：元数据来自 `menu-actions.json`，处理函数在 `BUILDERS` 里按 id 绑定。 */
export interface MenuAction extends MenuActionMeta {
	/**
	 * 构建菜单项。
	 *
	 * @param ctx - 构建上下文。
	 * @returns 菜单项；该上下文下不适用时为 null。
	 */
	build(ctx: MenuContext): ContextMenuItem | null;
}

/**
 * 去掉远程分支短名的远程名前缀。
 *
 * @param name - 远程分支短名，形态为 `远程名/分支名`。
 * @returns 分支名。
 */
export function shortBranchName(name: string): string {
	return name.replace(/^[^/]+\//, '');
}

/**
 * 判定 `git branch -d` 的拒绝原因是否是「分支未合并」。
 *
 * git 的措辞随版本与语言环境不同（英文为 `not fully merged`），执行层已固定英文环境；
 * 其余拒绝原因（被别的工作树检出、分支不存在等）不属于可强制删除的情形，应原样说明。
 *
 * @param message - `git branch -d` 失败时的 stderr 文本。
 * @returns 是未合并导致时为 true。
 */
export function isUnmergedRefusal(message: string): boolean {
	return /not fully merged/i.test(message);
}

/** 分支被别的工作树检出时给出的说明；用于不可用的菜单项。 */
const FOREIGN_BRANCH_HINT = "该分支正被别的工作树检出，不能在此工作树操作";

/**
 * 判定一个本地分支能否在本工作树操作。
 *
 * @param ctx - 构建上下文。
 * @param name - 本地分支名。
 * @returns 被别的工作树检出时为 true。
 */
export function isForeignBranch(ctx: MenuContext, name: string): boolean {
	return ctx.foreignBranches.has(name);
}

/**
 * 把一项本地分支操作渲染成菜单项：被别的工作树检出时置灰并说明原因。
 *
 * @param ctx - 构建上下文。
 * @param name - 本地分支名。
 * @param item - 可用时的菜单项。
 * @returns 菜单项。
 */
export function localBranchItem(ctx: MenuContext, name: string, item: ContextMenuItem): ContextMenuItem {
	if (!isForeignBranch(ctx, name)) return item;
	return { ...item, disabled: true, title: `${item.title}（${t(FOREIGN_BRANCH_HINT)}）` };
}

/**
 * 取远程分支在 git 命令里使用的引用名。
 *
 * 一律给完整引用。短名在有同名本地分支时会被 git 解析到那个本地分支；而「没有同名分支」的
 * 判断依赖分支清单是否已加载，条件给不出确定结果时就会退回短名，撞名与不撞名的行为因此不一致。
 * 完整引用在任何情形下都只指向那一个远程跟踪引用。
 *
 * @param name - 远程分支短名。
 * @returns 交给 git 的引用名。
 */
export function remoteRefOf(name: string): string {
	return refIdOf(name, 'remote');
}

/**
 * 把一项远程分支操作渲染成菜单项：先问本地分支名，确认后执行。
 *
 * 输入框预填的本地分支名按远程给出（见 {@link localNameForRemoteBranch}），可改。
 *
 * @param ctx - 构建上下文。
 * @param meta - 操作元数据，取菜单名称。
 * @param title - 输入框标题。
 * @param act - 拿到本地分支名后的执行体；入参为已收窄的引用目标。
 * @param placeholder - 输入框占位提示。
 * @returns 菜单项；没有引用目标时为 null。
 */
export function branchFromRemoteItem(
	ctx: MenuContext,
	meta: MenuActionMeta,
	title: string,
	act: (ref: RefMenuTarget, localName: string) => void,
	placeholder = '',
): ContextMenuItem | null {
	const ref = ctx.ref;
	if (ref === null) return null;
	return {
		title: meta.title,
		onClick: () => {
			void (async () => {
				const localName = await showText({ title, label: t("本地分支名"), value: localNameForRemoteBranch(ref.name), placeholder });
				if (localName !== null && localName !== '') act(ref, localName);
			})();
		},
	};
}

/**
 * 把「复制引用名」渲染成菜单项。
 *
 * @param ctx - 构建上下文。
 * @param meta - 操作元数据，取菜单名称。
 * @returns 菜单项；没有引用目标时为 null。
 */
export function copyRefNameItem(ctx: MenuContext, meta: MenuActionMeta): ContextMenuItem | null {
	const name = refNameOf(ctx);
	if (name === null) return null;
	return { title: meta.title, onClick: () => { void writeClipboard(name); } };
}

/**
 * 把一次询问包成点击处理函数；答案交给执行体。
 *
 * @param ask - 询问；解析值为用户给出的答案。
 * @param act - 拿到答案后的执行体。
 * @returns 点击处理函数。
 */
function afterAnswer<A>(ask: () => Promise<A>, act: (answer: A) => void): () => void {
	return () => {
		void (async () => { act(await ask()); })();
	};
}

/**
 * 先弹确认框，确认后执行一步仓库操作。
 *
 * @param confirm - 确认框选项。
 * @param act - 确认后的执行体。
 * @returns 点击处理函数。
 */
export function confirmThenRun(confirm: ConfirmationOptions, act: () => void): () => void {
	return afterAnswer(() => showConfirmation(confirm), (ok) => { if (ok) act(); });
}

/**
 * 先弹勾选确认框，勾选并确认后执行一步仓库操作。
 *
 * 用于不可撤销的删除与丢弃；未勾选时确认按钮禁用。
 *
 * @param options - 勾选确认框选项。
 * @param act - 确认后的执行体。
 * @returns 点击处理函数。
 */
export function checkboxThenRun(options: CheckboxOptions, act: () => void): () => void {
	return afterAnswer(() => showCheckbox(options), (ok) => { if (ok) act(); });
}

/**
 * 渲染一个勾选确认后执行的危险菜单项。
 *
 * 危险样式取自注册表元数据，确认框文案由调用方给出。
 *
 * @param meta - 操作元数据。
 * @param ask - 勾选确认框的标题、正文与勾选文案。
 * @param act - 确认后的执行体。
 * @returns 菜单项。
 */
export function dangerConfirmItem(
	meta: MenuActionMeta,
	ask: { title: string; message: string; checkboxLabel: string },
	act: () => void,
): ContextMenuItem {
	return {
		title: meta.title, danger: meta.danger,
		onClick: checkboxThenRun({ ...ask, danger: true }, act),
	};
}

/**
 * 把一步仓库操作包成点击处理函数。
 *
 * 菜单里的操作都属于 history 影响面：点击即发起并让面板记忙碌，失败由面板的 run 统一转成提示。
 * 命令域函数失败即抛出，这里的 failureText 只在捕获后改写展示文本。
 *
 * @param ctx - 构建上下文。
 * @param act - 要执行的仓库操作。
 * @param failureText - 失败文本的改写；省略时原样上报 git 的说明。
 * @returns 点击处理函数。
 */
export function runHistory(ctx: MenuContext, act: () => Promise<void>, failureText?: (message: string) => string): () => void {
	return () => {
		void ctx.deps.run('history', async () => {
			try {
				await act();
			} catch (error) {
				if (failureText !== undefined) throw new Error(failureText(errorText(error)));
				throw error;
			}
		});
	};
}

/**
 * 删除远程分支的点击处理：勾选确认后按远程与短名删除。
 *
 * @param ctx - 构建上下文。
 * @param name - 远程分支短名，形态为 `远程名/分支名`。
 * @param remote - 远程名。
 * @returns 点击处理函数。
 */
export function deleteRemoteBranchClick(ctx: MenuContext, name: string, remote: string): () => void {
	return checkboxThenRun({
		title: t("删除远程分支"), message: t(`确定删除远程分支 {__p0__}？`, { __p0__: name }),
		checkboxLabel: t("我已知晓并继续"), danger: true,
	}, runHistory(ctx, () => deleteRemoteBranch(ctx.repo, shortBranchName(name), remote), remotePushFailureText));
}

/**
 * 先弹输入框，取到非空文本后执行一步仓库操作。
 *
 * @param options - 输入框选项。
 * @param act - 拿到文本后的执行体。
 * @returns 点击处理函数。
 */
export function textThenRun(options: TextOptions, act: (value: string) => void): () => void {
	return afterAnswer(() => showText(options), (value) => {
		if (value !== null && value !== '') act(value);
	});
}

/**
 * 一项只带标题与点击动作的菜单项。
 *
 * 引用菜单的标题来自菜单声明，动作由发起函数（输入框、确认框之类的二次交互）给出。
 *
 * @param title - 菜单项文案。
 * @param onClick - 点击处理函数。
 * @returns 菜单项。
 */
export function titledItem(title: string, onClick: () => void): ContextMenuItem {
	return { title, onClick };
}
/**
 * 把一个需要引用名的构建器包成菜单构建器。
 *
 * 引用菜单的目标来自被点击的引用标记；提交行右键时没有引用。
 *
 * @param build - 拿到引用名后的构建体。
 * @returns 菜单构建器；没有引用目标时返回 null。
 */
export function withRefName(build: (ctx: MenuContext, meta: MenuActionMeta, name: string) => ContextMenuItem): MenuBuilder {
	return (ctx, meta) => {
		const name = refNameOf(ctx);
		return name === null ? null : build(ctx, meta, name);
	};
}

/**
 * 取当前引用操作的引用名。
 *
 * @param ctx - 构建上下文。
 * @returns 引用名；提交行右键时为 null。
 */
export function refNameOf(ctx: MenuContext): string | null {
	return ctx.ref === null ? null : ctx.ref.name;
}

/**
 * 取一项标签操作的目标标签。
 *
 * 引用菜单右键时只有被点击的那个标签；提交行右键时是该提交上的全部标签。
 *
 * @param ctx - 构建上下文。
 * @returns 目标标签名；无目标时为空数组。
 */
export function tagTargets(ctx: MenuContext): readonly string[] {
	return ctx.ref !== null ? [ctx.ref.name] : ctx.tagNames;
}

/**
 * 把一项标签操作渲染成菜单项。
 *
 * 只有一个目标时直接显示该项；多个目标时收进以标签名为子项的二级菜单，`danger`
 * 一并带到子项，危险操作在二级菜单里仍保持危险样式。
 * 没有目标时不显示该项。
 *
 * @param targets - 目标标签名。
 * @param parentTitle - 多个目标时二级菜单入口的文案。
 * @param build - 由标签名构造菜单项。
 * @returns 菜单项；无目标时为 null。
 */
export function tagItem(targets: readonly string[], parentTitle: string, build: (tagName: string) => ContextMenuItem): ContextMenuItem | null {
	if (targets.length === 0) return null;
	if (targets.length === 1) return build(targets[0]);
	return {
		title: parentTitle,
		children: targets.map((name) => {
			const item = build(name);
			return { title: name, danger: item.danger, onClick: item.onClick };
		}),
	};
}
