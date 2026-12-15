/**
 * 请求载荷与响应的形状：合并键、请求体读取与事件流的响应头。
 *
 * 传输层是 `ctx.connection`：命令走 RPC 通道、流走 Fetch 路由，两边都不接触 `node:http` 对象。
 */
import { logWarn } from '../logger.js';

/** 事件流的响应头：不缓存、保持连接。 */
export const EVENT_STREAM_HEADERS: Readonly<Record<string, string>> = {
	'content-type': 'text/event-stream; charset=utf-8',
	'cache-control': 'no-store',
};

/**
 * 构造一条 JSON 响应。
 *
 * @param status - 状态码。
 * @param body - 响应体。
 * @returns 响应。
 */
export function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
	});
}

/** 一条已打开的 SSE 通道：写命名事件、写注释、关闭。 */
export interface SseChannel {
	/**
	 * 写一帧命名事件。
	 *
	 * @param event - 事件名。
	 * @param data - 事件数据，按 JSON 写出。
	 */
	write(event: string, data: unknown): void;
	/**
	 * 写一行注释，用于握手与保活。
	 *
	 * @param text - 注释正文。
	 */
	comment(text: string): void;
	/** 关闭流；重复调用无副作用。 */
	close(): void;
}

/**
 * 打开一条 SSE 响应。
 *
 * 仓库事件流与 AI 提交信息共用这一实现：帧格式、关闭语义与「写已关闭的流不抛错」都在此处，
 * 调用方只决定写什么。
 *
 * @param onOpen - 流已就绪、可以开始写帧时调用。
 * @param onCancel - 读端断开时调用。
 * @returns 通道与可直接返回的响应。
 */
export function openSseStream(
	onOpen?: (channel: SseChannel) => void,
	onCancel?: () => void,
): { channel: SseChannel; response: Response } {
	const encoder = new TextEncoder();
	let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	let closed = false;
	/** 写一段已编码文本；流已关闭时静默丢弃。 */
	const send = (text: string): void => {
		if (closed) return;
		try { controller?.enqueue(encoder.encode(text)); } catch { /* 读端已断开 */ }
	};
	const channel: SseChannel = {
		write: (event, data) => { send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
		comment: (text) => { send(`: ${text}\n\n`); },
		close: () => {
			if (closed) return;
			closed = true;
			try { controller?.close(); } catch { /* 流已结束 */ }
		},
	};
	const body = new ReadableStream<Uint8Array>({
		start(streamController) {
			controller = streamController;
			onOpen?.(channel);
		},
		cancel() {
			closed = true;
			onCancel?.();
		},
	});
	return { channel, response: new Response(body, { status: 200, headers: EVENT_STREAM_HEADERS }) };
}

/**
 * 构造一条 400 载荷。
 *
 * 命令级失败以 `error` 字段回投，HTTP 层仍是成功；调用方据此区分「命令失败」与「传输失败」。
 *
 * @param message - 失败原因。
 * @param code - 可选的稳定错误码。
 * @returns 载荷。
 */
export function badRequestPayload(message: string, code?: string): Record<string, unknown> {
	logWarn('api', `请求被拒绝（400）：${message}`);
	return code === undefined ? { error: message } : { error: message, code };
}

/**
 * 读一个 JSON 请求体。
 *
 * @param request - Fetch 请求。
 * @returns 解析后的对象；空体给空对象。
 * @throws 请求体不是 JSON 对象时。
 */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const text = await request.text();
	if (text === '') return {};
	const parsed = JSON.parse(text) as unknown;
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('请求体不是 JSON 对象');
	return parsed as Record<string, unknown>;
}

/**
 * 生成并发合并键。
 *
 * `refreshId` 不参与：它是客户端各自的轮次编号，不影响取数结果。
 *
 * @param command - 命令名。
 * @param repo - 仓库路径。
 * @param msg - 请求体。
 * @returns 合并键。
 */
export function coalesceKeyOf(command: string, repo: string, msg: Record<string, unknown>): string {
	const params: Record<string, unknown> = {};
	for (const key of Object.keys(msg).sort()) {
		if (key === 'command' || key === 'repo' || key === 'refreshId') continue;
		params[key] = msg[key];
	}
	return `${command}\u0000${repo.toLowerCase()}\u0000${JSON.stringify(params)}`;
}
