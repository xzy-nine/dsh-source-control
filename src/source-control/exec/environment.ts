/**
 * 子进程环境与远端命令判定。
 */
import type { GitRuntimeState } from './state.js';

/**
 * 子进程环境：在父进程环境上禁用凭据交互与分页。
 *
 * `GIT_TERMINAL_PROMPT=0` 让缺凭据的远程操作直接失败，而不是挂在等待输入上；
 * `GIT_PAGER` 兜住 git 误判为交互终端的场合。
 *
 * `LANGUAGE` / `LC_ALL` / `LANG` 固定为英文：git 的提示文本参与失败归类（`git-messages.ts`
 * 按英文措辞匹配）与部分解析，随系统语言变化会让这两处行为不一致。父进程已显式给出这些
 * 键时保留用户取值。
 *
 * `GIT_OPTIONAL_LOCKS=0` 只加在只读命令上：它让 git 跳过「刷新索引」这类可选加锁，
 * 读操作因此不必等待写锁、也不会在仓库里留下锁文件。写命令不能设它，否则索引可能不落盘。
 *
 * @param readOnly - 命令是否只读。
 * @returns 传给子进程的环境变量。
 */
export function gitEnvironmentIn(state: GitRuntimeState, readOnly = false): NodeJS.ProcessEnv {
	const key = [readOnly ? '1' : '0', process.env.LANGUAGE ?? '', process.env.LC_ALL ?? '', process.env.LANG ?? ''].join('\0');
	const cached = state.environmentCache.get(key);
	if (cached !== undefined) return cached;
	const env = buildGitEnvironment(readOnly);
	state.environmentCache.set(key, env);
	return env;
}

/**
 * 构造子进程环境，未命中缓存时调用一次。
 *
 * @param readOnly - 命令是否只读。
 * @returns 传给子进程的环境变量。
 */
function buildGitEnvironment(readOnly: boolean): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		GIT_TERMINAL_PROMPT: '0',
		GIT_PAGER: 'cat',
		GIT_EDITOR: 'true',
		// 远程操作挂在网络或凭据等待上时自行失败，而不是无限占住子进程。
		GIT_HTTP_LOW_SPEED_LIMIT: '1000',
		GIT_HTTP_LOW_SPEED_TIME: '30',
		GIT_ASKPASS: '',
		SSH_ASKPASS: '',
	};
	if (env.LANGUAGE === undefined) env.LANGUAGE = 'en';
	if (env.LC_ALL === undefined) env.LC_ALL = 'en_US.UTF-8';
	if (env.LANG === undefined) env.LANG = 'en_US.UTF-8';
	if (readOnly) env.GIT_OPTIONAL_LOCKS = '0';
	return env;
}

/** 一定访问远端的子命令。 */
const NETWORK_SUBCOMMANDS = new Set(['fetch', 'push', 'pull', 'clone', 'ls-remote']);

/**
 * 判断一条命令是否会访问远端。
 *
 * 不能只看子命令名：`git remote`（列远程）、`git remote add/set-url`（改配置）都是纯本地，
 * 只有 `remote prune/update` 才联网；`git submodule` 单独用是本地，带 update 才联网。
 *
 * 用途是操作类别判定（联网命令记为 `network`，参与面板的忙碌分级）。
 *
 * @param args - 完整参数数组。
 * @returns 会访问远端时为 true。
 */
export function isNetworkCommand(args: readonly string[]): boolean {
	const subcommand = args[0] ?? '';
	if (NETWORK_SUBCOMMANDS.has(subcommand)) return true;
	if (subcommand === 'remote') return args.slice(1).some((arg) => arg === 'prune' || arg === 'update');
	if (subcommand === 'submodule') return args.includes('update');
	return false;
}
