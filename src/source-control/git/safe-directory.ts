/**
 * 把仓库目录加入 git 的 `safe.directory`。
 *
 * git 对目录所有者与当前用户不一致的仓库一律拒绝读写；把它记进全局配置是解除这一拒绝
 * 的唯一途径，也是 git 自己在该报错里给出的办法。写入目标是全局配置，因此不在任何仓库里
 * 执行：工作目录取用户主目录，命令结束后按目标仓库作废本插件的缓存。
 */
import { homedir } from 'node:os';
import { runGit } from '../git-exec.js';

/**
 * 把一个目录加入全局 `safe.directory`。
 *
 * @param directory - 目录路径，原样交给 git。
 * @returns 无。
 */
export async function addSafeDirectory(directory: string): Promise<void> {
	const result = await runGit(
		['config', '--global', '--add', 'safe.directory', directory],
		homedir(),
		/*
		 * 全局配置不属于任何仓库：不广播仓库写事件，缓存由调用方按目标仓库作废。
		 * 用户主目录本身也可能是被拒绝的仓库，此时执行层的短路会让这条命令根本没跑；它是全局
		 * 配置写入，不依赖目标仓库的所有权，因此跳过短路。
		 */
		{ quietWrite: true, globalConfigWrite: true },
	);
	if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'git config 执行失败');
}
