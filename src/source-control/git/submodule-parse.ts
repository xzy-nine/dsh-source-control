/**
 * `.gitmodules` 的纯解析：从文件正文取出子模块的相对路径。
 *
 * 解析委托给 `ini`；这里只保留按段取 `path`、统一分隔符与保持声明顺序的适配。
 */
import { parse } from 'ini';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/** 子模块段名：`submodule "name"`，名称可为任意非空文本。 */
const SUBMODULE_SECTION = /^submodule\s+"[^"]+"$/i;

/**
 * 解析 `.gitmodules` 中的子模块路径。
 *
 * 只认 `[submodule "…"]` 段内的 `path = …`；段外的同名键、注释行与空行忽略。
 * 同名段重复声明时后一份覆盖前一份（与 `ini` 的段对象语义一致）。
 *
 * @param source - `.gitmodules` 文本。
 * @returns 相对仓库根的子模块路径，按出现顺序，分隔符统一为 `/`。
 */
export function parseSubmodulePaths(source: string): string[] {
	const parsed = parse(source);
	const paths: string[] = [];
	for (const [section, value] of Object.entries(parsed)) {
		if (!SUBMODULE_SECTION.test(section) || value === null || typeof value !== 'object') continue;
		const path = (value as Record<string, unknown>).path;
		if (typeof path !== 'string') continue;
		const normalized = path.trim();
		if (normalized !== '') paths.push(normalized.replace(/\\/g, '/'));
	}
	return paths;
}

/**
 * 子模块嵌套的枚举层数上限。
 *
 * 每一层都是一次 `.gitmodules` 读取与一次 `.git` 探测；层级由声明的目录关系构成，正常仓库
 * 远不到这个深度，上限只用来截断符号链接或声明互相指向造成的死循环。
 */
export const MAX_SUBMODULE_NESTING = 8;

/**
 * 判定一个声明的子模块路径是否落在仓库根之内。
 *
 * `.gitmodules` 是仓库内可被改写的普通文件，其中的路径不保证相对仓库根：越界的写法
 * （`../outside`、`a/../../escape`）与绝对路径都会指向仓库之外。读这些路径等于读仓库外的
 * 文件或监视仓库外的目录，因此按仓库根逐项核对。
 *
 * 判据：路径不是绝对路径，且解析后仍位于仓库根之下。仓库根本身不算子模块目录。
 *
 * @param root - 仓库根的绝对路径。
 * @param relativePath - `.gitmodules` 里声明的相对路径，分隔符为 `/`。
 * @returns 落在仓库根之内时为 true。
 */
export function isSubmodulePathWithin(root: string, relativePath: string): boolean {
	if (relativePath === '') return false;
	// 绝对路径（含 Windows 的盘符写法）不由仓库根限定，直接排除。
	if (isAbsolute(relativePath) || /^[a-zA-Z]:\//.test(relativePath)) return false;
	const base = resolve(root);
	const target = resolve(base, relativePath);
	if (target === base) return false;
	const inside = relative(base, target);
	// 越界的路径的相对形式以 `..` 开头；同级的兄弟目录形如 `../sibling`。
	return inside !== '' && !inside.startsWith(`..${sep}`) && inside !== '..' && !isAbsolute(inside);
}

/**
 * 取落在仓库根之内的子模块路径，按首次出现去重。
 *
 * 同一路径在 `.gitmodules` 里可以有多个 section：改过名的子模块常留下指向同一目录的旧段。
 * 每个声明都会产出一个节点，下游按路径枚举时同一目录因此出现多次。去重放在这里，发现层、
 * 补齐层、结构监视与初始化四处共用同一份结果。
 *
 * @param root - 仓库根的绝对路径。
 * @param paths - `.gitmodules` 里声明的相对路径。
 * @returns 落在仓库根之内的相对路径，保持首次出现顺序。
 */
export function submodulePathsWithin(root: string, paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const path of paths) {
		if (!isSubmodulePathWithin(root, path) || seen.has(path)) continue;
		seen.add(path);
		out.push(path);
	}
	return out;
}
