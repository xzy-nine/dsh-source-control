/**
 * git 参数的可读描述与路径分批。
 */

/** 值属于自由文本的参数名：日志里屏蔽其取值，避免把提交信息等写进日志。 */
const MASKED_VALUE_ARGS: ReadonlySet<string> = new Set(['-m', '--message', '--body', '-b', '--author', '--committer', '--grep', '-S', '-G']);

/**
 * 带值参数的可读描述，屏蔽黑名单里的取值。
 *
 * 以 `名字=取值` 给出的参数整段换成 `名字=<已屏蔽>`；取值作为下一个参数给出时按 `keepValue`
 * 决定替换还是保留原文。
 *
 * @param args - 参数数组。
 * @param masked - 取值属于自由文本的参数名。
 * @param keepValue - 取值即使被屏蔽也保留原文的参数名，用于取值本身可读的参数。
 * @returns 描述文本。
 */
export function describeMaskedArgs(
	args: readonly string[],
	masked: ReadonlySet<string>,
	keepValue: ReadonlySet<string> = new Set<string>(),
): string {
	const parts: string[] = [];
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		const name = arg.split('=')[0];
		const hit = masked.has(arg) || masked.has(name);
		parts.push(hit ? `${name}=<已屏蔽>` : arg);
		if (hit && !arg.includes('=') && index + 1 < args.length) {
			parts.push(keepValue.has(name) ? args[index + 1] : '<已屏蔽>');
			index += 1;
		}
	}
	return parts.join(' ');
}

/**
 * git 参数的可读描述，屏蔽自由文本取值。
 *
 * @param args - 参数数组。
 * @returns 描述文本。
 */
export function describeGitArgs(args: readonly string[]): string {
	return describeMaskedArgs(args, MASKED_VALUE_ARGS);
}

/**
 * 按字符预算切分路径参数。
 *
 * Windows 单个命令行上限 32767 字符，超出时 spawn 直接以 ENAMETOOLONG 失败；路径还要
 * 计入引号与分隔符，因此取上限的一半作预算。
 */
const PATH_BATCH_CHARS = 16000;

/**
 * 按字符预算切分路径参数。
 *
 * @param paths - 要传给 git 的路径。
 * @returns 逐批的路径；空输入时为空数组。
 */
export function pathBatches(paths: readonly string[]): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let size = 0;
	for (const path of paths) {
		// 每个参数按「内容 + 引号 + 分隔符」估算。
		const cost = path.length + 3;
		if (current.length > 0 && size + cost > PATH_BATCH_CHARS) {
			batches.push(current);
			current = [];
			size = 0;
		}
		current.push(path);
		size += cost;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}
