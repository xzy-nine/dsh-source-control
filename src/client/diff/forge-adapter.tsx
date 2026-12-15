/**
 * 差异页的 forge 适配层：把本插件的 `FileDiffContent` 映射成 forge 变更视图的
 * `DiffFile` 所需的 props，并把行选区接到对话输入框。
 *
 * `DiffFile` 是 forge 变更视图里的“一个文件段”，不是通用差异组件：它同时承担
 * 文件头、hunk 渲染与未变更行折叠。本适配层负责补齐它要求的入参，并把行选区
 * 接到「插进对话输入框的定位引用」这一终点。
 */

import { createElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DiffFile, type DiffFileHandlers, type DiffFileProps } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/DiffFile.tsx';
import type { ForgeDiffFile } from '@deepseek-ai/dsh-experimental-client-ui-forge/types';
import { SectionReach } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/section-reach.ts';
import { textLines, revealGap, type GapReveal, type GapExpansion } from '@deepseek-ai/dsh-experimental-client-ui-forge/src/client/diff-rows.ts';
import { chunkHunks } from './hunk-chunking.ts';
import { forgePanelCopy } from './forge-locales.ts';
import { commentReference } from './comment-reference.ts';
import { gutterPressed, markRange, rangeBetween, rowAt, rowIndexAt, selectableRows, selectionRange } from './line-range.ts';
import { placeAction, sameBox, type ActionBox } from './action-placement.ts';
import type { GitDiffScope } from './resource-path.ts';
import type { FileDiffContent } from '../api/commits.ts';
import css from '../css/forge-adapter.module.css';
import { t as translate } from '../i18n.ts';

export { SectionReach };

/**
 * 把宿主的 hunk 映射成 forge 的 `ForgeDiffHunk`。
 *
 * 两边形状逐字段一致（`oldStart`/`oldLines`/`newStart`/`newLines`/`lines`），
 * 唯一差别是只读标记，因此这里是结构映射而非转换；行数超过上限的块另按行号连续
 * 切成若干小块，见 `hunk-chunking.ts` 的 {@link chunkHunks}。
 *
 * @param content - 宿主算出的差异内容。
 * @returns forge 形状的逐块差异。
 */
export function toForgeHunks(content: FileDiffContent): ForgeDiffFile['hunks'] {
	return chunkHunks(content.hunks.map((hunk) => ({
		oldStart: hunk.oldStart,
		oldLines: hunk.oldLines,
		newStart: hunk.newStart,
		newLines: hunk.newLines,
		lines: hunk.lines,
	})));
}

/**
 * 从 hunk 行前缀数出新增与删除的行数。
 *
 * @param content - 宿主算出的差异内容。
 * @returns 新增与删除的行数。
 */
export function countLines(content: FileDiffContent): { readonly additions: number; readonly deletions: number } {
	let additions = 0;
	let deletions = 0;
	for (const hunk of content.hunks) {
		for (const line of hunk.lines) {
			if (line.startsWith('+')) additions += 1;
			else if (line.startsWith('-')) deletions += 1;
		}
	}
	return { additions, deletions };
}

/**
 * 判定文件状态：新建、删除或修改。
 *
 * @param content - 宿主算出的差异内容。
 * @returns forge 的文件状态。
 */
export function statusOf(content: FileDiffContent): ForgeDiffFile['status'] {
	// 双方都删除的冲突两侧都没有内容：按删除呈现，否则会被读成新增。
	if (content.conflictKind === 'both-deleted') return 'deleted';
	if (content.oldText === null) return 'added';
	if (content.newText === null) return 'deleted';
	return 'modified';
}

/**
 * 组装 `DiffFile` 要求的文件记录。
 *
 * `layer` 与 `digest` 是 forge 用来做分层透镜与已查看状态（`viewed`）的身份字段；本插件
 * 不注册分层透镜，也禁用已查看状态（`viewedDisabled: true`），因此给固定值；`DiffFile` 只在
 * 绘制这两类状态时读取它们。
 *
 * @param path - 文件路径。
 * @param content - 宿主算出的差异内容。
 * @returns forge 形状的文件记录。
 */
export function toForgeFile(path: string, content: FileDiffContent): ForgeDiffFile {
	const counts = countLines(content);
	return {
		path,
		previousPath: null,
		status: statusOf(content),
		binary: content.binary,
		oversized: false,
		untracked: false,
		additions: counts.additions,
		deletions: counts.deletions,
		hunks: toForgeHunks(content),
		submodule: false,
		layer: 'implementation',
		digest: '',
	};
}

/** 一个已加载的差异文件的可变视图状态。 */
export interface DiffFileState {
	/** 是否展开文件（`DiffFile` 用它在标题下方画正文）。 */
	expanded: boolean;
	/** 是否已点击展开超大文件。 */
	revealed: boolean;
	/** 已展开的未变更行区段及其显示范围。 */
	open: ReadonlyMap<number, GapReveal>;
}

/**
 * 为单个文件构造 `DiffFile` 需要的 handler。
 *
 * 本插件的差异页一次只显示一个文件，因此没有文件列表级的跳转、没有下一条讨论线程
 * （`nextThread`），也没有跨文件动作。这些能力留成空实现；文件菜单只在 `visible` 为真时才
 * 渲染，而适配层传 false，所以用户不会看到点了没反应的控件。
 *
 * @param state - 当前状态。
 * @param setState - 状态更新函数。
 * @param reach - 行绘制时机观察器。
 * @returns handler 集合。
 */
function createDiffFileHandlers(
	state: DiffFileState,
	setState: (next: DiffFileState) => void,
	reach: SectionReach,
): DiffFileHandlers {
	return {
		toggle: () => { setState({ ...state, expanded: !state.expanded }); },
		reveal: () => { setState({ ...state, revealed: true }); },
		expand: (_file, index, expansion: GapExpansion) => { setState({ ...state, open: revealGap(state.open, index, expansion) }); },
		readContext: () => { /* 本插件一次只显示一个文件，无需预读上下文 */ },
		view: () => { /* 本插件不持久化已查看状态 */ },
		write: () => { /* 单文件差异页不提供暂存动作 */ },
		actions: () => [],
		section: () => { /* 单文件页不需要定位文件段 */ },
		nextThread: () => { /* 单文件页没有下一条讨论线程 */ },
		reach,
		annotation: () => null,
		fileMenu: () => null,
		unfold: () => { /* 单文件页不做透镜折叠 */ },
	};
}

/** `DiffFile` 的渲染入参，供差异页直接交给组件。 */
export interface ForgeDiffViewProps {
	/** 文件路径，用作文件段标题。 */
	readonly path: string;
	/** 宿主算出的差异内容。 */
	readonly content: FileDiffContent;
	/** 当前页的比较作用域，决定评论引用里的定位写法。 */
	readonly scope: GitDiffScope;
	/** 是否自动换行。 */
	readonly wrap: boolean;
	/** 展开/折叠、未变更行展开的本地状态。 */
	readonly state: DiffFileState;
	/** 状态更新函数。 */
	readonly setState: (next: DiffFileState) => void;
	/** 行绘制时机观察器。 */
	readonly reach: SectionReach;
	/** 把一段引用文本插进当前会话的输入框；成功返回 true。 */
	readonly addToInput: (text: string) => boolean;
}

/**
 * 让差异视图可以按连续行选区间，并在选区旁浮出「加入对话」按钮。
 *
 * forge 自带的选区只认 hunk 内的行，折叠区展开的后未变更行选不中、跨 hunk 的区间
 * 也会被整段拒绝。这里在容器上接管按下与划过：每一行都带行号属性，因此区间可以跨
 * hunk 与展开的未变更行。
 *
 * 选中不直接写入输入框：松手后只在选区旁浮出一个按钮，点它才把定位引用插进对话输入框。
 * 引用只带「版本、文件、行号」，不带代码片段——模型据此自己去读文件。
 *
 * 起手位置限定在行号列：正文区不拦截指针，拖动照旧由浏览器做文本选择与复制。
 *
 * @param props - 见 {@link ForgeDiffViewProps}。
 * @returns 视图元素。
 */
export function ForgeDiffView(props: ForgeDiffViewProps): ReactNode {
	const { path, content, scope, wrap, state, setState, reach, addToInput } = props;
	const file = toForgeFile(path, content);
	const handlers = createDiffFileHandlers(state, setState, reach);
	const t = forgePanelCopy();
	const [range, setRange] = useState<{ readonly low: number; readonly high: number; readonly forward: boolean } | null>(null);
	const host = useRef<HTMLDivElement | null>(null);
	// 按下时记下起始行下标；拖动过程中更新终点；松开后按这两个下标锁定区间。
	const anchor = useRef<number | null>(null);
	const head = useRef<number | null>(null);
	const rows = useCallback((): Element[] => (host.current === null ? [] : selectableRows(host.current)), []);
	const paint = useCallback((low: number | null, high: number | null) => {
		markRange(rows(), low, high);
	}, [rows]);
	/** 按当前起点与终点落定区间；两者相同即单行。`forward` 记下拖动方向供按钮选边。 */
	const settle = useCallback(() => {
		const from = anchor.current;
		anchor.current = null;
		if (from === null) return;
		const to = head.current ?? from;
		head.current = null;
		const low = Math.min(from, to);
		const high = Math.max(from, to);
		paint(low, high);
		setRange({ low, high, forward: to >= from });
	}, [paint]);
	useEffect(() => {
		const element = host.current;
		if (element === null) return undefined;
		/**
		 * 按下哪一行的行号就从哪一行开始选。
		 *
		 * 正文区不接管：那里按下交给浏览器做文本选区与复制。只有行号列起手才进入行选区，
		 * 两套手势因此不会互相抢指针。
		 */
		const down = (event: PointerEvent): void => {
			if (event.button !== 0) return;
			const row = rowAt(event, element);
			if (row === null) return;
			if (!gutterPressed(event.target as Element, row)) {
				// 正文区起手：交给浏览器做原生文本选区，这里只清掉上一次的行选区与按钮。
				anchor.current = null;
				head.current = null;
				paint(null, null);
				setRange(null);
				return;
			}
			const list = rows();
			const index = list.indexOf(row);
			if (index < 0) return;
			// 让浏览器不把拖动当成文字选区。
			event.preventDefault();
			anchor.current = index;
			head.current = index;
			paint(index, index);
			// 拖动期间只画高亮：按钮等松手后再出现，免得跟着指针闪。
			setRange(null);
		};
		/** 划过另一行时扩展区间，行号跨 hunk 也能连成一片。 */
		const over = (event: PointerEvent): void => {
			if (anchor.current === null || event.buttons !== 1) return;
			const index = rowIndexAt(event, element, rows());
			if (index === null) return;
			head.current = index;
			paint(Math.min(anchor.current, index), Math.max(anchor.current, index));
		};
		/**
		 * 松开时按最后落到的行锁定区间。
		 *
		 * 行号列起手时按记下的起止下标；否则读浏览器自己的文本选区，按两端所在的行反推。
		 * 后者不取消原生选区，复制照常可用。
		 */
		const up = (): void => {
			if (anchor.current !== null) { settle(); return; }
			const picked = selectionRange(element, rows());
			if (picked === null) return;
			paint(picked.low, picked.high);
			setRange(picked);
		};
		element.addEventListener('pointerdown', down);
		element.addEventListener('pointerover', over);
		window.addEventListener('pointerup', up);
		return () => {
			element.removeEventListener('pointerdown', down);
			element.removeEventListener('pointerover', over);
			window.removeEventListener('pointerup', up);
		};
	}, [settle, paint, rows]);
	const chosen = range === null ? null : rangeBetween(rows(), range.low, range.high);
	/** 取消选区：清掉高亮，视图回到未选择状态。 */
	const clear = useCallback((): void => {
		paint(null, null);
		setRange(null);
		// 正文区起手的选区由浏览器持有，一并取消，免得复制时还留着上次的选区。
		window.getSelection()?.removeAllRanges();
	}, [paint]);
	const view: DiffFileProps = {
		visible: false,
		file,
		expanded: state.expanded,
		large: false,
		revealed: state.revealed,
		text: content.newText === null ? undefined : textLines(content.newText),
		open: state.open,
		// 左右并排是唯一布局：中间要站一列分段暂存按钮，单列没有这条接缝。
		split: true,
		wrap,
		badge: '',
		badgeLetter: '',
		tooltip: path,
		viewed: 'unviewed',
		viewedNote: '',
		viewedDisabled: true,
		handlers,
		t,
	};
	const [box, setBox] = useState<ActionBox | null>(null);
	const [forward, setForward] = useState(range?.forward ?? true);
	useLayoutEffect(() => {
		if (range !== null) setForward(range.forward);
	}, [range]);
	useLayoutEffect(() => {
		const element = host.current;
		if (element === null || range === null) { setBox(null); return; }
		/**
		 * 重排一次。
		 *
		 * 只在结果真的变化时写状态：写入会让按钮尺寸变化，进而再触发一次量算，值相等比较
		 * 是这条回路的终止条件。
		 */
		const measure = (): void => {
			const next = placeAction({
				host: element,
				rows: selectableRows(element),
				range,
				forward,
			});
			setBox((previous) => (sameBox(previous, next) ? previous : next));
		};
		measure();
		// 视口尺寸变化后重排；滚动不必跟：按钮按 fixed 定位，相对视口而不是内容。
		window.addEventListener('resize', measure);
		return () => { window.removeEventListener('resize', measure); };
	}, [range, forward, wrap, state]);
	/**
	 * 把当前选区写成定位引用并插进对话输入框，随后清掉选区。
	 *
	 * @returns 无。
	 */
	const insert = useCallback((): void => {
		if (chosen === null) return;
		addToInput(commentReference(path, scope, { side: chosen.side, startLine: chosen.startLine, endLine: chosen.endLine }));
		clear();
	}, [addToInput, chosen, clear, path, scope]);
	return createElement(
		'div',
		{ className: css.host, 'data-sc-host': '', ref: host },
		createElement(DiffFile, view),
		chosen !== null && createElement(
			'div',
			{
				className: css.floating,
				'data-sc-action': '',
				'data-sc-side': box?.side ?? (forward ? 'above' : 'below'),
				// fixed 定位让按钮脱离滚动视口与文件段的裁切；位置由避让结果决定。
				style: box === null ? { visibility: 'hidden' } : { top: box.top, left: box.left },
			},
			createElement('button', {
				type: 'button',
				className: css.actionButton,
				'data-sc-add-to-input': '',
				// 按下不夺焦点：选区与页面滚动位置都保持到点击落定。
				onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => { event.preventDefault(); },
				onClick: insert,
			}, translate("加入对话")),
		),
	);
}

/**
 * 适配层的可测面：把纯映射与渲染入口收在一处导出。
 *
 * 客户端测试跑在 Node 里，而 Node 的类型剥离不处理 JSX，因此测试从构建产物取这份
 * 对象来断言，断言的就是实际会跑的那份实现。
 */
export const __forgeAdapter = {
	toForgeHunks,
	toForgeFile,
	countLines,
	statusOf,
	ForgeDiffView,
	createSectionReach: () => new SectionReach(),
};