/**
 * 宿主仓库写事件驱动的自动刷新：订阅宿主事件流，别处的写操作也能即时反映。
 *
 * 事件驱动的文件改动刷新只订阅**当前会话**的事件窗口，因此别的会话、别的工作区或外部进程
 * 对同一仓库做的改动收不到任何信号。宿主把本进程里每次成功的仓库写操作推给所有面板，本 hook
 * 按仓库路径过滤后重载。
 *
 * 同一通道还推送仓库结构事件：工作树登记、子模块目录与 `.gitmodules` 的变化不经过执行层，
 * 收不到写事件，但会让仓库树多出或少掉节点，因此按工作区根过滤后请求重扫仓库树。
 *
 * 与文件改动刷新同样的门控：面板正忙时挂起，连续变更按冷却节流。
 */
import React from 'react';
import { logClient, matchesRepository, subscribeRepositoryWrites } from '../../api/index.ts';
import { refreshRepoSync, resyncWorkspace } from '../repo-tree/repo-preload.ts';
import { dropGraphWindows } from './use-graph-data.ts';
import { createRefreshScheduler, type RefreshGateOptions } from './refresh-scheduler.ts';
import { isReadBlocked } from '../busy.ts';

/** 仓库写事件订阅的入参。 */
export interface UseRepositoryWriteEventsOptions extends RefreshGateOptions {
	/** 仓库树所属的工作区根；无工作区时为 null。 */
	readonly cwd: string | null;
	/** 工作区范围的持久化键（有工作区 id 时为 id，否则为路径）；缺省时用 cwd。 */
	readonly workspaceKey?: string | null | undefined;
	/** 工作区环境的全部文件夹；缺省时只有 cwd。 */
	readonly folders?: readonly string[] | undefined;
	/** 重载选中仓库的提交图与工作区。 */
	readonly refresh: () => Promise<void>;
	/** 按最新结构重取仓库树，不清空已显示的树；结构事件命中工作区时调用。 */
	readonly refreshTree: () => void;
}

/**
 * 订阅宿主的仓库写事件并重载面板。
 *
 * 事件只带仓库路径，且可能来自任何会话；路径不在当前仓库内时忽略。面板自己发起的写操作也会
 * 收到一条事件，冷却与在途去重让该次重载与面板自身的对账刷新合并。
 *
 * 结构事件按工作区根过滤：命中即表示该工作区内的仓库树可能已变，按最新结构重取一次。重取不清空
 * 已显示的树，且不受预加载模块的 30 秒冷却约束；取数进行期间的连续请求合并为一次后续重取，因此
 * 连续的结构事件不会反复做全目录扫描、也不会让仓库区闪回占位。
 *
 * @param options - 见 {@link UseRepositoryWriteEventsOptions}。
 * @returns 无。
 */
export function useRepositoryWriteEvents({
	workingTreePath, cwd, workspaceKey, folders, enabled, busyRef, refresh, refreshTree,
}: UseRepositoryWriteEventsOptions): void {
	const refreshRef = React.useRef(refresh);
	refreshRef.current = refresh;
	const refreshTreeRef = React.useRef(refreshTree);
	refreshTreeRef.current = refreshTree;
	const targetRef = React.useRef(workingTreePath);
	targetRef.current = workingTreePath;
	const cwdRef = React.useRef(cwd);
	cwdRef.current = cwd;
	const scopeKey = workspaceKey ?? cwd ?? '';
	const roots = (folders !== undefined && folders.length > 0 ? folders : (cwd === null ? [] : [cwd])).filter((item) => item !== '');
	const rootsRef = React.useRef(roots);
	rootsRef.current = roots;
	const scopeKeyRef = React.useRef(scopeKey);
	scopeKeyRef.current = scopeKey;

	React.useEffect(() => {
		if (!enabled) return undefined;
		const scheduler = createRefreshScheduler({
			canRefresh: () => targetRef.current !== null,
			// 联网操作不改写本地状态：推送期间照常刷新，否则一次推送会让面板停更整段网络时间。
			isBusy: () => isReadBlocked(busyRef.current, targetRef.current),
			// 写操作已改动该仓库：作废其提交图窗口与已知仓库信息，避免复用陈旧的一页。
			beforeRefresh: () => {
				const target = targetRef.current;
				if (target !== null) dropGraphWindows(target);
			},
			refresh: () => refreshRef.current(),
		});

		let opened = false;
		const unsubscribe = subscribeRepositoryWrites({
			onState: (state) => {
				if (state === 'closed') return;
				if (!opened) { opened = true; return; }
				logClient('I', 'events', "事件流已重新连接，安排对账刷新");
				const key = scopeKeyRef.current;
				if (key !== '') resyncWorkspace({ key, folders: rootsRef.current, mainFolder: rootsRef.current[0] ?? '' });
				scheduler.scheduleRefresh();
				refreshTreeRef.current();
			},
			onWrite: (event) => {
				/*
				 * 仓库树里该仓库的领先/落后同样要更新：那一份只在预加载与整棵重扫时取过，
				 * 不随写事件重取的话，抓取或推送之后未选中仓库的行会一直显示旧值。
				 * 这一项与选中仓库无关，因此不参与下面的过滤。
				 */
				const key = scopeKeyRef.current;
				if (key !== '' && rootsRef.current.some((root) => matchesRepository(root, event.repo))) {
					refreshRepoSync({ key, folders: rootsRef.current, mainFolder: rootsRef.current[0] ?? '' }, event.repo);
				}
				const target = targetRef.current;
				if (target === null) return;
				if (!matchesRepository(target, event.repo)) return;
				logClient('D', 'events', `收到仓库写事件，安排刷新：${event.repo}`);
				scheduler.scheduleRefresh();
			},
			onTree: (event) => {
				const scopedRoots = rootsRef.current;
				if (scopedRoots.length === 0) return;
				// 结构事件可能来自工作区内的任一仓库：命中任一文件夹即按最新结构重取整棵树。
				if (!scopedRoots.some((root) => matchesRepository(root, event.repo) || matchesRepository(event.repo, root))) return;
				logClient('D', 'events', `收到仓库结构事件，重取仓库树：${event.repo}`);
				refreshTreeRef.current();
			},
		});
		logClient('I', 'events', "已订阅宿主事件流（仓库写事件与仓库结构事件）");

		return () => {
			scheduler.dispose();
			unsubscribe();
			logClient('I', 'events', "已取消订阅宿主事件流");
		};
	}, [enabled, busyRef]);
}
