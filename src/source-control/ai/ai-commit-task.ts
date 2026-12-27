/**
 * AI 提交信息任务的辅助模型槽位声明与提示文案常量。
 *
 * 独立成模块，使插件入口可以声明槽位而不引入生成流程的依赖。
 */
import { errorText } from '../../shared/error-text.js';
import { logError } from '../log/logger.js';

/** 提交信息任务的辅助模型槽位 id：偏好行 id 为 `auxiliary-model-` 加该值。 */
export const AI_COMMIT_TASK_ID = 'source-control-commit';

/** 提交信息任务的辅助模型槽位描述。 */
export const AI_COMMIT_TASK = {
	id: AI_COMMIT_TASK_ID,
	label: { en: 'AI commit message', zh: 'AI 提交信息' },
	defaultModel: 'auxiliary',
	defaultEffort: 'lowest',
} as const;

/** 未配置专用模型且走辅助模型时的告警。 */
export const AUXILIARY_WARNING = '未配置专用模型，使用辅助模型';
/** 未配置专用模型且回退会话模型时的告警。 */
export const PRIMARY_WARNING = '未配置专用模型，使用当前会话模型';

/**
 * 把一次失败转成 AI 生成流程的错误帧；已取消时不产出帧，其余失败写入日志并携带原因。
 *
 * @param error - 捕获到的失败值。
 * @param signal - 取消信号。
 * @param context - 日志主体，如「读取待提交改动」。
 * @returns 错误帧；已取消时为 undefined。
 */
export function aiErrorFrame(error: unknown, signal: AbortSignal, context: string): { type: 'error'; message: string } | undefined {
	if (signal.aborted) return undefined;
	const message = errorText(error);
	logError('ai', `${context}失败：${message}`);
	return { type: 'error', message };
}
