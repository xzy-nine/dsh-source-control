/**
 * dsh-source-control host entry：注册 Typert Remote 服务、事件流与宿主能力。
 *
 * 1) `SourceControlRemote` 经 API Gateway 暴露一元命令与 AI 提交信息流。
 * 2) 精确 Fetch 路由只承载事件流。
 * 3) 提交图、工作区变更、工作树与差异由 src/source-control/ 下的本地数据层提供。
 * 4) 注册后按已持久化的工作区根预扫一次仓库树；预扫 fire-and-forget，失败静默。
 * 5) 可调值集中在 `Config`，用户在 profile 的 `cordis.patch.yml` 覆盖。
 */
import type { Context } from '@deepseek-ai/cordis';
import { errorText } from './shared/error-text.js';
import { asToolEvents, registerGgRoutes, type GgRouteContext } from './source-control/routes.js';
import { discoverWorkspace, primeCachedWorkspaces } from './source-control/repo/repo-discovery.js';
import { createWatcherState, setDefaultWatcher, setRepositoryScan } from './source-control/repo-watcher.js';
import { closeStateStore, openStateStore, pruneWorkspaces } from './source-control/state-store.js';
import { installHostCapabilities, resetHostCapabilities, setHostRuntimePolicy, type FsLike, type SubprocessLike } from './source-control/runtime/host-runtime.js';
import { createGitRuntime, killRunningGit, setDefaultGitRuntime } from './source-control/git-exec.js';
import { installLogBridge } from './source-control/log/log-bridge.js';
import { createLogger, setDefaultLogger } from './source-control/log/logger.js';
import { Config, DEFAULT_CONFIG, type PluginConfigInput, type SourceControlConfig } from './source-control/runtime/config.js';
import { SourceControlRemote } from './source-control/remote-service.js';
import { AI_COMMIT_TASK } from './source-control/ai/ai-commit-task.js';
import type { AiCommitDeps } from './source-control/ai/ai-deps.js';
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model';
export { SourceControlRemote };
export type * from './remote-types.js';

export const name = 'source-control';

/**
 * 承载路由、宿主能力与状态文档的必需服务。
 *
 * `connection` 的精确 Fetch 路由要挂到 `webServer` 的路由上，因此 `webServer` 也是硬依赖：
 * 缺它时 connection 注册路由会抛错，插件在装载期失败而不是把面板放到运行时才发现不可用。
 */
export const inject = ['connection', 'webServer', 'fs', 'subprocess', 'storageDomain', 'tools'];

export { Config };

export function apply(ctx: Context, config: PluginConfigInput = {}): void {
	const resolved = { ...DEFAULT_CONFIG, ...config } as SourceControlConfig & { agentTools: PluginConfigInput['agentTools'] };
	// 每个插件实例持有自己的日志与 git 运行期；装载时替换为默认实例，卸载时归还。
	const logger = createLogger();
	setDefaultLogger(logger);
	const git = createGitRuntime();
	setDefaultGitRuntime(git);
	const watcher = createWatcherState();
	setDefaultWatcher(watcher);
	// 文本日志：每次启动一个文件，目录与清理判据见 source-control/log/logger.ts。
	try {
		logger.initLog({
			level: resolved.logLevel,
			retentionDays: resolved.logRetentionDays,
			dayLimitBytes: resolved.logDayLimitBytes,
			fileCharLimit: resolved.logFileCharLimit,
		});
		logger.logInfo('source-control', `源代码管理插件已装载（${name}），日志目录：${logger.logRoot()}`);
	} catch (error) {
		// 日志不可用时插件照常工作，只在控制台留一条。
		logger.logError('source-control', `文本日志初始化失败，本次运行不会记录日志：${errorText(error)}`);
	}
	setHostRuntimePolicy({ maxOutputBytes: resolved.maxSubprocessOutputBytes, terminateGraceMs: resolved.terminateGraceMs });
	/*
	 * 宿主能力：子进程、文件读取与目录监视都由注入的服务提供。缺一项即装载失败——插件没有原生回退，
	 * 读不到仓库或跑不了 git 时早失败比晚失败好定位。
	 */
	installHostCapabilities(ctx.get('fs') as FsLike, ctx.get('subprocess') as SubprocessLike);
	const connection = ctx.get('connection') as GgRouteContext;
	/*
	 * 状态文档接进 storage domain：域是唯一持久化路径，不回退到本地文件。
	 * 域打开是异步的，命令注册与预扫都要读域里的数据，因此都排在它之后。
	 */
	const ready = openStateStore(ctx.get('storageDomain'), () => ctx.get('sessionPersistence'));
	// 日志进 DSH 统一通道：本插件的记录同时到达宿主已注册的其他 exporter，写文件仍走本插件管线。
	const uninstallLogBridge = installLogBridge(ctx, logger.writeRecord);
	// 可选能力按命令现场取：服务缺席时对应命令返回自己的降级结果。
	const getLlm = (): unknown => ctx.get('llm');
	const getAgentDefaultModel = (): unknown => ctx.get('agentDefaultModel');
	const getAuxiliaryModel = (): unknown => ctx.get('auxiliaryModel');
	// 翻译走官方 translator 服务；未装载时该服务取不到，翻译入口据此提示降级。
	const getTranslator = (): unknown => ctx.get('translator');
	// 提交信息任务的辅助模型槽位：设置页的插件行据此显示模型选择控件；声明失败只记日志。
	try {
		AuxiliaryModel.bindSlot(ctx, AI_COMMIT_TASK, 'bundle');
	} catch (error) {
		logger.logError('source-control', `声明辅助模型任务失败：${errorText(error)}`);
	}
	/*
	 * 注入扫描实现：监视模块据此取树，不反向导入发现层。发现层的结果形状比扫描面更宽，
	 * 这里只取它用得到的 `nodes`。
	 */
	setRepositoryScan(async (root, options) => discoverWorkspace(root, options));
	/*
	 * 域打开成功后才注册命令：设置等写入经域落盘，域不可用时写入只留在内存，
	 * 命令照常成功、重启后改动丢失。
	 */
	const disposers: Array<() => void> = [];
	/** 释放辅助模型任务、Agent 工具等异步装配的资源。 */
	const asyncDisposers: Array<() => void> = [];
	/** 插件已卸载。置位后，等待域打开的注册与预扫直接返回。 */
	let unloaded = false;
	const aiDeps: AiCommitDeps = { getLlm, getAgentDefaultModel, getAuxiliaryModel, getTranslator };
	const installAgentTools = (): void => {
		/*
		 * Agent 工具在运行时导入 `@deepseek-ai/dsh-tools`：插件关闭时只安装开关监听，不调用 `ctx.tools.register`。
		 */
		void import('./source-control/agent-tools.js').then((agentTools) => agentTools.installAgentToolsFromService(ctx, resolved, aiDeps))
			.then((dispose) => {
				if (unloaded) { dispose(); return; }
				asyncDisposers.push(dispose);
			})
			.catch((error: unknown) => { logger.logError('source-control', `装配 Agent 工具失败：${errorText(error)}`); });
	};
	const attach = (): void => {
		if (unloaded) return;
		disposers.push(...registerGgRoutes(connection, asToolEvents(ctx), {
			maxEventStreams: resolved.maxEventStreams,
			eventStreamHeartbeatMs: resolved.eventStreamHeartbeatMs,
			repoPathTtlMs: resolved.repoPathTtlMs,
			discoverMaxDepth: resolved.discoverMaxDepth,
		}));
		new SourceControlRemote(ctx, aiDeps);
		installAgentTools();
		logger.logInfo('source-control', `已注册 ${String(disposers.length)} 项宿主接入与 sourceControl Remote 服务`);
	};
	void ready.then(attach).catch((error: unknown) => {
		logger.logError('source-control', `状态存储域不可用，面板命令未注册：${errorText(error)}`);
	});
	// 清理与预扫要读已持久化的工作区根，同样排在域打开之后；失败只影响这一次启动的预扫与清理。
	void ready.then(() => {
		if (unloaded) return;
		try { void pruneWorkspaces(); } catch { /* 清理失败时下次启动重试 */ }
		return primeCachedWorkspaces();
	}).catch((error: unknown) => {
		logger.logInfo('repo', `启动预扫仓库树失败，不影响路由与面板取数：${errorText(error)}`);
	});
	ctx.effect(() => () => {
		unloaded = true;
		logger.logInfo('source-control', '源代码管理插件正在卸载，关闭已注册的路由与事件流');
		uninstallLogBridge();
		for (const d of asyncDisposers.splice(0)) d();
		for (const d of disposers) d();
		setRepositoryScan(null);
		killRunningGit();
		resetHostCapabilities();
		setDefaultGitRuntime(undefined);
		setDefaultLogger(undefined);
		setDefaultWatcher(undefined);
		// 域句柄归本插件所有：不关会让下一次装载拿到 already-open。
		void closeStateStore();
	});
}
