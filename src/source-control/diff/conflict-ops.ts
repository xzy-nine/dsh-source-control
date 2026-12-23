/**
 * 冲突条目的解决：阶段取源、冲突差异与各解决动作的 git 命令。
 *
 * 未合并条目在索引里没有 stage 0，`git show :<路径>` 与 `git restore` 一律失败，
 * 因此取内容只能指到具体阶段（`:1:` 基线、`:2:` 我方、`:3:` 对方），解决动作也要
 * 按冲突种类分别落到 `checkout-index` / `add` / `rm` 上。种类判定与文案在
 * `shared/conflict-kind.ts`，客户端与宿主共用同一份。
 */
import fs from 'node:fs/promises';
import nodePath from 'node:path';
import { gitOrThrow, runGit, runGitAttempt } from '../git-exec.js';
import { parseBatchContents, parseIndexEntries, type IndexEntry } from '../git/git-parse.js';
import { conflictKindOfPair, type ConflictKind } from '../../shared/conflict-kind.js';

/** 索引里某个路径的三个阶段是否存在。 */
export interface ConflictStages {
	/** 基线（共同祖先）是否存在。 */
	readonly base: boolean;
	/** 我方（当前分支）是否存在。 */
	readonly ours: boolean;
	/** 对方（被合并的一侧）是否存在。 */
	readonly theirs: boolean;
}

/** 一次冲突解决的结局。 */
export interface ResolveOutcome {
	/** 已处置的路径。 */
	readonly resolved: string[];
	/** 未能处置的路径与原因，按 git 原文；为空表示全部成功。 */
	readonly errors: string[];
}

/** 可执行的冲突解决动作。 */
export type ConflictAction = 'ours' | 'theirs' | 'delete' | 'markResolved' | 'restoreMarkers';

/** 全部解决动作；用于校验命令参数。 */
export const CONFLICT_ACTIONS: ReadonlySet<string> = new Set([
	'ours', 'theirs', 'delete', 'markResolved', 'restoreMarkers',
]);

/**
 * 读取一个未合并路径的阶段。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 三个阶段是否存在；不是未合并条目时三者全为 false。
 */
export async function conflictStagesOf(repo: string, path: string): Promise<ConflictStages> {
	const stages = new Set((await unmergedEntriesOf(repo, path)).map((entry) => entry.stage));
	return { base: stages.has(1), ours: stages.has(2), theirs: stages.has(3) };
}

/**
 * 读一个路径在索引里的未合并条目。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 未合并条目；该路径没有冲突时为空数组。
 */
async function unmergedEntriesOf(repo: string, path: string): Promise<IndexEntry[]> {
	return parseIndexEntries(await gitOrThrow(['ls-files', '-u', '-z', '--', path], repo));
}

/** 差异的一侧：取哪个引用、或直接取工作区文件。 */
export interface ConflictSide {
	/** 取内容的 git 引用前缀，形如 `HEAD:` 或 `:1:`；取工作区时为 null。 */
	readonly ref: string | null;
}

/** 一次冲突差异的两侧取源。 */
export interface ConflictSources {
	readonly old: ConflictSide;
	readonly next: ConflictSide;
}

/**
 * 按冲突种类给出差异两侧的取源。
 *
 * 取源口径与代码托管平台一致：双方都留下内容时拿工作区（含冲突标记）比 HEAD；
 * 我方删除时比 `:1:` 与对方内容，对方删除时比 `:1:` 与我方内容。
 *
 * @param kind - 冲突种类。
 * @param stages - 该路径的阶段。
 * @returns 两侧取源。
 */
export function conflictSourcesOf(kind: ConflictKind, stages: ConflictStages): ConflictSources {
	const base = stages.base ? ':1:' : 'HEAD:';
	switch (kind) {
		case 'both-modified':
		case 'both-added':
			return { old: { ref: 'HEAD:' }, next: { ref: null } };
		case 'added-by-us':
		case 'deleted-by-them':
			return { old: { ref: base }, next: { ref: stages.ours ? ':2:' : 'HEAD:' } };
		case 'added-by-them':
		case 'deleted-by-us':
			return { old: { ref: base }, next: { ref: stages.theirs ? ':3:' : 'HEAD:' } };
		case 'both-deleted':
			return { old: { ref: base }, next: { ref: 'HEAD:' } };
		default:
			return { old: { ref: base }, next: { ref: null } };
	}
}

/** 一份冲突差异：补丁文本与是否为二进制。 */
export interface ConflictDiff {
	/** `git diff --no-color --unified=3` 的输出。 */
	readonly diffText: string;
	/** 两侧都是二进制内容。 */
	readonly binary: boolean;
}

/** git 对二进制文件给出的差异标记。 */
const BINARY_DIFF_MARKERS = ['Binary files ', 'GIT binary patch'];

/**
 * 取一个冲突文件的差异。
 *
 * 两侧都是引用时按 blob 之间比较（不经工作区，冲突未解决时也成立）；新侧取工作区时
 * 直接比较引用与工作区文件。失败按空差异返回：差异只是展示，不阻断条目本身。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @param sources - 两侧取源。
 * @returns 差异文本与二进制标记。
 */
export async function conflictDiffOf(repo: string, path: string, sources: ConflictSources): Promise<ConflictDiff> {
	const oldArg = sources.old.ref === null ? null : `${sources.old.ref}${path}`;
	const newArg = sources.next.ref === null ? null : `${sources.next.ref}${path}`;
	const args = oldArg !== null && newArg !== null
		? ['diff', '--no-color', '--unified=3', '--no-ext-diff', oldArg, newArg, '--', path]
		: oldArg !== null
			? ['diff', '--no-color', '--unified=3', '--no-ext-diff', oldArg, '--', path]
			: null;
	if (args === null) return { diffText: '', binary: false };
	try {
		const diffText = await gitOrThrow(args, repo);
		return { diffText, binary: BINARY_DIFF_MARKERS.some((marker) => diffText.includes(marker)) };
	} catch {
		return { diffText: '', binary: false };
	}
}

/** 一次批量取内容的查询：引用前缀与文件路径。 */
export interface ContentSpec {
	/** 引用前缀，形如 `HEAD:` 或 `:2:`。 */
	readonly ref: string;
	/** 文件路径，相对仓库根。 */
	readonly path: string;
}

/**
 * 一次取多份引用内容。
 *
 * 逐个 `git show` 要各起一个子进程；`cat-file --batch` 从标准输入一次读完全部查询，
 * 该侧不存在时 git 回答 `<查询> missing`，与逐个调用取不到时同样得到 null。
 *
 * @param repo - 仓库路径。
 * @param specs - 要取的引用与路径。
 * @returns 与 `specs` 同序的内容；取不到的一项为 null。
 */
export async function contentsAt(repo: string, specs: readonly ContentSpec[]): Promise<Array<string | null>> {
	return batchContents(repo, specs.map((spec) => `${spec.ref}${spec.path}`));
}

/**
 * 一次取多份对象内容。
 *
 * 每条查询是 `cat-file --batch` 认得的任意对象名：`<引用>:<路径>` 取该引用下的文件，
 * 裸提交哈希取提交对象本身。对象不存在时该条为 null。
 *
 * 查询以换行分隔，因此含换行的路径不能进这一批，逐条用 `cat-file -p` 取回。
 *
 * 命令整体失败时抛出错误：把失败当成「所有对象都不存在」会让调用方用空内容覆盖工作区文件。
 * 成批输出按 UTF-8 文本交付：非法字节被替换成 U+FFFD，每个替换字符占三个字节，与头部记载的
 * 字节数不一致。输出里出现替换字符时这一批改按逐条读取，后续条目的内容与偏移因此不会错位。
 *
 * @param repo - 仓库路径。
 * @param specs - 查询列表，按顺序对应结果。
 * @throws git 命令失败时抛出携带原文的错误。
 * @returns 与 `specs` 同序的内容；取不到的一项为 null。
 */
export async function batchContents(repo: string, specs: readonly string[]): Promise<Array<string | null>> {
	if (specs.length === 0) return [];
	const results: Array<string | null> = specs.map(() => null);
	const batchable: Array<{ spec: string; index: number }> = [];
	for (let index = 0; index < specs.length; index += 1) {
		const spec = specs[index] ?? '';
		if (spec.includes('\n') || spec.includes('\0')) results[index] = await singleContent(repo, spec);
		else batchable.push({ spec, index });
	}
	if (batchable.length === 0) return results;
	const input = batchable.map((entry) => `${entry.spec}\n`).join('');
	const result = await runGit(['cat-file', '--batch'], repo, { input });
	if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || 'git cat-file 执行失败');
	// 替换字符让字节数失真：切片位置会偏移，这一批不能沿用成批结果。
	if (result.stdout.includes('\uFFFD')) {
		for (const entry of batchable) results[entry.index] = await singleContent(repo, entry.spec);
		return results;
	}
	const parsed = parseBatchContents(result.stdout, batchable.length);
	for (const [at, entry] of batchable.entries()) results[entry.index] = parsed[at] ?? null;
	return results;
}

/**
 * git 报告「这一侧本来就不存在」时的措辞。
 *
 * 三种都属正常答案，其余失败仍上报：路径不在该提交或索引里、索引阶段缺失、以及 `HEAD~1` 这类
 * 在根提交上解析不出的父提交引用（`--batch` 对它们同样回答 missing）。
 */
const MISSING_OBJECT = /does not exist|exists on disk, but not in|is in the index, but not at stage|Not a valid object name|invalid object name|bad object|unknown revision/i;

/**
 * 逐条取一份对象内容。
 *
 * 查询本身作为单个参数，内容里的换行与分隔符因此不参与边界判定。
 *
 * @param repo - 仓库路径。
 * @param spec - `cat-file` 认得的对象名。
 * @throws git 命令以「对象不存在」之外的失败退出时抛出错误。
 * @returns 内容；对象不存在时为 null。
 */
async function singleContent(repo: string, spec: string): Promise<string | null> {
	const result = await runGit(['cat-file', '-p', spec], repo);
	if (result.code === 0) return result.stdout;
	if (MISSING_OBJECT.test(result.stderr)) return null;
	throw new Error(result.stderr.trim() || result.stdout.trim() || `git cat-file 执行失败：${spec}`);
}

/**
 * 读一个提交的父提交数。
 *
 * 提交对象本身也在同一次 `cat-file --batch` 里取，解析头部 `parent` 行即可；比另跑一条
 * `rev-parse` 判定父提交是否存在更省一次子进程。
 *
 * @param commitObject - 提交对象的原始文本。
 * @returns 父提交数；文本不是提交对象时为 0。
 */
export function parentCountOf(commitObject: string | null): number {
	if (commitObject === null) return 0;
	let count = 0;
	for (const line of commitObject.split('\n')) {
		if (line === '') break;
		if (line.startsWith('parent ')) count += 1;
	}
	return count;
}

/**
 * 取冲突文件的新旧正文。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @param sources - 两侧取源。
 * @returns 旧侧与新侧正文；取不到的一侧为 null。
 */
export async function conflictTextsOf(repo: string, path: string, sources: ConflictSources): Promise<{ oldText: string | null; newText: string | null }> {
	const specs: ContentSpec[] = [];
	if (sources.old.ref !== null) specs.push({ ref: sources.old.ref, path });
	if (sources.next.ref !== null) specs.push({ ref: sources.next.ref, path });
	const [contents, worktree] = await Promise.all([
		contentsAt(repo, specs),
		sources.next.ref === null ? worktreeText(repo, path) : Promise.resolve(null),
	]);
	let at = 0;
	const oldText = sources.old.ref === null ? null : contents[at++];
	const newText = sources.next.ref === null ? worktree : contents[at];
	return { oldText, newText };
}

/**
 * 读工作区文件内容。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 文件内容；不存在或读不了时为 null。
 */
export async function worktreeText(repo: string, path: string): Promise<string | null> {
	try {
		return await fs.readFile(nodePath.join(repo, ...path.split('/')), 'utf8');
	} catch {
		return null;
	}
}

/**
 * 判断一个路径当前是否仍是未合并条目。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 索引里仍有非 0 阶段时为 true。
 */
async function stillUnmerged(repo: string, path: string): Promise<boolean> {
	return (await unmergedEntriesOf(repo, path)).length > 0;
}

/**
 * 取某一侧的提交或 blob 内容落到工作区。
 *
 * `git checkout --ours/--theirs` 在该侧不存在时整条命令失败且报错随种类变化，因此这里
 * 直接用 `checkout-index` 指定阶段：成功与失败的判据都落在同一条命令上。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @param stage - 阶段号（2 为我方，3 为对方）。
 * @returns 失败原因；成功为 null。
 */
async function checkoutStage(repo: string, path: string, stage: 2 | 3): Promise<string | null> {
	const checkoutError = await runGitAttempt(['checkout-index', '-f', '-u', `--stage=${String(stage)}`, '--', path], repo);
	if (checkoutError !== null) return checkoutError;
	/*
	 * `checkout-index` 只把该阶段的内容写进工作区，条目仍是未合并状态；要让冲突真正结束
	 * 还得把它写进索引，即再 `add` 一次。
	 */
	return runGitAttempt(['add', '-A', '--', path], repo);
}

/**
 * 删除工作区文件并把删除写进索引。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 失败原因；成功为 null。
 */
async function removePath(repo: string, path: string): Promise<string | null> {
	return runGitAttempt(['rm', '-f', '--', path], repo);
}

/**
 * 把一个路径标记为已解决。
 *
 * 工作区有内容时落成该内容，文件已被删除时落成删除：两种结局都要解除未合并状态，
 * 因此先按 `add -A` 下发，失败再由 `rm -f` 兜住「双方都删」这类索引里没有工作区文件的情形。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 失败原因；成功为 null。
 */
async function markResolved(repo: string, path: string): Promise<string | null> {
	const addError = await runGitAttempt(['add', '-A', '--', path], repo);
	if (addError === null) return null;
	return (await removePath(repo, path)) === null ? null : addError;
}

/**
 * 重新生成工作区里的冲突标记。
 *
 * `checkout -m` 需要三个阶段齐备；缺少某一侧时 git 以 `does not have all necessary versions`
 * 拒绝，这条原因直接回给调用方。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径，相对仓库根。
 * @returns 失败原因；成功为 null。
 */
async function restoreMarkers(repo: string, path: string): Promise<string | null> {
	return runGitAttempt(['checkout', '-m', '--', path], repo);
}

/**
 * 逐个路径执行一个解决动作。
 *
 * 单条失败只记进 `errors`，其余路径照常处置：一批冲突里存在一个种类不适用的条目时，
 * 不该让整批作废。
 *
 * @param repo - 仓库路径。
 * @param paths - 文件路径，相对仓库根。
 * @param action - 解决动作。
 * @returns 已处置的路径与失败原因。
 */
export async function resolveConflicts(repo: string, paths: readonly string[], action: ConflictAction): Promise<ResolveOutcome> {
	const resolved: string[] = [];
	const errors: string[] = [];
	for (const path of paths) {
		if (!(await stillUnmerged(repo, path))) {
			errors.push(`${path}：未找到未合并条目，可能已在别处解决`);
			continue;
		}
		const stdout = await gitOrThrow(['status', '--porcelain', '-z', '--', path], repo);
		const code = stdout.slice(0, 2);
		const kind = conflictKindOfPair(code.slice(0, 1), code.slice(1, 2));
		if (kind === null) {
			errors.push(`${path}：条目已不再是冲突`);
			continue;
		}
		const stages = await conflictStagesOf(repo, path);
		const reason = await applyAction(repo, path, stages, action);
		if (reason === null) resolved.push(path);
		else errors.push(`${path}：${reason}`);
	}
	return { resolved, errors };
}

/**
 * 对单个冲突路径执行动作。
 *
 * @param repo - 仓库路径。
 * @param path - 文件路径。
 * @param stages - 该路径的阶段。
 * @param action - 解决动作。
 * @returns 失败原因；成功为 null。
 */
async function applyAction(repo: string, path: string, stages: ConflictStages, action: ConflictAction): Promise<string | null> {
	switch (action) {
		case 'ours':
			if (stages.ours) return await checkoutStage(repo, path, 2);
			// 我方删除：留下对方内容并标记已解决，等价于「保留对方」。
			if (stages.theirs) return await markResolved(repo, path);
			return '该文件没有我方版本';
		case 'theirs':
			if (stages.theirs) return await checkoutStage(repo, path, 3);
			if (stages.ours) return await markResolved(repo, path);
			return '该文件没有对方版本';
		case 'delete':
			return await removePath(repo, path);
		case 'markResolved':
			return await markResolved(repo, path);
		case 'restoreMarkers':
			if (!(stages.base && stages.ours && stages.theirs)) return '该冲突类型没有可重新生成的冲突标记';
			return await restoreMarkers(repo, path);
		default:
			return '未知的冲突解决方式';
	}
}
