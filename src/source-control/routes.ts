/**
 * dsh-source-control 宿主路由：以 POST /dsh-source-control/gg/api 暴露 git 命令集。
 *
 * 数据层由本目录的本地实现提供：提交图与仓库信息见 ./git-query.ts，各类操作见
 * ./git-actions.ts，工作区变更见 ./working-tree.ts。前端是主文档内的 React 面板。
 */
import type http from 'node:http';
import { errorText } from '../shared/error-text.js';
import { onRepositoryWrite } from './git-exec.js';
import { AI_COMMIT_PROMPTS, fillPrompt } from './ai-commit-prompts.js';
import { clearDiscoveryCache } from './repo-discovery.js';
import { invalidateRepo } from './host-cache.js';
import {
	closeRepositoryWatchers, noteFileWrite, noteSessionIdleSoon, noteToolActivity, noteToolSettled,
	onRepositoryTreeChange, onRepositoryWorktreeChange,
} from './repo-watcher.js';
import { isRepoRoot } from './worktree-branches.js';
import { logError, logInfo, logWarn } from './logger.js';
import { recordCommandCost } from './api/cost.js';
import { createRefreshScope, runInRefreshScope, type RefreshScope } from './api/refresh-scope.js';
import { collectDiff } from './commit-diff.js';
import { buildCommitRequest, droppedNotice } from './ai-commit-request.js';
import { coalesceKeyOf, openEventStream, readBody, sendBadRequest, sendJson } from './api/http.js';
import { COALESCE_TIMEOUT_MS, waitCoalesced } from './api/coalesce.js';
import { broadcastRepositoryTree, broadcastRepositoryWrite, handleEvents } from './api/events.js';
import type { AiCommitDeps } from './ai-deps.js';
import type { ApiContext } from './api/context.js';
import { handleWorkspaceCommand } from './api/workspace.js';
import { handleStateCommand } from './api/state.js';
import { handleRepoCommand } from './api/repos.js';
import { handleGraphCommand } from './api/graph.js';
import { handleHistoryCommand } from './api/history.js';
import { handleMiscCommand } from './api/misc.js';

/**
 * 不要求会话仓库的命令：日志位置、反馈与客户端日志与仓库无关，工作区声明也不带仓库
 * （会话全部隐藏时客户端发的是空声明，`repo` 为空）。
 */
const REPO_FREE_COMMANDS: ReadonlySet<string> = new Set(['debugInfo', 'feedbackInfo', 'submitFeedback', 'logEvent', 'setActiveWorkspaces']);

/*
 * 并发请求合并：同一仓库、同一命令、同一参数的请求同时到达时只执行一轮，其余等它的结果。
 *
 * 多个面板同时打开同一仓库时（多标签页、多窗口），一次写事件会让它们同时重取；不合并的话
 * 每个面板各起一遍 git 与解析。命中缓存的请求很便宜，因此只合并真正可能要取数的命令。
 */

/** 可以合并的只读命令。 */
const COALESCABLE_COMMANDS: ReadonlySet<string> = new Set(['loadCommits', 'loadWorkingTreeSnapshot', 'loadRepoInfo']);

/** 在飞的合并项：键为命令 + 仓库 + 参数，值为最终回投的载荷。 */
const inFlightPayloads = new Map<string, Promise<Record<string, unknown>>>();

/** 仓库判定结果的缓存有效期（毫秒）。
 *
 * 判定要逐级向上找 `.git`，每次刷新对同一路径反复判会重复读盘。仓库被创建或删除属于结构变化，
 * 由仓库监视经 `invalidateCache` 之外的事件流通知，因此短有效期足够。
 */
const REPO_PATH_TTL_MS = 5000;

/** 仓库判定缓存：规范化路径 → 结果与过期时刻。 */
const repoPathChecks = new Map<string, { value: boolean; expiresAt: number }>();

/** 仓库判定缓存的条目上限；超限时先清过期项，仍超限则整表重置。 */
const REPO_PATH_CACHE_LIMIT = 256;

/**
 * 处理一条 API 命令。
 *
 * 每条命令在自己的轮次登记里执行：执行层在 `spawnGit` 里把它加一，汇总直接读它。不用
 * 「按仓库取计数器再算差值」—— 并发轮次的时间窗重叠时会互相把对方的子进程算进来，而单命令
 * 轮次在收尾后才取基线，差值恒为零。
 *
 * @param req - 请求。
 * @param res - 响应。
 * @param aiDeps - AI 与翻译依赖面；翻译服务可选装载，缺失时相关命令降级。
 * @returns 无。
 */
async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, aiDeps?: AiCommitDeps): Promise<void> {
	/*
	 * 请求方断开即中止该轮：客户端刷新时中止上一轮请求，中止信号让该轮起的子进程与
	 * 文件系统读一并停下。
	 */	const controller = new AbortController();
	// 最小面：调用方给出的响应对象可能不是真实 `ServerResponse`（测试与内嵌调用），没有 `on`。
	if (typeof res.on === 'function') {
		res.on('close', () => {
			if (!res.writableEnded) controller.abort();
		});
	}
	const scope = createRefreshScope(controller.signal);
	await runInRefreshScope(scope, () => handleApiInScope(req, res, aiDeps, scope));
}

/**
 * 在给定的轮次登记里处理一条 API 命令。
 *
 * @param req - 请求。
 * @param res - 响应。
 * @param aiDeps - AI 与翻译依赖面。
 * @param scope - 本轮的子进程登记。
 * @returns 无。
 */
async function handleApiInScope(req: http.IncomingMessage, res: http.ServerResponse, aiDeps: AiCommitDeps | undefined, scope: RefreshScope): Promise<void> {
	let msg: Record<string, unknown>;
	try {
		msg = await readBody(req);
	} catch {
		sendBadRequest(res, '请求体不是合法 JSON');
		return;
	}
	const repo = typeof msg.repo === 'string' ? msg.repo : '';
	const command = typeof msg.command === 'string' ? msg.command : '';
	// 单条命令只在失败时记日志；成功路径的耗时按「一次刷新」汇总。
	const started = Date.now();
	/**
	 * 客户端给出的轮次编号；0 与缺失都按「未给出」处理。
	 *
	 * 0 与真实轮次 0 无法区分，统一当成没有编号；`refreshId` 缺省时发送的是 0。
	 */
	const refreshIdParam = typeof msg.refreshId === 'number' && msg.refreshId !== 0 ? msg.refreshId : null;
	/** 记下本条命令的耗时。 */
	const recordCost = (): void => { recordCommandCost(command, Date.now() - started, repo, refreshIdParam, scope.spawns); };
	// 日志与反馈与仓库无关：面板未选中仓库时也要能用。
	if (!repo && !REPO_FREE_COMMANDS.has(command)) {
		sendBadRequest(res, '缺少 repo');
		return;
	}

	/*
	 * 并发合并：同一键已有请求在飞时直接等它的载荷。
	 *
	 * 只合并能整份复用结果的只读命令；发送本身仍按各自的响应对象进行，因此两个面板都拿到
	 * 完整响应，只是背后只取了一次数。
	 */
	const coalesceKey = COALESCABLE_COMMANDS.has(command) ? coalesceKeyOf(command, repo, msg) : null;
	if (coalesceKey !== null) {
		const inFlight = inFlightPayloads.get(coalesceKey);
		if (inFlight !== undefined) {
			const shared = await waitCoalesced(inFlight);
			/*
			 * 等到超时即自己跑一遍：并发的几条都是只读命令，重跑安全，而拿「并发合并超时」
			 * 当结果会让面板把它当成操作失败弹给用户。发起方仍在跑，两者结果进同一份缓存。
			 */
			if (shared !== null) {
				sendJson(res, 200, shared);
				recordCost();
				return;
			}
		}
	}

	/** 该请求结果的落定函数；非合并命令为 null。 */
	let settleShared: ((payload: Record<string, unknown>) => void) | null = null;
	if (coalesceKey !== null) {
		let resolveShared: (payload: Record<string, unknown>) => void = () => { /* 先占位，随后覆盖 */ };
		const shared = new Promise<Record<string, unknown>>((resolve) => { resolveShared = resolve; });
		inFlightPayloads.set(coalesceKey, shared);
		const timer = setTimeout(() => {
			inFlightPayloads.delete(coalesceKey);
			resolveShared({ command, error: '并发合并超时' });
		}, COALESCE_TIMEOUT_MS);
		if (typeof timer.unref === 'function') timer.unref();
		settleShared = (payload) => {
			clearTimeout(timer);
			inFlightPayloads.delete(coalesceKey);
			resolveShared(payload);
		};
	}

	const str = (k: string): string => (typeof msg[k] === 'string' ? msg[k] : '');
	const strOrNull = (k: string): string | null => (typeof msg[k] === 'string' ? msg[k] : null);
	const bool = (k: string, dflt = false): boolean => (typeof msg[k] === 'boolean' ? msg[k] : dflt);
	const num = (k: string, dflt = 0): number => (typeof msg[k] === 'number' ? msg[k] : dflt);
	const arr = <T>(k: string): T[] => (Array.isArray(msg[k]) ? (msg[k] as T[]) : []);

	/**
	 * 判定目标路径自身是否为仓库根。
	 *
	 * 只读命令在非仓库路径上必然失败：一次刷新会起五六个必定失败的子进程，日志也被错误填满。
	 * 判据用文件系统，不起子进程；结果按路径缓存，反复判只读一次盘。
	 *
	 * 判据不向上查找：未初始化的子模块目录里没有 `.git`，向上查找会命中外层仓库，把外层仓库的
	 * 分支、HEAD 与提交当成这个目录的事实。命令的目标路径一律是仓库树里的节点路径，即仓库根。
	 *
	 * @param target - 目标路径。
	 * @returns 该路径自身是仓库根时为 true。
	 */
	const isRepoPath = async (target: string): Promise<boolean> => {
		if (target === '') return false;
		const key = target.replace(/[\\/]+$/, '').toLowerCase();
		const cached = repoPathChecks.get(key);
		if (cached !== undefined && cached.expiresAt > Date.now()) return cached.value;
		const value = await isRepoRoot(target);
		// 长会话里工作区路径会不断换：超限时先清掉过期项，仍超限则整表重置。
		if (repoPathChecks.size >= REPO_PATH_CACHE_LIMIT) {
			const now = Date.now();
			for (const [existing, entry] of repoPathChecks) {
				if (entry.expiresAt <= now) repoPathChecks.delete(existing);
			}
			if (repoPathChecks.size >= REPO_PATH_CACHE_LIMIT) repoPathChecks.clear();
		}
		repoPathChecks.set(key, { value, expiresAt: Date.now() + REPO_PATH_TTL_MS });
		return value;
	};


	const respond = (payload: Record<string, unknown>): void => {
		// 所有命令级失败都经这里回投，因此错误日志只需挂在这一处。
		const error = payload.error;
		const failed = typeof payload.command === 'string' ? payload.command : command;
		if (typeof error === 'string' && error !== '') logError('api', `命令 ${failed} 执行失败：${error}`);
		// 先放行在等的合并请求：它们要的是载荷，与本请求的响应对象无关。
		settleShared?.(payload);
		sendJson(res, 200, payload);
	};
	/** 同步回投一条命令结果（无需等待异步操作）。 */
	const respondResultSync = (cmd: string, payload: Record<string, unknown>): void => {
		respond({ command: cmd, ...payload, error: null });
	};
	const respondError = async (cmd: string, fn: () => Promise<unknown>): Promise<void> => {
		respond({ command: cmd, error: await fn() });
	};

	/**
	 * 执行一条工作区操作：成功时把返回值并入响应，失败时以 `error` 回投。
	 *
	 * 与 `respondError` 的区别是后者的函数本身返回错误值；这里的函数返回数据或抛错。
	 *
	 * @param cmd - 命令名，原样回投。
	 * @param fn - 执行体，返回值会并入响应载荷。
	 */
	const respondResult = async (cmd: string, fn: () => Record<string, unknown> | Promise<Record<string, unknown>>): Promise<void> => {
		try {
			respond({ command: cmd, ...(await fn()), error: null });
		} catch (error) {
			respond({ command: cmd, error: errorText(error) });
		}
	};

	/** 各命令域；按声明顺序依次尝试，命中即结束。 */
	const ctx: ApiContext = {
		msg, repo, command, res, aiDeps,
		str, strOrNull, bool, num, arr, isRepoPath,
		respond, respondResultSync, respondError, respondResult,
		sendBadRequest: (message: string) => { sendBadRequest(res, message); },
	};
	/** 各命令域；按声明顺序依次尝试，命中即结束。 */
	const domains = [handleWorkspaceCommand, handleStateCommand, handleRepoCommand, handleGraphCommand, handleHistoryCommand, handleMiscCommand];
	for (const handle of domains) {
		if (await handle(ctx)) {
			recordCost();
			return;
		}
	}
	sendBadRequest(res, '未知命令: ' + String(msg.command), 'unknown-command');
	recordCost();
}

export interface GgRouteContext {
	register(spec: {
		kind: 'exact' | 'prefix';
		path: string;
		handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
		/** 准入策略：面板路由要求宿主认证，未通过凭据验证的请求由宿主拒绝。 */
		auth: 'required';
	}): () => void;
}


/**
 * 语言提示词：告知模型用哪种语言写提交信息。
 *
 * 模型带提示词缓存，改语言会命中不同缓存；因此只在调用方给出语言时追加，
 * 未给出（空串）时提示词与以往完全一致，不破坏既有缓存。
 *
 * @param language - 语言标签，如 `zh-CN`；空串表示不指定。
 * @returns 追加到系统提示词末尾的一段文本；不指定时为空串。
 */
function languageDirective(language: string): string {
	if (language === '') return '';
	return '\n\n' + fillPrompt(AI_COMMIT_PROMPTS.language, { language });
}

/**
 * 把适配器给出的结束原因拼成一句可读文本。
 *
 * 只取原因自身携带的字段（`kind` 与失败三元组），不按取值分类：结束原因是可合并扩展的，
 * 新增取值原样显示比在这里猜含义更可靠。
 *
 * @param reason - 适配器给出的结束原因。
 * @returns 可直接展示的文本。
 */
function finishReasonText(reason: Record<string, unknown>): string {
	const kind = typeof reason.kind === 'string' && reason.kind !== '' ? reason.kind : '未知原因';
	const failure = reason.failure !== null && typeof reason.failure === 'object' ? reason.failure as Record<string, unknown> : null;
	if (failure === null) return kind;
	const parts = [kind];
	for (const key of ['code', 'message']) {
		const value = failure[key];
		if (typeof value === 'string' && value !== '') parts.push(value);
	}
	if (typeof failure.status === 'number') parts.push(`HTTP ${String(failure.status)}`);
	return parts.join(' ');
}

/**
 * 查模型是否声明了 `off` 推理档位。
 * @param llm - llm 服务。
 * @param provider - 供应商 id。
 * @param model - 模型 id。
 * @returns 是否可安全发送 `reasoningEffort: 'off'`。
 */
async function canDisableReasoning(llm: unknown, provider: string, model: string): Promise<boolean> {
	const svc = llm as { resolveModelInfo?: (p: string, m: string) => Promise<unknown> };
	if (!provider || !model || typeof svc.resolveModelInfo !== 'function') return false;
	try {
		const info = await svc.resolveModelInfo(provider, model) as { reasoning?: { efforts?: Array<{ id?: string }> } };
		const efforts = info.reasoning?.efforts;
		if (!Array.isArray(efforts)) return false;
		return efforts.some((e) => e.id === 'off');
	} catch {
		return false;
	}
}

/**
 * 取 agent 当前默认模型选择。
 * @param getAgentDefaultModel - `ctx.get('agentDefaultModel')`。
 * @returns `{ provider, model }` 或 null。
 */
function getAgentDefaultSelection(getAgentDefaultModel?: () => unknown): { provider: string; model: string } | null {
	if (typeof getAgentDefaultModel !== 'function') return null;
	try {
		const svc = getAgentDefaultModel() as { currentSelection?: () => unknown };
		const sel = svc.currentSelection?.() as { provider?: string; model?: string } | null;
		if (sel === null || typeof sel !== 'object') return null;
		const provider = typeof sel.provider === 'string' ? sel.provider : '';
		const model = typeof sel.model === 'string' ? sel.model : '';
		return provider !== '' && model !== '' ? { provider, model } : null;
	} catch {
		return null;
	}
}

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
function registerFileWrites(ctx: ToolEventsLike | undefined): () => void {
	const listener: FileIntentListener = (target, _actor, next) => {
		const path = (target as { displayPath?: unknown } | null | undefined)?.displayPath;
		if (typeof path === 'string' && path !== '') noteFileWrite(path);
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
function registerToolActivity(ctx: ToolEventsLike | undefined): () => void {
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
function registerSessionIdle(ctx: ToolEventsLike | undefined): () => void {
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

export function registerGgRoutes(webServer: GgRouteContext, aiDeps?: AiCommitDeps, ctx?: ToolEventsLike): Array<() => void> {
	const disposers: Array<() => void> = [];

	/**
	 * 注册一条只接受单一 HTTP 方法的精确路由。
	 *
	 * 方法不符时回 405 并给出 `allow`；符合时执行 `handler`。
	 *
	 * @param path - 路由路径。
	 * @param method - 允许的方法。
	 * @param handler - 方法符合时的处理函数。
	 * @returns 无。
	 */
	const registerMethodRoute = (
		path: string,
		method: 'GET' | 'POST',
		handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
	): void => {
		disposers.push(
			webServer.register({
				kind: 'exact',
				path,
				auth: 'required',
				handler: (req, res) => {
					if (req.method !== method) {
						res.writeHead(405, { allow: method });
						res.end();
						return;
					}
					handler(req, res);
				},
			}),
		);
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
	logInfo('source-control', '仓库监视已登记，正在注册事件流与命令路由');

	// 事件流（GET）：面板据此即时反映别处的写操作。
	registerMethodRoute('/dsh-source-control/gg/events', 'GET', (req, res) => { handleEvents(req, res); });

	// 消息 API（POST）：前端面板与宿主之间的唯一通道。
	registerMethodRoute('/dsh-source-control/gg/api', 'POST', (req, res) => {
		void handleApi(req, res, aiDeps).catch((e: unknown) => {
			// 兜底：处理函数自身抛错时响应还没写。
			const message = e instanceof Error ? e.message : String(e);
			logError('api', `处理请求时抛出未捕获的错误：${message}`);
			sendJson(res, 500, { error: message });
		});
	});

	// AI 模型目录（GET）：供应商列表 + 每供应商的模型 id。
	registerMethodRoute('/dsh-source-control/gg/ai-models', 'GET', (req, res) => {
		const llm = aiDeps?.getLlm?.() as { listProviders?: () => unknown[]; listModels?: (p: string) => Promise<unknown[]> } | undefined;
		if (!llm || typeof llm.listProviders !== 'function') {
			logWarn('ai', 'LLM 服务不可用，无法提供模型目录');
			sendJson(res, 200, { providers: [], modelsByProvider: {} });
			return;
		}
		const providers: Array<{ id: string; name: string }> = [];
		try {
			const raw = llm.listProviders();
			for (const p of (Array.isArray(raw) ? raw : [])) {
				const id = (p as { id?: string }).id ?? '';
				if (id.length > 0) providers.push({ id, name: (p as { name?: string }).name ?? id });
			}
		} catch { /* 目录不可用 */ }
		void (async () => {
			const modelsByProvider: Record<string, string[]> = {};
			for (const p of providers) {
				try {
					const list = typeof llm.listModels === 'function' ? await llm.listModels(p.id) : [];
					modelsByProvider[p.id] = (Array.isArray(list) ? list : [])
						.map((m) => (m as { id?: string }).id ?? '')
						.filter((id) => id.length > 0);
				} catch { modelsByProvider[p.id] = []; }
			}
			const fallback = getAgentDefaultSelection(aiDeps?.getAgentDefaultModel);
			sendJson(res, 200, { providers, modelsByProvider, fallback });
		})();
	});

	// AI 提交信息生成（POST，SSE 流式）：取暂存 diff → 调 llm.stream → 逐 chunk 推送。
	registerMethodRoute('/dsh-source-control/gg/ai-commit', 'POST', (req, res) => {
		void (async () => {
			const body = await readBody(req);
			const repo = typeof body.repo === 'string' ? body.repo : '';
			if (!repo) { sendJson(res, 400, { error: '缺少 repo' }); return; }
			const llm = aiDeps?.getLlm?.() as { stream?: (opts: unknown) => AsyncIterable<{ content?: string }> } | undefined;
			if (!llm || typeof llm.stream !== 'function') { sendJson(res, 503, { error: 'llm 服务不可用' }); return; }

			// 模型解析：请求指定 > agent 默认（附警告）
			let provider = typeof body.provider === 'string' ? body.provider : '';
			let model = typeof body.model === 'string' ? body.model : '';
			let warning = '';
			if (provider === '' || model === '') {
				const fallback = getAgentDefaultSelection(aiDeps?.getAgentDefaultModel);
				if (fallback !== null) { provider = fallback.provider; model = fallback.model; warning = '未配置专用模型，使用当前会话模型'; }
				else { sendJson(res, 400, { error: '未配置模型且无法获取当前会话模型' }); return; }
			}

			// 修补上一次提交时，把上一提交的改动一并纳入 diff。
			const amend = body.amend === true;
			const collected = await collectDiff(repo, amend);
			/*
			 * 只有二进制改动时 diff 为空，但仍可生成：文件名已进入提示词，
			 * 这类提交（换图、换资源）同样需要一条提交信息。
			 */
			if (collected.diff.trim() === '' && collected.binary.length === 0) {
				sendJson(res, 400, { error: amend ? '无 diff 可生成提交信息（上一次提交与工作区均无改动）' : '无 diff 可生成提交信息（暂存区与工作区均为空）' });
				return;
			}

			logInfo('ai', `开始生成提交信息：${provider}/${model}${amend ? '（修补）' : ''}，diff ${String(collected.diff.length)} 字符，二进制 ${String(collected.binary.length)} 个，合并入 ${String(collected.merged.length)} 个提交，丢弃 ${String(collected.dropped.length)} 个文件`);
			const rules = typeof body.rules === 'string' ? body.rules.trim() : '';
			// 语言由前端给出（取自 DSH 当前界面语言）；空串时提示词与以往一致。
			const language = typeof body.language === 'string' ? body.language.trim() : '';
			const systemPrompt = AI_COMMIT_PROMPTS.system
				+ languageDirective(language)
				+ (rules.length > 0 ? '\n\n' + rules : '');
			const off = await canDisableReasoning(llm, provider, model);
			const request = buildCommitRequest(collected, amend);
			/*
			 * 不传 maxTokens：输出上限取模型的适配器默认值。推理 token 与正文共用该上限，
			 * 写死一个小值会让带默认思考的模型在正文中途被截停。
			 */
			const streamOpts: Record<string, unknown> = {
				provider,
				model,
				system: systemPrompt,
				messages: [{ role: 'user', content: [{ type: 'text', text: request }] }],
				temperature: 0,
			};
			if (off) streamOpts.reasoningEffort = 'off';

			openEventStream(res);
			const sse = (event: string, data: unknown) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
			if (warning !== '') sse('warning', warning);
			const dropped = droppedNotice(collected.dropped);
			if (dropped !== '') {
				sse('warning', dropped);
				logWarn('ai', dropped);
			}

			const startTime = Date.now();
			/*
			 * 首个输出增量到达的时刻，作为 tok/s 的计时起点。
			 *
			 * 起点不含请求上传与提示词处理时间。`text-delta` 与 `reasoning-delta` 都算
			 * 输出：`usage.outputTokens` 包含推理 token。
			 */
			let firstOutputTime: number | null = null;
			/** 适配器给出的终止结束原因；未收到 finish 时为 null。原样透传，不在此处解释。 */
			let finishReason = null as null | Record<string, unknown>;
			let usage: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null = null;
			try {
				const stream = llm.stream(streamOpts) as AsyncIterable<{ type?: string; text?: string; reason?: { kind?: string; failure?: { code?: string; status?: number; message?: string } }; usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } }>;
				for await (const chunk of stream) {
					const delta = chunk.type === 'text-delta' || chunk.type === 'reasoning-delta'
						? chunk.text
						: undefined;
					if (typeof delta === 'string' && delta.length > 0) {
						// 首个增量即计时起点：`usage.outputTokens` 包含推理 token，两类增量都算输出。
						if (firstOutputTime === null) firstOutputTime = Date.now();
						if (chunk.type === 'text-delta') sse('chunk', delta);
					} else if (chunk.type === 'usage' && chunk.usage !== undefined) usage = chunk.usage;
					else if (chunk.type === 'finish' && chunk.reason !== undefined) {
						/*
						 * 记下任何一种终止结束原因，不只挑错误那一档：适配器可合并扩展枚举，
						 * 在此按已知取值分类会给新增取值套上错误含义。异常结束统一在流结束后播报。
						 */
						finishReason = chunk.reason;
					}
				}
				const endTime = Date.now();
				const totalSec = (endTime - startTime) / 1000;
				/*
				 * 时长拆两段：`elapsed` 为解码时长（总时长扣除首 token 延迟），
				 * `ttft` 为首 token 延迟。全程无输出时 ttft 为 0、elapsed 为总时长。
				 */
				const ttftSec = firstOutputTime === null ? 0 : (firstOutputTime - startTime) / 1000;
				const elapsedSec = totalSec - ttftSec;
				const outTok = usage?.outputTokens ?? 0;
				const tps = elapsedSec > 0 && outTok > 0 ? Math.round(outTok / elapsedSec) : 0;
				if (finishReason !== null && finishReason.kind !== 'stop') {
					/*
					 * 非正常结束一律播报：结束原因由适配器定义且可扩展，这里只把其中的字符串原样
					 * 拼出来，不按已知取值套含义，新增原因也能显示。错误档走错误通道，其余走告警行。
					 */
					const detail = finishReasonText(finishReason);
					if (finishReason.kind === 'error') sse('error', detail);
					else {
						sse('warning', `生成被模型终止（${detail}），结果可能不完整`);
						logWarn('ai', `生成被模型终止（${detail}），共 ${String(outTok)} token`);
					}
				}
				sse('stats', {
					tps,
					elapsed: elapsedSec.toFixed(1) + 's',
					ttft: ttftSec.toFixed(1) + 's',
					inputTokens: usage?.inputTokens ?? 0,
					outputTokens: outTok,
					cacheReadTokens: usage?.cacheReadTokens ?? 0,
					cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
				});
				sse('done', '');
				logInfo('ai', `AI 提交信息生成完成：${provider}/${model}，${String(outTok)} token，${String(tps)} tok/s，耗时 ${totalSec.toFixed(1)}s`);
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				logError('ai', `生成提交信息失败（${provider}/${model}）：${message}`);
				sse('error', message);
			}
			res.end();
		})().catch((e: unknown) => {
			/*
			 * 响应头发出前的失败（读请求体、取 diff、解析模型）按 JSON 回 500；此时没有
			 * 可用的 SSE 通道，不能走 `sse()`。响应头已发出时只结束响应。
			 */
			const message = e instanceof Error ? e.message : String(e);
			logError('ai', `AI 提交信息请求失败：${message}`);
			if (res.headersSent) {
				res.end();
				return;
			}
			sendJson(res, 500, { error: message });
		});
	});

	return disposers;
}