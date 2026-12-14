/**
 * 宿主 API 传输层：统一构造命令调用、解析响应并把错误文本转成异常。
 *
 * 命令走 `ctx.connection` 的 RPC 通道：命令名即 endpoint，参数即载荷，结果即命令载荷。
 * 事件流与 AI 提交信息走精确 Fetch 路由，路径为文档相对形式，反向代理到子目录时仍落在
 * 页面自己的前缀下。
 */
import { errorText } from '../../shared/error-text.ts';
import { stringListOf } from '../../shared/record-list.ts';

/** 命令 RPC 通道，与宿主 `API_CHANNEL` 一致。 */
export const API_CHANNEL = '/source-control';

/** 事件流与 AI 提交信息的精确路由，均为文档相对形式。 */
export const EVENTS_PATH = 'api/source-control/events';
export const AI_MODELS_PATH = 'api/source-control/ai-models';
export const AI_COMMIT_PATH = 'api/source-control/ai-commit';

/** 命令失败的转报钩子；由 ./log.ts 安装，未安装时不做任何事。 */
type ApiFailureReporter = (level: 'W' | 'E', tag: string, message: string) => void;

/** 当前安装的转报钩子。 */
let reportApiFailure: ApiFailureReporter | undefined;

/** 页面 connection 服务的最小面：本模块只用到一元 RPC。 */
export interface ClientConnectionLike {
	readonly rpc: {
		call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>;
	};
}

/** 当前页面的 connection 服务；插件激活时安装。 */
let clientConnection: ClientConnectionLike | undefined;

/**
 * 安装页面 connection 服务。
 *
 * 传输层不依赖 Cordis 上下文：插件激活时把服务交给这里，其余模块只经本模块发请求。
 *
 * @param connection - connection 服务；传 undefined 卸载。
 */
export function installClientConnection(connection: ClientConnectionLike | undefined): void {
	clientConnection = connection;
}

/**
 * 安装命令失败的转报钩子。
 *
 * 钩子由 ./log.ts 安装：transport 不依赖日志模块，避免两者互相导入。
 *
 * @param reporter - 转报函数；传 undefined 卸载。
 */
export function setApiFailureReporter(reporter: ApiFailureReporter | undefined): void {
	reportApiFailure = reporter;
}

/**
 * 把未知值读成字符串数组。
 *
 * 宿主载荷里的数组元素类型不可信：非数组给空数组，元素逐个按字符串筛掉其余类型。
 *
 * @param value - 待读的载荷字段。
 * @returns 只含字符串的数组。
 */
export function stringsOf(value: unknown): string[] {
	return stringListOf(value);
}

/**
 * 取命令返回的逐块差异数组。
 *
 * @param payload - 宿主响应。
 * @returns 逐块差异；字段缺失或类型不符时为空数组。
 */
export function hunksOf(payload: Record<string, unknown>): unknown[] {
	return Array.isArray(payload.hunks) ? payload.hunks : [];
}

/**
 * 取一条精确 Fetch 路由的文档相对地址。
 *
 * @param path - 相对路径，例如 `api/source-control/events`。
 * @returns 可直接交给 `fetch` 的地址。
 */
export function routeUrl(path: string): string {
	return new URL(path, document.baseURI).href;
}

/**
 * 调用一条宿主命令。
 *
 * 宿主在失败时同样给出 `error` 文本（如未知命令、缺少参数）；命令级错误文本优先于
 * 传输层错误，取不到文本时才用传输层原因。
 *
 * @param cwd - 会话工作区路径，作为 repo 传给宿主。
 * @param message - 命令载荷，`command` 由调用方给出。
 * @param signal - 取消信号；中止时抛 AbortError。
 * @returns 命令结果载荷。
 */
export async function callApi(cwd: string, message: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
	const payload = await callApiRaw(cwd, message, signal);
	const { error } = payload;
	if (typeof error === 'string' && error !== '') throw new Error(error);
	return payload;
}

/**
 * 调用一条宿主命令，把 `error` 原样留在返回值里而不抛错。
 *
 * 供需要按错误内容分支的调用方使用（如把 git 的英文长文替换为可读提示）；只关心
 * 成功/失败的调用方用 {@link callApi}。传输层失败仍抛错，因为此时没有命令级信息。
 *
 * @param cwd - 会话工作区路径，作为 repo 传给宿主。
 * @param message - 命令载荷，`command` 由调用方给出。
 * @param signal - 取消信号。
 * @returns 宿主响应，含可能的 `error` 字段。
 */
export async function callApiRaw(cwd: string, message: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
	// 日志上报自身的失败不上报，避免一次失败递归引出下一次上报。
	const command = typeof message.command === 'string' ? message.command : '';
	const report = command === 'logEvent' ? undefined : reportApiFailure;
	const connection = clientConnection;
	if (connection === undefined) {
		const reason = '客户端没有可用的 connection 服务';
		report?.('E', 'api', `请求宿主命令 ${command} 失败：${reason}`);
		throw new Error(reason);
	}
	let result: unknown;
	try {
		result = await connection.rpc.call(API_CHANNEL, command, { repo: cwd, ...message }, signal);
	} catch (error) {
		// 取消不是失败：面板中止在途请求是常规操作。
		if (signal?.aborted !== true) report?.('E', 'api', `请求宿主命令 ${command} 失败（传输层）：${errorText(error)}`);
		throw error;
	}
	/*
	 * `rpc.call` 返回的是 Connection 的 RPC 结果信封：通道级拒绝（非 owner、校验失败）
	 * 以 `ok: false` 到达，业务载荷在 `ok: true` 的 `value` 里。信封本身不是命令载荷，
	 * 直接当载荷用会让每个字段都读不到。
	 */
	const envelope = result !== null && typeof result === 'object' && !Array.isArray(result)
		? result as { ok?: unknown; value?: unknown; error?: { code?: string; message?: string } }
		: undefined;
	if (envelope?.ok === false) {
		const code = typeof envelope.error?.code === 'string' ? envelope.error.code : 'gateway/internal';
		const message = typeof envelope.error?.message === 'string' ? envelope.error.message : '宿主拒绝了该命令';
		report?.('E', 'api', `宿主命令 ${command} 被拒绝（${code}）：${message}`);
		throw new Error(message);
	}
	const value = envelope?.ok === true ? envelope.value : result;
	const payload: Record<string, unknown> = value !== null && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
	// 宿主在失败时同样带 `error` 文本，状态码一类的传输信息由 Connection 自己表达。
	const { error } = payload;
	if (typeof error === 'string' && error !== '') {
		report?.('W', 'api', `宿主命令 ${command} 返回失败：${error}`);
		return payload;
	}
	return payload;
}

/**
 * 把命令返回的错误文本转成异常。
 *
 * `run` 只提示抛出的错误，而命令把失败放在返回值里而不抛错：调用方忽略返回值即静默失败。
 * 需要按错误内容分支的调用方自行读取返回值，不使用本函数。
 *
 * @param error - 命令返回的错误文本；成功为 null。
 * @param describe - 展示前的文本整理；省略时原样抛出。
 */
export function throwIfError(error: string | null, describe: (error: string) => string = (text) => text): void {
	if (error !== null) throw new Error(describe(error));
}

/**
 * 发一条命令，失败时抛出。
 *
 * 命令级的失败放在 `error` 字段里回投，传输层仍是成功；调用方多数只要「成功就拿到载荷、失败就抛」，
 * 这一层把两段固定写法收成一句。
 *
 * @param cwd - 会话工作区路径；未知时传空串。
 * @param message - 请求体。
 * @param signal - 中止信号。
 * @returns 响应载荷。
 */
export async function requireApi(
	cwd: string, message: Record<string, unknown>, signal?: AbortSignal,
): Promise<Record<string, unknown>> {
	const payload = await callApi(cwd, message, signal);
	const error = commandError(payload);
	if (error !== null) throw new Error(error);
	return payload;
}

/**
 * 取命令返回的 `error` 字段。
 *
 * @param payload - 宿主响应。
 * @returns 错误文本；缺失或为空串时为 null。
 */
export function commandError(payload: Record<string, unknown>): string | null {
	return typeof payload.error === 'string' && payload.error !== '' ? payload.error : null;
}

/**
 * 取命令返回的 `errors` 列表。
 *
 * @param payload - 宿主响应。
 * @returns 其中的字符串项；字段缺失或类型不符时为空数组。
 */
export function errorList(payload: Record<string, unknown>): string[] {
	return stringsOf(payload.errors);
}

/**
 * 取命令返回的第一条 `errors`。
 *
 * @param payload - 宿主响应。
 * @returns 首条错误文本；无错误时为 null。
 */
export function firstError(payload: Record<string, unknown>): string | null {
	const errors = errorList(payload);
	return errors.length > 0 ? errors[0] : null;
}
