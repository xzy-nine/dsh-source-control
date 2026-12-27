/**
 * 插件配置：把可调值集中到一处，用户经 profile 的 `cordis.patch.yml` 覆盖。
 *
 * 默认值与各模块的内置常量一致。配置在插件激活时解析一次，`apply` 把结果传给需要它的模块。
 */
import z from '@deepseek-ai/schemastery';
import type { Volatile } from '@deepseek-ai/cordis';
import { LOG_FILE_CHAR_LIMIT_MAX, LOG_FILE_CHAR_LIMIT_MIN } from '../log/log-retention.js';

/** 插件配置。 */
export interface SourceControlConfig {
	/** 事件流连接数上限。 */
	maxEventStreams: number;
	/** 事件流保活间隔（毫秒）。 */
	eventStreamHeartbeatMs: number;
	/** 仓库根判定结果的缓存有效期（毫秒）。 */
	repoPathTtlMs: number;
	/** 仓库发现默认扫描深度。 */
	discoverMaxDepth: number;
	/** 子进程收集输出的内存上限（字节）。 */
	maxSubprocessOutputBytes: number;
	/** 终止受管进程范围前留给它的宽限毫秒数。 */
	terminateGraceMs: number;
	/** 日志级别门槛：`V`/`D`/`I`/`W`/`E`。 */
	logLevel: 'V' | 'D' | 'I' | 'W' | 'E';
	/** 日志保留天数。 */
	logRetentionDays: number;
	/** 单个日文件夹的日志体积上限（字节）。 */
	logDayLimitBytes: number;
	/** 单份日志文件的字符上限。 */
	logFileCharLimit: number;
	/** 是否向 Agent 注册源代码管理工具（默认关闭）。 */
	agentTools: boolean;
}

/** 传入 `apply` 的原始配置：`agentTools` 可为 volatile 引用或布尔值。 */
export type PluginConfigInput = Partial<Omit<SourceControlConfig, 'agentTools'>> & {
	agentTools?: boolean | Volatile<boolean>;
};

/** 默认配置；与各模块的内置常量一致。`agentTools` 为 volatile 字段，由 schema 默认 false 提供。 */
export const DEFAULT_CONFIG: SourceControlConfig = {
	maxEventStreams: 16,
	eventStreamHeartbeatMs: 25000,
	repoPathTtlMs: 5000,
	discoverMaxDepth: 3,
	maxSubprocessOutputBytes: 64 * 1024 * 1024,
	terminateGraceMs: 3000,
	logLevel: 'I',
	logRetentionDays: 15,
	logDayLimitBytes: 15 * 1024 * 1024,
	logFileCharLimit: 60000,
	agentTools: false,
};

/** 配置 schema；默认值与 {@link DEFAULT_CONFIG} 一致。 */
export const Config = z.object({
	maxEventStreams: z.natural().min(1).default(DEFAULT_CONFIG.maxEventStreams),
	// 上界是 setInterval 的延迟上限：更大的值被 Node 收敛成 1ms，保活会变成高频写。
	eventStreamHeartbeatMs: z.natural().min(1000).max(2_147_483_647).default(DEFAULT_CONFIG.eventStreamHeartbeatMs),
	repoPathTtlMs: z.natural().min(0).default(DEFAULT_CONFIG.repoPathTtlMs),
	discoverMaxDepth: z.natural().min(1).default(DEFAULT_CONFIG.discoverMaxDepth),
	maxSubprocessOutputBytes: z.natural().min(1024).default(DEFAULT_CONFIG.maxSubprocessOutputBytes),
	terminateGraceMs: z.natural().min(0).default(DEFAULT_CONFIG.terminateGraceMs),
	logLevel: z.union([z.const('V'), z.const('D'), z.const('I'), z.const('W'), z.const('E')]).default(DEFAULT_CONFIG.logLevel),
	logRetentionDays: z.natural().min(1).default(DEFAULT_CONFIG.logRetentionDays),
	logDayLimitBytes: z.natural().min(1024).default(DEFAULT_CONFIG.logDayLimitBytes),
	// 上限与反馈评论的字符预算绑定：更大的文件装不进一条评论，提交反馈时会被截断。
	logFileCharLimit: z.natural().min(LOG_FILE_CHAR_LIMIT_MIN).max(LOG_FILE_CHAR_LIMIT_MAX).default(DEFAULT_CONFIG.logFileCharLimit),
	// 热更新：开关变化时经 loader/volatile-update 重新注册或注销工具。
	agentTools: z.boolean().default(DEFAULT_CONFIG.agentTools).volatile(),
});
