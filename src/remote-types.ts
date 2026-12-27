/** 源代码管理 Remote 方法与 wire 载荷共用的公开类型。 */

/** 可跨 wire 传输的 JSON 值。 */
export type SourceControlJsonValue = null | boolean | number | string | SourceControlJsonValue[] | SourceControlJsonObject;

/** 可跨 wire 传输的 JSON 对象。 */
export interface SourceControlJsonObject {
	readonly [key: string]: SourceControlJsonValue;
}

/** 面板布局快照：分区展开态与高度。 */
export interface PanelLayoutSnapshot {
	readonly repoOpen: boolean;
	readonly graphOpen: boolean;
	readonly graphHeight: number;
	readonly repoHeight: number;
}

/** 一个工作区的仓库位置缓存条目。 */
export interface CachedRepoLocationSnapshot {
	readonly path: string;
	readonly name: string;
}

/** 一个工作区的聚合状态。 */
export interface WorkspaceStateSnapshot {
	readonly selectedRepo: string | null;
	readonly expandedRepos: readonly string[];
	readonly repos: readonly CachedRepoLocationSnapshot[];
	readonly updatedAt: number;
}

/** 引用筛选表：仓库键到「全部」或手选 id 列表。 */
export type RefFilterMap = Record<string, 'all' | string[]>;
/** `abortOperation` 命令请求。 */
/** `abortOperation` 命令请求。 */
export interface AbortOperationRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly operation?: string | null;
}

/** `abortOperation` 命令结果。 */
export interface AbortOperationResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `addRemote` 命令请求。 */
/** `addRemote` 命令请求。 */
export interface AddRemoteRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly name?: string | null;
	/** 请求字段。 */
	readonly url?: string | null;
	/** 请求字段。 */
	readonly pushUrl?: string | null;
	/** 请求字段。 */
	readonly fetch?: boolean | null;
}

/** `addRemote` 命令结果。 */
export interface AddRemoteResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `addSafeDirectory` 命令请求。 */
/** `addSafeDirectory` 命令请求。 */
export interface AddSafeDirectoryRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly directory?: string | null;
}

/** `addSafeDirectory` 命令结果。 */
export interface AddSafeDirectoryResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly resetScanBackoff?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `addTag` 命令请求。 */
/** `addTag` 命令请求。 */
export interface AddTagRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly tagName?: string | null;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly type?: number | null;
	/** 请求字段。 */
	readonly message?: string | null;
	/** 请求字段。 */
	readonly force?: boolean | null;
	/** 请求字段。 */
	readonly pushToRemote?: string | null;
}

/** `addTag` 命令结果。 */
export interface AddTagResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `addToGitignore` 命令请求。 */
/** `addToGitignore` 命令请求。 */
export interface AddToGitignoreRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly path?: string | null;
}

/** `addToGitignore` 命令结果。 */
export interface AddToGitignoreResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly result?: SourceControlJsonValue;
}

/** `addToLocalExclude` 命令请求。 */
/** `addToLocalExclude` 命令请求。 */
export interface AddToLocalExcludeRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly path?: string | null;
}

/** `addToLocalExclude` 命令结果。 */
export interface AddToLocalExcludeResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly state?: SourceControlJsonValue;
}

/** `applyHunk` 命令请求。 */
/** `applyHunk` 命令请求。 */
export interface ApplyHunkRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly filePath?: string | null;
	/** 请求字段。 */
	readonly indexes?: number[] | null;
	/** 请求字段。 */
	readonly direction?: string | null;
}

/** `applyHunk` 命令结果。 */
export interface ApplyHunkResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly path?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly hunks?: SourceControlJsonValue[];
}

/** `applyMerge` 命令请求。 */
/** `applyMerge` 命令请求。 */
export interface ApplyMergeRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly filePath?: string | null;
	/** 请求字段。 */
	readonly choices?: SourceControlJsonValue[] | null;
}

/** `applyMerge` 命令结果。 */
export interface ApplyMergeResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly unresolved?: number;
}

/** `applyStash` 命令请求。 */
/** `applyStash` 命令请求。 */
export interface ApplyStashRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly selector?: string | null;
	/** 请求字段。 */
	readonly reinstateIndex?: boolean | null;
}

/** `applyStash` 命令结果。 */
export interface ApplyStashResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `branchFromStash` 命令请求。 */
/** `branchFromStash` 命令请求。 */
export interface BranchFromStashRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly selector?: string | null;
	/** 请求字段。 */
	readonly branchName?: string | null;
}

/** `branchFromStash` 命令结果。 */
export interface BranchFromStashResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `branchesContaining` 命令请求。 */
/** `branchesContaining` 命令请求。 */
export interface BranchesContainingRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
}

/** `branchesContaining` 命令结果。 */
export interface BranchesContainingResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly local?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly remote?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly foreign?: SourceControlJsonValue[];
}

/** `cancelOperation` 命令请求。 */
/** `cancelOperation` 命令请求。 */
export interface CancelOperationRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly key?: string | null;
}

/** `cancelOperation` 命令结果。 */
export interface CancelOperationResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 实际终止的子进程数。 */
	readonly stopped?: number;
}

/** `checkoutBranch` 命令请求。 */
/** `checkoutBranch` 命令请求。 */
export interface CheckoutBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly remoteBranch?: string | null;
}

/** `checkoutBranch` 命令结果。 */
export interface CheckoutBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly pullAfterwards?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `checkoutCommit` 命令请求。 */
/** `checkoutCommit` 命令请求。 */
export interface CheckoutCommitRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
}

/** `checkoutCommit` 命令结果。 */
export interface CheckoutCommitResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `cherrypickCommit` 命令请求。 */
/** `cherrypickCommit` 命令请求。 */
export interface CherrypickCommitRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly parentIndex?: number | null;
	/** 请求字段。 */
	readonly recordOrigin?: boolean | null;
	/** 请求字段。 */
	readonly noCommit?: boolean | null;
}

/** `cherrypickCommit` 命令结果。 */
export interface CherrypickCommitResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `cleanUntrackedFiles` 命令请求。 */
/** `cleanUntrackedFiles` 命令请求。 */
export interface CleanUntrackedFilesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly directories?: boolean | null;
}

/** `cleanUntrackedFiles` 命令结果。 */
export interface CleanUntrackedFilesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `clearDraft` 命令请求。 */
/** `clearDraft` 命令请求。 */
export interface ClearDraftRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repoPath?: string | null;
}

/** `clearDraft` 命令结果。 */
export interface ClearDraftResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeDraft` 命令请求。 */
export interface WriteDraftRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repoPath?: string | null;
	/** 草稿文本；空串表示清除。 */
	readonly draft?: string | null;
	/** 目标仓库已有非空草稿时跳过写入。 */
	readonly ifAbsent?: boolean | null;
}

/** `writeDraft` 命令结果。 */
export interface WriteDraftResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `commitDetails` 命令请求。 */
/** `commitDetails` 命令请求。 */
export interface CommitDetailsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly stash?: SourceControlJsonValue | null;
	/** 请求字段。 */
	readonly hasParents?: boolean | null;
}

/** `commitDetails` 命令结果。 */
export interface CommitDetailsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly avatar?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly codeReview?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly refresh?: SourceControlJsonValue;
}

/** `commitStaged` 命令请求。 */
/** `commitStaged` 命令请求。 */
export interface CommitStagedRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly message?: string | null;
	/** 请求字段。 */
	readonly amend?: boolean | null;
	/** 请求字段。 */
	readonly skipHooks?: boolean | null;
}

/** `commitStaged` 命令结果。 */
export interface CommitStagedResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly hash?: SourceControlJsonValue;
}

/** `compareCommits` 命令请求。 */
/** `compareCommits` 命令请求。 */
export interface CompareCommitsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly compareWithHash?: string | null;
	/** 请求字段。 */
	readonly fromHash?: string | null;
	/** 请求字段。 */
	readonly toHash?: string | null;
	/** 请求字段。 */
	readonly refresh?: boolean | null;
}

/** `compareCommits` 命令结果。 */
export interface CompareCommitsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly codeReview?: SourceControlJsonValue;
}

/** `conflictStages` 命令请求。 */
/** `conflictStages` 命令请求。 */
export interface ConflictStagesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly paths?: string[] | null;
}

/** `conflictStages` 命令结果。 */
export interface ConflictStagesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly path?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly stages?: SourceControlJsonValue[];
}

/** `createArchive` 命令请求。 */
/** `createArchive` 命令请求。 */
export interface CreateArchiveRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly ref?: string | null;
	/** 请求字段。 */
	readonly format?: string | null;
	/** 请求字段。 */
	readonly outputPath?: string | null;
}

/** `createArchive` 命令结果。 */
export interface CreateArchiveResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `createBranch` 命令请求。 */
/** `createBranch` 命令请求。 */
export interface CreateBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly checkout?: boolean | null;
	/** 请求字段。 */
	readonly force?: boolean | null;
}

/** `createBranch` 命令结果。 */
export interface CreateBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `createPullRequest` 命令请求。 */
/** `createPullRequest` 命令请求。 */
export interface CreatePullRequestRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly head?: string | null;
	/** 请求字段。 */
	readonly base?: string | null;
	/** 请求字段。 */
	readonly title?: string | null;
	/** 请求字段。 */
	readonly body?: string | null;
	/** 请求字段。 */
	readonly draft?: boolean | null;
}

/** `createPullRequest` 命令结果。 */
export interface CreatePullRequestResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly url?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly head?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly base?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly body?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly draft?: SourceControlJsonValue;
}

/** `debugInfo` 命令请求。 */
/** `debugInfo` 命令请求。 */
export interface DebugInfoRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `debugInfo` 命令结果。 */
export interface DebugInfoResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `deleteBranch` 命令请求。 */
/** `deleteBranch` 命令请求。 */
export interface DeleteBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly forceDelete?: boolean | null;
	/** 请求字段。 */
	readonly deleteOnRemotes?: string[] | null;
}

/** `deleteBranch` 命令结果。 */
export interface DeleteBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `deleteRemote` 命令请求。 */
/** `deleteRemote` 命令请求。 */
export interface DeleteRemoteRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly name?: string | null;
}

/** `deleteRemote` 命令结果。 */
export interface DeleteRemoteResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `deleteRemoteBranch` 命令请求。 */
/** `deleteRemoteBranch` 命令请求。 */
export interface DeleteRemoteBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly remote?: string | null;
}

/** `deleteRemoteBranch` 命令结果。 */
export interface DeleteRemoteBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `deleteTag` 命令请求。 */
/** `deleteTag` 命令请求。 */
export interface DeleteTagRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly tagName?: string | null;
	/** 请求字段。 */
	readonly deleteOnRemote?: string | null;
}

/** `deleteTag` 命令结果。 */
export interface DeleteTagResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `deleteUserDetails` 命令请求。 */
/** `deleteUserDetails` 命令请求。 */
export interface DeleteUserDetailsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly name?: boolean | null;
	/** 请求字段。 */
	readonly email?: boolean | null;
	/** 请求字段。 */
	readonly location?: string | null;
}

/** `deleteUserDetails` 命令结果。 */
export interface DeleteUserDetailsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `discardPaths` 命令请求。 */
/** `discardPaths` 命令请求。 */
export interface DiscardPathsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly paths?: string[] | null;
	/** 请求字段。 */
	readonly untracked?: boolean | null;
}

/** `discardPaths` 命令结果。 */
export interface DiscardPathsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `discoverRepositories` 命令请求。 */
/** `discoverRepositories` 命令请求。 */
export interface DiscoverRepositoriesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly maxDepth?: number | null;
	/** 请求字段。 */
	readonly knownRepos?: string[] | null;
	/** 请求字段。 */
	readonly shallow?: boolean | null;
	/** 请求字段。 */
	readonly fullScan?: boolean | null;
}

/** `discoverRepositories` 命令结果。 */
export interface DiscoverRepositoriesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly root?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly nodes?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly truncated?: boolean;
	/** 响应字段。 */
	readonly usedCache?: boolean;
}

/** `dropStash` 命令请求。 */
/** `dropStash` 命令请求。 */
export interface DropStashRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly selector?: string | null;
}

/** `dropStash` 命令结果。 */
export interface DropStashResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `editRemote` 命令请求。 */
/** `editRemote` 命令请求。 */
export interface EditRemoteRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly nameOld?: string | null;
	/** 请求字段。 */
	readonly nameNew?: string | null;
	/** 请求字段。 */
	readonly urlOld?: string | null;
	/** 请求字段。 */
	readonly urlNew?: string | null;
	/** 请求字段。 */
	readonly pushUrlOld?: string | null;
	/** 请求字段。 */
	readonly pushUrlNew?: string | null;
}

/** `editRemote` 命令结果。 */
export interface EditRemoteResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `editUserDetails` 命令请求。 */
/** `editUserDetails` 命令请求。 */
export interface EditUserDetailsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly name?: string | null;
	/** 请求字段。 */
	readonly email?: string | null;
	/** 请求字段。 */
	readonly location?: string | null;
	/** 请求字段。 */
	readonly deleteLocalName?: boolean | null;
	/** 请求字段。 */
	readonly deleteLocalEmail?: boolean | null;
}

/** `editUserDetails` 命令结果。 */
export interface EditUserDetailsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `enrichRepositories` 命令请求。 */
/** `enrichRepositories` 命令请求。 */
export interface EnrichRepositoriesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repos?: string[] | null;
}

/** `enrichRepositories` 命令结果。 */
export interface EnrichRepositoriesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly nodes?: SourceControlJsonValue[];
}

/** `exportRepoConfig` 命令请求。 */
/** `exportRepoConfig` 命令请求。 */
export interface ExportRepoConfigRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `exportRepoConfig` 命令结果。 */
export interface ExportRepoConfigResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly config?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly repoInfo?: SourceControlJsonValue;
}

/** `feedbackInfo` 命令请求。 */
/** `feedbackInfo` 命令请求。 */
export interface FeedbackInfoRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `feedbackInfo` 命令结果。 */
export interface FeedbackInfoResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly logDir?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly currentFile?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly files?: SourceControlJsonValue[];
}

/** `fetch` 命令请求。 */
/** `fetch` 命令请求。 */
export interface FetchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly name?: string | null;
	/** 请求字段。 */
	readonly prune?: boolean | null;
	/** 请求字段。 */
	readonly pruneTags?: boolean | null;
	/** 请求字段。 */
	readonly branch?: string | null;
	/** 请求字段。 */
	readonly cancelKey?: string | null;
}

/** `fetch` 命令结果。 */
export interface FetchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly changed?: boolean;
	/** 响应字段。 */
	readonly promise?: SourceControlJsonValue;
}

/** `fetchIntoLocalBranch` 命令请求。 */
/** `fetchIntoLocalBranch` 命令请求。 */
export interface FetchIntoLocalBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly remote?: string | null;
	/** 请求字段。 */
	readonly remoteBranch?: string | null;
	/** 请求字段。 */
	readonly localBranch?: string | null;
	/** 请求字段。 */
	readonly force?: boolean | null;
}

/** `fetchIntoLocalBranch` 命令结果。 */
export interface FetchIntoLocalBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `fileDiffContent` 命令请求。 */
/** `fileDiffContent` 命令请求。 */
export interface FileDiffContentRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly filePath?: string | null;
	/** 请求字段。 */
	readonly staged?: boolean | null;
	/** 请求字段。 */
	readonly baseHash?: string | null;
}

/** `fileDiffContent` 命令结果。 */
export interface FileDiffContentResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly path?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly oldText?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly newText?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly hunks?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly binary?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly conflict?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly conflictKind?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly conflictStages?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly hunkList?: SourceControlJsonValue;
}

/** `fileHunks` 命令请求。 */
/** `fileHunks` 命令请求。 */
export interface FileHunksRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly filePath?: string | null;
	/** 请求字段。 */
	readonly staged?: boolean | null;
}

/** `fileHunks` 命令结果。 */
export interface FileHunksResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly hunks?: SourceControlJsonValue[];
}

/** `ghAccount` 命令请求。 */
/** `ghAccount` 命令请求。 */
export interface GhAccountRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `ghAccount` 命令结果。 */
export interface GhAccountResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly account?: SourceControlJsonValue;
}

/** `ghCreateRepo` 命令请求。 */
/** `ghCreateRepo` 命令请求。 */
export interface GhCreateRepoRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly remote?: string | null;
	/** 请求字段。 */
	readonly name?: string | null;
	/** 请求字段。 */
	readonly owner?: string | null;
	/** 请求字段。 */
	readonly private?: boolean | null;
	/** 请求字段。 */
	readonly description?: string | null;
	/** 请求字段。 */
	readonly protocol?: string | null;
}

/** `ghCreateRepo` 命令结果。 */
export interface GhCreateRepoResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly url?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly name?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly owner?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly private?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly description?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly protocol?: SourceControlJsonValue;
}

/** `ghOwners` 命令请求。 */
/** `ghOwners` 命令请求。 */
export interface GhOwnersRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `ghOwners` 命令结果。 */
export interface GhOwnersResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly owners?: SourceControlJsonValue[];
}

/** `ghRepoInfo` 命令请求。 */
/** `ghRepoInfo` 命令请求。 */
export interface GhRepoInfoRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `ghRepoInfo` 命令结果。 */
export interface GhRepoInfoResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly info?: SourceControlJsonValue;
}

/** `hooksState` 命令请求。 */
/** `hooksState` 命令请求。 */
export interface HooksStateRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `hooksState` 命令结果。 */
export interface HooksStateResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly commit?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly push?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly directory?: SourceControlJsonValue;
}

/** `initRepository` 命令请求。 */
/** `initRepository` 命令请求。 */
export interface InitRepositoryRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `initRepository` 命令结果。 */
export interface InitRepositoryResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `initSubmodule` 命令请求。 */
/** `initSubmodule` 命令请求。 */
export interface InitSubmoduleRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly submodulePath?: string | null;
}

/** `initSubmodule` 命令结果。 */
export interface InitSubmoduleResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `invalidateCache` 命令请求。 */
/** `invalidateCache` 命令请求。 */
export interface InvalidateCacheRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `invalidateCache` 命令结果。 */
export interface InvalidateCacheResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `loadBranchBase` 命令请求。 */
/** `loadBranchBase` 命令请求。 */
export interface LoadBranchBaseRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `loadBranchBase` 命令结果。 */
export interface LoadBranchBaseResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `loadCommits` 命令请求。 */
/** `loadCommits` 命令请求。 */
export interface LoadCommitsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branches?: string[] | null;
	/** 请求字段。 */
	readonly skip?: number | null;
	/** 请求字段。 */
	readonly limit?: number | null;
	/** 请求字段。 */
	readonly showTags?: boolean | null;
	/** 请求字段。 */
	readonly showRemoteBranches?: boolean | null;
	/** 请求字段。 */
	readonly includeCommitsMentionedByReflogs?: boolean | null;
	/** 请求字段。 */
	readonly onlyFollowFirstParent?: boolean | null;
	/** 请求字段。 */
	readonly commitOrdering?: string | null;
	/** 请求字段。 */
	readonly showStashes?: boolean | null;
	/** 请求字段。 */
	readonly withRepoInfo?: boolean | null;
	/** 请求字段。 */
	readonly hideRemotes?: string[] | null;
	/** 请求字段。 */
	readonly remotes?: SourceControlJsonValue[] | null;
	/** 请求字段。 */
	readonly stashes?: SourceControlJsonValue[] | null;
	/** 请求字段。 */
	readonly resetScanBackoff?: boolean | null;
	/** 请求字段。 */
	readonly fresh?: boolean | null;
	/** 请求字段。 */
	readonly refreshId?: number | null;
}

/** `loadCommits` 命令结果。 */
export interface LoadCommitsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly resetScanBackoff?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly commits?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly head?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly branch?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly tags?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly moreCommitsAvailable?: boolean;
	/** 响应字段。 */
	readonly nextSkip?: number;
	/** 响应字段。 */
	readonly nextCursorHash?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly foreignBranches?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly repoInfo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly maxCommits?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly ordering?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly remotes?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly stashes?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly windowLimitReached?: boolean;
	/** 响应字段。 */
	readonly info?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly foreign?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly num?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly includeTags?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly includeRemotes?: SourceControlJsonValue;
}

/** `loadConfig` 命令请求。 */
/** `loadConfig` 命令请求。 */
export interface LoadConfigRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly remotes?: string[] | null;
}

/** `loadConfig` 命令结果。 */
export interface LoadConfigResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `loadRefs` 命令请求。 */
/** `loadRefs` 命令请求。 */
export interface LoadRefsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly showRemoteBranches?: boolean | null;
}

/** `loadRefs` 命令结果。 */
export interface LoadRefsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly refs?: SourceControlJsonValue[];
}

/** `loadRepoInfo` 命令请求。 */
/** `loadRepoInfo` 命令请求。 */
export interface LoadRepoInfoRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly showRemoteBranches?: boolean | null;
	/** 请求字段。 */
	readonly showStashes?: boolean | null;
	/** 请求字段。 */
	readonly hideRemotes?: string[] | null;
	/** 请求字段。 */
	readonly refreshId?: number | null;
}

/** `loadRepoInfo` 命令结果。 */
export interface LoadRepoInfoResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly refreshId?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly branches?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly head?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly remotes?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly stashes?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly isRepo?: boolean;
}

/** `loadRepoSync` 命令请求。 */
/** `loadRepoSync` 命令请求。 */
export interface LoadRepoSyncRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `loadRepoSync` 命令结果。 */
export interface LoadRepoSyncResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `loadReposSync` 命令请求。 */
/** `loadReposSync` 命令请求。 */
export interface LoadReposSyncRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repos?: string[] | null;
	/** 请求字段。 */
	readonly noCache?: boolean | null;
}

/** `loadReposSync` 命令结果。 */
export interface LoadReposSyncResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly results?: SourceControlJsonValue[];
}

/** `loadWorkingTreeSnapshot` 命令请求。 */
/** `loadWorkingTreeSnapshot` 命令请求。 */
export interface LoadWorkingTreeSnapshotRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly noCache?: boolean | null;
	/** 请求字段。 */
	readonly fresh?: boolean | null;
	/** 请求字段。 */
	readonly refreshId?: number | null;
}

/** `loadWorkingTreeSnapshot` 命令结果。 */
export interface LoadWorkingTreeSnapshotResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `localExcludeState` 命令请求。 */
/** `localExcludeState` 命令请求。 */
export interface LocalExcludeStateRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `localExcludeState` 命令结果。 */
export interface LocalExcludeStateResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly state?: SourceControlJsonValue;
}

/** `logEvent` 命令请求。 */
/** `logEvent` 命令请求。 */
export interface LogEventRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly entries?: SourceControlJsonValue[] | null;
}

/** `logEvent` 命令结果。 */
export interface LogEventResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly accepted?: boolean;
}

/** `merge` 命令请求。 */
/** `merge` 命令请求。 */
export interface MergeRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly obj?: string | null;
	/** 请求字段。 */
	readonly actionOn?: string | null;
	/** 请求字段。 */
	readonly createNewCommit?: boolean | null;
	/** 请求字段。 */
	readonly squash?: boolean | null;
	/** 请求字段。 */
	readonly noCommit?: boolean | null;
	/** 请求字段。 */
	readonly cancelKey?: string | null;
}

/** `merge` 命令结果。 */
export interface MergeResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `mergeContents` 命令请求。 */
/** `mergeContents` 命令请求。 */
export interface MergeContentsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly filePath?: string | null;
}

/** `mergeContents` 命令结果。 */
export interface MergeContentsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly base?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly ours?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly theirs?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly worktree?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly ranges?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly index?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly baseStart?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly baseLength?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly conflicting?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly oursChanged?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly theirsChanged?: SourceControlJsonValue;
}

/** `mergeIntoBranch` 命令请求。 */
/** `mergeIntoBranch` 命令请求。 */
export interface MergeIntoBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly message?: string | null;
	/** 请求字段。 */
	readonly mode?: string | null;
}

/** `mergeIntoBranch` 命令结果。 */
export interface MergeIntoBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly code?: number;
	/** 响应字段。 */
	readonly mergeMessage?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly conflicted?: boolean;
}

/** `mergeLegacyEntries` 命令请求。 */
/** `mergeLegacyEntries` 命令请求。 */
export interface MergeLegacyEntriesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly entries?: SourceControlJsonObject | null;
}

/** `mergeLegacyEntries` 命令结果。 */
export interface MergeLegacyEntriesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `popStash` 命令请求。 */
/** `popStash` 命令请求。 */
export interface PopStashRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly selector?: string | null;
	/** 请求字段。 */
	readonly reinstateIndex?: boolean | null;
}

/** `popStash` 命令结果。 */
export interface PopStashResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `pullBranch` 命令请求。 */
/** `pullBranch` 命令请求。 */
export interface PullBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly remote?: string | null;
	/** 请求字段。 */
	readonly createNewCommit?: boolean | null;
	/** 请求字段。 */
	readonly squash?: boolean | null;
}

/** `pullBranch` 命令结果。 */
export interface PullBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `pushBranch` 命令请求。 */
/** `pushBranch` 命令请求。 */
export interface PushBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly branchName?: string | null;
	/** 请求字段。 */
	readonly remotes?: string[] | null;
	/** 请求字段。 */
	readonly setUpstream?: boolean | null;
	/** 请求字段。 */
	readonly mode?: string | null;
	/** 请求字段。 */
	readonly skipHooks?: boolean | null;
}

/** `pushBranch` 命令结果。 */
export interface PushBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly willUpdateBranchConfig?: boolean;
	/** 响应字段。 */
	readonly errors?: SourceControlJsonValue[];
}

/** `pushStash` 命令请求。 */
/** `pushStash` 命令请求。 */
export interface PushStashRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly message?: string | null;
	/** 请求字段。 */
	readonly includeUntracked?: boolean | null;
}

/** `pushStash` 命令结果。 */
export interface PushStashResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `pushUpstream` 命令请求。 */
/** `pushUpstream` 命令请求。 */
export interface PushUpstreamRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly skipHooks?: boolean | null;
	/** 请求字段。 */
	readonly cancelKey?: string | null;
	/** 请求字段。 */
	readonly remote?: string | null;
	/** 请求字段。 */
	readonly branch?: string | null;
}

/** `pushUpstream` 命令结果。 */
export interface PushUpstreamResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly remote?: SourceControlJsonValue[];
	/** 响应字段。 */
	readonly branch?: SourceControlJsonValue;
}

/** `readDraft` 命令请求。 */
/** `readDraft` 命令请求。 */
export interface ReadDraftRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repoPath?: string | null;
}

/** `readDraft` 命令结果。 */
export interface ReadDraftResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly draft?: SourceControlJsonValue;
}

/** `readRepoLocations` 命令请求。 */
/** `readRepoLocations` 命令请求。 */
export interface ReadRepoLocationsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `readRepoLocations` 命令结果。 */
export interface ReadRepoLocationsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repos?: SourceControlJsonValue[];
}

/** `readState` 命令请求。 */
/** `readState` 命令请求。 */
export interface ReadStateRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `readState` 命令结果。 */
export interface ReadStateResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 全局设置。 */
	readonly settings?: SourceControlJsonObject | null;
	/** 面板布局。 */
	readonly layout?: PanelLayoutSnapshot | null;
	/** 引用筛选表：仓库键到「全部」或手选 id 列表。 */
	readonly refFilters?: RefFilterMap;
	/** 工作区根的聚合状态。 */
	readonly workspaces?: Record<string, WorkspaceStateSnapshot>;
}

/** `rebase` 命令请求。 */
/** `rebase` 命令请求。 */
export interface RebaseRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly obj?: string | null;
	/** 请求字段。 */
	readonly actionOn?: string | null;
	/** 请求字段。 */
	readonly ignoreDate?: boolean | null;
	/** 请求字段。 */
	readonly interactive?: boolean | null;
}

/** `rebase` 命令结果。 */
export interface RebaseResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `removeWorktree` 命令请求。 */
/** `removeWorktree` 命令请求。 */
export interface RemoveWorktreeRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly worktreePath?: string | null;
	/** 请求字段。 */
	readonly force?: boolean | null;
}

/** `removeWorktree` 命令结果。 */
export interface RemoveWorktreeResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `renameBranch` 命令请求。 */
/** `renameBranch` 命令请求。 */
export interface RenameBranchRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly oldName?: string | null;
	/** 请求字段。 */
	readonly newName?: string | null;
}

/** `renameBranch` 命令结果。 */
export interface RenameBranchResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `resetToCommit` 命令请求。 */
/** `resetToCommit` 命令请求。 */
export interface ResetToCommitRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commit?: string | null;
	/** 请求字段。 */
	readonly resetMode?: string | null;
}

/** `resetToCommit` 命令结果。 */
export interface ResetToCommitResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `resolveConflict` 命令请求。 */
/** `resolveConflict` 命令请求。 */
export interface ResolveConflictRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly paths?: string[] | null;
	/** 请求字段。 */
	readonly action?: string | null;
}

/** `resolveConflict` 命令结果。 */
export interface ResolveConflictResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `revertCommit` 命令请求。 */
/** `revertCommit` 命令请求。 */
export interface RevertCommitRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly commitHash?: string | null;
	/** 请求字段。 */
	readonly parentIndex?: number | null;
}

/** `revertCommit` 命令结果。 */
export interface RevertCommitResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
}

/** `setActiveWorkspaces` 命令请求。 */
/** `setActiveWorkspaces` 命令请求。 */
export interface SetActiveWorkspacesRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly roots?: string[] | null;
	/** 请求字段。 */
	readonly declaration?: number | null;
	/** 请求字段。 */
	readonly owner?: string | null;
}

/** `setActiveWorkspaces` 命令结果。 */
export interface SetActiveWorkspacesResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly sequence?: number;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly removed?: SourceControlJsonValue;
}

/** `sshStatus` 命令请求。 */
/** `sshStatus` 命令请求。 */
export interface SshStatusRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly host?: string | null;
	/** 请求字段。 */
	readonly refresh?: boolean | null;
	/** 请求字段。 */
	readonly sshUrl?: string | null;
}

/** `sshStatus` 命令结果。 */
export interface SshStatusResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly status?: SourceControlJsonValue;
}

/** `stagePaths` 命令请求。 */
/** `stagePaths` 命令请求。 */
export interface StagePathsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly paths?: string[] | null;
}

/** `stagePaths` 命令结果。 */
export interface StagePathsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `submitFeedback` 命令请求。 */
/** `submitFeedback` 命令请求。 */
export interface SubmitFeedbackRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly type?: string | null;
	/** 请求字段。 */
	readonly title?: string | null;
	/** 请求字段。 */
	readonly description?: string | null;
	/** 请求字段。 */
	readonly attachLogs?: boolean | null;
	/** 请求字段。 */
	readonly logFiles?: string[] | null;
	/** 请求字段。 */
	readonly disableRedaction?: boolean | null;
	/** 请求字段。 */
	readonly exemptions?: string[] | null;
	/** 请求字段。 */
	readonly pluginVersion?: string | null;
}

/** `submitFeedback` 命令结果。 */
export interface SubmitFeedbackResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly description?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly attachLogs?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly logFiles?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly disableRedaction?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly exemptions?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly pluginVersion?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly cwd?: SourceControlJsonValue;
}

/** `translateAvailable` 命令请求。 */
/** `translateAvailable` 命令请求。 */
export interface TranslateAvailableRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `translateAvailable` 命令结果。 */
export interface TranslateAvailableResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly available?: boolean;
}

/** `translateText` 命令请求。 */
/** `translateText` 命令请求。 */
export interface TranslateTextRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly text?: string | null;
	/** 请求字段。 */
	readonly targetLanguage?: string | null;
}

/** `translateText` 命令结果。 */
export interface TranslateTextResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 成功译文。 */
	readonly text?: string;
}

/** `unshallow` 命令请求。 */
/** `unshallow` 命令请求。 */
export interface UnshallowRequest {
	/** 仓库根路径。 */
	readonly repo: string;
}

/** `unshallow` 命令结果。 */
export interface UnshallowResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly shallowClone?: boolean;
}

/** `unstagePaths` 命令请求。 */
/** `unstagePaths` 命令请求。 */
export interface UnstagePathsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly paths?: string[] | null;
}

/** `unstagePaths` 命令结果。 */
export interface UnstagePathsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeLayout` 命令请求。 */
/** `writeLayout` 命令请求。 */
export interface WriteLayoutRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly layout?: SourceControlJsonValue | null;
}

/** `writeLayout` 命令结果。 */
export interface WriteLayoutResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeRefFilters` 命令请求。 */
/** `writeRefFilters` 命令请求。 */
export interface WriteRefFiltersRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly refFilters?: SourceControlJsonObject | null;
}

/** `writeRefFilters` 命令结果。 */
export interface WriteRefFiltersResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeRepoLocations` 命令请求。 */
/** `writeRepoLocations` 命令请求。 */
export interface WriteRepoLocationsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly repos?: SourceControlJsonValue[] | null;
}

/** `writeRepoLocations` 命令结果。 */
export interface WriteRepoLocationsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly path?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly name?: SourceControlJsonValue;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeSettings` 命令请求。 */
/** `writeSettings` 命令请求。 */
export interface WriteSettingsRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly settings?: SourceControlJsonObject | null;
}

/** `writeSettings` 命令结果。 */
export interface WriteSettingsResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** `writeWorkspace` 命令请求。 */
/** `writeWorkspace` 命令请求。 */
export interface WriteWorkspaceRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 请求字段。 */
	readonly cwd?: string | null;
	/** 请求字段。 */
	readonly selectedRepo?: SourceControlJsonValue | null;
	/** 请求字段。 */
	readonly expandedRepos?: string[] | null;
}

/** `writeWorkspace` 命令结果。 */
export interface WriteWorkspaceResult {
	/** 失败文本；成功为 null。 */
	readonly error?: string | null;
	/** 回投的命令名。 */
	readonly command?: string;
	/** 响应字段。 */
	readonly repo?: SourceControlJsonValue;
}

/** AI 提交信息生成请求。 */
/** `aiCommitGenerate` 命令请求。 */
export interface AiCommitGenerateRequest {
	/** 仓库根路径。 */
	readonly repo: string;
	/** 模型供应方 id；空串时使用会话默认模型。 */
	readonly provider: string;
	/** 模型 id；空串时使用会话默认模型。 */
	readonly model: string;
	/** 是否修补上一次提交。 */
	readonly amend: boolean;
	/** 附加规则。 */
	readonly rules: string;
	/** 提交信息语言标签。 */
	readonly language: string;
}

/** AI 提交信息流的统计帧。 */
export interface AiCommitStats {
	/** 每秒输出 token 数。 */
	readonly tps: number;
	/** 解码时长，含单位。 */
	readonly elapsed: string;
	/** 首 token 延迟，含单位。 */
	readonly ttft: string;
	/** 输入 token 数。 */
	readonly inputTokens: number;
	/** 输出 token 数。 */
	readonly outputTokens: number;
	/** 缓存读取 token 数。 */
	readonly cacheReadTokens: number;
	/** 缓存写入 token 数。 */
	readonly cacheWriteTokens: number;
	/** 生成请求实际使用的 `provider/model`。 */
	readonly model: string;
}

/** AI 提交信息流的一个事件。 */
export type AiCommitFrame =
	| { readonly type: 'warning'; readonly message: string }
	| { readonly type: 'chunk'; readonly text: string }
	| { readonly type: 'error'; readonly message: string }
	| { readonly type: 'stats'; readonly stats: AiCommitStats }
	| { readonly type: 'done' };

/** AI 模型目录中的一个供应方。 */
export interface AiModelProvider {
	/** 供应方 id。 */
	readonly id: string;
	/** 展示名。 */
	readonly name: string;
}

/** 默认模型选择。 */
export interface AiModelFallback {
	/** 供应方 id。 */
	readonly provider: string;
	/** 模型 id。 */
	readonly model: string;
}

/** AI 模型目录与默认模型选择。 */
export interface AiModelsResult {
	/** 可用的供应方。 */
	readonly providers: AiModelProvider[];
	/** 每个供应方下的模型 id。 */
	readonly modelsByProvider: Record<string, string[]>;
	/** 默认模型选择；未配置时为 null。 */
	readonly fallback: AiModelFallback | null;
	/** 未配置专用模型时默认模式将使用的辅助模型路由；回退会话模型时为 null。 */
	readonly defaultMode: AiModelFallback | null;
}
