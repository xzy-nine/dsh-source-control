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

/**
 * 仓库根：出现在 `detected dubious ownership in repository at '<路径>'` 里。
 *
 * 这一段 git 不做转义，路径本身可以含单引号，因此取到该行最后一个引号为止。
 */
const ROOT_PATTERN = /detected dubious ownership in repository at '(.*)'/;

/**
 * 建议路径：出现在 `git config --global --add safe.directory <路径>` 里。
 *
 * 该参数按 shell 引号写法给出：含特殊字符时整段用单引号包住，其中的单引号写成 `'\''`。
 */
const SUGGESTION_PATTERN = /git config --global --add safe\.directory ([^\r\n]+)/;

/**
 * 还原一层 shell 引号写法。
 *
 * 只处理单引号包裹与反斜杠转义；路径内容原样保留，首尾空白属于目录名，不修剪。
 *
 * @param text - `safe.directory` 之后的原文。
 * @returns 路径。
 */
function unquoteShell(text: string): string {
	let out = '';
	let at = 0;
	while (at < text.length) {
		const char = text[at] ?? '';
		if (char === "'") {
			at += 1;
			for (;;) {
				const end = text.indexOf("'", at);
				if (end === -1) {
					out += text.slice(at);
					at = text.length;
					break;
				}
				out += text.slice(at, end);
				// 引号内的单引号写成 `'\''`：结束当前引号段后立刻重开，中间那个引号是路径字符。
				if (text.startsWith("'\\''", end)) {
					out += "'";
					at = end + 4;
					continue;
				}
				at = end + 1;
				break;
			}
			continue;
		}
		if (char === '\\' && at + 1 < text.length) {
			out += text[at + 1] ?? '';
			at += 2;
			continue;
		}
		out += char;
		at += 1;
	}
	return out;
}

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
	const directory = suggestion === null ? root[1] : unquoteShell(suggestion[1]);
	return { root: root[1], directory };
}
