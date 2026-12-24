/**
 * 提交图与仓库信息查询命令：仓库信息、提交窗口、引用、分叉来源、配置、提交详情与两提交对比。
 */
import {
	getBranchBase, getCommitComparison, getCommitDetails, getCommits, getConfig, getRefSummaries,
	getRepoInfo, getRemoteNames, getStashDetails, getStashes, getUncommittedDetails, repoRoot,
} from '../git/git-query.js';
import { branchesOfOtherWorktrees } from '../repo/repo-discovery.js';
import { graphKey, noteOversizedRepo, readGraph, readRepoInfo, writeGraph, writeRepoInfo } from '../git/host-cache.js';
import { repoHead } from '../git/repo-facts.js';
import { whenLocalSettled } from '../git-exec.js';
import { invalidateAllCaches } from '../repo/invalidate.js';
import { clearUnsafeRepositories } from '../git/unsafe-repos.js';
import { logDebug } from '../log/logger.js';
import type { CommitNode, CommitOrdering, RepoInfo, StashEntry } from '../git/git-types.js';
import type { ApiContext } from './context.js';

/**
 * 一次提交图请求允许取回的提交数上限。
 *
 * 上限内的窗口按整窗替换取数，超过它的部分按增量追加取；两种取数都不把更大的窗口写进缓存。
 * 取值按一次 `git log` 的输出与解析成本定：2000 条约 400 KB、遍历 2000 个提交。
 */
const MAX_WINDOW = 2000;

/** 一次提交图请求允许的偏移上限；超出即视为客户端在无界翻页。 */
const MAX_SKIP = 10_000;

/**
 * 拼提交图窗口取数参数的可读描述。
 *
 * 键里含全部影响结果的参数，日志也要含它们：只给 skip 与 limit 时，同一秒内几次未命中
 * 无法判断是重复请求还是不同窗口。
 *
 * 偏移不在键里（它不参与缓存），因此由调用方单独给出。
 *
 * @param params - 取数参数。
 * @param skip - 本次请求的偏移。
 * @returns 一段可直接接在仓库路径后的描述。
 */
function graphParamsLog(params: Parameters<typeof graphKey>[1], skip: number): string {
	const flags: string[] = [];
	if (skip !== 0) flags.push(`skip=${String(skip)}`);
	flags.push(`limit=${String(params.maxCommits)}`);
	if (params.ordering !== 'topo') flags.push(`排序=${params.ordering}`);
	if (!params.showTags) flags.push('无标签');
	if (!params.showRemoteBranches) flags.push('无远程分支');
	if (!params.showStashes) flags.push('无贮藏');
	if (params.onlyFollowFirstParent) flags.push('只跟第一个父提交');
	if (params.includeCommitsMentionedByReflogs) flags.push('含 reflog 提及');
	if (params.hideRemotes.length > 0) flags.push(`隐藏远程 ${params.hideRemotes.join(',')}`);
	if (params.branches !== null) flags.push(`引用 ${params.branches.length > 0 ? params.branches.join(',') : '（空）'}`);
	if (params.remotes.length > 0) flags.push(`远程 ${params.remotes.join(',')}`);
	// 贮藏键在调用方未给列表时是 `*`：与「确实没有贮藏」不是同一批提交行。
	if (params.stashes.length > 0) flags.push(`贮藏 ${params.stashes.join(',')}`);
	const head = params.head === null ? '分离头指针或未提交' : params.head.slice(0, 8);
	return `（HEAD ${head}，${flags.join('，')}）`;
}

/** `loadCommits` 响应的提交窗口部分：缓存命中与重新取数共用同一组字段。 */
interface CommitsPayload {
	readonly commits: readonly CommitNode[];
	readonly head: string | null;
	/** 当前分支名：与缓存键里的 HEAD 哈希是两个值，未取仓库信息时由客户端用它填补 `head`。 */
	readonly branch: string | null;
	readonly tags: readonly string[];
	readonly moreCommitsAvailable: boolean;
	readonly nextSkip: number;
	/** 本页最后一条的哈希；没有更多时不设游标。 */
	readonly nextCursorHash: string | null;
	/** 别的工作树占用的分支：客户端据此禁用检出、删除与重命名。 */
	readonly foreignBranches: readonly string[];
	/** 带 `withRepoInfo` 时随响应取回的仓库信息；其余请求为 null。 */
	readonly repoInfo: RepoInfo | null;
	/** 取数参数是否被夹到上限；客户端据此停止翻页。 */
	readonly windowLimitReached?: boolean;
}

/**
 * 组装 `loadCommits` 的完整响应。
 *
 * 成功路径的 `error` 恒为 null：既有契约要求该字段存在。命中窗口缓存与重新取数走同一条
 * 组装路径，客户端的字段契约因此只有一处。
 *
 * @param refreshId - 请求的刷新编号。
 * @param onlyFollowFirstParent - 本次取数是否只沿第一父提交回溯。
 * @param payload - 提交窗口的数据。
 * @returns 可交给 `respond` 的响应对象。
 */
function commitsResponse(refreshId: number, onlyFollowFirstParent: boolean, payload: CommitsPayload) {
	return {
		command: 'loadCommits',
		refreshId,
		error: null,
		onlyFollowFirstParent,
		commits: payload.commits,
		head: payload.head,
		branch: payload.branch,
		tags: payload.tags,
		moreCommitsAvailable: payload.moreCommitsAvailable,
		nextSkip: payload.nextSkip,
		nextCursor: payload.moreCommitsAvailable ? payload.nextCursorHash : null,
		foreignBranches: payload.foreignBranches,
		repoInfo: payload.repoInfo,
		windowLimitReached: payload.windowLimitReached === true,
	};
}

/**
 * 处理提交图与仓库信息查询的一条命令。
 *
 * @param ctx - 命令上下文。
 * @returns 是否已处理；未识别的命令返回 false。
 */
export async function handleGraphCommand(ctx: ApiContext): Promise<boolean> {
	const { msg, repo, str, bool, num, arr, isRepoPath, respond, respondResult } = ctx;
	switch (ctx.command) {
		case 'loadRepoInfo': {
			// 读远程与贮藏列表：不碰工作区，抓取期间照常读。
			await whenLocalSettled(repo);
			// 非仓库路径直接回空信息，不起子进程。
			if (!(await isRepoPath(repo))) {
				logDebug('repo', `目标路径不是 git 仓库，按空仓库信息返回：${repo}`);
				respond({
					command: 'loadRepoInfo', refreshId: num('refreshId'),
					branches: [], head: null, remotes: [], stashes: [], error: null, isRepo: false,
				});
				break;
			}
			const showRemoteBranches = bool('showRemoteBranches', true);
			const showStashes = bool('showStashes', true);
			const hideRemotes = arr<string>('hideRemotes');
			let repoInfo = readRepoInfo(repo, { showRemoteBranches, showStashes, hideRemotes });
			if (repoInfo !== undefined) logDebug('cache', `仓库信息命中缓存：${repo}`);
			if (repoInfo === undefined) {
				repoInfo = await getRepoInfo(repo, showRemoteBranches, showStashes, hideRemotes);
				// 只缓存成功的读取：失败文本可能来自瞬时故障，缓存会让它停留整个 TTL。
				if (repoInfo.error === null) writeRepoInfo(repo, { showRemoteBranches, showStashes, hideRemotes }, repoInfo);
			}
			let isRepo = true;
			if (repoInfo.error) {
				isRepo = (await repoRoot(repo)) !== null;
				if (!isRepo) repoInfo = { ...repoInfo, error: null };
			}
			respond({ command: 'loadRepoInfo', refreshId: num('refreshId'), ...repoInfo, isRepo });
			break;
		}
		case 'loadCommits':
			/*
			 * 只等会改写引用的操作，不等联网命令：推送与抓取期间本地对象库与工作区都不被改写，
			 * 引用由 git 逐个原子更新，读到的是一致的状态。一次推送可能挂几十秒，等它会让提交图
			 * 整段空白。提交、检出、合并这类连续改写多个引用的操作仍要等。
			 */
			await whenLocalSettled(repo);
			/*
			 * `fresh`：读当前值，不受已有缓存影响。作废在缓存查找之前完成，客户端因此省一趟
			 * `invalidateCache` 往返。
			 */
			if (bool('fresh')) {
				// 显式刷新重探一次：清掉所有权登记，让这一轮真的读一次当前值。
				clearUnsafeRepositories(repo);
				invalidateAllCaches(repo, { resetScanBackoff: bool('resetScanBackoff') });
			}
			/*
			 * 非仓库路径直接回空窗口：对工作区根取提交图必然失败，且每次要起 git log、
			 * for-each-ref 与 config 三条子进程。
			 */
			if (!(await isRepoPath(repo))) {
				logDebug('repo', `目标路径不是 git 仓库，按空提交图返回：${repo}`);
				respond(commitsResponse(num('refreshId'), bool('onlyFollowFirstParent'), {
					commits: [],
					head: null,
					branch: null,
					tags: [],
					moreCommitsAvailable: false,
					nextSkip: 0,
					nextCursorHash: null,
					foreignBranches: [],
					repoInfo: null,
				}));
				break;
			}
			{
				/*
				 * 偏移分页：客户端传 `skip`（已加载条数）与 `limit`，git 跳过前 skip 条再输出本页。
				 *
				 * 用偏移而不是 hash 游标：hash 游标只能从一个提交往更早方向走，向上回看时无法用它定位；
				 * 偏移则正反向都能取，代价是 git 端多遍历 skip 条（纯指针跳转，无 IO）。
				 *
				 * 两个取值都夹到上限：一次请求的输出与解析成本按它们线性增长，而不设上限的
				 * `--max-count` 足以让宿主缓冲数十 MB 并解析成十万级对象。
				 */
				const requestedLimit = num('limit', num('maxCommits', 32));
				const requestedSkip = num('skip', 0);
				const limit = Math.min(MAX_WINDOW, Math.max(1, Math.floor(Number.isFinite(requestedLimit) ? requestedLimit : 32)));
				const skip = Math.min(MAX_SKIP, Math.max(0, Math.floor(Number.isFinite(requestedSkip) ? requestedSkip : 0)));
				/*
				 * 是否已触到上限。客户端据此停止继续翻页，并把后续对账刷新收成只取工作区快照：
				 * 再往下取只会重复付出同样的代价，而列表已经长到无法整窗重取。
				 */
				const windowLimitReached = requestedLimit > limit || requestedSkip > skip;
				if (windowLimitReached) {
					noteOversizedRepo(repo);
					logDebug('cache', `提交图请求触到上限，已夹取：limit ${String(requestedLimit)}→${String(limit)}，skip ${String(requestedSkip)}→${String(skip)}，仓库 ${repo}`);
				}
				const showStashes = bool('showStashes', true);
				const showRemoteBranches = bool('showRemoteBranches', true);
				const hideRemotes = arr<string>('hideRemotes');
				const branchesArg = msg.branches === null || Array.isArray(msg.branches) ? (msg.branches as string[] | null) : null;
				/*
				 * 贮藏：调用方给出列表时以它为准（空数组同样表示没有贮藏）；未给出时按 `showStashes`
				 * 单独枚举。该取值同时交给仓库信息批与 `getCommits`，两者因此共用一次读取。
				 */
				const givenStashes = Array.isArray(msg.stashes) ? (msg.stashes as StashEntry[]) : null;
				/*
				 * 远程名：调用方在前端是 `Remote` 对象数组，数据层按远程名标注远程分支的归属，
				 * 这里取名字；直接传字符串数组的调用方同样接受。
				 *
				 * 客户端首次取数后即持有远程列表并随每次刷新传入。空列表与「未提供」不同：仓库确实没有
				 * 远程时客户端传的是空列表，此时不能回退去读远程名，否则无远程的仓库每次刷新都多起一个
				 * 子进程。
				 */
				const remotesGiven = Array.isArray(msg.remotes);
				const givenRemotes = arr<unknown>('remotes')
					.map((remote) => (typeof remote === 'string' ? remote : (remote as { name?: unknown } | null)?.name))
					.filter((name): name is string => typeof name === 'string' && name !== '');
				/*
				 * 缓存键含全部会改变 `getCommits` 结果的参数：除排序、分页与引用筛选外，贮藏标识与
				 * 远程名也参与组装提交行，参数不同必须落到不同的窗口。HEAD 同样参与：提交集的
				 * 起点含 HEAD，外部进程的提交不产生写事件，只有键随 HEAD 变化才能自然失配。
				 *
				 * HEAD 由 `HEAD` 文件与分支引用解析，不起子进程；同一次读取还给出当前分支名，随响应
				 * 回投供客户端在未取仓库信息时填补 `head`。
				 */
				const head = await repoHead(repo);
				const graphParams = {
					head: head?.hash ?? null,
					maxCommits: limit,
					ordering: (typeof msg.commitOrdering === 'string' ? msg.commitOrdering : 'topo'),
					showTags: bool('showTags', true),
					showRemoteBranches,
					showStashes,
					onlyFollowFirstParent: bool('onlyFollowFirstParent'),
					includeCommitsMentionedByReflogs: bool('includeCommitsMentionedByReflogs'),
					hideRemotes,
					branches: branchesArg,
					remotes: givenRemotes,
					/*
					 * 贮藏标识：调用方未给出时为 `*`，表示由宿主按 `showStashes` 自行枚举——那份
					 * 结果通常非空，与「给出空列表」不是同一批提交行。
					 */
					stashes: givenStashes === null ? ['*'] : givenStashes.map((stash) => stash.hash),
				};
				/*
				 * 窗口缓存留在宿主内存：切回同一仓库、重新进入同一仓库都命中，客户端不必
				 * 跨会话搬运数据。任何成功的仓库写操作都会清空该缓存。
				 *
				 * 只有从起点开始的整窗进缓存与命中缓存：带偏移的增量页每次起点都不同，
				 * 取回后也不会被同一参数再读第二次。
				 */
				const cachedGraph = skip === 0 ? readGraph(repo, graphParams) : undefined;
				if (cachedGraph !== undefined) {
					logDebug('cache', `提交图窗口命中缓存：${repo}${graphParamsLog(graphParams, skip)}`);
					const lastCached = cachedGraph.commits.at(-1);
					/*
					 * 仓库信息同样来自宿主缓存：命中窗口时一并回投，客户端不必为远程与贮藏
					 * 再发一次请求。缓存里没有时留给客户端按需补取。
					 */
					const cachedInfo = readRepoInfo(repo, { showRemoteBranches, showStashes, hideRemotes }) ?? null;
					respond(commitsResponse(num('refreshId'), graphParams.onlyFollowFirstParent, {
						commits: cachedGraph.commits,
						head: cachedGraph.head,
						branch: cachedGraph.branch,
						tags: cachedGraph.tags,
						moreCommitsAvailable: cachedGraph.moreCommitsAvailable,
						nextSkip: cachedGraph.nextSkip,
						nextCursorHash: lastCached?.hash ?? null,
						foreignBranches: cachedGraph.foreignBranches,
						repoInfo: cachedInfo,
						windowLimitReached: false,
					}));
					break;
				}
				/*
				 * 仓库信息批由 `withRepoInfo` 显式控制，与「是否首屏」无关：刷新（skip 为 0）不必
				 * 重取仓库信息，调用方把已知的远程与贮藏随请求传入。
				 *
				 * 该批含仓库信息（内含引用与分支列表）、贮藏枚举与工作树分支，三者互不依赖，同批并行。
				 * 仓库信息以 `repoInfo` 随响应发回，客户端首次进入因此只发一次请求。
				 */
				const withRepoInfo = msg.withRepoInfo === true;
				/*
				 * 贮藏取自前面已解析的 `givenStashes`：给出列表时以它为准（空数组同样表示没有贮藏）；
				 * 未给出时按 `showStashes` 单独枚举。该取值同时交给仓库信息批与 `getCommits`，
				 * 两者因此共用一次读取。
				 */
				const stashesSource: Promise<StashEntry[]> = givenStashes !== null
					? Promise.resolve(givenStashes)
					: showStashes ? getStashes(repo) : Promise.resolve<StashEntry[]>([]);
				/*
				 * 仓库信息批：仓库信息（含引用与分支列表，一次 `for-each-ref` 同时得到两者）、贮藏与
				 * 别的工作树占用分支，三者互不依赖，同批并行。
				 *
				 * 提交图的引用标记取自同一次 `git log` 的装饰，不在这里装配。
				 */
				const batchSource = withRepoInfo
					? Promise.all([
						getRepoInfo(repo, showRemoteBranches, showStashes, hideRemotes),
						stashesSource,
						branchesOfOtherWorktrees(repo),
					]).then(([info, stashes, foreign]) => ({ info, stashes, foreign }), () => null)
					: null;
				const stashes = await stashesSource;
				/*
				 * 别的工作树占用的分支：仓库信息批里已含该结果时直接取用，否则单独判定。
				 * 该判定对没有链接工作树的仓库只读文件系统，不启动 git；先发出去，不占关键路径。
				 *
				 * 同样先挂吞错分支：下游提前失败时，未处理的 rejection 会让宿主进程直接退出。
				 */
				const foreignSource: Promise<Set<string>> = (batchSource !== null
					? batchSource.then((batch) => batch?.foreign ?? branchesOfOtherWorktrees(repo))
					: branchesOfOtherWorktrees(repo)).catch(() => new Set<string>());
				/*
				 * 远程名可能来自仓库信息批，也可能需要单独读取。后者是一个 Promise：若下游在它
				 * 落地前就失败，未处理的 rejection 会让宿主进程直接退出（表现为 fatal load failure），
				 * 因此先挂一个吞错分支，真正的错误仍由 getCommits 内部的 catch 转成 error 字段。
				 */
				const remoteNames: readonly string[] | Promise<readonly string[]> = batchSource !== null
					? batchSource.then((batch) => batch?.info.remotes.map((remote) => remote.name) ?? givenRemotes)
					: remotesGiven ? givenRemotes : getRemoteNames(repo).catch(() => [] as string[]);
				// getCommits 内部已按「多取一条作哨兵」判断是否还有更多。
				logDebug('cache', `提交图窗口未命中缓存，重新取数：${repo}${graphParamsLog(graphParams, skip)}`);
				const data = await getCommits(
					repo,
					{
						branches: branchesArg,
						// 本页要显示的条数；多取一条作哨兵的职责在 getCommits 内部。
						num: limit,
						includeTags: graphParams.showTags,
						includeRemotes: showRemoteBranches,
						includeCommitsMentionedByReflogs: graphParams.includeCommitsMentionedByReflogs,
						onlyFollowFirstParent: graphParams.onlyFollowFirstParent,
						ordering: graphParams.ordering as CommitOrdering,
						remotes: remoteNames,
						hideRemotes,
						stashes,
						skip,
					},
					head?.hash ?? null,
				);
				const batch = batchSource === null ? null : await batchSource;
				// 仓库信息成功取回时写入缓存，后续命中窗口的请求因此能一并回投它。
				if (batch !== null && batch.info.error === null) {
					writeRepoInfo(repo, { showRemoteBranches, showStashes, hideRemotes }, batch.info);
				}
				/*
				 * 别的工作树占用的分支照常作为标签显示：它们确实指向该提交，只是不能在本工作树里
				 * 检出或删除。这类分支名随响应回投，客户端据此禁用相应操作。
				 */
				const foreign = await foreignSource;
				const all = data.commits;
				// 游标取本页最后一条：git 会从该提交重新输出它，由客户端按 hash 去重。
				const last = all.at(-1);
				const window: Omit<CommitsPayload, 'nextCursorHash' | 'repoInfo'> = {
					commits: all,
					head: data.head,
					branch: head?.branch ?? null,
					tags: data.tags,
					moreCommitsAvailable: data.moreCommitsAvailable,
					nextSkip: data.nextSkip,
					foreignBranches: [...foreign],
				};
				// 只缓存成功的读取：失败文本可能来自瞬时故障，缓存会让它停留整个 TTL。
				// 带偏移的响应不缓存：混合分页里它只服务「超过整窗上限后的增量追加」，
				// 每次的 skip 都不同，写进去只会挤占真正会被复用的整窗条目。
				if (data.error === null && skip === 0) writeGraph(repo, graphParams, window);
				respond(commitsResponse(num('refreshId'), graphParams.onlyFollowFirstParent, {
					...window, nextCursorHash: last?.hash ?? null, repoInfo: batch?.info ?? null, windowLimitReached,
				}));
			}
			break;
		case 'loadRefs':
			// 引用筛选弹窗与手选校验用：只在需要时读，刷新路径不调用。
			await respondResult('loadRefs', async () => ({ repo, refs: await getRefSummaries(repo, bool('showRemoteBranches', true)) }));
			break;
		case 'loadBranchBase':
			// 当前分支的分叉来源：自动筛选把它并入取数起点。
			await respondResult('loadBranchBase', async () => ({ repo, ...(await getBranchBase(repo)) }));
			break;
		case 'loadConfig':
			respond({ command: 'loadConfig', repo, ...(await getConfig(repo, arr('remotes'))) });
			break;
		case 'commitDetails': {
			const data = msg.commitHash === '*'
				? await getUncommittedDetails(repo)
				: msg.stash === null || msg.stash === undefined
					? await getCommitDetails(repo, str('commitHash'), bool('hasParents'))
					: await getStashDetails(repo, str('commitHash'), msg.stash as never);
			respond({ command: 'commitDetails', ...data, avatar: null, codeReview: null, refresh: bool('refresh') });
			break;
		}
		case 'compareCommits':
			respond({
				command: 'compareCommits',
				commitHash: str('commitHash'),
				compareWithHash: str('compareWithHash'),
				...(await getCommitComparison(repo, str('fromHash'), str('toHash'))),
				codeReview: null,
				refresh: bool('refresh'),
			});
			break;
		default:
			return false;
	}
	return true;
}