/**
 * 调试信息载荷的形状：宿主拼装、客户端展示共用同一份定义。
 *
 * 这份载荷只描述运行态，不含任何可写入口；两端共用类型让字段增删在编译期就暴露，
 * 而不必靠对拍一段 JSON。
 */

/** 某一类命令名下在跑的子进程。 */
export interface DebugChildGroup {
	/** 可执行文件名。 */
	readonly command: string;
	/** 该命令名下在跑的子进程数。 */
	readonly count: number;
}

/** 子进程运行态。 */
export interface DebugChildren {
	/** 在跑的子进程总数。 */
	readonly total: number;
	/** 按可执行文件名分组，按数量降序。 */
	readonly groups: readonly DebugChildGroup[];
	/** 最早已在跑的子进程已持续毫秒数；没有时为 null。 */
	readonly longestMs: number | null;
	/** 最早在跑子进程的启动时刻（Unix 毫秒）；没有时为 null。客户端据此实时计算持续时长。 */
	readonly longestSince?: number | null;
}

/** 只读命令闸门。 */
export interface DebugGate {
	/** 并发上限。 */
	readonly limit: number;
	/** 已占额度。 */
	readonly running: number;
	/** 排队等待数。 */
	readonly waiting: number;
}

/** 一条在跑的 git 操作。 */
export interface DebugOperation {
	/** 操作类别。 */
	readonly kind: string;
	/** 是否只读。 */
	readonly readOnly: boolean;
	/** 归属仓库路径。 */
	readonly repo: string;
}

/** 一个被监视的工作区。 */
export interface DebugWorkspace {
	/** 工作区根路径。 */
	readonly root: string;
	/** 是否被会话显示。 */
	readonly active: boolean;
	/** 上一轮扫描看到的顶层仓库路径。 */
	readonly repos: readonly string[];
}

/** 一个因目录所有权被拒的仓库。 */
export interface DebugUnsafeRepo {
	/** 仓库路径。 */
	readonly repo: string;
	/** 建议加入 safe.directory 的路径。 */
	readonly directory: string;
}

/** 一类宿主缓存的占用。 */
export interface DebugCacheStore {
	/** 存储名。 */
	readonly name: string;
	/** 条目数。 */
	readonly size: number;
	/** 条目上限。 */
	readonly limit: number;
}

/** 宿主缓存占用。 */
export interface DebugCache {
	/** 各存储的条目数与上限。 */
	readonly stores: readonly DebugCacheStore[];
	/** 已判定为提交数超大的仓库数。 */
	readonly oversized: number;
}

/** 运行态快照。 */
export interface DebugInfo {
	/** 子进程。 */
	readonly children: DebugChildren;
	/** 只读命令闸门。 */
	readonly gate: DebugGate;
	/** 在跑的 git 操作。 */
	readonly operations: readonly DebugOperation[];
	/** 是否没有写操作在跑。 */
	readonly idle: boolean;
	/** 被监视的工作区。 */
	readonly workspaces: readonly DebugWorkspace[];
	/** 已登记仓库数。 */
	readonly repositories: number;
	/** 已登记工作区数。 */
	readonly watchedWorkspaces: number;
	/** 因目录所有权被拒的仓库。 */
	readonly unsafe: readonly DebugUnsafeRepo[];
	/** 宿主缓存占用。 */
	readonly cache: DebugCache;
	/** 日志根目录。 */
	readonly logDir: string;
	/** 当前日志文件；未写入时为 null。 */
	readonly currentLogFile: string | null;
}