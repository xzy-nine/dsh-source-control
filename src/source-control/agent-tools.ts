/**
 * Agent 工具：暂存、取消暂存与用默认模型生成提交信息后提交。
 *
 * 注册与否由 `Config.agentTools` 决定，关闭时不调用 `ctx.tools.register`；
 * 开启后随 `loader/volatile-update` 动态注册与注销，插件卸载时一并释放。
 * 业务实现复用 `worktree-ops` 与 `routes/ai` 的生成流程。
 */
import type { Context } from '@deepseek-ai/cordis';
import { commitStaged, stagePaths, unstagePaths } from './git/worktree-ops.js';
import { generateAiCommit } from './routes/ai.js';
import type { AiCommitDeps } from './ai/ai-deps.js';
import { logInfo } from './log/logger.js';
import { errorText } from '../shared/error-text.js';

/** 三个工具名。 */
export const AGENT_TOOL_NAMES = ['source_control_stage', 'source_control_unstage', 'source_control_commit'] as const;

/** 工具执行上下文：本模块用到的部分。 */
export interface ToolExecContext {
	readonly signal: AbortSignal;
	readonly agent?: { readonly session?: { readonly header?: { readonly cwd?: unknown } } } | undefined;
}

/** `defineTool` 的最小形状：返回可注册的定义。 */
type DefineTool = (options: Record<string, unknown>) => unknown;

/** 工具注册所需的服务面。 */
export interface AgentToolsContext {
	tools: { register(tool: unknown): () => void };
	workingDirectory?: { get(session: unknown): string };
	on(event: string, listener: (paths: ReadonlyArray<readonly string[]>) => void): () => void;
}

/** 会话工作目录：优先 workingDirectory 服务，其次会话 header 的 cwd。 */
function sessionCwdOf(ctx: AgentToolsContext, exec: ToolExecContext): string | undefined {
	const session = exec.agent?.session;
	if (session === undefined) return undefined;
	if (typeof ctx.workingDirectory?.get === 'function') {
		try {
			const cwd = ctx.workingDirectory.get(session);
			if (typeof cwd === 'string' && cwd !== '') return cwd;
		} catch { /* 服务不可用时回退 header */ }
	}
	const cwd = session.header?.cwd;
	return typeof cwd === 'string' && cwd !== '' ? cwd : undefined;
}

/** 取仓库路径：显式 repo 优先，否则取调用会话的工作目录。 */
function repoOf(ctx: AgentToolsContext, exec: ToolExecContext, repo: string | undefined): string {
	const target = typeof repo === 'string' && repo.trim() !== '' ? repo.trim() : sessionCwdOf(ctx, exec);
	if (target === undefined || target === '') throw new Error('无法确定仓库路径：请提供 repo 参数或从会话工作目录调用');
	return target;
}

/**
 * 解析工具的目标仓库；调用已取消时抛出取消错误。
 *
 * @param ctx - 工具上下文。
 * @param exec - 执行上下文。
 * @param repo - 显式 repo 参数。
 * @returns 目标仓库路径。
 */
function targetRepoOf(ctx: AgentToolsContext, exec: ToolExecContext, repo: string | undefined): string {
	exec.signal.throwIfAborted();
	return repoOf(ctx, exec, repo);
}

/**
 * 定义暂存工具。
 *
 * @param ctx - 工具上下文。
 * @param defineTool - 工具定义器。
 * @returns 工具定义。
 */
type PathToolKind = 'stage' | 'unstage';

/**
 * 定义按路径集合改动的工具：暂存与取消暂存只在动作、文案与结果字段上不同。
 *
 * @param ctx - 工具上下文。
 * @param defineTool - 工具定义器。
 * @param kind - 动作。
 * @returns 工具定义。
 */
function definePathTool(ctx: AgentToolsContext, defineTool: DefineTool, kind: PathToolKind): unknown {
	const staging = kind === 'stage';
	const name = staging ? 'source_control_stage' : 'source_control_unstage';
	const description = staging
		? '暂存指定的文件或文件夹路径到 Git 暂存区。paths 为空数组时暂存全部变更。'
		: '取消暂存指定的文件或文件夹路径。paths 为空数组时取消全部暂存。';
	const pathRule = staging ? '要暂存的路径（相对仓库根）；空数组表示全部。' : '要取消暂存的路径（相对仓库根）；空数组表示全部。';
	const resultKey = staging ? 'staged' : 'unstaged';
	const verb = staging ? '已暂存' : '已取消暂存';
	const parameters = {
			paths: { type: 'array', items: { type: 'string' }, description: pathRule },
			repo: { type: 'string', description: '仓库路径；省略时使用调用会话的工作目录。' },
	};
	const schema = {
		type: 'object',
		additionalProperties: false,
		properties: {
			repo: { type: 'string', required: true },
			[resultKey]: { type: 'array', items: { type: 'string' }, required: true },
		},
	};
	const render = (_args: unknown, value: unknown): Array<{ type: string; text: string }> => {
		const result = value as Record<string, unknown>;
		return [{ type: 'text', text: `${verb} ${String((result[resultKey] as string[]).length)} 个路径：${String(result.repo)}` }];
	};
	const execute = async (args: { paths?: string[]; repo?: string }, exec: ToolExecContext): Promise<Record<string, unknown>> => {
		const repo = targetRepoOf(ctx, exec, args.repo);
		const paths = [...(args.paths ?? [])].filter((item) => typeof item === 'string' && item !== '');
		await (staging ? stagePaths(repo, paths) : unstagePaths(repo, paths));
		logInfo('repo', `Agent ${staging ? '暂存' : '取消暂存'} ${String(paths.length)} 个路径：${repo}`);
		return { repo, [resultKey]: paths };
	};
	return defineTool({ name, description, parameters, output: { schema, render }, execute });
}

/**
 * 定义暂存工具。
 *
 * @param ctx - 工具上下文。
 * @param defineTool - 工具定义器。
 * @returns 工具定义。
 */
export function defineStageTool(ctx: AgentToolsContext, defineTool: DefineTool): unknown {
	return definePathTool(ctx, defineTool, 'stage');
}

/**
 * 定义取消暂存工具。
 *
 * @param ctx - 工具上下文。
 * @param defineTool - 工具定义器。
 * @returns 工具定义。
 */
export function defineUnstageTool(ctx: AgentToolsContext, defineTool: DefineTool): unknown {
	return definePathTool(ctx, defineTool, 'unstage');
}

/**
 * 定义提交工具：默认模型逻辑生成提交信息（默认走辅助模型），成功后提交暂存区。
 *
 * @param ctx - 工具上下文。
 * @param aiDeps - AI 依赖面。
 * @param defineTool - 工具定义器。
 * @returns 工具定义。
 */
export function defineCommitTool(ctx: AgentToolsContext, aiDeps: AiCommitDeps, defineTool: DefineTool): unknown {
	return defineTool({
		name: 'source_control_commit',
		description: '用默认模型为暂存区改动生成提交信息并提交。生成失败或提交信息为空时不提交。',
		parameters: {
			repo: { type: 'string', description: '仓库路径；省略时使用调用会话的工作目录。' },
			amend: { type: 'boolean', description: '是否修补上一次提交。' },
			skipHooks: { type: 'boolean', description: '是否跳过提交钩子（--no-verify）。' },
		},
		output: {
			schema: {
				type: 'object', additionalProperties: false,
				properties: {
					hash: { type: 'string', required: true },
					message: { type: 'string', required: true },
					model: { type: 'string', required: true },
				},
			},
			render: (_args: unknown, value: unknown) => {
				const v = value as { hash: string; message: string; model: string };
				return [{ type: 'text', text: `已提交 ${v.hash.slice(0, 7)}：${v.message}（模型 ${v.model}）` }];
			},
		},
		execute: async (args: { repo?: string; amend?: boolean; skipHooks?: boolean }, exec: ToolExecContext) => {
			const repo = targetRepoOf(ctx, exec, args.repo);
			const amend = args.amend === true;
			const skipHooks = args.skipHooks === true;
			const request = { repo, provider: '', model: '', amend, rules: '', language: '' };
			let message = '';
			let error = '';
			let model = '';
			try {
				for await (const frame of generateAiCommit(request, aiDeps, exec.signal)) {
					if (frame.type === 'chunk') message += frame.text;
					else if (frame.type === 'error') { error = frame.message; break; }
					else if (frame.type === 'stats') model = frame.stats.model;
				}
			} catch (e) {
				if (exec.signal.aborted) throw e;
				error = errorText(e);
			}
			if (exec.signal.aborted) throw new Error('已取消');
			if (error !== '') throw new Error(`生成提交信息失败，未提交：${error}`);
			const text = message.trim();
			if (text === '') throw new Error('生成的提交信息为空，未提交');
			const hash = await commitStaged(repo, text, amend, skipHooks);
			logInfo('repo', `Agent 提交成功${amend ? '（修补）' : ''}${skipHooks ? '（跳过钩子）' : ''}：${hash}`);
			return { hash, message: text, model };
		},
	});
}

/** 工具注册包：同步、释放与当前是否注册。 */
export interface AgentToolRegistry {
	sync(enabled: boolean): void;
	dispose(): void;
	readonly registered: boolean;
}

/**
 * 按开关同步工具注册：开启时注册三个工具，关闭时注销；重复调用幂等。
 *
 * @param ctx - 工具上下文。
 * @param aiDeps - AI 依赖面。
 * @param defineTool - 工具定义器。
 * @returns 同步函数与释放函数。
 */
export function createAgentToolRegistry(ctx: AgentToolsContext, aiDeps: AiCommitDeps, defineTool: DefineTool): AgentToolRegistry {
	let disposers: Array<() => void> | null = null;
	const dispose = (): void => {
		const current = disposers ?? [];
		disposers = null;
		for (const d of current) d();
	};
	return {
		sync(enabled: boolean) {
			if (!enabled) { dispose(); return; }
			disposers ??= [
				defineStageTool(ctx, defineTool),
				defineUnstageTool(ctx, defineTool),
				defineCommitTool(ctx, aiDeps, defineTool),
			].map((tool) => ctx.tools.register(tool));
		},
		dispose,
		get registered() { return disposers !== null; },
	};
}

/**
 * 读取 `Config.agentTools` 的当前值。
 *
 * @param config - 配置对象；字段可为 volatile 引用或布尔值。
 * @returns 开启时为 true。
 */
export function agentToolsEnabled(config: { agentTools?: { get(): boolean | undefined } | boolean }): boolean {
	const field = config.agentTools;
	if (typeof field === 'boolean') return field;
	try { return field?.get() === true; } catch { return false; }
}

/**
 * 在插件 apply 中安装工具开关：监听 volatile 更新并随插件卸载释放。
 *
 * @param ctx - 插件上下文。
 * @param config - 已解析的配置（`agentTools` 为 volatile 引用）。
 * @param aiDeps - AI 依赖面。
 * @param initial - 可选：已创建的注册表，供测试注入定义器。
 * @returns 释放函数。
 */
export function installAgentTools(
	ctx: Context,
	config: { agentTools?: { get(): boolean | undefined } | boolean },
	aiDeps: AiCommitDeps,
	deps?: { registry?: AgentToolRegistry; defineTool?: DefineTool },
): () => void {
	let registry = deps?.registry;
	const on = ctx.on.bind(ctx) as unknown as AgentToolsContext['on'];
	const buildRegistry = (target: Context, depsOfAi: AiCommitDeps, defineTool?: DefineTool): AgentToolRegistry | undefined => {
		const tools = target.get('tools') as AgentToolsContext['tools'] | undefined;
		if (tools === undefined || typeof tools.register !== 'function') return undefined;
		if (defineTool === undefined) throw new Error('defineTool 未提供');
		return createAgentToolRegistry({
			tools,
			workingDirectory: target.get('workingDirectory') as AgentToolsContext['workingDirectory'] | undefined,
			on,
		}, depsOfAi, defineTool);
	};
	const sync = (): void => {
		const enabled = agentToolsEnabled(config);
		if (enabled) registry ??= buildRegistry(ctx, aiDeps, deps?.defineTool);
		registry?.sync(enabled);
	};
	const off = on('loader/volatile-update', (paths) => {
		if (paths.some((path) => path[0] === 'agentTools')) sync();
	});
	sync();
	return () => {
		off();
		registry?.dispose();
		registry = undefined;
	};
}

/**
 * 异步装配 Agent 工具：读取 `@deepseek-ai/dsh-tools` 的 `defineTool` 并安装开关。
 *
 * 动态导入在运行时解析，避免 Typert 静态分析沿 `dsh-tools` 的类型引入无关宿主包声明。
 *
 * @param ctx - 插件上下文。
 * @param config - 已解析的配置。
 * @param aiDeps - AI 依赖面。
 * @returns 释放函数。
 */
export async function installAgentToolsFromService(ctx: Context, config: { agentTools?: { get(): boolean | undefined } | boolean }, aiDeps: AiCommitDeps): Promise<() => void> {
	const packageName = '@deepseek-ai/dsh-tools';
	const module = await import(packageName) as { defineTool: DefineTool };
	return installAgentTools(ctx, config, aiDeps, { defineTool: module.defineTool });
}
