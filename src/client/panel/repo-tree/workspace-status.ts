/**
 * 新建对话框右上角的工作区状态入口。
 *
 * 入口注册到 `conversation.hero.options`，点击打开源代码管理面板。工作区里任一发现的 Git 仓库
 * 有未提交或冲突改动时，图标带红色角标并给出对应悬停提示。状态来自面板已用的仓库发现与工作区
 * 快照命令，不新增宿主契约。
 */
import React from 'react';
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store';
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { callApi } from '../../api/http.ts';
import { matchesRepository, subscribeRepositoryWrites } from '../../api/repo-events.ts';
import { getWorkspaceSnapshot, preloadWorkspace, subscribeWorkspace } from './repo-preload.ts';
import { availableRepoPaths } from '../../../shared/repo-paths.ts';
import { sessionsListOf } from '../../shared/sessions.ts';
import { resolveWorkspaceScope, sameScope, subscribeAll, workspaceEnvironmentsSourceOf, workspaceListSourceOf, type WorkspaceScope } from '../../workspace-scope.ts';
import type { WorkingTreeEntry } from '../../shared/types.ts';
import { t, useLocaleRevision } from '../../i18n.ts';
import css from '../../css/index.module.css';
import { PluginLogoIcon } from '../../ui/plugin-icon.ts';

/** 工作区状态快照。 */
export interface WorkspaceDirtyState {
	/** 工作区里是否存在未提交或冲突改动。 */
	readonly dirty: boolean;
}

/** 入口的注入面。 */
export interface WorkspaceDirtyFace {
	/** 由席位渲染器绑定成 `useDirty` 的状态源。 */
	readonly hooks: { readonly dirty: SnapshotStore<WorkspaceDirtyState> };
	/** 在渲染期启动取数与订阅；重复调用无副作用。 */
	readonly ensure: () => void;
	/** 打开源代码管理面板。 */
	readonly open: () => void;
}

/** 组件收到的属性；`hooks.dirty` 由席位渲染器转成 `useDirty`。 */
export interface WorkspaceStatusOptionProps {
	readonly useDirty: (selector: (state: WorkspaceDirtyState) => boolean) => boolean;
	readonly ensure: () => void;
	readonly open: () => void;
}

/** 兜底轮询间隔（毫秒）：外部进程改动由共享事件流之外的低频校对发现。 */
const POLL_MS = 60_000;

/** 合并窗口定时器：窗口内的重复事件只触发一次重取。 */
class TriggerTimer {
	private timer: number | null = null;
	private readonly onVisibility = (): void => {
		if (typeof document !== 'undefined' && document.visibilityState === 'visible') this.fire();
	};

	/** 排一次重取；窗口内重复调用不延长窗口。 */
	schedule(delay: number, run: () => void): void {
		this.clear();
		if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
			document.addEventListener('visibilitychange', this.onVisibility, { once: true });
			return;
		}
		this.timer = window.setTimeout(() => {
			this.timer = null;
			run();
		}, delay);
	}

	/** 取消排队的重取。 */
	clear(): void {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
	}

	/** 立即触发回调，并清除排队与可见性监听。 */
	private fire(): void {
		if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
		this.run?.();
	}

	/** 当前绑定的回调。 */
	run: (() => void) | null = null;
}

/** 一个会话的工作区状态控制器：随入口挂载创建，卸载时释放订阅与定时器。 */
export class WorkspaceDirtyController {
	/** 入口读取的状态源。 */
	readonly store: SnapshotStore<WorkspaceDirtyState> = createSnapshotStore<WorkspaceDirtyState>({ dirty: false });
	private started = false;
	private disposed = false;
	private scope: WorkspaceScope | null = null;
	private offSessions: () => void = () => {};
	private offWorkspaceList: () => void = () => {};
	private offWorkspace: () => void = () => {};
	private offEvents: () => void = () => {};
	private readonly trigger = new TriggerTimer();
	private controller: AbortController | null = null;
	private reading = false;
	private current: Promise<void> | null = null;
	private needsFollowUp = false;
	private generation = 0;
	/** 兜底轮询标记：为真时向宿主请求绕过短时缓存的当前工作区。 */
	private fallbackPoll = false;

	/**
	 * @param ctx - 浏览器插件上下文。
	 * @param sessionId - 入口所在会话。
	 * @param open - 打开源代码管理面板的动作。
	 */
	constructor(
		private readonly ctx: { get?: (name: string) => unknown },
		private readonly sessionId: string,
		private readonly open: () => void,
	) {}

	/** 入口的注入面。 */
	face(): WorkspaceDirtyFace {
		return {
			hooks: { dirty: this.store },
			ensure: () => { this.start(); },
			open: this.open,
		};
	}

	/** 是否已卸载；用方法读取避免类型收窄跨异步闭包。 */
	private isDisposed(): boolean {
		return this.disposed;
	}

	/** 停止当前工作区的在途取数与轮询。 */
	private resetRun(): void {
		this.trigger.clear();
		this.controller?.abort();
		this.controller = null;
		this.current = null;
		this.needsFollowUp = false;
		this.reading = false;
	}

	/** 释放全部订阅、定时器与在途取数。 */
	dispose(): void {
		this.disposed = true;
		this.resetRun();
		this.offSessions();
		this.offWorkspaceList();
		this.offWorkspace();
		this.offEvents();
		this.scope = null;
	}

	/** 启动会话与工作区订阅；重复调用无副作用。 */
	private start(): void {
		if (this.started || this.disposed) return;
		this.started = true;
		const sessions = this.ctx.get?.('sessions');
		const workspaces = this.ctx.get?.('workspaces');
		const list = sessionsListOf(sessions);
		if (list === undefined) return;
		const readScope = (): void => {
			this.setScope(resolveWorkspaceScope({ sessionId: this.sessionId, sessions, workspaces }));
		};
		readScope();
		this.offSessions = list.subscribe(readScope);
		this.offWorkspaceList = subscribeAll([workspaceListSourceOf(workspaces), workspaceEnvironmentsSourceOf(workspaces)], readScope);
	}

	/** 切换跟踪的工作区范围，重建该范围专属的订阅与轮询。 */
	private setScope(scope: WorkspaceScope | null): void {
		if (sameScope(this.scope, scope)) return;
		this.resetRun();
		this.offWorkspace();
		this.offEvents();
		this.scope = scope;
		this.offWorkspace = () => {};
		this.offEvents = () => {};
		if (scope === null) {
			this.publish(false);
			return;
		}
		// 预加载模块同时维护仓库树快照；入口未打开面板时也能拿到仓库列表。
		preloadWorkspace(scope);
		this.offWorkspace = subscribeWorkspace(scope, () => { this.readNow(true); });
		this.offEvents = subscribeRepositoryWrites({
			onWrite: (event) => {
				if (scope.folders.some((folder) => matchesRepository(folder, event.repo))) this.readNow();
			},
			onTree: (event) => {
				if (scope.folders.some((folder) => matchesRepository(folder, event.repo) || matchesRepository(event.repo, folder))) this.readNow();
			},
			onState: (state) => {
				if (state === 'open') this.readNow();
			},
		});
		void this.read();
	}

	/**
	 * 立即重取，取消已排队的那一轮。
	 *
	 * @param afterCurrent - 已有在途读取时等它结束再补一次，用于仓库树的初次到达。
	 * @returns 无。
	 */
	private readNow(afterCurrent = false): void {
		this.trigger.clear();
		this.fallbackPoll = false;
		void this.read(afterCurrent);
	}

	/** 排下一轮重取。 */
	private scheduleNext(delay = POLL_MS): void {
		if (this.disposed || this.scope === null) return;
		this.trigger.run = () => {
			this.fallbackPoll = true;
			void this.read();
		};
		this.trigger.schedule(delay, () => {
			this.trigger.run = null;
			this.fallbackPoll = true;
			void this.read();
		});
	}

	/** 清掉已排队的重取。 */
	private clearTimer(): void {
		this.trigger.run = null;
		this.trigger.clear();
	}

	/**
	 * 取一轮工作区状态。
	 *
	 * 已有在途读取时登记后续重取。仓库树首次到达时等待在途读取完成后再取，其他情况立即返回。
	 *
	 * @param afterCurrent - 已有在途读取时是否等它结束再重取。
	 * @returns 本轮完成；等待补取时随在途读取一起结束。
	 */
	private async read(afterCurrent = false): Promise<void> {
		const scope = this.scope;
		if (this.isDisposed() || scope === null) return;
		if (this.reading) {
			// 已有在途读取：登记补取。初次仓库树到达时等它结束，避免角标停在旧值。
			const pending = this.current;
			if (afterCurrent && pending !== null) {
				await pending;
				if (!this.isDisposed() && sameScope(this.scope, scope)) await this.read();
			} else {
				this.needsFollowUp = true;
			}
			return;
		}
		const paths = availableRepoPaths(getWorkspaceSnapshot(scope)?.nodes ?? []);
		if (paths.length === 0) {
			this.publish(false);
			this.scheduleNext();
			return;
		}
		this.reading = true;
		const controller = new AbortController();
		this.controller = controller;
		const generation = ++this.generation;
		let round: Promise<void> | null = null;
		round = (async (): Promise<void> => {
			try {
				const results = await Promise.all(paths.map(async (path) => {
					try {
						// 事件驱动的重取先按当前缓存读，仅兜底轮询用 noCache 覆盖外部进程改动。
						const payload = await callApi(path, { command: 'loadWorkingTreeSnapshot', noCache: this.fallbackPoll }, controller.signal);
						const entries = Array.isArray(payload.entries) ? payload.entries as WorkingTreeEntry[] : [];
						return entries.length > 0;
					} catch {
						return false;
					}
				}));
				if (!this.isDisposed() && sameScope(this.scope, scope) && generation === this.generation) {
					this.publish(results.some(Boolean));
				}
			} finally {
				if (this.controller === controller) this.controller = null;
				this.reading = false;
				if (this.current === round) this.current = null;
			}
		})();
		this.current = round;
		await round;
		if (this.isDisposed() || !sameScope(this.scope, scope) || generation !== this.generation) return;
		this.scheduleNext();
		if (this.needsFollowUp) {
			this.needsFollowUp = false;
			void this.read();
		}
	}

	/** 只在状态变化时发布，避免角标未变时触发重渲染。 */
	private publish(dirty: boolean): void {
		if (this.store.getSnapshot().dirty === dirty) return;
		this.store.set({ dirty });
	}
}

/**
 * 画新建对话框右上角的工作区状态入口。
 *
 * @param props - 席位注入的状态源、启动动作与打开动作。
 * @returns 图标按钮；工作区有未提交内容时带红色角标。
 */
export function WorkspaceStatusOption({ useDirty, ensure, open }: WorkspaceStatusOptionProps): React.ReactElement {
	useLocaleRevision();
	ensure();
	const dirty = useDirty((state) => state.dirty);
	const label = dirty ? t("工作区有未提交内容") : t('源代码管理');
	const button = React.createElement(
		'button',
		{
			type: 'button', className: css.heroOption, 'aria-label': label,
			'data-sc-dirty': dirty ? '' : undefined, onClick: open,
		},
		React.createElement(PluginLogoIcon, { size: 16 }),
		dirty ? React.createElement('span', { className: css.heroDot, 'aria-hidden': 'true' }) : null,
	);
	return React.createElement(Tooltip, { label, side: 'bottom', portal: true, delayMs: 300, children: button });
}