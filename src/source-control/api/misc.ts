/**
 * 其余命令：清理未跟踪文件、归档、GitHub 集成、平台占位、差异内容、用户身份、缓存作废、
 * 反馈与客户端日志。
 */
import {
	cleanUntrackedFiles, resetFileToRevision, setConfigValue, unsetConfigValue,
} from '../git/git-actions.js';
import { ghAccount, ghCreatePullRequest, ghCreateRepo, ghOwners, ghRepoInfo } from '../feedback/gh-cli.js';
import { cancelGitOperation, gitOrThrow, runGit } from '../git-exec.js';
import { getConfig, getRepoInfo } from '../git/git-query.js';
import { parseUnifiedDiffHunks } from '../diff/diff-hunks.js';
import type { DiffHunkText } from '../diff/diff-hunks.js';
import { batchContents, conflictDiffOf, conflictSourcesOf, conflictStagesOf, conflictTextsOf, CONFLICT_ACTIONS, parentCountOf, resolveConflicts, worktreeText } from '../diff/conflict-ops.js';
import { conflictKindOfPair } from '../../shared/conflict-kind.js';
import type { ConflictAction, ConflictStages } from '../diff/conflict-ops.js';
import type { ConflictKind } from '../../shared/conflict-kind.js';
import { applyHunks, hunkListOf } from '../diff/hunk-ops.js';
import { applyMergeChoices, mergeContentsOf, readWorktreeText } from '../diff/merge-ops.js';
import { analyzeMerge } from '../../shared/merge-ranges.js';
import type { MergeChoice } from '../../shared/merge-ranges.js';
import { invalidateAllCaches } from '../repo/invalidate.js';
import { addSafeDirectory } from '../git/safe-directory.js';
import { clearUnsafeRepositories } from '../git/unsafe-repos.js';
import { submitFeedback } from '../feedback/feedback.js';
import { debugSnapshot } from './debug-info.js';
import { currentLogFile, log, logDebug, logError, logInfo, logRoot, recentLogFiles } from '../log/logger.js';
import { sshStatus } from '../feedback/ssh-status.js';
import type { LogLevel } from '../log/logger.js';
import { errorText } from '../../shared/error-text.js';
import type { ApiContext } from './context.js';


/**
 * 取官方 translator 服务；未装载时返回 undefined。
 *
 * @param translator - 依赖面给出的服务实例。
 * @returns 具备 resolve 与 translate 的服务；不可用时为 undefined。
 */
function usableTranslator(translator: unknown): { resolve: (request: { text: string; targetLanguage: string }) => unknown; translate: (spec: unknown) => Promise<string> } | undefined {
	const service = translator as {
		resolve?: (request: { text: string; targetLanguage: string }) => unknown;
		translate?: (spec: unknown) => Promise<string>;
	} | undefined;
	if (service === undefined || typeof service.resolve !== 'function' || typeof service.translate !== 'function') return undefined;
	return service as { resolve: (request: { text: string; targetLanguage: string }) => unknown; translate: (spec: unknown) => Promise<string> };
}

/**
 * 用官方 translator 服务翻译一段文本。
 *
 * 该服务由 cot-translation bundle 可选装载；不可用时抛出可读错误，前端另有
 * `translateAvailable` 查询，正常情况下不会走到这里。
 *
 * @param translator - translator 服务实例。
 * @param text - 待翻译文本。
 * @param targetLanguage - 目标语言标签。
 * @returns 译文。
 */
async function translateWithService(translator: unknown, text: string, targetLanguage: string): Promise<string> {
	const service = usableTranslator(translator);
	if (service === undefined) throw new Error('未装载翻译服务（translator），无法翻译');
	return await service.translate(service.resolve({ text, targetLanguage }));
}
/** 客户端一次上报的日志条数上限。 */
const MAX_CLIENT_LOG_ENTRIES = 200;

/**
 * 客户端给的级别归一化：只有调试、警告、错误三档与信息档，其余一律按信息处理。
 *
 * @param value - 客户端给出的级别字符。
 * @returns logcat 级别。
 */
function clientLogLevel(value: unknown): LogLevel {
	const level = typeof value === 'string' ? value.toUpperCase() : '';
	return level === 'D' || level === 'W' || level === 'E' ? level : 'I';
}

/** git 对二进制文件给出的差异标记。 */
const BINARY_DIFF_MARKERS = ['Binary files ', 'GIT binary patch'];

/**
 * 判断 git 差异输出是否表示二进制文件。
 *
 * @param diffText - `git diff --no-color` 的输出。
 * @returns 命中二进制标记时为 true。
 */
function isBinaryDiff(diffText: string): boolean {
	return BINARY_DIFF_MARKERS.some((marker) => diffText.includes(marker));
}

/**
 * 取某个文件差异的逐块内容。
 *
 * @param repo - 仓库路径。
 * @param commitHash - 提交哈希；`*` 表示工作区。
 * @param filePath - 文件路径（相对仓库根）。
 * @param staged - 工作区时是否比较暂存区。
 * @param baseHash - 旧侧提交哈希；非空时按 `baseHash → commitHash` 对比。
 * @param hasParent - 单提交差异时该提交是否有父提交；无父提交（根提交）以自身为旧侧。
 * @returns 逐块的新旧内容，以及该差异是否为二进制。
 */
async function diffHunksOf(repo: string, commitHash: string, filePath: string, staged: boolean, baseHash = '', hasParent = true): Promise<{ hunks: DiffHunkText[]; binary: boolean }> {
	const args = baseHash !== ''
		? ['diff', '--no-color', '--unified=3', baseHash, commitHash === '*' ? '' : commitHash, '--', filePath].filter((part) => part !== '')
		: commitHash === '*'
			? (staged
				? ['diff', '--no-color', '--unified=3', '--cached', '--', filePath]
				: ['diff', '--no-color', '--unified=3', '--', filePath])
			// 根提交没有父提交：以提交自身为旧侧，与 `getCommitDetails` 的判据一致。
			: ['diff', '--no-color', '--unified=3', hasParent ? `${commitHash}~1` : commitHash, commitHash, '--', filePath];
	try {
		const diffText = await gitOrThrow(args, repo);
		return { hunks: parseUnifiedDiffHunks(diffText), binary: isBinaryDiff(diffText) };
	} catch {
		return { hunks: [], binary: false };
	}
}

/** 一次冲突取数的结果：种类、阶段与两侧正文，供 `fileDiffContent` 使用。 */
interface ConflictLookup {
	readonly kind: ConflictKind;
	readonly stages: ConflictStages;
	readonly oldText: string | null;
	readonly newText: string | null;
}

/**
 * 判断一个路径是否仍是未合并条目，并取它的种类与阶段。
 *
 * @param repo - 仓库路径。
 * @param filePath - 文件路径，相对仓库根。
 * @returns 冲突种类、阶段与两侧正文；不是未合并条目时为 null。
 */
async function conflictLookup(repo: string, filePath: string): Promise<ConflictLookup | null> {
	let stages: ConflictStages;
	try {
		stages = await conflictStagesOf(repo, filePath);
	} catch {
		return null;
	}
	if (!stages.base && !stages.ours && !stages.theirs) return null;
	const status = await runGit(['status', '--porcelain', '-z', '--', filePath], repo);
	if (status.code !== 0 || status.stdout.length < 2) return null;
	const kind = conflictKindOfPair(status.stdout.slice(0, 1), status.stdout.slice(1, 2));
	if (kind === null) return null;
	const sources = conflictSourcesOf(kind, stages);
	const texts = await conflictTextsOf(repo, filePath, sources);
	return { kind, stages, ...texts };
}

/**
 * 取必需的文件路径参数；缺失时已回 400。
 *
 * 多个命令以 `filePath` 为必需参数，缺失时的拒绝文案与提前返回集中在此。
 *
 * @param str - 上下文给出的字符串参数读取器。
 * @param sendBadRequest - 上下文给出的 400 响应函数。
 * @returns 文件路径；缺失时为 null。
 */
function requiredFilePathOf(str: (name: string) => string, sendBadRequest: (message: string) => void): string | null {
	const filePath = str('filePath');
	if (filePath === '') { sendBadRequest('缺少 filePath'); return null; }
	return filePath;
}

/**
 * 取配置写入位置参数。
 *
 * @param str - 上下文给出的字符串参数读取器。
 * @returns 位置；仓库作用域接受 `repo` 与 `local`，非法值返回 null。
 */
function configLocationOf(str: (name: string) => string): 'local' | 'global' | null {
	const location = str('location');
	if (location === 'global') return 'global';
	if (location === 'repo' || location === 'local') return 'local';
	return null;
}

/**
 * 取用户身份命令的写入位置并校验。
 *
 * @param str - 上下文给出的字符串参数读取器。
 * @param repo - 目标仓库路径；空串表示无仓库。
 * @param sendBadRequest - 回投 400 的函数。
 * @returns 配置位置；非法或缺少仓库时为 null。
 */
function userDetailLocationOf(str: (name: string) => string, repo: string, sendBadRequest: (message: string) => void): 'local' | 'global' | null {
	const location = configLocationOf(str);
	if (location === null) { sendBadRequest('未知的配置位置'); return null; }
	if (location === 'local' && repo === '') { sendBadRequest('缺少 repo'); return null; }
	return location;
}

/**
 * 收集用户身份编辑的写入动作。
 *
 * @param repo - 目标仓库路径；空串时只写全局位置。
 * @param str - 上下文给出的字符串参数读取器。
 * @param bool - 上下文给出的布尔参数读取器。
 * @param location - 配置写入位置。
 * @returns 写入动作列表。
 */
function editUserWrites(
	repo: string, str: (key: string) => string, bool: (key: string) => boolean, location: 'local' | 'global',
): UserDetailWrite[] {
	const fields: readonly ['name', 'email'] = ['name', 'email'];
	const writes: UserDetailWrite[] = fields.map((field) => () => setConfigValue(repo, 'user.' + field, str(field), location));
	if (repo !== '' && bool('deleteLocalName')) writes.push(() => unsetConfigValue(repo, 'user.name', 'local'));
	if (repo !== '' && bool('deleteLocalEmail')) writes.push(() => unsetConfigValue(repo, 'user.email', 'local'));
	return writes;
}

/**
 * 处理用户身份写命令：校验位置后执行对应写入并回投结果。
 *
 * @param ctx - 命令上下文。
 * @returns 无。
 */
async function handleUserDetailCommand(ctx: ApiContext): Promise<void> {
	const { command, repo, str, bool, respond, sendBadRequest } = ctx;
	const location = userDetailLocationOf(str, repo, sendBadRequest);
	if (location === null) return;
	const fields: readonly ['name', 'email'] = ['name', 'email'];
	const writes: UserDetailWrite[] = command === 'editUserDetails'
		? editUserWrites(repo, str, bool, location)
		: fields.filter((field) => bool(field)).map((field) => () => unsetConfigValue(repo, 'user.' + field, location));
	respond({ command, errors: await userDetailWrites(writes) });
}

/** 一次用户身份配置写入。 */
type UserDetailWrite = () => Promise<unknown>;

/**
 * 依次执行用户身份的配置写入。
 *
 * 逐条独立失败：一条写不进去不影响其余项，失败的文本按条收集回投。
 *
 * @param writes - 写入动作。
 * @returns 各条失败的文本。
 */
async function userDetailWrites(writes: readonly UserDetailWrite[]): Promise<string[]> {
	const errors: string[] = [];
	for (const write of writes) {
		try {
			await write();
		} catch (e) {
			errors.push(errorText(e));
		}
	}
	return errors;
}

/**
 * 处理其余命令。
 *
 * @param ctx - 命令上下文。
 * @returns 是否已处理；未识别的命令返回 false。
 */
export async function handleMiscCommand(ctx: ApiContext): Promise<boolean> {
	const { msg, repo, str, bool, arr, aiDeps, respond, respondResult, respondResultSync, respondError, sendBadRequest } = ctx;
	/**
	 * 需要 `filePath` 的命令：这三个命令都以它为必需参数。
	 *
	 * 校验放在 switch 之前：缺失时回 400 并直接结束。
	 */
	const FILE_PATH_COMMANDS: ReadonlySet<string> = new Set(['mergeContents', 'applyHunk', 'fileHunks']);
	const needsFilePath = FILE_PATH_COMMANDS.has(ctx.command);
	const requiredPath = needsFilePath ? requiredFilePathOf(str, sendBadRequest) : null;
	if (needsFilePath && requiredPath === null) return true;
	/** 需要它的三个命令在上方已保证非空。 */
	const filePath = requiredPath as string;
	switch (ctx.command) {
		/* --- 其它 --- */
		case 'cleanUntrackedFiles':
			await respondError('cleanUntrackedFiles', () => cleanUntrackedFiles(repo, bool('directories')));
			break;
		case 'resetFileToRevision':
			await respondError('resetFileToRevision', () => resetFileToRevision(repo, str('commitHash'), str('filePath')));
			break;
		case 'createArchive': {
			const ref = str('ref');
			const format = str('format') || 'zip';
			const outputPath = str('outputPath');
			if (!ref || !outputPath) { sendBadRequest('缺少 ref 或 outputPath'); break; }
			try {
				const fmtArg = format === 'tgz' ? 'tar.gz' : format;
				await gitOrThrow(['archive', `--format=${fmtArg}`, `--output=${outputPath}`, ref], repo);
				respond({ command: 'createArchive', error: null });
			} catch (e) {
				respond({ command: 'createArchive', error: String(e instanceof Error ? e.message : e) });
			}
			break;
		}
		case 'createPullRequest':
			// 用 gh CLI 创建 PR：非交互，标题与正文由前端给出。
			await respondResult('createPullRequest', async () => ({
				url: await ghCreatePullRequest(repo, {
					head: str('head'),
					base: str('base'),
					title: str('title'),
					body: str('body'),
					draft: bool('draft'),
				}),
			}));
			break;

		/* --- GitHub 集成（gh CLI） --- */
		case 'ghAccount':
			await respondResult('ghAccount', async () => ({ account: await ghAccount(repo) }));
			break;
		case 'ghOwners':
			await respondResult('ghOwners', async () => ({ owners: await ghOwners(repo) }));
			break;
		case 'ghRepoInfo':
			await respondResult('ghRepoInfo', async () => ({ info: await ghRepoInfo(repo) }));
			break;
		case 'ghCreateRepo':
			await respondResult('ghCreateRepo', async () => ({
				url: await ghCreateRepo(repo, {
					name: str('name'),
					owner: str('owner'),
					private: bool('private'),
					description: str('description'),
					remote: str('remote') === '' ? 'origin' : str('remote'),
					protocol: str('protocol') === 'ssh' ? 'ssh' : 'https',
				}),
			}));
			break;
		case 'sshStatus':
			await respondResult('sshStatus', async () => ({
				status: await sshStatus(str('host') === '' ? 'github.com' : str('host'), str('refresh') === 'true', str('sshUrl')),
			}));
			break;
		case 'cancelOperation': {
			// 用户手动停止一次在跑的操作：按键整组终止其子进程，等待方随即得到失败结果。
			const key = str('key');
			const stopped = key === '' ? 0 : cancelGitOperation(key);
			logInfo('api', `用户停止操作：${key}，终止 ${String(stopped)} 个 git 子进程`);
			respondResultSync('cancelOperation', { key, stopped });
			break;
		}
		case 'openExtensionSettings':
		case 'openExternalDirDiff':
		case 'openExternalUrl':
		case 'openFile':
		case 'openTerminal':
		case 'viewFileAtRevision':
		case 'viewScm':
			respond({ command: msg.command, error: '该操作在当前版本中暂不支持' });
			break;

		/* --- Diff：DSH 右侧栏无通用 git diff 页类型，与其它专属命令一致回错误，
		       前端收到 error 后弹提示。 --- */
		case 'viewDiff':
		case 'viewDiffWithWorkingFile':
			respond({ command: msg.command, error: 'DSH 版本暂不支持打开 Git diff，请用 git 命令或外部 diff 工具' });
			break;

		/* --- 状态 / 剪贴板（DSH 版由前端直接处理） --- */
		case 'copyToClipboard':
		case 'copyFilePath':
			respond({ command: msg.command, type: msg.type ?? null, error: null });
			break;
		case 'setGlobalViewState':
		case 'setWorkspaceViewState':
			respond({ command: msg.command, error: null });
			break;
		case 'setRepoState':
		case 'fetchAvatar':
		case 'startCodeReview':
		case 'endCodeReview':
		case 'updateCodeReview':
			respond({ command: msg.command, error: null });
			break;
		case 'showErrorMessage':
			logError('panel', `面板报告前端错误：${str('message')}`);
			respond({ command: 'showErrorMessage' });
			break;
		case 'exportRepoConfig': {
			try {
				const config = await getConfig(repo, []);
				const repoInfo = await getRepoInfo(repo, true, true, []);
				respond({ command: 'exportRepoConfig', error: null, config: { repo, config, repoInfo } });
			} catch (e) {
				respond({ command: 'exportRepoConfig', error: e instanceof Error ? e.message : String(e), config: null });
			}
			break;
		}
		case 'fileDiffContent': {
			const filePath = str('filePath');
			const commitHash = str('commitHash');
			const baseHash = str('baseHash');
			const staged = bool('staged');
			/*
			 * 冲突条目没有 stage 0：`show :<路径>` 与 `restore` 一律失败，`diff` 还会退化成
			 * `--cc` 三路输出而无 hunk。因此先判未合并，命中时按阶段取两侧内容与差异。
			 */
			const conflict = await conflictLookup(repo, filePath);
			if (conflict !== null) {
				const sources = conflictSourcesOf(conflict.kind, conflict.stages);
				const { diffText, binary } = await conflictDiffOf(repo, filePath, sources);
				respond({
					command: 'fileDiffContent', path: filePath,
					oldText: conflict.oldText, newText: conflict.newText,
					hunks: parseUnifiedDiffHunks(diffText), binary,
					conflict: true, conflictKind: conflict.kind, conflictStages: conflict.stages,
				});
				break;
			}
			try {
				/*
				 * 两侧内容由一次 `cat-file --batch` 取回。该侧不存在时 git 回答 missing，
				 * 根提交与「父提交里没有该路径」都按旧侧为空处理，与取到的内容同一批返回。
				 */
				// 工作区作用域的新侧：暂存区取索引（`:`），未暂存取工作区文件本身（null）。
				const newRef = commitHash === '*' ? (staged ? ':' : null) : `${commitHash}:`;
				/** 单提交差异要连提交对象一起取：父提交数由它给出，省掉一条 `rev-parse`。 */
				const needsParents = baseHash === '' && commitHash !== '*';
				const queries = needsParents ? [commitHash] : [];
				if (needsParents) queries.push(`${commitHash}~1:${filePath}`);
				else queries.push(`${baseHash !== '' ? baseHash : staged ? 'HEAD' : ''}:${filePath}`);
				if (newRef !== null) queries.push(`${newRef}${filePath}`);
				const [contents, worktree] = await Promise.all([
					batchContents(repo, queries),
					newRef === null ? worktreeText(repo, filePath) : Promise.resolve(null),
				]);
				const oldText = needsParents ? contents[1] : contents[0];
				const newText = newRef === null ? worktree : contents[contents.length - 1];
				// 根提交没有父提交：差异的旧侧以提交自身为准，与 `getCommitDetails` 的判据一致。
				const hasParent = needsParents ? parentCountOf(contents[0]) > 0 : true;
				/*
				 * 真实 hunk 由 git 算出：交给前端的本地 diff 在改动量超过其搜索上限时
				 * 会退化成整文件「全删全加」，因此这里直接给出逐块内容。
				 *
				 * 工作区与暂存区两个作用域另附零上下文的补丁块表：分段暂存的块号来自那份补丁，
				 * 随本响应一并给出，差异页因此不必再发一次 `fileHunks`。
				 */
				const [{ hunks, binary }, hunkList] = await Promise.all([
					diffHunksOf(repo, commitHash, filePath, staged, baseHash, hasParent),
					commitHash === '*' && baseHash === '' ? hunkListOf(repo, filePath, staged) : Promise.resolve(null),
				]);
				respond({ command: 'fileDiffContent', path: filePath, oldText, newText, hunks, binary, hunkList });
			} catch (e) {
				respond({ command: 'fileDiffContent', path: filePath, oldText: null, newText: null, hunks: [], binary: false, error: e instanceof Error ? e.message : String(e) });
			}
			break;
		}
		case 'conflictStages': {
			await respondResult('conflictStages', async () => {
				const paths = arr<string>('paths');
				const stages: Array<{ path: string; base: boolean; ours: boolean; theirs: boolean }> = [];
				for (const path of paths) {
					try {
						const found = await conflictStagesOf(repo, path);
						if (found.base || found.ours || found.theirs) stages.push({ path, ...found });
					} catch {
						/* 路径已不在索引里：按已解决处理，不出现在结果中 */
					}
				}
				return { repo, stages };
			});
			break;
		}
		case 'mergeContents': {
			await respondResult('mergeContents', async () => {
				const contents = await mergeContentsOf(repo, filePath);
				const worktree = await readWorktreeText(repo, filePath);
				const analysis = analyzeMerge(contents.base ?? '', contents.ours ?? '', contents.theirs ?? '');
				return {
					repo,
					base: contents.base,
					ours: contents.ours,
					theirs: contents.theirs,
					worktree,
					ranges: analysis.ranges.map((range) => ({
						index: range.index,
						baseStart: range.baseStart,
						baseLength: range.baseLength,
						conflicting: range.conflicting,
						oursChanged: range.ours.changed,
						theirsChanged: range.theirs.changed,
					})),
				};
			});
			break;
		}
		case 'applyMerge': {
			const filePath = requiredFilePathOf(str, sendBadRequest);
			if (filePath === null) break;
			const rawChoices = msg.choices;
			const choices = new Map<number, MergeChoice>();
			if (Array.isArray(rawChoices)) {
				for (const item of rawChoices as unknown[]) {
					if (item === null || typeof item !== 'object') continue;
					const record = item as Record<string, unknown>;
					const index = typeof record.index === 'number' ? record.index : Number(record.index);
					const choice = typeof record.choice === 'string' ? record.choice : '';
					if (!Number.isInteger(index) || index < 0) continue;
					// 取舍只有「一侧覆盖另一侧」两种；其余取值按无效丢弃。
					if (choice !== 'ours' && choice !== 'theirs') continue;
					choices.set(index, choice);
				}
			}
			await respondResult('applyMerge', async () => {
				const outcome = await applyMergeChoices(repo, filePath, choices);
				if (outcome.error !== null) throw new Error(outcome.error);
				logInfo('repo', `合并写回：${filePath}，已处理 ${String(choices.size)} 段，剩余冲突 ${String(outcome.unresolved)}`);
				return { repo, unresolved: outcome.unresolved };
			});
			break;
		}
		case 'applyHunk': {
			const direction = str('direction') === 'unstage' ? 'unstage' : 'stage';
			const indexes = arr<number>('indexes').filter((value) => Number.isInteger(value) && value >= 0);
			await respondResult('applyHunk', async () => {
				const outcome = await applyHunks(repo, filePath, indexes, direction);
				if (outcome.error !== null) throw new Error(outcome.error);
				logInfo('repo', `分段${direction === 'stage' ? '暂存' : '取消暂存'}：${filePath} 共 ${String(outcome.hunks.length)} 块`);
				return { repo, path: outcome.path, hunks: outcome.hunks };
			});
			break;
		}
		case 'fileHunks': {
			const staged = bool('staged');
			await respondResult('fileHunks', async () => ({ repo, hunks: await hunkListOf(repo, filePath, staged) }));
			break;
		}
		case 'resolveConflict': {
			const action = str('action');
			if (!CONFLICT_ACTIONS.has(action)) { sendBadRequest('未知的冲突解决方式'); break; }
			const paths = arr<string>('paths');
			if (paths.length === 0) { sendBadRequest('缺少 paths'); break; }
			await respondResult('resolveConflict', async () => {
				const outcome = await resolveConflicts(repo, paths, action as ConflictAction);
				logInfo('repo', `冲突解决（${action}）：已处置 ${String(outcome.resolved.length)} 个路径${outcome.errors.length === 0 ? '' : `，${String(outcome.errors.length)} 个失败`}`);
				return { repo, ...outcome };
			});
			break;
		}
		case 'rescanForRepos':
			respond({ command: 'rescanForRepos' });
			break;
		case 'translateAvailable':
			// 翻译服务由 cot-translation bundle 可选装载；未装载时前端不显示翻译入口。
			respond({ command: 'translateAvailable', available: usableTranslator(aiDeps?.getTranslator?.()) !== undefined });
			break;
		case 'translateText': {
			// 逐段翻译：调用方按标题与正文行拆分后分别请求，避免整段被译成一行。
			const text = str('text');
			const targetLanguage = str('targetLanguage');
			if (text === '') { sendBadRequest('缺少 text'); break; }
			if (targetLanguage === '') { sendBadRequest('缺少 targetLanguage'); break; }
			await respondResult('translateText', async () => ({
				text: await translateWithService(aiDeps?.getTranslator?.(), text, targetLanguage),
			}));
			break;
		}
		case 'deleteUserDetails': {
			await handleUserDetailCommand(ctx);
			break;
		}
		case 'editUserDetails': {
			await handleUserDetailCommand(ctx);
			break;
		}
		/*
		 * 主动作废宿主缓存：用户点刷新时使用。
		 *
		 * 写操作已由执行层自动作废该仓库的缓存；这个命令覆盖「外部进程改了仓库、但没有经过本插件」
		 * 的情形——那种改动不产生写事件，宿主无从得知。
		 *
		 * 四层缓存必须一起作废：只清响应缓存会让只读结果缓存与仓库事实缓存继续回投旧值，
		 * 表现为「点了刷新还是旧数据」。只作废目标仓库及其祖先与后代，无关仓库保留。
		 */
		case 'invalidateCache':
			invalidateAllCaches(repo);
			respond({ command: 'invalidateCache', repo, error: null });
			break;
		case 'addSafeDirectory': {
			const directory = str('directory');
			if (directory === '') { sendBadRequest('缺少 directory'); break; }
			await respondResult('addSafeDirectory', async () => {
				await addSafeDirectory(directory);
				/*
				 * 授权按目录生效：清掉该目录及其下仓库的登记，并清掉目标仓库的登记（工作区根与
				 * 仓库根可能不同），随后的取数因此重新探测。
				 */
				clearUnsafeRepositories(directory);
				clearUnsafeRepositories(repo);
				// 全局配置改动不产生仓库写事件：目标仓库的缓存由这里作废，下一次取数即按新状态。
				invalidateAllCaches(repo, { resetScanBackoff: false });
				logInfo('repo', `已把目录加入 git 的 safe.directory：${directory}`);
				return { repo, directory };
			});
			break;
		}

		/* --- 调试信息 --- */
		case 'debugInfo':
			// 运行态取自内存计数，不依赖仓库，因此未选中仓库时同样可读。
			respondResultSync('debugInfo', { ...debugSnapshot() });
			break;
		/* --- 反馈与日志 --- */
		case 'feedbackInfo':
			// 日志目录与最近文件供反馈页展示：失败时用户据此手动提交。
			respondResultSync('feedbackInfo', {
				logDir: logRoot(),
				currentFile: currentLogFile(),
				files: recentLogFiles(30),
			});
			break;
		case 'submitFeedback': {
			const type = str('type');
			if (type !== 'bug' && type !== 'suggestion' && type !== 'other') { sendBadRequest('未知反馈类型'); break; }
			if (str('title').trim() === '') { sendBadRequest('缺少标题'); break; }
			if (str('description').trim() === '') { sendBadRequest('缺少描述'); break; }
			const result = await submitFeedback({
				type,
				title: str('title'),
				description: str('description'),
				attachLogs: bool('attachLogs'),
				logFiles: arr<string>('logFiles'),
				disableRedaction: bool('disableRedaction'),
				exemptions: arr<string>('exemptions'),
				pluginVersion: str('pluginVersion'),
				cwd: repo,
			});
			if (result.error !== null) logError('feedback', `反馈提交失败，原因分类 ${result.kind}：${result.error}`);
			else logInfo('feedback', `反馈已提交，issue 地址：${result.url}${result.commentCount === 0 ? '（未附带日志）' : `，日志评论 ${String(result.commentCount)} 条`}${result.commentError === null ? '' : `，${result.commentError}`}`);
			respond({ command: 'submitFeedback', ...result });
			break;
		}
		case 'logEvent': {
			// 浏览器半边没有文件系统，日志经这条命令转写到宿主日志。
			const entries = arr<Record<string, unknown>>('entries').slice(0, MAX_CLIENT_LOG_ENTRIES);
			for (const entry of entries) {
				const tag = typeof entry.tag === 'string' && entry.tag !== '' ? entry.tag : 'panel';
				const message = typeof entry.message === 'string' ? entry.message : '';
				if (message === '') continue;
				const entryTime = typeof entry.time === 'number' ? new Date(entry.time) : undefined;
				log(clientLogLevel(entry.level), `client/${tag}`, message, entryTime);
			}
			respondResultSync('logEvent', { accepted: entries.length });
			// 客户端上报是插件唯一看不到落盘结果的一环：收几条就记一条，便于确认上报通路是否通。
			if (entries.length > 0) logDebug('api', `已接收 ${String(entries.length)} 条客户端日志`);
			break;
		}
		default:
			return false;
	}
	return true;
}
