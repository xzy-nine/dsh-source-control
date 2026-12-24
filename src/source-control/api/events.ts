/**
 * 事件流：把仓库写操作与结构变化推给所有面板。
 *
 * 推送不携带数据，接收方自行重读。传输是 `ctx.connection` 的一条 Fetch 路由，响应体是 SSE 流；
 * 帧格式与关闭语义由 `./http.ts` 的共享通道实现，连接断开由请求的 `signal` 反映。
 */
import { logDebug, logInfo, logWarn } from '../log/logger.js';
import { jsonResponse, openSseStream, type SseChannel } from './http.js';

/** 事件流的可配置面。 */
export interface EventStreamPolicy {
	/** 连接数上限：每个连接占一个响应流，不设上限时页面反复重连会累积。 */
	readonly maxStreams: number;
	/** 保活间隔（毫秒）。 */
	readonly heartbeatMs: number;
}

/** 当前生效的事件流策略；由 `registerGgRoutes` 在注册时写入。 */
let policy: EventStreamPolicy = { maxStreams: 16, heartbeatMs: 25000 };

/** setInterval 的延迟上限（毫秒）；更大的值被 Node 收敛成 1ms。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * 设置事件流策略。
 *
 * @param next - 策略。
 */
export function setEventStreamPolicy(next: EventStreamPolicy): void {
	// 超出定时器上限的间隔会让保活退化成每毫秒一次写。
	policy = { maxStreams: next.maxStreams, heartbeatMs: Math.min(next.heartbeatMs, MAX_TIMER_DELAY_MS) };
}

/** 当前打开的事件流连接。 */
const eventStreams = new Set<SseChannel>();

/** 当前打开连接的释放函数；插件卸载时逐条释放并关闭流。 */
const streamReleases = new Set<() => void>();

/**
 * 关闭全部打开的事件流并释放连接名额与保活定时器。
 *
 * @returns 无。
 */
export function closeEventStreams(): void {
	for (const release of [...streamReleases]) release();
}

/**
 * 向所有事件流连接推送一条仓库变更。
 *
 * @param repo - 发生变更的仓库路径。
 * @returns 无。
 */
function broadcastRepositoryWrite(repo: string): void {
	broadcastEvent('repository-write', repo);
}

/**
 * 向所有事件流连接推送一条仓库结构变更。
 *
 * 结构变更指工作树登记、子模块目录或 `.gitmodules` 的变化；接收方据此重新枚举仓库树。
 *
 * @param repo - 结构发生变化的仓库路径。
 * @returns 无。
 */
function broadcastRepositoryTree(repo: string): void {
	broadcastEvent('repository-tree', repo);
}

/**
 * 向所有事件流连接推送一条事件帧。
 *
 * @param event - 事件名。
 * @param repo - 仓库路径。
 * @returns 无。
 */
function broadcastEvent(event: string, repo: string): void {
	// 事件本身即状态变化：写操作与结构变化的唯一记录点，同时记下发给了几个面板。
	const receivers = eventStreams.size;
	const suffix = receivers === 0 ? '（当前没有面板在监听，事件已丢弃）' : `（推送给 ${String(receivers)} 个面板）`;
	if (event === 'repository-tree') logInfo('watcher', `仓库结构已变化，通知面板重扫仓库树：${repo}${suffix}`);
	else logInfo('repo', `仓库已被写入，通知面板刷新工作区与提交图：${repo}${suffix}`);
	for (const stream of eventStreams) stream.write(event, { repo });
}

/**
 * 处理一条事件流请求，返回 SSE 响应。
 *
 * 通道只做一件事：把本进程里任何**成功**的仓库写操作推给所有面板，让别的会话、别的工作区与
 * 外部进程造成的改动也能即时反映。推送不携带数据，接收方自行重读。
 *
 * @param request - Fetch 请求；`signal` 在连接断开时中止。
 * @returns SSE 响应。
 */
function handleEvents(request: Request): Response {
	if (eventStreams.size >= policy.maxStreams) {
		logWarn('api', `事件流连接数已达上限 ${String(policy.maxStreams)} 条，拒绝新连接`);
		return jsonResponse(503, { error: '事件流连接数已达上限' });
	}
	/*
	 * 释放这条连接：停保活、移除中止监听、关闭通道并释放名额。请求中止与响应体被取消是
	 * 两条独立的断开路径，共用这一处清理，重复调用无副作用。
	 */
	let release = (): void => { /* 通道尚未打开 */ };
	/** 请求中止时释放整条连接。 */
	const onAbort = (): void => { release(); };
	const { response } = openSseStream(
		(opened) => {
			eventStreams.add(opened);
			logDebug('api', `面板已连接事件流，当前共 ${String(eventStreams.size)} 条连接`);
			opened.comment('connected');
			let heartbeat: ReturnType<typeof setInterval> | undefined = setInterval(() => { opened.comment('ping'); }, policy.heartbeatMs);
			// 保活不应阻止宿主退出。
			if (typeof heartbeat.unref === 'function') heartbeat.unref();
			release = () => {
				if (heartbeat === undefined) return;
				clearInterval(heartbeat);
				heartbeat = undefined;
				request.signal.removeEventListener('abort', onAbort);
				opened.close();
				eventStreams.delete(opened);
				streamReleases.delete(release);
				logDebug('api', `面板已断开事件流，当前还剩 ${String(eventStreams.size)} 条连接`);
			};
			streamReleases.add(release);
			request.signal.addEventListener('abort', onAbort, { once: true });
		},
		() => { release(); },
	);
	if (request.signal.aborted) onAbort();
	return response;
}

export { broadcastRepositoryWrite, broadcastRepositoryTree, handleEvents };
