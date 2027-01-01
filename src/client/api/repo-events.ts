/**
 * 仓库变更事件流：订阅宿主推送的「某仓库被写入」与「某仓库结构已变」，用于即时反映别处的改动。
 *
 * 浏览器内共享一条 SSE 连接：面板与工作区状态角标按订阅者计数复用它，最后一个订阅者退订时断开。
 * 这样每个页面只占一条宿主事件流连接，避免多面板与多会话累积到 `maxEventStreams` 上限。
 *
 * 传输为 `text/event-stream`：宿主在每次**成功**的仓库写操作后推一条 `repository-write`，
 * 在 git 目录里的工作树登记、子模块目录或 `.gitmodules` 变化后推一条 `repository-tree`，
 * 数据均为发生变更的仓库路径。连接断开后按退避重连，因此宿主重启或页面长时间挂起都能自愈。
 * 本模块不依赖 React 与其它客户端模块，可直接单测。
 */
import { createParser, type EventSourceMessage, type EventSourceParser } from 'eventsource-parser';
import { readStreamText } from './stream.ts';
import { routeUrl } from './http.ts';
import { errorText } from '../../shared/error-text.ts';
import { logClient } from './log.ts';
import { t } from '../i18n.ts';

/** 事件流地址，文档相对形式。 */
const EVENTS_PATH = 'api/source-control/events';

/** 首次重连延迟（毫秒）。 */
const RECONNECT_MIN_MS = 1000;

/** 重连延迟上限（毫秒）。 */
const RECONNECT_MAX_MS = 30000;

/** 一个仓库写事件。 */
export interface RepositoryWriteEvent {
	/** 发生变更的仓库路径。 */
	readonly repo: string;
}

/** 一个仓库结构事件：工作树登记或子模块声明可能已变。 */
export interface RepositoryTreeEvent {
	/** 结构发生变化的仓库路径。 */
	readonly repo: string;
}

/** 解析后的仓库事件：种类与仓库路径。 */
export interface RepositoryEvent {
	readonly kind: 'write' | 'tree';
	readonly repo: string;
}

/** 统一分隔符、去掉尾斜杠；盘符统一小写。 */
function normalizePath(value: string): string {
	const unified = value.replace(/\\/g, '/').replace(/\/+$/, '');
	return /^[A-Za-z]:/.test(unified) ? unified.slice(0, 1).toLowerCase() + unified.slice(1) : unified;
}

/**
 * 一条仓库写事件是否属于当前查看的仓库。
 *
 * 相等即命中；事件仓库在查看路径之内也命中 —— 子模块里的写入会让外层仓库的变更区出现改动。
 * 路径比较统一分隔符并忽略盘符大小写。
 *
 * @param viewed - 当前查看的仓库或工作树路径。
 * @param eventRepo - 事件给出的仓库路径。
 * @returns 命中时为 true。
 */
export function matchesRepository(viewed: string, eventRepo: string): boolean {
	const target = normalizePath(viewed);
	const changed = normalizePath(eventRepo);
	if (target === '' || changed === '') return false;
	return changed === target || changed.startsWith(`${target}/`);
}

/** 事件流连接的订阅者接口。 */
export interface RepositoryWriteStreamOptions {
	/** 收到一条仓库写事件。 */
	readonly onWrite: (event: RepositoryWriteEvent) => void;
	/** 收到一条仓库结构事件；省略时忽略。 */
	readonly onTree?: (event: RepositoryTreeEvent) => void;
	/** 连接状态变化；用于诊断，缺省不关心。 */
	readonly onState?: (state: 'open' | 'closed') => void;
}

/**
 * 把一条已解析的 SSE 消息收成仓库事件。
 *
 * 只识别 `repository-write` 与 `repository-tree`；`data` 不是合法 JSON 或缺少 `repo` 时返回 null。
 *
 * @param message - SSE 消息。
 * @returns 仓库事件；不可用时为 null。
 */
function repoEventOf(message: EventSourceMessage): RepositoryEvent | null {
	if (message.event !== 'repository-write' && message.event !== 'repository-tree') return null;
	if (message.data === '') return null;
	try {
		const parsed = JSON.parse(message.data) as { repo?: unknown };
		if (typeof parsed.repo !== 'string' || parsed.repo === '') return null;
		return { kind: message.event === 'repository-tree' ? 'tree' : 'write', repo: parsed.repo };
	} catch {
		return null;
	}
}

/**
 * 创建仓库事件解析器：把 SSE 文本流切成仓库事件。
 *
 * 多行 `data`、注释与 CRLF 由 `eventsource-parser` 处理；坏帧只被丢弃，不中断后续帧。
 *
 * @param onEvent - 收到可用仓库事件时调用。
 * @returns 解析器；`feed` 接收文本片段，`reset` 在重连时复位。
 */
export function createRepositoryEventParser(onEvent: (event: RepositoryEvent) => void): EventSourceParser {
	return createParser({
		onEvent: (message) => {
			const event = repoEventOf(message);
			if (event !== null) onEvent(event);
		},
		onError: () => { /* 坏帧不打断连接 */ },
	});
}

/**
 * 解析一条事件流帧。
 *
 * 只识别 `repository-write` 与 `repository-tree` 事件；注释行、保活与其它事件一律忽略，
 * `data` 不是合法 JSON 或缺少 `repo` 时同样忽略 —— 单条坏帧不应打断整条连接。
 *
 * @param frame - 一个完整的帧（已按空行切分）。
 * @returns 事件；不是可用的仓库事件时为 null。
 */
export function parseRepositoryEventFrame(frame: string): RepositoryEvent | null {
	let result: RepositoryEvent | null = null;
	const parser = createRepositoryEventParser((event) => { result = event; });
	parser.feed(frame.endsWith('\n\n') || frame.endsWith('\r\n\r\n') ? frame : `${frame}\n\n`);
	return result;
}

/**
 * 取一条仓库事件帧的仓库路径。
 *
 * @param frame - 一个完整的帧（已按空行切分）。
 * @param kind - 要识别的事件种类。
 * @returns 匹配的帧；种类不符时为 null。
 */
function repoFrameOf(frame: string, kind: 'write' | 'tree'): { repo: string } | null {
	const parsed = parseRepositoryEventFrame(frame);
	return parsed !== null && parsed.kind === kind ? { repo: parsed.repo } : null;
}
export function parseRepositoryWriteFrame(frame: string): RepositoryWriteEvent | null {
	return repoFrameOf(frame, 'write');
}

/**
 * 解析一条仓库结构事件帧。
 *
 * 结构事件表示仓库的工作树登记或子模块声明可能已变，接收方据此重新枚举。
 *
 * @param frame - 一个完整的帧（已按空行切分）。
 * @returns 结构事件；不是可用的结构事件时为 null。
 */
export function parseRepositoryTreeFrame(frame: string): RepositoryTreeEvent | null {
	return repoFrameOf(frame, 'tree');
}

/**
 * 取下一次重连的延迟：连续失败时翻倍，封顶后保持。
 *
 * @param attempt - 已失败的次数，从 1 开始。
 * @returns 延迟毫秒数。
 */
export function reconnectDelayMs(attempt: number): number {
	const safe = Number.isFinite(attempt) && attempt > 1 ? Math.floor(attempt) : 1;
	return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** (safe - 1));
}

/** 事件流的传输面；便于测试替换。 */
export interface EventStreamTransport {
	subscribe(options: RepositoryWriteStreamOptions): () => void;
}

/** 共享事件流单例的封装，隔离模块级状态与订阅函数。 */
class SharedEventStreamBus {
	/** 活跃订阅者。 */
	readonly listeners = new Set<RepositoryWriteStreamOptions>();
	/** 当前连接控制器；未连接时为 null。 */
	controller: AbortController | null = null;
	/** 重连定时器；未排队时为 null。 */
	timer: number | null = null;
	/** 连续失败次数。 */
	attempt = 0;
	/** 当前连接是否已打开过；用于区分初次连接与重连。 */
	opened = false;

	/** 订阅事件流；最后一个订阅者退订时关闭连接与重连定时器。 */
	subscribe(options: RepositoryWriteStreamOptions): () => void {
		const first = this.listeners.size === 0;
		this.listeners.add(options);
		if (first) void this.connect();
		return this.unsubscribeOf(options);
	}

	/** 构造退订函数；重复调用只结算一次。 */
	private unsubscribeOf(options: RepositoryWriteStreamOptions): () => void {
		let active = true;
		return () => {
			if (!active) return;
			active = false;
			this.remove(options);
		};
	}

	/** 移除一个订阅并在最后一个退订时关闭连接。 */
	private remove(options: RepositoryWriteStreamOptions): void {
		if (!this.listeners.delete(options)) return;
		if (this.listeners.size === 0) this.close();
	}

	/** 断开连接并清理重连调度。 */
	private close(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		this.controller?.abort();
		this.controller = null;
		this.opened = false;
		this.attempt = 0;
	}

	/** 启动连接；退避重连直到所有订阅者退订。 */
	private async connect(): Promise<void> {
		if (this.listeners.size === 0) return;
		const controller = new AbortController();
		this.controller = controller;
		try {
			const response = await fetch(routeUrl(EVENTS_PATH), {
				method: 'GET',
				headers: { accept: 'text/event-stream' },
				signal: controller.signal,
			});
			if (!response.ok || response.body === null) throw new Error(t(`事件流不可用（HTTP {__p0__}）`, { __p0__: String(response.status) }));
			this.attempt = 0;
			logClient('I', 'events', "事件流已连接");
			const wasOpened = this.opened;
			this.opened = true;
			if (wasOpened) this.notifyState('open');
			const parser = createRepositoryEventParser((event) => { this.handleEvent(event); });
			await readStreamText(response.body, (text) => { parser.feed(text); }, () => this.listeners.size === 0);
		} catch (error) {
			if (this.listeners.size > 0) logClient('W', 'events', `事件流连接失败：${errorText(error)}`);
		} finally {
			if (this.controller === controller) this.controller = null;
			if (this.listeners.size > 0) this.notifyState('closed');
		}
		if (this.listeners.size === 0) return;
		this.attempt++;
		const delay = reconnectDelayMs(this.attempt);
		logClient('W', 'events', `事件流已断开，${String(delay)} ms 后第 ${String(this.attempt)} 次重连`);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.connect();
		}, delay);
	}

	/** 投递一条解析后的仓库事件。 */
	private handleEvent(event: RepositoryEvent): void {
		for (const listener of [...this.listeners]) {
			if (event.kind === 'tree') listener.onTree?.({ repo: event.repo });
			else listener.onWrite({ repo: event.repo });
		}
	}

	/** 向全部订阅者投递连接状态。 */
	private notifyState(state: 'open' | 'closed'): void {
		for (const listener of [...this.listeners]) listener.onState?.(state);
	}
}

/** 浏览器进程内唯一的共享事件流。 */
const sharedBus = new SharedEventStreamBus();

/**
 * 订阅共享事件流；最后一个订阅者退订时关闭连接与重连定时器。
 *
 * @param options - 见 {@link RepositoryWriteStreamOptions}。
 * @returns 取消订阅；调用后不再重连。
 */
export function subscribeRepositoryWrites(options: RepositoryWriteStreamOptions): () => void {
	return sharedBus.subscribe(options);
}
