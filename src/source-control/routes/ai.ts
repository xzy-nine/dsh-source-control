/**
 * AI 提交信息：模型能力探测、模型目录与流式生成。
 */
import { AI_COMMIT_PROMPTS, fillPrompt } from '../ai/ai-commit-prompts.js';
import { errorText } from '../../shared/error-text.js';
import { logError, logInfo, logWarn } from '../log/logger.js';
import { collectDiff } from '../ai/commit-diff.js';
import { buildCommitRequest, droppedNotice } from '../ai/ai-commit-request.js';
import type { AiCommitFrame, AiCommitGenerateRequest, AiModelsResult } from '../../remote-types.js';
import type { AiCommitDeps } from '../ai/ai-deps.js';

/**
 * 语言提示词：告知模型用哪种语言写提交信息。
 *
 * 模型带提示词缓存，改语言会命中不同缓存；因此只在调用方给出语言时追加，
 * 未给出（空串）时提示词与以往完全一致，不破坏既有缓存。
 *
 * @param language - 语言标签，如 `zh-CN`；空串表示不指定。
 * @returns 追加到系统提示词末尾的一段文本；不指定时为空串。
 */
function languageDirective(language: string): string {
	if (language === '') return '';
	return '\n\n' + fillPrompt(AI_COMMIT_PROMPTS.language, { language });
}

/**
 * 把适配器给出的结束原因拼成一句可读文本。
 *
 * 只取原因自身携带的字段（`kind` 与失败三元组），不按取值分类：结束原因是可合并扩展的，
 * 新增取值原样显示比在这里猜含义更可靠。
 *
 * @param reason - 适配器给出的结束原因。
 * @returns 可直接展示的文本。
 */
function finishReasonText(reason: Record<string, unknown>): string {
	const kind = typeof reason.kind === 'string' && reason.kind !== '' ? reason.kind : '未知原因';
	const failure = reason.failure !== null && typeof reason.failure === 'object' ? reason.failure as Record<string, unknown> : null;
	if (failure === null) return kind;
	const parts = [kind];
	for (const key of ['code', 'message']) {
		const value = failure[key];
		if (typeof value === 'string' && value !== '') parts.push(value);
	}
	if (typeof failure.status === 'number') parts.push(`HTTP ${String(failure.status)}`);
	return parts.join(' ');
}

/**
 * 查模型是否声明了 `off` 推理档位。
 * @param llm - llm 服务。
 * @param provider - 供应商 id。
 * @param model - 模型 id。
 * @returns 是否可安全发送 `reasoningEffort: 'off'`。
 */
async function canDisableReasoning(llm: unknown, provider: string, model: string): Promise<boolean> {
	const svc = llm as { resolveModelInfo?: (p: string, m: string) => Promise<unknown> };
	if (!provider || !model || typeof svc.resolveModelInfo !== 'function') return false;
	try {
		const info = await svc.resolveModelInfo(provider, model) as { reasoning?: { efforts?: Array<{ id?: string }> } };
		const efforts = info.reasoning?.efforts;
		if (!Array.isArray(efforts)) return false;
		return efforts.some((e) => e.id === 'off');
	} catch {
		return false;
	}
}

/**
 * 取 agent 当前默认模型选择。
 * @param getAgentDefaultModel - `ctx.get('agentDefaultModel')`。
 * @returns `{ provider, model }` 或 null。
 */
function getAgentDefaultSelection(getAgentDefaultModel?: () => unknown): { provider: string; model: string } | null {
	if (typeof getAgentDefaultModel !== 'function') return null;
	try {
		const svc = getAgentDefaultModel() as { currentSelection?: () => unknown };
		const sel = svc.currentSelection?.() as { provider?: string; model?: string } | null;
		if (sel === null || typeof sel !== 'object') return null;
		const provider = typeof sel.provider === 'string' ? sel.provider : '';
		const model = typeof sel.model === 'string' ? sel.model : '';
		return provider !== '' && model !== '' ? { provider, model } : null;
	} catch {
		return null;
	}
}

/**
 * 读取 AI 模型目录。
 *
 * @param aiDeps - AI 依赖面。
 * @returns 供应方、模型 id 与默认模型选择。
 */
export async function collectAiModels(aiDeps?: AiCommitDeps): Promise<AiModelsResult> {
	const llm = aiDeps?.getLlm?.() as { listProviders?: () => unknown[]; listModels?: (p: string) => Promise<unknown[]> } | undefined;
	const result: AiModelsResult = {
		providers: [],
		modelsByProvider: {},
		fallback: getAgentDefaultSelection(aiDeps?.getAgentDefaultModel),
	};
	if (!llm || typeof llm.listProviders !== 'function') {
		logWarn('ai', 'LLM 服务不可用，无法提供模型目录');
		return result;
	}
	try {
		const raw = llm.listProviders();
		for (const p of (Array.isArray(raw) ? raw : [])) {
			const id = (p as { id?: string }).id ?? '';
			if (id.length > 0) result.providers.push({ id, name: (p as { name?: string }).name ?? id });
		}
	} catch { /* 目录不可用 */ }
	for (const p of result.providers) {
		try {
			const list = typeof llm.listModels === 'function' ? await llm.listModels(p.id) : [];
			result.modelsByProvider[p.id] = (Array.isArray(list) ? list : [])
				.map((m) => (m as { id?: string }).id ?? '')
				.filter((id) => id.length > 0);
		} catch { result.modelsByProvider[p.id] = []; }
	}
	return result;
}

/**
 * 流式生成 AI 提交信息。
 *
 * @param request - 生成请求。
 * @param aiDeps - AI 依赖面。
 * @param signal - 取消信号。
 * @returns 告警、正文增量、统计与终止帧。
 */
function isAborted(signal: AbortSignal): boolean {
	return signal.aborted;
}

export async function* generateAiCommit(
	request: AiCommitGenerateRequest,
	aiDeps: AiCommitDeps | undefined,
	signal: AbortSignal,
): AsyncGenerator<AiCommitFrame> {
	const repo = request.repo;
	if (!repo) {
		yield { type: 'error', message: '缺少 repo' };
		return;
	}
	const llm = aiDeps?.getLlm?.() as { stream?: (opts: unknown) => AsyncIterable<{ content?: string }> } | undefined;
	if (!llm || typeof llm.stream !== 'function') {
		yield { type: 'error', message: 'llm 服务不可用' };
		return;
	}
	const streamOf = llm.stream.bind(llm);
	let provider = request.provider;
	let model = request.model;
	let warning = '';
	if (provider === '' || model === '') {
		const fallback = getAgentDefaultSelection(aiDeps?.getAgentDefaultModel);
		if (fallback !== null) { provider = fallback.provider; model = fallback.model; warning = '未配置专用模型，使用当前会话模型'; }
		else { yield { type: 'error', message: '未配置模型且无法获取当前会话模型' }; return; }
	}
	const amend = request.amend;
	let collected: Awaited<ReturnType<typeof collectDiff>>;
	try {
		collected = await collectDiff(repo, amend);
	} catch (error) {
		const message = errorText(error);
		logError('ai', `读取待提交改动失败：${message}`);
		yield { type: 'error', message };
		return;
	}
	if (isAborted(signal)) return;
	if (collected.diff.trim() === '' && collected.binary.length === 0) {
		yield { type: 'error', message: amend ? '无 diff 可生成提交信息（上一次提交与工作区均无改动）' : '无 diff 可生成提交信息（暂存区与工作区均为空）' };
		return;
	}
	logInfo('ai', `开始生成提交信息：${provider}/${model}${amend ? '（修补）' : ''}，diff ${String(collected.diff.length)} 字符，二进制 ${String(collected.binary.length)} 个，合并入 ${String(collected.merged.length)} 个提交，丢弃 ${String(collected.dropped.length)} 个文件`);
	const rules = request.rules.trim();
	const language = request.language.trim();
	const systemPrompt = AI_COMMIT_PROMPTS.system
		+ languageDirective(language)
		+ (rules.length > 0 ? '\n\n' + rules : '');
	const off = await canDisableReasoning(llm, provider, model);
	const commitRequest = buildCommitRequest(collected, amend);
	const streamOpts: Record<string, unknown> = {
		provider,
		model,
		system: systemPrompt,
		messages: [{ role: 'user', content: [{ type: 'text', text: commitRequest }] }],
		temperature: 0,
	};
	if (off) streamOpts.reasoningEffort = 'off';
	if (warning !== '') yield { type: 'warning', message: warning };
	const dropped = droppedNotice(collected.dropped);
	if (dropped !== '') {
		yield { type: 'warning', message: dropped };
		logWarn('ai', dropped);
	}
	if (isAborted(signal)) return;
	const startTime = Date.now();
	let firstOutputTime: number | null = null;
	let finishReason = null as null | Record<string, unknown>;
	let usage: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null = null;
	try {
		const stream = streamOf(streamOpts) as AsyncIterable<{ type?: string; text?: string; reason?: { kind?: string; failure?: { code?: string; status?: number; message?: string } }; usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } }>;
		for await (const chunk of stream) {
			if (isAborted(signal)) return;
			const delta = chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' ? chunk.text : undefined;
			if (typeof delta === 'string' && delta.length > 0) {
				if (firstOutputTime === null) firstOutputTime = Date.now();
				if (chunk.type === 'text-delta') yield { type: 'chunk', text: delta };
			} else if (chunk.type === 'usage' && chunk.usage !== undefined) usage = chunk.usage;
			else if (chunk.type === 'finish' && chunk.reason !== undefined) finishReason = chunk.reason;
		}
		const endTime = Date.now();
		const totalSec = (endTime - startTime) / 1000;
		const ttftSec = firstOutputTime === null ? 0 : (firstOutputTime - startTime) / 1000;
		const elapsedSec = totalSec - ttftSec;
		const outTok = usage?.outputTokens ?? 0;
		const tps = elapsedSec > 0 && outTok > 0 ? Math.round(outTok / elapsedSec) : 0;
		if (finishReason !== null && finishReason.kind !== 'stop') {
			const detail = finishReasonText(finishReason);
			if (finishReason.kind === 'error') yield { type: 'error', message: detail };
			else {
				yield { type: 'warning', message: `生成被模型终止（${detail}），结果可能不完整` };
				logWarn('ai', `生成被模型终止（${detail}），共 ${String(outTok)} token`);
			}
		}
		yield {
			type: 'stats',
			stats: {
				tps,
				elapsed: elapsedSec.toFixed(1) + 's',
				ttft: ttftSec.toFixed(1) + 's',
				inputTokens: usage?.inputTokens ?? 0,
				outputTokens: outTok,
				cacheReadTokens: usage?.cacheReadTokens ?? 0,
				cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
			},
		};
		yield { type: 'done' };
		logInfo('ai', `AI 提交信息生成完成：${provider}/${model}，${String(outTok)} token，${String(tps)} tok/s，耗时 ${totalSec.toFixed(1)}s`);
	} catch (e) {
		if (isAborted(signal)) return;
		const message = e instanceof Error ? e.message : String(e);
		logError('ai', `生成提交信息失败（${provider}/${model}）：${message}`);
		yield { type: 'error', message };
	}
}
