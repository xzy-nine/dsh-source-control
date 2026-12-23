/**
 * 诊断用调用率统计：只记录、不阻断。
 */
import { logWarn } from '../log/logger.js';
import { describeGitArgs } from './args.js';
import type { GitRuntimeState } from './state.js';

/**
 * 诊断用限流器：只记录、不阻断。
 *
 * 按调用方分组统计每秒调用数，超过阈值时记一条日志。用途是发现「谁在刷屏调 git」，
 * 而不是限制正常使用 —— 硬限流会把多仓库并行刷新串行化。
 */
const CALL_WINDOW_MS = 1000;
const CALL_WARN_THRESHOLD = 100;
const CALL_WARN_COOLDOWN_MS = 10000;

/** 调用率诊断的采样间隔：每这么多次 git 调用才取一次调用栈。 */
const CALL_SAMPLE_EVERY = 20;

/**
 * 记一次调用；超阈值时按调用点输出一条告警。
 *
 * 这是诊断代码，不是热路径的职责：取调用栈要构造 `Error` 并切分字符串，按每次 git 调用执行
 * 会成为可观的开销。因此每 {@link CALL_SAMPLE_EVERY} 次才真正采样一次，计数按采样次数换算。
 *
 * @param args - 完整参数数组。
 * @param state - 运行期状态。
 * @returns 无。
 */
export function checkCallRate(state: GitRuntimeState, args: readonly string[]): void {
	state.callSample += 1;
	if (state.callSample % CALL_SAMPLE_EVERY !== 0) return;
	const caller = new Error().stack?.split('\n')[3]?.trim() ?? 'unknown';
	const now = Date.now();
	const recent = (state.callTimestamps.get(caller) ?? []).filter((at) => now - at < CALL_WINDOW_MS);
	recent.push(now);
	// 调用点数有界（按源码里的调用点计），但长会话里仍可能积累到上百条：超限时整表重置。
	if (state.callTimestamps.size > 64 && !state.callTimestamps.has(caller)) state.callTimestamps.clear();
	state.callTimestamps.set(caller, recent);
	// 阈值按采样次数折算回真实调用数：采样间隔为 N 时，M 个样本对应 M×N 次调用。
	if (recent.length * CALL_SAMPLE_EVERY < CALL_WARN_THRESHOLD) return;
	const warnedAt = state.lastWarnAt.get(caller) ?? 0;
	if (now - warnedAt < CALL_WARN_COOLDOWN_MS) return;
	state.lastWarnAt.set(caller, now);
	logWarn('git', `git 调用过于频繁（1 秒内约 ${String(recent.length * CALL_SAMPLE_EVERY)} 次），调用点 ${caller}：git ${describeGitArgs(args)}`);
}
