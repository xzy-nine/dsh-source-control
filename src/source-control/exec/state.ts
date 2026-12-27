/**
 * git 执行层的运行期状态与调用契约。
 */
import { createLimiter } from '../runtime/limiter.js';
import { notifyDebugChanged } from '../runtime/debug-events.js';
import type { Limiter } from '../runtime/limiter.js';
import type { WriteSurface } from '../git/git-types.js';

export type { WriteSurface };

/** 一次 git 调用的结果。 */
export interface GitResult {
	/** 退出码；被信号终止时为 -1。 */
	readonly code: number;
	/** 标准输出（按 UTF-8 解码）。 */
	readonly stdout: string;
	/** 标准错误（按 UTF-8 解码）。 */
	readonly stderr: string;
}

/** 一次 git 调用的选项。 */
export interface GitOptions {
	/**
	 * 跳过只读结果缓存，强制读取当前值。
	 *
	 * 判定性读取用它：缓存按毫秒计有效期，期间插件之外的写（编辑器、外部命令）不会让缓存失效，
	 * 读到的可能是旧值。
	 */
	readonly noCache?: boolean;
	/**
	 * 不通知仓库写事件。
	 *
	 * 供「可能没改动任何东西」的写命令使用：抓取在远端没有新提交时不改变任何引用，通知会
	 * 让所有面板重取一遍。调用方在确认确有改动后经 {@link notifyRepositoryWriteIn} 补发。
	 */
	readonly quietWrite?: boolean;
	/**
	 * 可停止的登记键。
	 *
	 * 给出时该子进程登记到可停止集合，用户可据此手动停止；省略时不可单独停止。
	 */
	readonly cancelKey?: string | undefined;
	/**
	 * 送进标准输入的内容。
	 *
	 * 给出时该次调用不进结果缓存、不与在途调用复用：缓存键只含参数，同一批参数配不同输入
	 * 会互相顶替（`cat-file --batch` 的输入就是查询本身）。
	 */
	readonly input?: string | undefined;
	/**
	 * 跳过「目录属于其他用户」的登记短路。
	 *
	 * 只有写全局配置的那条命令用它：该命令不读写目标仓库，登记所代表的仓库级拒绝对它不成立。
	 * 其余调用一律保留短路。
	 */
	readonly globalConfigWrite?: boolean;
}

/** 一次操作的类别；只读操作之间自由并发，写操作参与 idle 判定。 */
export type GitOperationKind = 'status' | 'log' | 'refs' | 'config' | 'diff' | 'write' | 'network' | 'other';

/** 一条在跑的操作。 */
export interface GitOperation {
	readonly kind: GitOperationKind;
	readonly readOnly: boolean;
	readonly repo: string;
}

/**
 * git 执行层的运行期状态：每个插件实例一份。
 *
 * 环境缓存、操作登记、调用率诊断、只读结果缓存、在途复用、只读闸门与写事件订阅全部挂在
 * 实例上；{@link createGitRuntime} 造出一份绑定到该状态的对象。
 */
export interface GitRuntimeState {
	readonly environmentCache: Map<string, NodeJS.ProcessEnv>;
	readonly runningOperations: Map<string, Set<GitOperation>>;
	readonly idleListeners: Set<() => void>;
	callSample: number;
	readonly callTimestamps: Map<string, number[]>;
	readonly lastWarnAt: Map<string, number>;
	readonly resultCache: Map<string, { result: GitResult; expiresAt: number }>;
	readonly inFlightGit: Map<string, Promise<GitResult>>;
	readonly readGate: Limiter;
	readonly writeListeners: Set<(repo: string, surface: WriteSurface) => void>;
}

/** 造一份空的运行期状态。 */
export function createGitRuntimeState(): GitRuntimeState {
	return {
		environmentCache: new Map(),
		runningOperations: new Map(),
		idleListeners: new Set(),
		callSample: 0,
		callTimestamps: new Map(),
		lastWarnAt: new Map(),
		resultCache: new Map(),
		inFlightGit: new Map(),
		readGate: createLimiter(8, () => { notifyDebugChanged(); }),
		writeListeners: new Set(),
	};
}

/** 操作类别中哪些属于只读；只读操作不参与 idle 判定，可自由并发。 */
export const READ_ONLY_KINDS = new Set<GitOperationKind>(['status', 'log', 'refs', 'config', 'diff', 'other']);

