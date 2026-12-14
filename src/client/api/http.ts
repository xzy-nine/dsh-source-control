/**
 * 宿主 API 传输层：命令走 Typert Remote 的 sourceControl.invoke，事件流走精确 Fetch。
 */
import { errorText } from '../../shared/error-text.ts';
import { stringListOf } from '../../shared/record-list.ts';
import { isRemoteFailure, sourceControlRemote, type RemoteCallResult } from './remote.ts';
import { t } from '../i18n.ts';

/** 事件流的精确 Fetch 路由，文档相对形式。 */
export const EVENTS_PATH = 'api/source-control/events';

/** 命令失败的转报钩子；由 ./log.ts 安装，未安装时不做任何事。 */
type ApiFailureReporter = (level: 'W' | 'E', tag: string, message: string) => void;

/** 当前安装的转报钩子。 */
let reportApiFailure: ApiFailureReporter | undefined;

/**
 * 安装命令失败的转报钩子。
 *
 * @param reporter - 转报函数；传 undefined 卸载。
 */
export function setApiFailureReporter(reporter: ApiFailureReporter | undefined): void {
	reportApiFailure = reporter;
}

/**
 * 把未知值读成字符串数组。
 *
 * @param value - 待读的载荷字段。
 * @returns 非数组为空数组，元素逐个按字符串筛掉其余类型。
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
 * @param cwd - 会话工作区路径，作为 repo 传给宿主。
 * @param message - 命令载荷，`command` 由调用方给出。
 * @param signal - 取消信号。
 * @returns 宿主响应，含可能的 `error` 字段。
 */
export async function callApiRaw(cwd: string, message: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
	const command = typeof message.command === 'string' ? message.command : '';
	const report = command === 'logEvent' ? undefined : reportApiFailure;
	let namespace;
	try {
		namespace = await sourceControlRemote();
	} catch (error) {
		const reason = error instanceof Error ? error.message : t("客户端没有可用的 Remote 服务");
		report?.('E', 'api', t(`请求宿主命令 {__p0__} 失败：{__p1__}`, { __p0__: command, __p1__: reason }));
		throw error;
	}
	let result: RemoteCallResult<unknown>;
	try {
		const { command: _command, ...args } = message;
		const payload = JSON.parse(JSON.stringify({ repo: cwd, ...args })) as Record<string, unknown>;
		const method = (namespace as unknown as Record<string, ((request: unknown, signal?: AbortSignal) => Promise<RemoteCallResult<unknown>>) | undefined>)[command];
		if (typeof method !== 'function') throw new Error(t(`没有注册 Remote 方法：{__p0__}`, { __p0__: command }));
		result = await method.call(namespace, payload, signal);
	} catch (error) {
		if (signal?.aborted !== true) report?.('E', 'api', t(`请求宿主命令 {__p0__} 失败（传输层）：{__p1__}`, { __p0__: command, __p1__: errorText(error) }));
		throw error;
	}
	if (isRemoteFailure(result)) {
		const code = typeof result.error.code === 'string' ? result.error.code : 'gateway/internal';
		const message = typeof result.error.message === 'string' ? result.error.message : t("宿主拒绝了该命令");
		report?.('E', 'api', t(`宿主命令 {__p0__} 被拒绝（{__p1__}）：{__p2__}`, { __p0__: command, __p1__: code, __p2__: message }));
		const error = new Error(message);
		if (signal?.aborted === true || code === 'gateway/cancelled') error.name = 'AbortError';
		throw error;
	}
	const value = result.value;
	const payload: Record<string, unknown> = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
	const { error } = payload;
	if (typeof error === 'string' && error !== '') {
		report?.('W', 'api', t(`宿主命令 {__p0__} 返回失败：{__p1__}`, { __p0__: command, __p1__: error }));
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
