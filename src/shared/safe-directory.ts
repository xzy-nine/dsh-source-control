/**
 * git 的「仓库属于其他用户」判定，宿主与客户端共用。
 *
 * git 2.35.2 起，仓库目录的所有者与当前用户不一致时一切读写都被拒绝，报
 * `detected dubious ownership in repository at ...`，并在其后给出把该目录加入
 * `safe.directory` 的命令。判据是该段英文原文：插件的 git 子进程固定用英文输出，
 * 措辞因此不随系统语言变化。
 *
 * 运行时无平台依赖，宿主与客户端各自打包。
 */

/** 一次「仓库属于其他用户」的报错。 */
export interface UnsafeRepository {
	/** git 报出的仓库根目录。 */
	readonly root: string;
	/** 建议加入 `safe.directory` 的路径，取自 git 给出的命令。 */
	readonly directory: string;
}

/** 仓库根：出现在 `detected dubious ownership in repository at '<路径>'` 里。 */
const ROOT_PATTERN = /detected dubious ownership in repository at '([^']+)'/;

/** 建议路径：出现在 `git config --global --add safe.directory '<路径>'` 里。 */
const SUGGESTION_PATTERN = /git config --global --add safe\.directory '?([^'\r\n]+)'?/;

/**
 * 从一段 git 失败文本里读出「仓库属于其他用户」的信息。
 *
 * @param text - git 的失败文本。
 * @returns 仓库根与建议加入 `safe.directory` 的路径；不是这类失败时为 null。
 */
export function unsafeRepositoryOf(text: string): UnsafeRepository | null {
	const root = ROOT_PATTERN.exec(text);
	if (root === null) return null;
	const suggestion = SUGGESTION_PATTERN.exec(text);
	const directory = suggestion === null ? root[1] : suggestion[1].trim();
	return { root: root[1], directory };
}
