/**
 * 宿主 API 传输层：命令走 Typert Remote 的 sourceControl.invoke，事件流走精确 Fetch。
 *
 * 命令级失败与传输层失败一律抛错：宿主把单条失败放在 `error`，逐条失败放在 `errors`，本文件把两者
 * 都转成 {@link ApiError}，命令域封装因此只处理成功值。逐条失败或结构化失败字段是结果的一部分时，
 * 由调用方经 `CallApiOptions` 显式豁免，本边界不做文本改写。
 */
import { errorText } from '../../shared/error-text.ts';
import { stringListOf } from '../../shared/record-list.ts';
import { defaultClientRemote, isRemoteFailure, type ClientRemoteRuntime, type RemoteCallResult } from './remote.ts';
import { t } from '../i18n.ts';

/** 事件流的精确 Fetch 路由，文档相对形式。 */
export const EVENTS_PATH = 'api/source-control/events';

/** 命令失败的转报钩子；由 ./log.ts 安装，未安装时不做任何事。 */
type ApiFailureReporter = (level: 'W' | 'E', tag: string, message: string) => void;

/** 宿主 API 传输实例：每个插件实例一份。 */
export interface ApiTransport {
	/** 调用一条宿主命令；失败语义见模块注释。 */
	callApi(cwd: string, message: Record<string, unknown>, signal?: AbortSignal, options?: CallApiOptions): Promise<Record<string, unknown>>;
	/**
	 * 安装命令失败的转报钩子。
	 *
	 * @param reporter - 转报函数；传 undefined 卸载。
	 */
	setApiFailureReporter(reporter: ApiFailureReporter | undefined): void;
}

/**
 * 造一份独立的宿主 API 传输实例。
 *
 * 转报钩子与 Remote 命名空间解析都经传入的 Remote 接入实例完成。
 *
 * @param remote - Client Remote 接入实例。
 * @returns 传输实例。
 */
export function createApiTransport(remote: ClientRemoteRuntime): ApiTransport {
	/** 当前安装的转报钩子。 */
	let reportApiFailure: ApiFailureReporter | undefined;
	/**
	 * 调用一条宿主命令。
	 *
	 * 传输层失败、宿主拒绝、载荷的 `error` 非空，以及载荷的 `errors` 里有非空项（未按 {@link CallApiOptions} 豁免时）
	 * 都抛出 {@link ApiError}；成功时返回载荷。
	 *
	 * @param cwd - 会话工作区路径，作为 repo 传给宿主。
	 * @param message - 命令载荷，`command` 由调用方给出。
	 * @param signal - 取消信号；中止时抛 AbortError。
	 * @param options - 见 {@link CallApiOptions}。
	 * @returns 命令结果载荷。
	 */
	const callApi = async (cwd: string, message: Record<string, unknown>, signal?: AbortSignal, options?: CallApiOptions): Promise<Record<string, unknown>> => {
		const command = typeof message.command === 'string' ? message.command : '';
		const report = command === 'logEvent' ? undefined : reportApiFailure;
		let namespace;
		try {
			namespace = await remote.sourceControlRemote();
		} catch (error) {
			const reason = error instanceof Error ? error.message : t("客户端没有可用的 Remote 服务");
			report?.('E', 'api', t(`请求宿主命令 {__p0__} 失败：{__p1__}`, { __p0__: command, __p1__: reason }));
			throw new ApiError(reason, null, { command });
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
			const error = new ApiError(message, code, { command });
			if (signal?.aborted === true || code === 'gateway/cancelled') error.name = 'AbortError';
			throw error;
		}
		const value = result.value;
		const payload: Record<string, unknown> = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
		const { error } = payload;
		const errors = stringListOf(payload.errors).filter((item) => item !== '');
		const failedByError = typeof error === 'string' && error !== '' && options?.resultError !== true;
		const failedByErrors = errors.length > 0 && options?.partialErrors !== true;
		if (failedByError || failedByErrors) {
			const message = failedByError ? error : errors.join('\n');
			const code = typeof payload.code === 'string' ? payload.code : null;
			report?.('W', 'api', t(`宿主命令 {__p0__} 返回失败：{__p1__}`, { __p0__: command, __p1__: message }));
			throw new ApiError(message, code, payload);
		}
		return payload;
	};
	return {
		callApi,
		setApiFailureReporter(reporter) { reportApiFailure = reporter; },
	};
}

/** 进程内默认的传输实例；由插件入口在装载时替换为实例自己的那一份。 */
let defaultApiTransport: ApiTransport | undefined;

/** 未设置默认传输时使用的转发实例：每次调用按当前默认 Remote 接入实例取命名空间。 */
let fallbackTransport: ApiTransport | undefined;

/**
 * 取当前默认的传输实例；未显式设置时懒建一份转发到默认 Remote 接入实例的传输。
 *
 * @returns 传输实例。
 */
export function defaultTransport(): ApiTransport {
	if (defaultApiTransport !== undefined) return defaultApiTransport;
	if (fallbackTransport === undefined) {
		fallbackTransport = createApiTransport({
			install: (service, namespaceOf) => defaultClientRemote().install(service, namespaceOf),
			sourceControlRemote: () => defaultClientRemote().sourceControlRemote(),
		});
	}
	return fallbackTransport;
}

/**
 * 读显式设置的默认传输实例，不懒建。
 *
 * @returns 已设置的传输实例；未设置时为 undefined。
 */
export function currentApiTransport(): ApiTransport | undefined {
	return defaultApiTransport;
}

/**
 * 替换默认的传输实例。
 *
 * @param transport - 新的传输实例；传 undefined 归还懒建的那一份。
 */
export function setDefaultApiTransport(transport: ApiTransport | undefined): void {
	defaultApiTransport = transport;
}

/**
 * 安装命令失败的转报钩子。
 *
 * @param reporter - 转报函数；传 undefined 卸载。
 */
export function setApiFailureReporter(reporter: ApiFailureReporter | undefined): void {
	defaultTransport().setApiFailureReporter(reporter);
}

/**
 * 宿主命令失败：带稳定的错误码与宿主原始响应载荷。
 *
 * 失败文本是给展示用的，调用方按稳定判别值（`code`）分支，不解析文本；原始载荷经 `payload` 保留。
 */
export class ApiError extends Error {
	/** 宿主给出的稳定错误码；未给出时为 null。 */
	readonly code: string | null;
	/** 宿主返回的完整载荷。 */
	readonly payload: Record<string, unknown>;

	constructor(message: string, code: string | null, payload: Record<string, unknown>) {
		super(message);
		this.name = 'ApiError';
		this.code = code;
		this.payload = payload;
	}
}

/** {@link callApi} 的选项：豁免哪些失败字段不当作命令级失败。 */
export interface CallApiOptions {
	/**
	 * 载荷里的 `errors` 逐条失败作为结果返回，不当作命令级失败抛出。
	 *
	 * 仅用于逐条失败本身是结果的命令（如冲突解决、逐条写入的用户身份）：这类命令用 `errors` 回报各条结局。
	 */
	readonly partialErrors?: boolean;
	/**
	 * 载荷里的 `error` 失败文本作为结构化结果字段返回，不当作命令级失败抛出。
	 *
	 * 仅用于以结果字段回报失败的提交类命令（如反馈提交）：调用方按结构化字段决定展示与去向。
	 */
	readonly resultError?: boolean;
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
 * 传输层失败、宿主拒绝、载荷的 `error` 非空，以及载荷的 `errors` 里有非空项（未按 {@link CallApiOptions} 豁免时）
 * 都抛出 {@link ApiError}；成功时返回载荷。
 *
 * @param cwd - 会话工作区路径，作为 repo 传给宿主。
 * @param message - 命令载荷，`command` 由调用方给出。
 * @param signal - 取消信号；中止时抛 AbortError。
 * @param options - 见 {@link CallApiOptions}。
 * @returns 命令结果载荷。
 */
export async function callApi(cwd: string, message: Record<string, unknown>, signal?: AbortSignal, options?: CallApiOptions): Promise<Record<string, unknown>> {
	return defaultTransport().callApi(cwd, message, signal, options);
}
