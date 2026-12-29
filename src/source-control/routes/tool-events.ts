/**
 * 宿主工具事件的旁听：文件写入意图、工具调用结算与会话空闲。
 */
import { invalidateSnapshotStamps } from '../git/host-cache.js';
import { noteFileWrite, noteSessionIdleSoon, noteToolActivity, noteToolSettled } from '../repo-watcher.js';
import { invalidateRepoFacts } from '../git/repo-facts.js';
import { repositoryOwningPath } from '../repo/repo-watch-registry.js';

/**
 * 旁听一个上下文事件；事件或 `ctx` 缺失时安静跳过。
 *
 * 部署是否提供某个事件由宿主版本决定，缺一个事件不该让路由登记整体失败。
 *
 * @param ctx - cordis 上下文；测试可传最小面。
 * @param event - 事件名。
 * @param listener - 该事件的回调。
 * @returns 取消订阅。
 */
function subscribeQuietly<K extends keyof ToolEventMap>(
	ctx: ToolEventsLike | undefined,
	event: K,
	listener: ToolEventMap[K],
): () => void {
	if (ctx === undefined || typeof ctx.on !== 'function') return () => {};
	try {
		const off = ctx.on(event, listener);
		return typeof off === 'function' ? off : () => {};
	} catch {
		return () => {};
	}
}

/**
 * 订阅文件写入意图，把已解析的目标路径折算成「这个仓库刚被写过」。
 *
 * 三个 `*-intent` 是 waterfall：本插件只旁听并原样 `next()`，不接管决定。目标路径已由 `ctx.fs`
 * 解析，判定归属不需要任何文件系统读。写入事件是唯一能证明内容真的变了的信号，因此它直接触发
 * 扫描并复位退避。
 *
 * @param ctx - cordis 上下文；测试可传最小面。
 * @returns 取消订阅。
 */
export function registerFileWrites(ctx: ToolEventsLike | undefined): () => void {
	const listener: FileIntentListener = (target, _actor, next) => {
		const path = (target as { displayPath?: unknown } | null | undefined)?.displayPath;
		if (typeof path === 'string' && path !== '') {
			const repo = repositoryOwningPath(path);
			if (repo !== null) {
				invalidateSnapshotStamps(repo);
				invalidateRepoFacts(repo);
			}
			noteFileWrite(path);
		}
		return next();
	};
	const disposers = [
		subscribeQuietly(ctx, 'fs/write-intent', listener),
		subscribeQuietly(ctx, 'fs/edit-intent', listener),
		subscribeQuietly(ctx, 'fs/delete-intent', listener),
	];
	return () => { for (const off of disposers) off(); };
}

/**
 * 订阅工具调用结算，把任意一次顶层工具调用折算成「仓库可能已变」。
 *
 * `tools/result` 是 emit：嵌套调用按 `exec.parent.token` 冒泡到顶层，因此只对 `parent` 缺失的那次
 * 结算计数，一个程序化调用树只算一次。节流与扫描由 `repo-watcher.ts` 承担。
 *
 * @param ctx - cordis 上下文；测试可传最小面。
 * @returns 取消订阅。
 */
export function registerToolActivity(ctx: ToolEventsLike | undefined): () => void {
	return subscribeQuietly(ctx, 'tools/result', (exec) => {
		if (exec.parent?.token !== undefined) return;
		noteToolActivity();
		// 写入意图发生在落盘之前，结算时补一轮，编辑类工具的结果立刻可见。
		noteToolSettled();
	});
}

/**
 * 订阅回合结束边界，在其后静默判定成立时做一次全局刷新。
 *
 * `agent/turn-stopping` 是 serial，每个回合一次；静默判定与重置在 `repo-watcher.ts` 里。
 *
 * @param ctx - cordis 上下文；测试可传最小面。
 * @returns 取消订阅。
 */
export function registerSessionIdle(ctx: ToolEventsLike | undefined): () => void {
	return subscribeQuietly(ctx, 'agent/turn-stopping', () => { noteSessionIdleSoon(); });
}

/** 工具执行对象的最小面：只关心它是否为嵌套调用。 */
interface ToolExecLike {
	/** 外层程序化调用；顶层结算时缺失。 */
	readonly parent?: { readonly token?: unknown; readonly environment?: unknown };
}

/** 文件写入意图的 waterfall 参数：已解析的目标、发起者与下游决定。 */
type FileIntentListener = (target: unknown, actor: unknown, next: () => unknown) => unknown;

/** 本插件旁听的五个事件及其回调形状。 */
export interface ToolEventMap {
	'tools/result': (exec: ToolExecLike) => void;
	'agent/turn-stopping': () => void;
	'fs/write-intent': FileIntentListener;
	'fs/edit-intent': FileIntentListener;
	'fs/delete-intent': FileIntentListener;
}

/**
 * 事件订阅的最小面：只声明本插件旁听的事件，返回取消订阅（宿主未给时为空）。
 *
 * 事件名收成 `keyof ToolEventMap` 而不是 `string`：宿主 `Context.on` 的事件表里没有这五个
 * 事件，传 `ctx` 时由 {@link asToolEvents} 收拢一次。
 */
export interface ToolEventsLike {
	on(event: string, listener: (...args: never[]) => unknown): (() => void) | undefined;
}

/**
 * 把宿主上下文收拢成本插件的事件订阅面。
 *
 * @param ctx - cordis 上下文。
 * @returns 事件订阅面。
 */
export function asToolEvents(ctx: unknown): ToolEventsLike {
	return ctx as ToolEventsLike;
}
