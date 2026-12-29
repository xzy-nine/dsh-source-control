/**
 * 提交行与引用标记的右键菜单：菜单装配与依赖面。
 *
 * 操作元数据（id、`refTypes`、`commitTarget`、菜单名称与排列顺序）以 `menu-actions.json` 为唯一
 * 数据源，经 ./menu-actions.ts 补缺省后读入；处理函数按域放在 ./menu/ 下，由 ./menu/registry.ts
 * 合成一张表。新增一项操作 = 在 JSON 里加一条 + 在对应域模块里补一个同 id 的处理函数。
 *
 * 提交菜单的顺序另在本文件的 `buildCommitItems` 中给出：新增作用于提交行的操作时需在那里列出，
 * 引用菜单则自动按 `refTypes` 过滤。
 */
import {
	addTag, branchesContaining, checkoutCommit, cherrypickCommit, createBranch, resetToCommit, revertCommit,
} from '../../api/index.ts';
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { openExternal, showContextMenu, type ContextMenuItem } from '../../ui/context-menu.ts';
import { showSelect, showText } from '../../ui/dialog.ts';
import { forgeCommitOf, forgeRemoteNames } from '../../shared/forge.ts';
import { remoteNameOfBranch } from '../../shared/github.ts';
import { checkoutFailureText, withDescribedFailure } from '../git-messages.ts';
import { COMMIT_MENU, MENU_ACTIONS } from '../menu-actions.ts';
import type { Commit } from '../../shared/types.ts';
import { MENU_TARGET_CLASS } from '../../css/state-classes.ts';
import { checkboxThenRun, textThenRun } from '../menu/shared.ts';
import type { GraphMenuDeps, MenuAction, MenuContext, RefMenuTarget } from '../menu/shared.ts';
export type { GraphMenuDeps, RefMenuTarget } from '../menu/shared.ts';
import { BUILDERS } from '../menu/registry.ts';
import { t } from '../../i18n.ts';


/**
 * 注册表：元数据取自生成的 `MENU_ACTIONS`，处理函数按 id 绑定。
 *
 * 数组顺序即 JSON 里的顺序，提交菜单与引用菜单都按它渲染。
 */
const TITLE_FIELDS = ['title', 'commitTitle', 'commitItemTitle', 'commitCurrentTitle', 'commitRemoteTitle'] as const;
const ACTIONS: readonly MenuAction[] = MENU_ACTIONS.map((meta) => {
	const action = {
		...meta,
		/*
		 * 每个操作各自给 `run` 注入意图：菜单项的处理函数在构建时就绑定了操作，日志因此能记下
		 * 用户点的是哪一项，而不只是随后执行了哪条 git 命令。
		 */
		build: (ctx: MenuContext) => BUILDERS[meta.id](
			{ ...ctx, deps: { ...ctx.deps, run: (scope, operation) => ctx.deps.run(scope, operation, meta.title) } },
			action,
		),
	} as MenuAction;
	for (const field of TITLE_FIELDS) {
		Object.defineProperty(action, field, { enumerable: true, get: () => t(meta[field]) });
	}
	return action;
});

/** 按 id 取一项引用操作。 */
const ACTION_BY_ID = new Map(ACTIONS.map((action) => [action.id, action]));

/** 「该提交被哪些分支包含」的查询结果。 */
type Containing = { local: string[]; remote: string[]; foreign: string[] };

/** 尚未查询或查询失败时使用的空结果。 */
const EMPTY_CONTAINING: Containing = { local: [], remote: [], foreign: [] };

/**
 * 构建一次菜单的上下文。
 *
 * @param deps - 菜单依赖面。
 * @param commit - 目标提交。
 * @param ref - 引用目标；提交行右键为 null。
 * @param currentHashes - 当前分支可达的提交哈希集合。
 * @returns 构建上下文。
 */
function makeContext(deps: GraphMenuDeps, commit: Commit, ref: RefMenuTarget | null, currentHashes: ReadonlySet<string>, containing: Containing = EMPTY_CONTAINING): MenuContext {
	const isUncommitted = commit.hash === '*';
	return {
		deps, commit, ref, repo: deps.workingTreePath as string, isUncommitted,
		tipBranches: isUncommitted ? [] : (commit.heads ?? []),
		// 远程 HEAD 是指向分支的符号引用，不作为可签出的目标。
		tipRemoteBranches: isUncommitted
			? []
			: (commit.remotes ?? []).map((remote) => remote.name).filter((name) => !name.endsWith('/HEAD')),
		remoteBranches: containing.remote.length > 0
			? containing.remote
			: (commit.remotes ?? []).map((remote) => remote.name),
		tagNames: (commit.tags ?? []).map((tag) => tag.name),
		onCurrentBranch: isUncommitted || currentHashes.has(commit.hash),
		foreignBranches: new Set([...(deps.foreignBranches ?? []), ...containing.foreign]),
	};
}

/**
 * 查询该提交被哪些分支包含。
 *
 * 分支只由尖端提交标识，中间提交的 `heads` 为空，因此必须向 git 追问。查询要跑几个子进程，
 * 菜单不等它：先用空结果弹出，结果到达后整份替换菜单项。
 *
 * @param deps - 菜单依赖面。
 * @param commit - 目标提交。
 * @returns 包含关系；无需查询或查询失败时为空结果。
 */
function containingOf(deps: GraphMenuDeps, commit: Commit): Promise<Containing> {
	if (deps.workingTreePath === null || commit.hash === '*') return Promise.resolve(EMPTY_CONTAINING);
	return branchesContaining(deps.workingTreePath, commit.hash).catch(() => EMPTY_CONTAINING);
}

/**
 * 构建提交行右键菜单项。
 *
 * 分支与标签操作都取自注册表：分支操作直接渲染，标签操作按 `commitTarget` 属性渲染，
 * 因此提交菜单与引用菜单共用同一份定义。
 *
 * @param ctx - 构建上下文。
 * @returns 菜单项。
 */
function buildCommitItems(ctx: MenuContext): ContextMenuItem[] {
	const { commit, deps, isUncommitted } = ctx;
	// 只有已同步到托管站远程的提交才有对应网页：本地独有的提交打开会得到 404。
	const forgeRemotes = forgeRemoteNames(deps.remotes);
	const onForge = ctx.remoteBranches.some((branch) => forgeRemotes.has(remoteNameOfBranch(branch)));
	const forgeCommit = isUncommitted || !onForge ? null : forgeCommitOf(deps.remotes, commit.hash);
	const byId = (id: string): ContextMenuItem | null => ACTION_BY_ID.get(id)?.build(ctx) ?? null;
	const push = (items: ContextMenuItem[], item: ContextMenuItem | null): void => { if (item !== null) items.push(item); };
	/**
	 * 构建作用于提交标签的操作。
	 *
	 * 这些操作与引用菜单共用注册表，按 `commitTarget` 属性取出。Menu 只渲染一层二级菜单，
	 * 因此这里平铺一层，不另套「标签」分组；多标签时各操作自身已收进以标签名为子项的
	 * 二级菜单，再加一层会超出 Menu 的能力而无法点击。
	 *
	 * @returns 标签操作的菜单项；无适用项时为空数组。
	 */
	const tagActions = (): ContextMenuItem[] => (
		isUncommitted ? [] : collectActions(ctx, (action) => action.commitTarget === 'tag')
	);
	const tagItems = tagActions();

	const items: ContextMenuItem[] = [];
	push(items, { title: t(COMMIT_MENU.openOnForge, { name: forgeCommit?.name ?? '' }), visible: forgeCommit !== null, onClick: () => { openExternal(forgeCommit?.url as string); } });
	// 首项隐藏时不留一条悬空的分隔线在菜单顶部。
	items.push({ type: 'divider', visible: forgeCommit !== null });
	push(items, byId('checkoutBranch'));
	push(items, { title: COMMIT_MENU.checkoutDetached, disabled: isUncommitted, onClick: () => { void deps.run('history', () => withDescribedFailure(checkoutFailureText, () => checkoutCommit(ctx.repo, commit.hash))); } });
	items.push(DIVIDER);
	push(items, {
		title: COMMIT_MENU.createBranch, disabled: isUncommitted,
		onClick: textThenRun({ title: t("创建分支"), label: t("新分支名"), placeholder: 'feature/xxx' },
			(name) => { void deps.run('history', async () => { await createBranch(ctx.repo, name, commit.hash, true); }); }),
	});
	push(items, byId('deleteBranch'));
	// PR 是分支级操作，作用于当前分支而非选中的提交；条件不满足时该项自身返回 null。
	push(items, byId('createPullRequest'));
	// 标签相关操作自成一组：用分割线与上方的分支操作、下方的提交操作隔开。
	// 未提交伪提交上既不能创建标签、也没有标签可操作，整组不显示。
	if (!isUncommitted) {
		items.push(DIVIDER);
		push(items, { title: COMMIT_MENU.createTag, onClick: () => {
			void (async () => {
				const name = await showText({ title: t("创建标签"), label: t("标签名"), placeholder: 'v1.0.0' });
				if (name === null || name === '') return;
				/*
				 * 创建后一并推送到远程：标签与它指向的提交一起发布，不需要单独推送。
				 * 没有远程时只创建本地标签；多个远程时由用户选一个，不静默挑第一个。
				 */
				const { remotes } = deps;
				const remote = remotes.length === 0 ? null
					: remotes.length === 1 ? remotes[0].name
						: await showSelect({ title: t("推送标签到远程"), options: remotes.map((item) => ({ value: item.name, label: item.name })) });
				// 多远程时取消（null）与空选择都按用户取消处理；没有远程时 remote 为 null，只创建本地标签。
				if (remotes.length > 1 && (remote === null || remote === '')) return;
				void deps.run('history', async () => { await addTag(ctx.repo, name, commit.hash, 0, '', false, remote); });
			})();
		} });
		for (const item of tagItems) items.push(item);
	}
	items.push(DIVIDER);
	push(items, { title: COMMIT_MENU.cherrypick, disabled: isUncommitted, onClick: () => { void deps.run('history', async () => { await cherrypickCommit(ctx.repo, commit.hash); }); } });
	push(items, { title: COMMIT_MENU.revert, disabled: isUncommitted, onClick: () => { void deps.run('history', async () => { await revertCommit(ctx.repo, commit.hash); }); } });
	items.push(DIVIDER);
	// 重置只对当前分支可达的提交有意义：重置到其他分支的提交会改写当前分支。
	push(items, ctx.onCurrentBranch ? { title: COMMIT_MENU.resetHere, danger: true, disabled: isUncommitted, children: [
		{ title: COMMIT_MENU.resetSoft, onClick: () => { void deps.run('history', async () => { await resetToCommit(ctx.repo, commit.hash, 'soft'); }); } },
		{ title: COMMIT_MENU.resetMixed, onClick: () => { void deps.run('history', async () => { await resetToCommit(ctx.repo, commit.hash, 'mixed'); }); } },
		{ title: COMMIT_MENU.resetHard, danger: true, onClick: checkboxThenRun({
			title: t("重置当前分支"),
			message: t(`当前分支将重置到 {__p0__}（硬重置）。未提交的改动会丢失。`, { __p0__: commit.hash.slice(0, 7) }),
			checkboxLabel: t("我已知晓并继续"), danger: true,
		}, () => { void deps.run('history', async () => { await resetToCommit(ctx.repo, commit.hash, 'hard'); }); }) },
	] } : null);
	push(items, byId('rebaseOnto'));
	push(items, byId('mergeIntoBranch'));
	items.push(DIVIDER);
	push(items, { title: COMMIT_MENU.copyHash, onClick: () => { void writeClipboard(commit.hash); } });
	push(items, { title: COMMIT_MENU.copyMessage, onClick: () => { void writeClipboard(commit.message ?? ''); } });
	return items;
}

/**
 * 按判据从操作注册表里收集菜单项。
 *
 * 提交菜单的标签分组与引用菜单各按自己的判据过滤同注册表，构建与去空只写这一处。
 *
 * @param ctx - 构建上下文。
 * @param keep - 该操作在当前目标下是否适用。
 * @returns 非空的菜单项，按注册表顺序。
 */
function collectActions(ctx: MenuContext, keep: (action: MenuAction) => boolean): ContextMenuItem[] {
	const built: ContextMenuItem[] = [];
	for (const action of ACTIONS) {
		if (!keep(action)) continue;
		const item = action.build(ctx);
		if (item !== null) built.push(item);
	}
	return built;
}

/**
 * 在指针位置弹出一次菜单，关闭时撤下目标行的高亮类。
 *
 * 提交菜单与引用菜单共用这一处：先弹已算好的条目，`pendingItems` 到达后整份替换。
 *
 * @param at - 视口坐标。
 * @param target - 被右键的行元素。
 * @param items - 立即弹出的条目。
 * @param pendingItems - 补齐后替换用的条目；给 null 表示不替换。
 * @returns 无。
 */
function showMenuAt(
	at: { readonly clientX: number; readonly clientY: number },
	target: Element,
	items: () => ContextMenuItem[],
	pendingItems: Promise<ContextMenuItem[] | null>,
): void {
	showContextMenu({
		x: at.clientX, y: at.clientY,
		onClose: () => { target.classList.remove(MENU_TARGET_CLASS); },
		items: items(),
		pendingItems,
	});
}

/**
 * 在事件目标处弹出菜单，并在包含关系到达后整份替换。
 *
 * git 查询要跑几个子进程，等它会让右键明显迟滞；先弹已算好的部分，补齐结果替换菜单项，
 * 刷新时保留已打开的位置与焦点。
 *
 * @param event - 触发事件；位置与目标只在派发期间有效，因此同步取出。
 * @param initial - 已算好的菜单项。
 * @param withContaining - 包含关系到达后的菜单项；返回 null 时保留当前菜单。
 * @param commit - 被右键的提交。
 * @param deps - 菜单依赖面。
 * @returns 无。
 */
function showMenuWithContaining(
	event: React.MouseEvent<HTMLElement>,
	initial: readonly ContextMenuItem[],
	withContaining: (containing: Containing) => ContextMenuItem[],
	commit: Commit,
	deps: GraphMenuDeps,
): void {
	const target = event.currentTarget;
	const { clientX, clientY } = event;
	target.classList.add(MENU_TARGET_CLASS);
	showMenuAt({ clientX, clientY }, target, () => [...initial],
		containingOf(deps, commit).then((containing) => withContaining(containing)));
}
/** 两个菜单入口共用的入参：被点击的提交、触发事件与当前可达提交集合。 */
interface MenuOpenTarget {
	readonly commit: Commit;
	readonly event: React.MouseEvent<HTMLElement>;
	readonly currentHashes: ReadonlySet<string>;
}
/** 菜单分隔线；同一份字面量在多处分组之间使用。 */
const DIVIDER: ContextMenuItem = { type: 'divider' };

/**
 * 提交行右键菜单。
 *
 * @param deps - 见 {@link GraphMenuDeps}。
 * @param args - 目标提交、当前分支可达的提交集合与触发事件。
 * @returns 无。
 */
export function openCommitMenu(
	deps: GraphMenuDeps,
	{ commit, event, currentHashes }: MenuOpenTarget,
): void {
	const ctx = makeContext(deps, commit, null, currentHashes);
	showMenuWithContaining(
		event,
		buildCommitItems(ctx),
		(containing) => buildCommitItems(makeContext(deps, commit, null, currentHashes, containing)),
		commit,
		deps,
	);
}

/**
 * 引用标记（分支 / 远程分支 / 标签 / 贮藏）右键菜单。
 *
 * 菜单项取自与提交菜单相同的注册表，按被点击引用的类型过滤；因此引用菜单只显示该类型的
 * 相关操作，不另行维护一份定义。
 *
 * @param deps - 见 {@link GraphMenuDeps}。
 * @param args - 目标提交、引用信息、当前分支可达的提交集合与触发事件。
 * @returns 无。
 */
export function openRefMenu(
	deps: GraphMenuDeps,
	{ commit, refInfo, event, currentHashes }: MenuOpenTarget & { readonly refInfo: RefMenuTarget },
): void {
	const itemsOf = (containing?: Containing): ContextMenuItem[] => {
		const ctx = makeContext(deps, commit, refInfo, currentHashes, containing);
		return collectActions(ctx, (action) => action.refTypes.includes(refInfo.type));
	};
	const items = itemsOf();
	if (items.length === 0) return;
	// 与提交菜单同一策略：先弹已算好的部分，包含关系到达后整份替换。
	showMenuWithContaining(event, items, (containing) => {
		const next = itemsOf(containing);
		return next.length === 0 ? [] : next;
	}, commit, deps);
}
