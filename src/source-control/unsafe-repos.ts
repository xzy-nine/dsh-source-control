/**
 * 目录所有权被 git 拒绝的仓库登记表。
 *
 * git 2.35.2 起，仓库目录的所有者与当前用户不一致时一切读写都被拒绝。这类失败与「仓库损坏」
 * 不同：在用户显式授权该目录之前不可能恢复，因此它是仓库级状态。登记过的仓库，git 调用直接
 * 返回同一条失败文本而不起子进程，后台扫描、轮询、抓取与面板刷新在该仓库上不产生进程。
 *
 * 解除有两条路：把目录写进全局 \`safe.directory\`（\`safe-directory.ts\` 的写入命令），或取数
 * 命令带 \`fresh\`——后者以该轮的读取代替已有登记。
 */

/**
 * 按 shell 引号写法给出一个参数。
 *
 * 只含安全字符时原样返回；否则整段用单引号包住，其中的单引号写成 `'\\''`，与 git 自身的写法
 * 一致。回投的错误文本因此能被同一解析器还原成同一个目录 —— 不加引号会让解析器把路径里的单引号
 * 当引用符吃掉。
 *
 * @param value - 原始参数。
 * @returns 可直接粘进命令行的写法。
 */
function quoteShellArgument(value: string): string {
	if (value !== '' && !/[\s'"\\$`*?\[\]{}()<>|&;!#~]/.test(value)) return value;
	return "'" + value.replaceAll("'", "'\\''") + "'";
}

/**
 * git 对所有权不放行时给出的失败文本。
 *
 * 每次调用都重新构造：调用方拿到的错误文本与 git 自身输出同形，只是不起子进程。建议参数按
 * shell 引号写法给出，因此重新解析回投文本得到的是同一个目录。
 *
 * @param root - 仓库根路径。
 * @param directory - 建议加入 \`safe.directory\` 的路径。
 * @returns 与 git 原文同形的失败文本。
 */
export function unsafeRepositoryFailure(root: string, directory: string): string {
	return [
		"fatal: detected dubious ownership in repository at '" + root + "'",
		'To add an exception for this directory, call:',
		'',
		'\tgit config --global --add safe.directory ' + quoteShellArgument(directory),
		'',
	].join('\n');
}

/**
 * 规范化路径，与执行层的仓库键同形。
 *
 * 结尾分隔符在所有平台上都不参与比较；大小写只在 Windows 上等价，Linux 上
 * `/tmp/Repo` 与 `/tmp/repo` 可以是两个仓库，合一会让后者被前者的登记挡住。
 *
 * @param path - 原始路径。
 * @returns 规范化后的路径。
 */
function keyOf(path: string): string {
	const trimmed = path.replace(/[\\/]+$/, '');
	return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/** 已登记为「目录属于其他用户」的仓库：规范化仓库路径到建议加入 safe.directory 的路径。 */
const blocked = new Map<string, string>();
/** 仓库根的原样写法：失败文本里给出用户看得懂的路径。 */
const roots = new Map<string, string>();

/**
 * 记下一个目录所有权被拒绝的仓库。
 *
 * @param repo - 仓库路径。
 * @param directory - 建议加入 \`safe.directory\` 的路径。
 * @returns 无。
 */
export function noteUnsafeRepository(repo: string, directory: string): void {
	const key = keyOf(repo);
	if (blocked.get(key) === directory) return;
	blocked.set(key, directory);
	roots.set(key, repo);
}

/**
 * 取一个仓库被拒绝时建议加入 \`safe.directory\` 的路径。
 *
 * @param repo - 仓库路径。
 * @returns 建议路径；未被拒绝时为 null。
 */
export function unsafeDirectoryOf(repo: string): string | null {
	return blocked.get(keyOf(repo)) ?? null;
}

/**
 * 取一个仓库被拒绝时回投的失败文本。
 *
 * @param repo - 仓库路径。
 * @returns 失败文本；未被拒绝时为 null。
 */
export function unsafeFailureOf(repo: string): string | null {
	const key = keyOf(repo);
	const directory = blocked.get(key);
	if (directory === undefined) return null;
	return unsafeRepositoryFailure(roots.get(key) ?? repo, directory);
}

/**
 * 清掉一个路径及其子路径上的登记。
 *
 * 授权按目录生效，因此父目录被授权时其下所有仓库一并解除。
 *
 * @param path - 仓库或目录路径。
 * @returns 无。
 */
export function clearUnsafeRepositories(path: string): void {
	const key = keyOf(path);
	const under = (candidate: string): boolean => candidate === key
		|| candidate.startsWith(key + '/')
		|| candidate.startsWith(key + '\\');
	for (const blockedKey of [...blocked.keys()]) {
		if (!under(blockedKey)) continue;
		blocked.delete(blockedKey);
		roots.delete(blockedKey);
	}
}

/**
 * 当前登记的全部仓库，供测试与诊断读取。
 *
 * @returns 规范化仓库路径到建议路径的副本。
 */
export function unsafeRepositories(): Map<string, string> {
	return new Map(blocked);
}

/**
 * 清空全部登记；测试与用户显式重扫用它。
 *
 * @returns 无。
 */
export function clearAllUnsafeRepositories(): void {
	blocked.clear();
	roots.clear();
}
