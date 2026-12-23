/**
 * 宿主接入面登记：事件流路由与仓库监视。
 */
import { logInfo } from '../log/logger.js';
import { onRepositoryWrite } from '../git-exec.js';
import { clearDiscoveryCache } from '../repo/repo-discovery.js';
import { invalidateRepo } from '../git/host-cache.js';
import {
	closeRepositoryWatchers, onRepositoryTreeChange, onRepositoryWorktreeChange,
} from '../repo-watcher.js';
import {
	broadcastRepositoryTree, broadcastRepositoryWrite, closeEventStreams, handleEvents, setEventStreamPolicy,
} from '../api/events.js';
import { createRoutesState, installRoutesState } from './state.js';
import { registerFileWrites, registerSessionIdle, registerToolActivity } from './tool-events.js';
import type { ToolEventsLike } from './tool-events.js';

/** 一条精确 Fetch 路由的注册项。 */
export interface GgFetchRoute {
	/** 绝对路径，位于 `/api` 之下。 */
	readonly path: string;
	/** 本路由拥有的方法；其他方法不进入本路由。 */
	readonly methods: readonly ('GET' | 'HEAD' | 'POST')[];
	/** 请求体呈现方式；`streaming` 带背压且不受 JSON 体积上限约束。 */
	readonly requestBody: 'buffered' | 'streaming';
	/** 处理一次请求；返回的响应由载体写回。 */
	readonly fetch: (request: Request) => Promise<Response>;
}

/** 注册时可应用的策略；省略时各模块用内置默认值。 */
export interface RoutePolicy {
	/** 事件流连接数上限。 */
	readonly maxEventStreams: number;
	/** 事件流保活间隔（毫秒）。 */
	readonly eventStreamHeartbeatMs: number;
	/** 仓库根判定结果的缓存有效期（毫秒）。 */
	readonly repoPathTtlMs: number;
	/** 仓库发现的默认扫描深度。 */
	readonly discoverMaxDepth: number;
}

/**
 * 宿主提供的 Connection 接入面。本插件只注册事件流这一条精确 Fetch 路由。
 */
export interface GgRouteContext {
	readonly fetch: { register(route: GgFetchRoute): () => unknown };
}

/** 事件流的精确 Fetch 路由。 */
export const EVENTS_PATH = '/api/source-control/events';

/**
 * 把事件流注册到宿主接入面，并登记仓库监视。
 *
 * @param connection - 宿主接入面，由 `ctx.connection` 提供。
 * @param ctx - 事件订阅面，用于仓库监视。
 * @param policy - 路由与监视策略。
 * @returns 撤销全部注册的函数。
 */
export function registerGgRoutes(connection: GgRouteContext, ctx?: ToolEventsLike, policy?: RoutePolicy): Array<() => void> {
	const disposers: Array<() => void> = [];
	const routes = createRoutesState();
	installRoutesState(routes);
	if (policy !== undefined) {
		setEventStreamPolicy({ maxStreams: policy.maxEventStreams, heartbeatMs: policy.eventStreamHeartbeatMs });
		routes.repoPathTtlMs = policy.repoPathTtlMs;
		routes.discoverMaxDepth = policy.discoverMaxDepth;
	}

	/**
	 * 注册一条精确 Fetch 路由。
	 *
	 * @param path - 路由路径，位于 `/api` 之下。
	 * @param methods - 本路由拥有的方法。
	 * @param fetch - 处理函数。
	 * @returns 无。
	 */
	const registerFetchRoute = (
		path: string,
		methods: readonly ('GET' | 'HEAD' | 'POST')[],
		fetch: (request: Request) => Promise<Response>,
	): void => {
		const dispose = connection.fetch.register({ path, methods, requestBody: 'buffered', fetch });
		disposers.push(() => { void dispose(); });
	};

	logInfo('source-control', '开始登记仓库监视：写事件、工具调用结算、会话空闲、结构变化与事件流');

	// 仓库写操作（含别的会话、别的工作区与外部进程触发的）推给所有面板。
	// 两个影响面都要广播：面板无论哪种写都要重取工作区，影响面只决定宿主作废哪些缓存。
	disposers.push(onRepositoryWrite((repo) => { broadcastRepositoryWrite(repo); }));

	// 文件写入意图：写入已落地，立即扫描并复位退避。
	disposers.push(registerFileWrites(ctx));

	// 工具调用结算：任何顶层工具调用都可能改动了工作区文件，按当前间隔重取仓库树。
	disposers.push(registerToolActivity(ctx));

	// 回合结束边界：静默判定成立即做一次全局刷新，覆盖工具调用节流窗口之外的改动。
	disposers.push(registerSessionIdle(ctx));

	// 工作树登记、子模块目录与 `.gitmodules` 的变化推给所有面板：这类变化不经过执行层。
	disposers.push(onRepositoryTreeChange((repo) => {
		// 结构已变：发现结果缓存立即作废，重取才能看到新增或消失的工作树与子模块。
		clearDiscoveryCache();
		broadcastRepositoryTree(repo);
	}));

	/*
	 * 仓库内容或引用变化：与写事件同一条通道，客户端按仓库过滤后重载。
	 *
	 * 通知前作废该仓库的宿主缓存：扫描不经过执行层，没有写事件那条自动作废路径；只改引用的操作
	 * （`git tag`、`git branch -f`）HEAD 不变，缓存键相同，不作废会把旧标签回投。
	 */
	disposers.push(onRepositoryWorktreeChange((repo) => {
		invalidateRepo(repo);
		broadcastRepositoryWrite(repo);
	}));
	disposers.push(closeRepositoryWatchers);
	disposers.push(closeEventStreams);
	logInfo('source-control', '仓库监视已登记，正在注册事件流与命令路由');

	// 事件流（GET）：面板据此即时反映别处的写操作。
	registerFetchRoute(EVENTS_PATH, ['GET'], (request) => Promise.resolve(handleEvents(request)));

	logInfo('source-control', '事件流已注册；一元命令与 AI 提交信息走 Typert Remote');

	return disposers;
}
