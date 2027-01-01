/**
 * git-diff 侧栏页正文：解析地址、取差异内容、渲染文件差异视图与合并视图。
 */
import React from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { errorText } from '../../shared/error-text.ts';
import { stringListOf } from '../../shared/record-list.ts';
import {
	IconChevronDownOutlineRegular, IconChevronsUpDownOutlineRegular, IconChevronUpOutlineRegular, IconInspectOutlineRegular,
	IconNowrapFillRegular, IconWrapFillRegular, Menu, PathLabel, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { ForgeDiffView, toForgeHunks, type DiffFileState } from '../diff/forge-adapter.tsx';
import type { GapReveal } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/diff-rows.ts';
import { SectionReach } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/section-reach.ts';
import { diffStats } from '../diff/diff-stats.ts';
import { useDiffView } from '../diff/use-diff-view.ts';
import { diffFileAddress, gitDiffRequest, gitDiffTitle, parseGitDiffAddress } from '../diff/resource-path.ts';
import { NativeOpenControl } from '../ui/native-open.ts';
import {
	applyHunk as applyHunkCommand, applyMergeChoices, fileDiffContent, loadMergeContents, logClient, resolveConflict,
	type FileDiffContent, type FileHunk, type MergeContentsPayload,
} from '../api/index.ts';
import { MergeView } from '../diff/merge-view.ts';
import { formatMergeComment } from '../diff/comment-reference.ts';
import { setShownSide } from '../diff/shown-side.ts';
import { isCurrentDiffRequest, nextDiffRequest, type DiffPageKey, type DiffRequest } from '../diff/request-identity.ts';
import type { LineRange } from '../diff/line-range.ts';
import { HunkLane } from '../diff/hunk-bar.ts';
import { hunkSlots, sameSlots, scrollToHunk, type HunkSlot } from '../diff/hunk-lane.ts';
import { HUNK_LANE_VARS } from '../diff/hunk-lane-width.ts';
import { analyzeMerge, type MergeChoice } from '../../shared/merge-ranges.ts';
import { showMessage } from '../ui/dialog.ts';
import { MotionRoot } from '../ui/motion.ts';
import { t } from '../i18n.ts';
import css from '../css/index.module.css';
import shared from '../css/shared.module.css';
import { EMPTY_SESSIONS, type InputActionsLike, type SessionsSelectorHook, type TabInfoHook } from './session-hooks.ts';

/** git-diff 页正文收到的属性：宿主席位注入的会话 hook、页签信息、输入框动作与客户端上下文。 */
export interface GitDiffTabProps {
	readonly sessionId: string;
	readonly useSessions?: SessionsSelectorHook | undefined;
	readonly useTabInfo?: TabInfoHook | undefined;
	readonly clientContext?: unknown;
	readonly inputActions?: InputActionsLike | undefined;
}

/** 没有补丁块时的稳定空表：避免每次渲染新建数组让下游按引用记忆化失效。 */
const NO_HUNKS: FileHunk[] = [];

/** 差异正文的渲染边界属性。 */
export interface DiffBodyBoundaryProps {
	/** 正文内容；渲染抛错时改画失败说明与重试按钮。 */
	readonly children?: React.ReactNode;
}

/**
 * 差异正文的渲染边界：单个文件渲染失败只画失败说明，页头、文件切换与其它控件照常可用。
 *
 * 调用方按作用域与文件路径换 key 重新挂载，上一份的失败不跟到下一个文件。
 *
 * @param props - 见 {@link DiffBodyBoundaryProps}。
 * @returns 边界元素。
 */
export function DiffBodyBoundary({ children }: DiffBodyBoundaryProps): React.ReactElement {
	return React.createElement(
		ErrorBoundary,
		{
			fallbackRender: ({ error, resetErrorBoundary }) => {
				const retry = React.createElement('button', {
					type: 'button', className: css.tool, onClick: resetErrorBoundary,
				}, t("重试"));
				return React.createElement(
					'div',
					{ className: css.status, role: 'alert', 'data-sc-diff-failed': '' },
					React.createElement('span', null, t(`这段差异渲染失败：{__p0__}`, { __p0__: errorText(error) })),
					retry,
				);
			},
		},
		children,
	);
}

/**
 * 把一次失败报成标题为「操作失败」的弹窗。
 *
 * 差异页里多处动作只关心「成功就重取、失败就说清原因」，错误文案的整理因此收在一处。
 *
 * @param error - 捕获到的异常。
 * @returns 无。
 */
async function reportFailure(error: unknown): Promise<void> {
	await showMessage({ title: t('操作失败'), message: errorText(error) });
}

/**
 * 差异页工具条上的图标按钮：统一提示位置与按钮样式。
 *
 * @param props.label - 悬停提示与默认无障碍名称。
 * @param props.children - 按钮内容（图标）。
 * @param props.tool - `data-review-tool` 标识。
 * @param props.rest - 其余按钮属性。
 * @returns 带提示的按钮元素。
 */
function DiffToolButton({ label, children, tool, pressed, disabled, onClick, ariaLabel }: {
	readonly label: string;
	readonly children?: React.ReactNode;
	readonly tool: string;
	readonly pressed?: boolean;
	readonly disabled?: boolean;
	readonly onClick: () => void;
	readonly ariaLabel?: string;
}): React.ReactElement {
	return React.createElement(Tooltip, {
		label, side: 'bottom', delayMs: 500,
		children: React.createElement('button', {
			type: 'button', className: css.tool, 'aria-label': ariaLabel ?? label,
			...(pressed === undefined ? {} : { 'aria-pressed': pressed }),
			'data-review-tool': tool, ...(disabled === undefined ? {} : { disabled }),
			onClick,
		}, children),
	});
}

export function GitDiffTab(props: GitDiffTabProps): React.ReactElement {
	const { sessionId, useSessions, useTabInfo, clientContext, inputActions } = props;
	// 评论的终点是当前会话的输入框：插入一条定位引用，用户编辑后发送。
	const addToInput = React.useCallback((text: string): boolean => {
		if (inputActions === undefined || typeof inputActions.insertQuote !== 'function') return false;
		return inputActions.insertQuote(text);
	}, [inputActions]);
	const hook = typeof useSessions === 'function' ? useSessions : EMPTY_SESSIONS;
	const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null;
	const tabActions = tabInfo?.tab?.actions;
	const address = tabInfo?.tab?.navigation?.address ?? '';
	const navParams = tabInfo?.tab?.navigation?.params;
	const parsed = React.useMemo(() => parseGitDiffAddress(address), [address]);
	// 作用域来自地址；当前文件与文件列表来自导航参数，下拉框就地切换文件而不换页。
	const scope = parsed?.scope ?? null;
	const request = scope === null ? null : gitDiffRequest(scope);
	// 取数坐标拆成原始值：依赖里出现每次渲染新建的对象会让加载反复重跑。
	const commitHash = request?.commitHash ?? '*';
	const stagedScope = request?.staged === true;
	const baseHash = request?.baseHash ?? '';
	// 作用域身份：同一地址里的文件可以在提交、对比与工作区之间切换，取数结果只在同域内可用。
	const scopeKey = `${parsed?.sessionId ?? ''}|${commitHash}|${baseHash}`;
	/**
	 * 当前实际显示哪一侧，以及它属于哪个文件。
	 *
	 * 通常就是地址所指的那一侧；一侧被搬空后页面会就地切到对侧，此时这里是切过去之后
	 * 的那一侧。暂存、取消暂存与分段取块按它决定动作方向。
	 *
	 * 切换文件时这一侧与文件同时失效：重置发生在提交后的副作用里，而这一轮渲染已经把侧别写进
	 * `stagedRef` 并发了取数，只重置状态会让新文件先按旧文件的那一侧取一次。归属对不上就当作
	 * 没有切换过。
	 */
	const [followed, setFollowed] = React.useState<{ path: string; side: boolean } | null>(null);
	const files = React.useMemo<readonly string[]>(
		() => stringListOf(navParams?.files),
		[navParams],
	);
	const currentPath = typeof navParams?.path === 'string' && navParams.path !== ''
		? navParams.path
		: (parsed?.legacyPath ?? '');
	const followedSide = followed !== null && followed.path === currentPath ? followed.side : null;
	const staged = followedSide ?? stagedScope;
	const repoRoot = typeof navParams?.repoRoot === 'string' ? navParams.repoRoot : null;
	const cwd = hook((sessions) => {
		if (parsed === null) return null;
		const entry = sessions.byId?.[parsed.sessionId];
		return entry?.cwd ?? null;
	});
	const gitCwd = repoRoot ?? cwd;
	const [menuOpen, setMenuOpen] = React.useState(false);
	const [diffData, setDiffData] = React.useState<FileDiffContent | null>(null);
	const [loading, setLoading] = React.useState(true);
	// forge 的 DiffFile 要展开状态、已展开的未变更行区段与行绘制观察器；单文件页各自持有。
	const [fileState, setFileState] = React.useState<DiffFileState>({ expanded: true, revealed: false, open: new Map() });
	const reach = React.useMemo(() => new SectionReach(), []);
	const scrollRoot = React.useRef<HTMLDivElement | null>(null);
	React.useEffect(() => {
		reach.attach(scrollRoot.current);
		return () => { reach.attach(null); };
	}, [reach]);
	// 换文件时重置该文件的展开状态与已展开区段，避免把上一个文件的下标带过来。
	React.useEffect(() => {
		setFileState({ expanded: true, revealed: false, open: new Map() });
		setFollowed(null);
		// 换文件后重新与地址对齐，标题回到地址对应的一侧。
		setShownSide(address, null);
	}, [currentPath, commitHash, stagedScope, baseHash, address]);
	// 视图选择是面板设置的一部分：默认自动换行与左右并排，改动写回设置并随宿主持久化。
	const diffView = useDiffView(typeof cwd === 'string' ? cwd : null);
	const wrap = diffView.choice.wrap;
	/** 在同一页里切到另一个文件：只改导航参数，页身份不变。 */
	const switchFile = React.useCallback((path: string) => {
		if (tabActions === undefined || path === currentPath) return;
		try {
			tabActions.openResource(address, { params: { path, files, repoRoot } });
		} catch (error) {
			void error;
		}
	}, [tabActions, address, currentPath, files, repoRoot]);
	/**
	 * 当前实际显示的一侧，供取数读取。
	 *
	 * `load` 按显示侧取数，且不把 `staged` 放进依赖：切侧自行填好数据，动作后的重取
	 * 也按当前显示侧走。
	 */
	const stagedRef = React.useRef(staged);
	stagedRef.current = staged;
	/**
	 * 最近一次差异取数的身份。
	 *
	 * 同一页切换文件会连发两条请求且都不取消；较早那条晚回时其结果属于另一个文件，装进来会让
	 * 分段暂存按当前文件的补丁去算旧文件的块号。
	 */
	const diffRequestRef = React.useRef<DiffRequest | null>(null);
	/** 页面当前的内容坐标。 */
	const pageKey: DiffPageKey = { path: currentPath, scope: scopeKey };
	/**
	 * 取一条新身份。
	 *
	 * @param side - 该次取数读的是哪一侧。
	 * @returns 本次请求的身份。
	 */
	const beginDiffRequest = (side: boolean): DiffRequest => {
		diffRequestRef.current = nextDiffRequest(diffRequestRef.current, pageKey, side);
		return diffRequestRef.current;
	};
	/**
	 * 该身份是否仍对得上当前页面。
	 *
	 * @param request - 发起时的身份。
	 * @returns 仍是最后发出的那条且页面内容未变时为 true。
	 */
	const isLatestDiffRequest = (request: DiffRequest): boolean => {
		const latest = diffRequestRef.current;
		return latest !== null && isCurrentDiffRequest(latest, request, pageKey);
	};
	/**
	 * 按当前实际显示的一侧重取本页。
	 *
	 * 读 {@link stagedRef}：正文与分段块取同一侧。
	 */
	const load = React.useCallback(() => {
		if (parsed === null || currentPath === '' || typeof gitCwd !== 'string') return;
		const side = stagedRef.current;
		const request = beginDiffRequest(side);
		setLoading(true);
		setDiffData(null);
		fileDiffContent(gitCwd, commitHash, currentPath, side, baseHash)
			.then((data) => {
				if (!isLatestDiffRequest(request)) return;
				setDiffData(data);
				setLoading(false);
			})
			.catch((error: unknown) => {
				if (!isLatestDiffRequest(request)) return;
				setDiffData(null);
				setLoading(false);
				logClient('E', 'diff', `打开差异页失败，文件 ${request.path}（${t(side ? "暂存区" : "工作区")}）：${errorText(error)}`);
			});
	}, [parsed, commitHash, currentPath, gitCwd, baseHash]);
	/**
	 * 取另一个作用域的内容。
	 *
	 * 用于切到另一侧的同一文件：工作区与暂存区互为对侧，提交与对比作用域没有对侧。
	 *
	 * 过期与取数失败分开回报：过期说明已有更新的请求接管本页，调用方不该再改任何页面状态；
	 * 失败则是这一条自己没拿到内容。
	 *
	 * @param toStaged - 对侧是否取暂存区。
	 * @returns 取数结果。
	 */
	const loadOtherSide = React.useCallback(
		async (toStaged: boolean): Promise<{ kind: 'stale' } | { kind: 'failed' } | { kind: 'ok'; data: FileDiffContent }> => {
			if (typeof gitCwd !== 'string') return { kind: 'failed' };
			const request = beginDiffRequest(toStaged);
			try {
				const data = await fileDiffContent(gitCwd, commitHash, request.path, toStaged, baseHash);
				return isLatestDiffRequest(request) ? { kind: 'ok', data } : { kind: 'stale' };
			} catch {
				return isLatestDiffRequest(request) ? { kind: 'failed' } : { kind: 'stale' };
			}
		},
		[gitCwd, commitHash, currentPath, baseHash],
	);
	React.useEffect(() => {
		load();
	}, [load]);

	/** 逐段动作进行中：禁用全部段落按钮，避免两次点击撞在一起。 */
	const [resolving, setResolving] = React.useState(false);
	/**
	 * 该次取数是否由本页的暂存动作引起。
	 *
	 * 用于区分「取数把内容搬空」与「打开时本就无改动」：只有前者切到另一侧。
	 */
	const emptiedSide = React.useRef(false);
	/** 分段暂存进行中。 */
	const [hunkBusy, setHunkBusy] = React.useState(false);
	/**
	 * 执行一次冲突处理并重取本页。
	 *
	 * 逐段与整文件两种粒度共用这条收尾：动作只改工作区文件，重取才能看到剩余段落。
	 *
	 * @param operation - 要执行的处理。
	 * @returns 无。
	 */
	const runResolve = React.useCallback((operation: () => Promise<unknown>): void => {
		setResolving(true);
		operation()
			.then(() => { load(); })
			.catch(reportFailure)
			.finally(() => { setResolving(false); setHunkBusy(false); });
	}, [load]);
	/*
	 * 三方内容与区间取舍：冲突文件不读工作区里的冲突标记，而是把基线 / 当前更改 /
	 * 传入的更改三份文本取来、在页面里算区间，再按选择表把结果写回。这与 VS Code
	 * 合并编辑器一致，也避免标记被人手工改过之后整份视图失真。
	 */
	const [mergePayload, setMergePayload] = React.useState<MergeContentsPayload | null>(null);
	const [mergeError, setMergeError] = React.useState<string | null>(null);
	const mergeRequestRef = React.useRef(0);
	const [choices, setChoices] = React.useState<ReadonlyMap<number, MergeChoice>>(new Map());
	const [mergeBusy, setMergeBusy] = React.useState(false);
	const analysis = React.useMemo(
		() => (mergePayload === null
			? null
			: analyzeMerge(mergePayload.base ?? '', mergePayload.ours ?? '', mergePayload.theirs ?? '')),
		[mergePayload],
	);
	const loadMerge = React.useCallback(() => {
		if (typeof gitCwd !== 'string' || currentPath === '') return;
		const request = mergeRequestRef.current + 1;
		mergeRequestRef.current = request;
		setMergeError(null);
		loadMergeContents(gitCwd, currentPath)
			.then((payload) => {
				if (mergeRequestRef.current !== request) return;
				setMergePayload(payload);
				setMergeError(null);
			})
			.catch((error: unknown) => {
				if (mergeRequestRef.current !== request) return;
				setMergePayload(null);
				setMergeError(errorText(error));
			});
	}, [gitCwd, currentPath]);
	React.useEffect(() => {
		if (diffData === null || !diffData.conflict) {
			mergeRequestRef.current += 1;
			setMergePayload(null);
			setMergeError(null);
			setChoices(new Map());
			return undefined;
		}
		setChoices(new Map());
		loadMerge();
		return () => { mergeRequestRef.current += 1; };
	}, [diffData, loadMerge]);
	/**
	 * 选择一处区间的取舍：只更新本地选择表，写回由提交时统一做。
	 *
	 * 与 VS Code 合并编辑器一样，结果文档是选择表的纯映射，因此连续选择不会反复读写文件。
	 *
	 * @param index - 区间序号。
	 * @param choice - 取舍。
	 * @returns 无。
	 */
	const handleChoose = React.useCallback((index: number, choice: MergeChoice): void => {
		setChoices((previous) => {
			const next = new Map(previous);
			next.set(index, choice);
			return next;
		});
	}, []);
	/**
	 * 把合并视图里的一段行选区插进对话输入框。
	 *
	 * 引用带着「哪一份内容第几行」的定位：模型据此能自己去读对应版本，不必把代码抄进消息。
	 *
	 * @param range - 选区（当前更改或传入的更改的行号）。
	 * @returns 无。
	 */
	const handleMergeComment = React.useCallback((range: LineRange): void => {
		addToInput(formatMergeComment(currentPath, range.side === 'R' ? 'theirs' : 'ours', range.startLine, range.endLine));
	}, [addToInput, currentPath]);
	/**
	 * 把当前选择表写回工作区，并在没有任何冲突残留时标记为已解决。
	 *
	 * @returns 无。
	 */
	const handleApplyMerge = React.useCallback((): void => {
		if (typeof gitCwd !== 'string' || parsed === null) return;
		setMergeBusy(true);
		applyMergeChoices(gitCwd, currentPath, choices)
			.then(async (unresolved) => {
				if (unresolved === 0) {
					// 全部处理完：落索引，冲突条目随之离开「合并冲突」分组。
					const report = await resolveConflict(gitCwd, [currentPath], 'markResolved');
					if (report.errors.length > 0) await showMessage({ title: t("标记已解决失败"), message: report.errors.join('\n') });
				}
				load();
				loadMerge();
			})
			.catch(reportFailure)
			.finally(() => { setMergeBusy(false); });
	}, [gitCwd, parsed, currentPath, choices, load, loadMerge]);
	/*
	 * 文件当前的补丁块；分段暂存轨道据此列出可处理的块。
	 *
	 * 块表随 `fileDiffContent` 一并回投：单独发一次 `fileHunks` 要多一趟往返，而两者读的
	 * 是同一个文件的同一侧。提交与对比作用域没有「暂存这一块」的语义，宿主回投 null。
	 */
	const hunks: FileHunk[] = diffData?.hunkList ?? NO_HUNKS;
	/**
	 * 一侧被搬空后就地切到另一侧并继续看同一个文件。
	 *
	 * 工作区与暂存区是同一份文件的两个视图：一侧取空意味着改动整体已在另一侧。
	 * 打开新地址会把当前页留在「没有改动」上，因此这里在同一页里换内容——页地址仍是原地那一侧，
	 * 差别只在于显示哪一侧。
	 *
	 * 切过去之后地址与实际显示的一侧可以不一致；页身份按进入时的作用域算。
	 *
	 * 对侧也没有内容时不切：两侧都空说明这个文件的改动已经全部落定，页面停在原作用域
	 * 的「没有改动」上才是实情。
	 *
	 * @returns 无。
	 */
	const switchScopeSide = React.useCallback((): void => {
		if (scope === null || scope.kind !== 'worktree') return;
		const toStaged = !staged;
		setLoading(true);
		void loadOtherSide(toStaged).then((result) => {
			// 已过期：新一轮取数接管本页的加载态与数据，这里不碰。
			if (result.kind === 'stale') return;
			if (result.kind === 'failed') {
				setLoading(false);
				return;
			}
			const data = result.data;
			// 对侧也没有补丁块：两侧都空，留在原地说明没有改动。
			if (data.binary || data.hunks.length === 0) {
				setLoading(false);
				return;
			}
			setFollowed({ path: currentPath, side: toStaged });
			// 标题按地址算、读不到页内状态，因此把实际显示侧登记到共享快照里。
			setShownSide(address, toStaged === stagedScope ? null : toStaged);
			setDiffData(data);
			setLoading(false);
		});
	}, [scope, staged, stagedScope, address, loadOtherSide]);
	/**
	 * 当前作用域是否已没有内容。
	 *
	 * 只有工作区与暂存区两个作用域会互相搬动改动：一侧取空后另一侧必然有内容，因此只有
	 * 它们需要自动切过去。提交与对比作用域没有对侧，取空就是取空。
	 */
	const emptyNow = !loading && diffData !== null && !diffData.binary && diffData.hunks.length === 0;
	React.useEffect(() => {
		if (!emptyNow || scope === null || scope.kind !== 'worktree') return;
		// 只在取数确实把内容搬空后才切：打开一个本就无改动的文件时停在原作用域。
		if (!emptiedSide.current) return;
		emptiedSide.current = false;
		switchScopeSide();
	}, [emptyNow, scope, switchScopeSide]);
	/**
	 * 暂存或取消暂存若干补丁块。
	 *
	 * @param indexes - 块下标；空数组表示全部块。
	 * @returns 无。
	 */
	const handleApplyHunk = React.useCallback((indexes: readonly number[]): void => {
		if (typeof gitCwd !== 'string') return;
		// 记下来源：内容若被搬空，取数完成后要切到另一侧。
		emptiedSide.current = true;
		setHunkBusy(true);
		runResolve(async () => {
			await applyHunkCommand(gitCwd, currentPath, indexes, staged ? 'unstage' : 'stage');
		});
	}, [gitCwd, currentPath, staged, runResolve]);
	/** 各补丁块在正文里的落位；分段暂存轨道据此把按钮竖排到对应的块旁。 */
	const [slots, setSlots] = React.useState<HunkSlot[]>([]);
	/**
	 * 正文元素放进状态：轨道要靠它量位置与标高亮，而 `ref.current` 变化不触发重渲染。
	 *
	 * 用回调 ref 写入状态：元素挂上或卸下时各重渲染一次。
	 */
	const [bodyElement, setBodyElement] = React.useState<HTMLDivElement | null>(null);
	const bodyRoot = React.useCallback((node: HTMLDivElement | null) => { setBodyElement(node); }, []);
	/**
	 * 分段列是否出现。
	 *
	 * 三件事同时成立才画：两侧都有内容（单侧改动只有一栏，没有中间缝）、拿到补丁块
	 * （提交与对比作用域没有「暂存这一块」的语义）、正文处于展开状态（折叠的文件段里
	 * 没有行，按钮无处可站）。不出现时这一列也不占宽度。
	 */
	const laneVisible = diffData !== null && !diffData.binary && !diffData.conflict
		&& diffData.oldText !== null && diffData.newText !== null
		&& hunks.length > 0 && slots.length > 0
		&& fileState.expanded;
	// 轨道按绝对定位贴在正文上，因此量算的原点取正文元素——它与轨道一起滚动。
	React.useLayoutEffect(() => {
		if (hunks.length === 0 || bodyElement === null) { setSlots([]); return undefined; }
		const body = bodyElement;
		/**
		 * 量一次并写回。
		 *
		 * 落位相等时不写状态。写入触发重渲染，重渲染再量一次落位。
		 */
		const measure = (): void => {
			const next = hunkSlots(body, hunks);
			setSlots((previous) => (sameSlots(previous, next) ? previous : next));
		};
		measure();
		/*
		 * 正文尺寸变化后重排：展开折叠区、切换换行、重新取数都会改变块的位置。
		 *
		 * 观察正文，不观察轨道（轨道是正文的子元素）。写入已有等价判断兜底。
		 */
		const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { measure(); }) : null;
		observer?.observe(body);
		window.addEventListener('resize', measure);
		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', measure);
		};
	}, [hunks, diffData, wrap, bodyElement]);
	/** 已展开的未变更区段；页头的按钮据此在「全部展开」与「全部折叠」之间切换。 */
	const openGaps = fileState.open;
	/**
	 * 全部展开或全部折叠未变更区段。
	 *
	 * 区段数由 forge 实际收到的块数决定，而非宿主给出的块数：`toForgeHunks` 会把超过行数
	 * 上限的块切成若干小块，切分后的块数多于 `diffData.hunks.length`。按宿主块数算会让
	 * 末尾那些区段拿不到下标、展不开。越界下标不会画出任何行，因此宁可多算。
	 *
	 * 全部展开按区段下标一次建表，不逐段调 `revealGap`：那个函数每次调用都复制整份映射，逐段调用
	 * 的复制量按平方增长，区段多时阻塞主线程。
	 *
	 * @returns 无。
	 */
	const toggleGaps = React.useCallback((): void => {
		setFileState((previous) => {
			if (previous.open.size > 0) return { ...previous, open: new Map() };
			const count = diffData === null ? 0 : toForgeHunks(diffData).length + 1;
			const all: GapReveal = { top: Number.POSITIVE_INFINITY, bottom: 0 };
			const open: ReadonlyMap<number, GapReveal> = new Map(
				Array.from({ length: count }, (_, at): [number, GapReveal] => [at, all]),
			);
			return { ...previous, open };
		});
	}, [diffData]);
	/**
	 * 跳到上一处或下一处改动。
	 *
	 * 按滚动位置推出当前停在哪一块，再前后各走一步；到头后回绕，因此反复按同一个键
	 * 能在整份差异里循环。跳转只滚正文，不改选中状态。
	 *
	 * @param step - 1 为下一处，-1 为上一处。
	 * @returns 无。
	 */
	const jumpHunk = React.useCallback((step: 1 | -1): void => {
		if (hunks.length === 0 || bodyElement === null) return;
		const offsets = slots.map((slot) => slot.top);
		const at = bodyElement.scrollTop;
		// 当前块取「上沿不超过滚动位置」的那一块；全在下方时从头算。
		let current = -1;
		for (const [index, top] of offsets.entries()) {
			if (top <= at + 1) current = index;
		}
		const next = current < 0
			? (step === 1 ? 0 : offsets.length - 1)
			: (current + step + offsets.length) % offsets.length;
		scrollToHunk(bodyElement, hunks, slots[next].index);
	}, [hunks, slots, bodyElement]);
	React.useEffect(() => {
		// 快捷键只在焦点不在输入控件上时生效，免得把文字输入里的方向键抢走。
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (event.key !== 'j' && event.key !== 'k') return;
			const target = event.target;
			if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]') !== null) return;
			if (hunks.length === 0) return;
			event.preventDefault();
			jumpHunk(event.key === 'j' ? 1 : -1);
		};
		window.addEventListener('keydown', onKeyDown);
		return () => { window.removeEventListener('keydown', onKeyDown); };
	}, [jumpHunk, hunks.length]);
	if (parsed === null) {
		return React.createElement('div', { className: shared.empty }, t("无效的差异地址"));
	}
	const counts = diffData !== null && !diffData.binary ? diffStats(diffData.hunks) : null;
	/** 原生打开使用的绝对路径：仓库根（或会话工作区根）加仓库相对路径。 */
	const absoluteDiffPath = (() => {
		const root = (repoRoot ?? (typeof cwd === 'string' ? cwd : '')).replace(/\\/g, '/').replace(/\/+$/, '');
		if (root === '') return currentPath;
		return currentPath.startsWith('/') || /^[a-zA-Z]:\//.test(currentPath) ? currentPath : `${root}/${currentPath}`;
	})();
	/** 在侧边栏打开整个文件：地址按仓库根换算，交给宿主右侧栏认领。 */
	const openWholeFile = () => {
		if (tabActions === undefined) return;
		const address = diffFileAddress(sessionId, repoRoot ?? (typeof cwd === 'string' ? cwd : ''), currentPath);
		if (address === null) return;
		try {
			tabActions.openResource(address);
		} catch (error) {
			void error;
		}
	};
	/**
	 * 绘制正文：读取中、读取失败、二进制各给一行说明，文本比较交给 forge 的 DiffFile。
	 *
	 * 这几条状态文案与 DSH 差异视图一致，因此与 forge 面板里同样的失败看起来没有差别。
	 * 返回值由 `ErrorBoundary` 收容：这里抛出的渲染错误只影响正文这一段。
	 *
	 * @returns 正文元素。
	 */
	const renderDiffBody = () => {
		if (loading) return React.createElement('p', { className: css.status, role: 'status' }, t("正在读取改动…"));
		if (diffData === null) {
			return React.createElement('div', { className: css.status },
				React.createElement('span', null, t("无法读取改动")),
				React.createElement('button', { type: 'button', className: css.tool, onClick: load }, t("重试")));
		}
		if (diffData.binary) return React.createElement('p', { className: css.status }, t("二进制文件，无法显示改动"));
		/*
		 * 冲突走逐段左右对照：处理粒度是「这一段取哪边」，动作在中间一列，而不是在顶栏
		 * 对整个文件取一边。非冲突文件交给 forge 的 DiffFile，分段按钮站它两栏之间的窄列。
		 */
		if (diffData.conflict) {
			if (analysis === null) {
				if (mergeError !== null) {
					return React.createElement('div', { className: css.status, role: 'alert' },
						React.createElement('span', null, t('无法读取三方内容：{__p0__}', { __p0__: mergeError })),
						React.createElement('button', { type: 'button', className: css.tool, onClick: loadMerge }, t("重试")));
				}
				return React.createElement('p', { className: css.status, role: 'status' }, t("正在读取三方内容…"));
			}
			const conflicting = analysis.ranges.filter((range) => range.conflicting).length;
			const handled = analysis.ranges.filter((range) => range.conflicting && choices.has(range.index)).length;
			return React.createElement(React.Fragment, null,
				React.createElement(MergeView, {
					analysis, choices, wrap, busy: mergeBusy, onChoose: handleChoose,
					onComment: handleMergeComment,
				}),
				React.createElement('div', { className: css.mergeFooter },
					React.createElement('span', { className: css.mergeFooterText },
						conflicting === 0
							? t("双方改动没有重叠，可直接写回。")
							: t(`已处理 {__p0__} / {__p1__} 处冲突`, { __p0__: String(handled), __p1__: String(conflicting) })),
					React.createElement('button', {
						type: 'button', className: css.primaryButton, disabled: mergeBusy,
						title: t("把当前取舍写成结果文件"), 'data-sc-apply-merge': '',
						onClick: handleApplyMerge,
					}, t("写回结果")),
				));
		}
		/*
		 * 分段列只在三件事同时成立时出现：两侧都有内容（单侧改动只有一栏，没有缝）、
		 * 拿到补丁块（提交与对比作用域没有「暂存这一块」的语义）、正文处于展开状态。
		 * 其余时候这一列既不该画按钮，也不该让出宽度。
		 */

		return React.createElement(
			'div',
			{
				className: css.diffBody, 'data-sc-diff-body': '', ref: bodyRoot,
				'data-sc-lane': laneVisible ? '' : undefined,
				style: HUNK_LANE_VARS,
			},
			React.createElement(ForgeDiffView, {
				path: currentPath,
				content: diffData,
				scope: scope ?? { kind: 'worktree', staged: false },
				wrap,
				state: fileState,
				setState: setFileState,
				reach,
				addToInput,
			}),
			laneVisible && React.createElement(HunkLane, {
				hunks, slots, host: bodyElement, staged, busy: hunkBusy || resolving, onApply: handleApplyHunk,
			}),
		);
	};
	return React.createElement(MotionRoot, null,
		React.createElement('div', { className: css.diffTab },
		React.createElement('div', { className: css.header },
			// 左侧是文件下拉：列出该次比较涉及的同类文件，选中即在同一页里切换。
			files.length > 1
				? React.createElement(Menu, {
					className: css.fileMenu,
					open: menuOpen, autoFocus: true, portal: true, dense: true, align: 'start',
					onClose: () => { setMenuOpen(false); },
					items: files.map((item) => ({ id: item, label: item })),
					selectedId: currentPath,
					onSelect: (id: string) => { setMenuOpen(false); switchFile(id); },
					anchor: React.createElement('button', {
						type: 'button', className: css.fileButton, 'aria-haspopup': 'menu',
						'aria-expanded': menuOpen, 'aria-label': t("选择要查看的文件"), title: currentPath,
						'data-diff-file': currentPath,
						onClick: () => { setMenuOpen((value) => !value); },
					},
					React.createElement(PathLabel, { path: currentPath }),
					React.createElement(IconChevronDownOutlineRegular, { size: 12 })),
				})
				: React.createElement('span', { className: css.fileButton, 'data-diff-file': currentPath, title: currentPath },
					React.createElement(PathLabel, { path: currentPath })),
			React.createElement('span', { className: css.diffTabHash }, gitDiffTitle(scope ?? { kind: 'worktree', staged: false })),
			counts !== null && React.createElement('span', { className: css.counts },
				diffData?.binary === true
					? React.createElement('span', { className: css.label }, t("二进制"))
					: React.createElement(React.Fragment, null,
						React.createElement('span', { className: css.added }, `+${counts.added}`),
						React.createElement('span', { className: css.deleted }, `-${counts.deleted}`),
						/*
						 * 全部块的动作跟在增减行数后面：它作用于整个文件，与这两个数字同一处，
						 * 因此分段列里不必再为它留位置，那一列只放逐块的方块图标。
						 */
						laneVisible && hunks.length > 1 && React.createElement('button', {
							type: 'button', className: css.hunkAll, disabled: hunkBusy || resolving,
							title: t(staged ? "取消暂存全部块" : "暂存全部块"),
							'aria-label': t(staged ? "取消暂存全部块" : "暂存全部块"),
							'data-sc-hunk': 'all', 'data-sc-hunk-action': staged ? 'unstage' : 'stage',
							onClick: () => { handleApplyHunk([]); },
						}, t('全部')))),
			React.createElement('span', { className: css.tools },

				hunks.length > 0 && React.createElement(React.Fragment, null,
					React.createElement(DiffToolButton, {
						label: t("上一处改动（K）"), ariaLabel: t("上一处改动"), tool: 'prev-hunk', disabled: hunkBusy,
						onClick: () => { jumpHunk(-1); },
					}, React.createElement(IconChevronUpOutlineRegular)),
					React.createElement(DiffToolButton, {
						label: t("下一处改动（J）"), ariaLabel: t("下一处改动"), tool: 'next-hunk', disabled: hunkBusy,
						onClick: () => { jumpHunk(1); },
					}, React.createElement(IconChevronDownOutlineRegular)),
				),
				React.createElement(DiffToolButton, {
					label: wrap ? t("关闭自动换行") : t("开启自动换行"), ariaLabel: t("自动换行"), tool: 'wrap', pressed: wrap,
					onClick: () => { diffView.patch({ wrap: !wrap }); },
				}, wrap ? React.createElement(IconNowrapFillRegular) : React.createElement(IconWrapFillRegular)),
				React.createElement(DiffToolButton, {
					label: openGaps.size > 0 ? t("折叠全部未变更区段") : t("展开全部未变更区段"), tool: 'fold-gaps', pressed: openGaps.size > 0,
					onClick: toggleGaps,
				}, React.createElement(IconChevronsUpDownOutlineRegular)),
				React.createElement(DiffToolButton, {
					label: t("在侧边栏打开整个文件"), ariaLabel: t(`在侧边栏打开 {__p0__}`, { __p0__: currentPath }), tool: 'open-file',
					onClick: openWholeFile,
				}, React.createElement(IconInspectOutlineRegular)),
				React.createElement(NativeOpenControl, {
					ctx: clientContext,
					path: absoluteDiffPath,
				}),
			),
		),
		React.createElement(
			'div',
			{ className: css.diffTabBody, ref: scrollRoot },
			/*
			 * 正文外面套一层渲染守卫：单个文件渲染失败只让正文画成说明，页头、文件切换与
			 * 本页其它控件照常可用。换文件或换作用域时换 key 重新挂载，上一份的失败不跟到
			 * 下一个文件。
			 */
			React.createElement(
				DiffBodyBoundary,
				{ key: `${commitHash}\0${String(staged)}\0${baseHash}\0${currentPath}` },
				renderDiffBody(),
			),
		),
		),
	);
}
