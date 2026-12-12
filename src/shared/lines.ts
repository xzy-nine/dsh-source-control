/**
 * 多行文本的行切分，宿主与客户端共用。
 *
 * 运行时无平台依赖，两端各自打包。
 */

/**
 * 把多行文本切成去空白后的非空行。
 *
 * 忽略文件、豁免清单与 git 的一行式输出都用它：逐行去空白后丢弃空行，行的含义由调用方
 * 决定（是否跳过注释、按什么分隔）。
 *
 * @param text - 多行文本。
 * @returns 非空行。
 */
export function trimmedLines(text: string): string[] {
	return text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}
