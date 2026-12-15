/**
 * Typert Remote 服务：把源代码管理的各条命令与 AI 提交信息流暴露给 Client。
 *
 * 每条命令有独立的强类型 @Remote 方法；业务实现仍由本地命令分派与 AI 提交信息模块承担。
 */
import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { AiCommitDeps } from './ai-deps.js';
import { collectAiModels, generateAiCommit, handleApi } from './routes.js';
import type {
	AiCommitFrame,
	AiCommitGenerateRequest,
	AiModelsResult,
	AbortOperationRequest,
	AbortOperationResult,
	AddRemoteRequest,
	AddRemoteResult,
	AddSafeDirectoryRequest,
	AddSafeDirectoryResult,
	AddTagRequest,
	AddTagResult,
	AddToGitignoreRequest,
	AddToGitignoreResult,
	AddToLocalExcludeRequest,
	AddToLocalExcludeResult,
	ApplyHunkRequest,
	ApplyHunkResult,
	ApplyMergeRequest,
	ApplyMergeResult,
	ApplyStashRequest,
	ApplyStashResult,
	BranchFromStashRequest,
	BranchFromStashResult,
	BranchesContainingRequest,
	BranchesContainingResult,
	CancelOperationRequest,
	CancelOperationResult,
	CheckoutBranchRequest,
	CheckoutBranchResult,
	CheckoutCommitRequest,
	CheckoutCommitResult,
	CherrypickCommitRequest,
	CherrypickCommitResult,
	CleanUntrackedFilesRequest,
	CleanUntrackedFilesResult,
	ClearDraftRequest,
	ClearDraftResult,
	CommitDetailsRequest,
	CommitDetailsResult,
	CommitStagedRequest,
	CommitStagedResult,
	CompareCommitsRequest,
	CompareCommitsResult,
	ConflictStagesRequest,
	ConflictStagesResult,
	CreateArchiveRequest,
	CreateArchiveResult,
	CreateBranchRequest,
	CreateBranchResult,
	CreatePullRequestRequest,
	CreatePullRequestResult,
	DebugInfoRequest,
	DebugInfoResult,
	DeleteBranchRequest,
	DeleteBranchResult,
	DeleteRemoteRequest,
	DeleteRemoteResult,
	DeleteRemoteBranchRequest,
	DeleteRemoteBranchResult,
	DeleteTagRequest,
	DeleteTagResult,
	DeleteUserDetailsRequest,
	DeleteUserDetailsResult,
	DiscardPathsRequest,
	DiscardPathsResult,
	DiscoverRepositoriesRequest,
	DiscoverRepositoriesResult,
	DropStashRequest,
	DropStashResult,
	EditRemoteRequest,
	EditRemoteResult,
	EditUserDetailsRequest,
	EditUserDetailsResult,
	EnrichRepositoriesRequest,
	EnrichRepositoriesResult,
	ExportRepoConfigRequest,
	ExportRepoConfigResult,
	FeedbackInfoRequest,
	FeedbackInfoResult,
	FetchRequest,
	FetchResult,
	FetchIntoLocalBranchRequest,
	FetchIntoLocalBranchResult,
	FileDiffContentRequest,
	FileDiffContentResult,
	FileHunksRequest,
	FileHunksResult,
	GhAccountRequest,
	GhAccountResult,
	GhCreateRepoRequest,
	GhCreateRepoResult,
	GhOwnersRequest,
	GhOwnersResult,
	GhRepoInfoRequest,
	GhRepoInfoResult,
	HooksStateRequest,
	HooksStateResult,
	InitRepositoryRequest,
	InitRepositoryResult,
	InitSubmoduleRequest,
	InitSubmoduleResult,
	InvalidateCacheRequest,
	InvalidateCacheResult,
	LoadBranchBaseRequest,
	LoadBranchBaseResult,
	LoadCommitsRequest,
	LoadCommitsResult,
	LoadConfigRequest,
	LoadConfigResult,
	LoadRefsRequest,
	LoadRefsResult,
	LoadRepoInfoRequest,
	LoadRepoInfoResult,
	LoadRepoSyncRequest,
	LoadRepoSyncResult,
	LoadReposSyncRequest,
	LoadReposSyncResult,
	LoadWorkingTreeSnapshotRequest,
	LoadWorkingTreeSnapshotResult,
	LocalExcludeStateRequest,
	LocalExcludeStateResult,
	LogEventRequest,
	LogEventResult,
	MergeRequest,
	MergeResult,
	MergeContentsRequest,
	MergeContentsResult,
	MergeIntoBranchRequest,
	MergeIntoBranchResult,
	MergeLegacyEntriesRequest,
	MergeLegacyEntriesResult,
	PopStashRequest,
	PopStashResult,
	PullBranchRequest,
	PullBranchResult,
	PushBranchRequest,
	PushBranchResult,
	PushStashRequest,
	PushStashResult,
	PushUpstreamRequest,
	PushUpstreamResult,
	ReadDraftRequest,
	ReadDraftResult,
	ReadRepoLocationsRequest,
	ReadRepoLocationsResult,
	ReadStateRequest,
	ReadStateResult,
	RebaseRequest,
	RebaseResult,
	RemoveWorktreeRequest,
	RemoveWorktreeResult,
	RenameBranchRequest,
	RenameBranchResult,
	ResetToCommitRequest,
	ResetToCommitResult,
	ResolveConflictRequest,
	ResolveConflictResult,
	RevertCommitRequest,
	RevertCommitResult,
	SetActiveWorkspacesRequest,
	SetActiveWorkspacesResult,
	SshStatusRequest,
	SshStatusResult,
	StagePathsRequest,
	StagePathsResult,
	SubmitFeedbackRequest,
	SubmitFeedbackResult,
	TranslateAvailableRequest,
	TranslateAvailableResult,
	TranslateTextRequest,
	TranslateTextResult,
	UnshallowRequest,
	UnshallowResult,
	UnstagePathsRequest,
	UnstagePathsResult,
	WriteLayoutRequest,
	WriteLayoutResult,
	WriteDraftRequest,
	WriteDraftResult,
	WriteRefFiltersRequest,
	WriteRefFiltersResult,
	WriteRepoLocationsRequest,
	WriteRepoLocationsResult,
	WriteSettingsRequest,
	WriteSettingsResult,
	WriteWorkspaceRequest,
	WriteWorkspaceResult,
} from '../remote-types.js';

declare module '@deepseek-ai/cordis' {
	interface Context {
		/** 源代码管理 Remote 服务。 */
		sourceControl: SourceControlRemote;
	}
}

/** 向 Client 暴露源代码管理能力的 Host 服务。 */
export class SourceControlRemote extends TypertRemoteService {
	/**
	 * @param ctx - 所属 Host 上下文。
	 * @param aiDeps - AI 与翻译依赖面。
	 */
	constructor(ctx: Context, private readonly aiDeps: AiCommitDeps) {
		super(ctx, 'sourceControl', { namespace: 'sourceControl' });
	}

	/**
	 * 执行一条类型化命令并规范化返回的 JSON 载荷。
	 *
	 * @param command - 命令名。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	private async runCommand<T>(command: string, request: object, signal: AbortSignal): Promise<T> {
		signal.throwIfAborted();
		const payload = await handleApi(command, request, signal, this.aiDeps);
		return JSON.parse(JSON.stringify(payload)) as T;
	}

	/**
	 * `abortOperation` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('abortOperation')
	abortOperation(request: AbortOperationRequest, signal: AbortSignal): Promise<AbortOperationResult> {
		return this.runCommand<AbortOperationResult>('abortOperation', request, signal);
	}

	/**
	 * `addRemote` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('addRemote')
	addRemote(request: AddRemoteRequest, signal: AbortSignal): Promise<AddRemoteResult> {
		return this.runCommand<AddRemoteResult>('addRemote', request, signal);
	}

	/**
	 * `addSafeDirectory` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('addSafeDirectory')
	addSafeDirectory(request: AddSafeDirectoryRequest, signal: AbortSignal): Promise<AddSafeDirectoryResult> {
		return this.runCommand<AddSafeDirectoryResult>('addSafeDirectory', request, signal);
	}

	/**
	 * `addTag` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('addTag')
	addTag(request: AddTagRequest, signal: AbortSignal): Promise<AddTagResult> {
		return this.runCommand<AddTagResult>('addTag', request, signal);
	}

	/**
	 * `addToGitignore` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('addToGitignore')
	addToGitignore(request: AddToGitignoreRequest, signal: AbortSignal): Promise<AddToGitignoreResult> {
		return this.runCommand<AddToGitignoreResult>('addToGitignore', request, signal);
	}

	/**
	 * `addToLocalExclude` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('addToLocalExclude')
	addToLocalExclude(request: AddToLocalExcludeRequest, signal: AbortSignal): Promise<AddToLocalExcludeResult> {
		return this.runCommand<AddToLocalExcludeResult>('addToLocalExclude', request, signal);
	}

	/**
	 * `applyHunk` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('applyHunk')
	applyHunk(request: ApplyHunkRequest, signal: AbortSignal): Promise<ApplyHunkResult> {
		return this.runCommand<ApplyHunkResult>('applyHunk', request, signal);
	}

	/**
	 * `applyMerge` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('applyMerge')
	applyMerge(request: ApplyMergeRequest, signal: AbortSignal): Promise<ApplyMergeResult> {
		return this.runCommand<ApplyMergeResult>('applyMerge', request, signal);
	}

	/**
	 * `applyStash` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('applyStash')
	applyStash(request: ApplyStashRequest, signal: AbortSignal): Promise<ApplyStashResult> {
		return this.runCommand<ApplyStashResult>('applyStash', request, signal);
	}

	/**
	 * `branchFromStash` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('branchFromStash')
	branchFromStash(request: BranchFromStashRequest, signal: AbortSignal): Promise<BranchFromStashResult> {
		return this.runCommand<BranchFromStashResult>('branchFromStash', request, signal);
	}

	/**
	 * `branchesContaining` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('branchesContaining')
	branchesContaining(request: BranchesContainingRequest, signal: AbortSignal): Promise<BranchesContainingResult> {
		return this.runCommand<BranchesContainingResult>('branchesContaining', request, signal);
	}

	/**
	 * `cancelOperation` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('cancelOperation')
	cancelOperation(request: CancelOperationRequest, signal: AbortSignal): Promise<CancelOperationResult> {
		return this.runCommand<CancelOperationResult>('cancelOperation', request, signal);
	}

	/**
	 * `checkoutBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('checkoutBranch')
	checkoutBranch(request: CheckoutBranchRequest, signal: AbortSignal): Promise<CheckoutBranchResult> {
		return this.runCommand<CheckoutBranchResult>('checkoutBranch', request, signal);
	}

	/**
	 * `checkoutCommit` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('checkoutCommit')
	checkoutCommit(request: CheckoutCommitRequest, signal: AbortSignal): Promise<CheckoutCommitResult> {
		return this.runCommand<CheckoutCommitResult>('checkoutCommit', request, signal);
	}

	/**
	 * `cherrypickCommit` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('cherrypickCommit')
	cherrypickCommit(request: CherrypickCommitRequest, signal: AbortSignal): Promise<CherrypickCommitResult> {
		return this.runCommand<CherrypickCommitResult>('cherrypickCommit', request, signal);
	}

	/**
	 * `cleanUntrackedFiles` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('cleanUntrackedFiles')
	cleanUntrackedFiles(request: CleanUntrackedFilesRequest, signal: AbortSignal): Promise<CleanUntrackedFilesResult> {
		return this.runCommand<CleanUntrackedFilesResult>('cleanUntrackedFiles', request, signal);
	}

	/**
	 * `clearDraft` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('clearDraft')
	clearDraft(request: ClearDraftRequest, signal: AbortSignal): Promise<ClearDraftResult> {
		return this.runCommand<ClearDraftResult>('clearDraft', request, signal);
	}

	/**
	 * `writeDraft` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeDraft')
	writeDraft(request: WriteDraftRequest, signal: AbortSignal): Promise<WriteDraftResult> {
		return this.runCommand<WriteDraftResult>('writeDraft', request, signal);
	}

	/**
	 * `commitDetails` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('commitDetails')
	commitDetails(request: CommitDetailsRequest, signal: AbortSignal): Promise<CommitDetailsResult> {
		return this.runCommand<CommitDetailsResult>('commitDetails', request, signal);
	}

	/**
	 * `commitStaged` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('commitStaged')
	commitStaged(request: CommitStagedRequest, signal: AbortSignal): Promise<CommitStagedResult> {
		return this.runCommand<CommitStagedResult>('commitStaged', request, signal);
	}

	/**
	 * `compareCommits` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('compareCommits')
	compareCommits(request: CompareCommitsRequest, signal: AbortSignal): Promise<CompareCommitsResult> {
		return this.runCommand<CompareCommitsResult>('compareCommits', request, signal);
	}

	/**
	 * `conflictStages` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('conflictStages')
	conflictStages(request: ConflictStagesRequest, signal: AbortSignal): Promise<ConflictStagesResult> {
		return this.runCommand<ConflictStagesResult>('conflictStages', request, signal);
	}

	/**
	 * `createArchive` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('createArchive')
	createArchive(request: CreateArchiveRequest, signal: AbortSignal): Promise<CreateArchiveResult> {
		return this.runCommand<CreateArchiveResult>('createArchive', request, signal);
	}

	/**
	 * `createBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('createBranch')
	createBranch(request: CreateBranchRequest, signal: AbortSignal): Promise<CreateBranchResult> {
		return this.runCommand<CreateBranchResult>('createBranch', request, signal);
	}

	/**
	 * `createPullRequest` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('createPullRequest')
	createPullRequest(request: CreatePullRequestRequest, signal: AbortSignal): Promise<CreatePullRequestResult> {
		return this.runCommand<CreatePullRequestResult>('createPullRequest', request, signal);
	}

	/**
	 * `debugInfo` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('debugInfo')
	debugInfo(request: DebugInfoRequest, signal: AbortSignal): Promise<DebugInfoResult> {
		return this.runCommand<DebugInfoResult>('debugInfo', request, signal);
	}

	/**
	 * `deleteBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('deleteBranch')
	deleteBranch(request: DeleteBranchRequest, signal: AbortSignal): Promise<DeleteBranchResult> {
		return this.runCommand<DeleteBranchResult>('deleteBranch', request, signal);
	}

	/**
	 * `deleteRemote` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('deleteRemote')
	deleteRemote(request: DeleteRemoteRequest, signal: AbortSignal): Promise<DeleteRemoteResult> {
		return this.runCommand<DeleteRemoteResult>('deleteRemote', request, signal);
	}

	/**
	 * `deleteRemoteBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('deleteRemoteBranch')
	deleteRemoteBranch(request: DeleteRemoteBranchRequest, signal: AbortSignal): Promise<DeleteRemoteBranchResult> {
		return this.runCommand<DeleteRemoteBranchResult>('deleteRemoteBranch', request, signal);
	}

	/**
	 * `deleteTag` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('deleteTag')
	deleteTag(request: DeleteTagRequest, signal: AbortSignal): Promise<DeleteTagResult> {
		return this.runCommand<DeleteTagResult>('deleteTag', request, signal);
	}

	/**
	 * `deleteUserDetails` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('deleteUserDetails')
	deleteUserDetails(request: DeleteUserDetailsRequest, signal: AbortSignal): Promise<DeleteUserDetailsResult> {
		return this.runCommand<DeleteUserDetailsResult>('deleteUserDetails', request, signal);
	}

	/**
	 * `discardPaths` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('discardPaths')
	discardPaths(request: DiscardPathsRequest, signal: AbortSignal): Promise<DiscardPathsResult> {
		return this.runCommand<DiscardPathsResult>('discardPaths', request, signal);
	}

	/**
	 * `discoverRepositories` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('discoverRepositories')
	discoverRepositories(request: DiscoverRepositoriesRequest, signal: AbortSignal): Promise<DiscoverRepositoriesResult> {
		return this.runCommand<DiscoverRepositoriesResult>('discoverRepositories', request, signal);
	}

	/**
	 * `dropStash` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('dropStash')
	dropStash(request: DropStashRequest, signal: AbortSignal): Promise<DropStashResult> {
		return this.runCommand<DropStashResult>('dropStash', request, signal);
	}

	/**
	 * `editRemote` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('editRemote')
	editRemote(request: EditRemoteRequest, signal: AbortSignal): Promise<EditRemoteResult> {
		return this.runCommand<EditRemoteResult>('editRemote', request, signal);
	}

	/**
	 * `editUserDetails` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('editUserDetails')
	editUserDetails(request: EditUserDetailsRequest, signal: AbortSignal): Promise<EditUserDetailsResult> {
		return this.runCommand<EditUserDetailsResult>('editUserDetails', request, signal);
	}

	/**
	 * `enrichRepositories` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('enrichRepositories')
	enrichRepositories(request: EnrichRepositoriesRequest, signal: AbortSignal): Promise<EnrichRepositoriesResult> {
		return this.runCommand<EnrichRepositoriesResult>('enrichRepositories', request, signal);
	}

	/**
	 * `exportRepoConfig` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('exportRepoConfig')
	exportRepoConfig(request: ExportRepoConfigRequest, signal: AbortSignal): Promise<ExportRepoConfigResult> {
		return this.runCommand<ExportRepoConfigResult>('exportRepoConfig', request, signal);
	}

	/**
	 * `feedbackInfo` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('feedbackInfo')
	feedbackInfo(request: FeedbackInfoRequest, signal: AbortSignal): Promise<FeedbackInfoResult> {
		return this.runCommand<FeedbackInfoResult>('feedbackInfo', request, signal);
	}

	/**
	 * `fetch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('fetch')
	fetch(request: FetchRequest, signal: AbortSignal): Promise<FetchResult> {
		return this.runCommand<FetchResult>('fetch', request, signal);
	}

	/**
	 * `fetchIntoLocalBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('fetchIntoLocalBranch')
	fetchIntoLocalBranch(request: FetchIntoLocalBranchRequest, signal: AbortSignal): Promise<FetchIntoLocalBranchResult> {
		return this.runCommand<FetchIntoLocalBranchResult>('fetchIntoLocalBranch', request, signal);
	}

	/**
	 * `fileDiffContent` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('fileDiffContent')
	fileDiffContent(request: FileDiffContentRequest, signal: AbortSignal): Promise<FileDiffContentResult> {
		return this.runCommand<FileDiffContentResult>('fileDiffContent', request, signal);
	}

	/**
	 * `fileHunks` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('fileHunks')
	fileHunks(request: FileHunksRequest, signal: AbortSignal): Promise<FileHunksResult> {
		return this.runCommand<FileHunksResult>('fileHunks', request, signal);
	}

	/**
	 * `ghAccount` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('ghAccount')
	ghAccount(request: GhAccountRequest, signal: AbortSignal): Promise<GhAccountResult> {
		return this.runCommand<GhAccountResult>('ghAccount', request, signal);
	}

	/**
	 * `ghCreateRepo` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('ghCreateRepo')
	ghCreateRepo(request: GhCreateRepoRequest, signal: AbortSignal): Promise<GhCreateRepoResult> {
		return this.runCommand<GhCreateRepoResult>('ghCreateRepo', request, signal);
	}

	/**
	 * `ghOwners` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('ghOwners')
	ghOwners(request: GhOwnersRequest, signal: AbortSignal): Promise<GhOwnersResult> {
		return this.runCommand<GhOwnersResult>('ghOwners', request, signal);
	}

	/**
	 * `ghRepoInfo` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('ghRepoInfo')
	ghRepoInfo(request: GhRepoInfoRequest, signal: AbortSignal): Promise<GhRepoInfoResult> {
		return this.runCommand<GhRepoInfoResult>('ghRepoInfo', request, signal);
	}

	/**
	 * `hooksState` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('hooksState')
	hooksState(request: HooksStateRequest, signal: AbortSignal): Promise<HooksStateResult> {
		return this.runCommand<HooksStateResult>('hooksState', request, signal);
	}

	/**
	 * `initRepository` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('initRepository')
	initRepository(request: InitRepositoryRequest, signal: AbortSignal): Promise<InitRepositoryResult> {
		return this.runCommand<InitRepositoryResult>('initRepository', request, signal);
	}

	/**
	 * `initSubmodule` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('initSubmodule')
	initSubmodule(request: InitSubmoduleRequest, signal: AbortSignal): Promise<InitSubmoduleResult> {
		return this.runCommand<InitSubmoduleResult>('initSubmodule', request, signal);
	}

	/**
	 * `invalidateCache` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('invalidateCache')
	invalidateCache(request: InvalidateCacheRequest, signal: AbortSignal): Promise<InvalidateCacheResult> {
		return this.runCommand<InvalidateCacheResult>('invalidateCache', request, signal);
	}

	/**
	 * `loadBranchBase` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadBranchBase')
	loadBranchBase(request: LoadBranchBaseRequest, signal: AbortSignal): Promise<LoadBranchBaseResult> {
		return this.runCommand<LoadBranchBaseResult>('loadBranchBase', request, signal);
	}

	/**
	 * `loadCommits` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadCommits')
	loadCommits(request: LoadCommitsRequest, signal: AbortSignal): Promise<LoadCommitsResult> {
		return this.runCommand<LoadCommitsResult>('loadCommits', request, signal);
	}

	/**
	 * `loadConfig` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadConfig')
	loadConfig(request: LoadConfigRequest, signal: AbortSignal): Promise<LoadConfigResult> {
		return this.runCommand<LoadConfigResult>('loadConfig', request, signal);
	}

	/**
	 * `loadRefs` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadRefs')
	loadRefs(request: LoadRefsRequest, signal: AbortSignal): Promise<LoadRefsResult> {
		return this.runCommand<LoadRefsResult>('loadRefs', request, signal);
	}

	/**
	 * `loadRepoInfo` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadRepoInfo')
	loadRepoInfo(request: LoadRepoInfoRequest, signal: AbortSignal): Promise<LoadRepoInfoResult> {
		return this.runCommand<LoadRepoInfoResult>('loadRepoInfo', request, signal);
	}

	/**
	 * `loadRepoSync` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadRepoSync')
	loadRepoSync(request: LoadRepoSyncRequest, signal: AbortSignal): Promise<LoadRepoSyncResult> {
		return this.runCommand<LoadRepoSyncResult>('loadRepoSync', request, signal);
	}

	/**
	 * `loadReposSync` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadReposSync')
	loadReposSync(request: LoadReposSyncRequest, signal: AbortSignal): Promise<LoadReposSyncResult> {
		return this.runCommand<LoadReposSyncResult>('loadReposSync', request, signal);
	}

	/**
	 * `loadWorkingTreeSnapshot` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('loadWorkingTreeSnapshot')
	loadWorkingTreeSnapshot(request: LoadWorkingTreeSnapshotRequest, signal: AbortSignal): Promise<LoadWorkingTreeSnapshotResult> {
		return this.runCommand<LoadWorkingTreeSnapshotResult>('loadWorkingTreeSnapshot', request, signal);
	}

	/**
	 * `localExcludeState` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('localExcludeState')
	localExcludeState(request: LocalExcludeStateRequest, signal: AbortSignal): Promise<LocalExcludeStateResult> {
		return this.runCommand<LocalExcludeStateResult>('localExcludeState', request, signal);
	}

	/**
	 * `logEvent` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('logEvent')
	logEvent(request: LogEventRequest, signal: AbortSignal): Promise<LogEventResult> {
		return this.runCommand<LogEventResult>('logEvent', request, signal);
	}

	/**
	 * `merge` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('merge')
	merge(request: MergeRequest, signal: AbortSignal): Promise<MergeResult> {
		return this.runCommand<MergeResult>('merge', request, signal);
	}

	/**
	 * `mergeContents` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('mergeContents')
	mergeContents(request: MergeContentsRequest, signal: AbortSignal): Promise<MergeContentsResult> {
		return this.runCommand<MergeContentsResult>('mergeContents', request, signal);
	}

	/**
	 * `mergeIntoBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('mergeIntoBranch')
	mergeIntoBranch(request: MergeIntoBranchRequest, signal: AbortSignal): Promise<MergeIntoBranchResult> {
		return this.runCommand<MergeIntoBranchResult>('mergeIntoBranch', request, signal);
	}

	/**
	 * `mergeLegacyEntries` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('mergeLegacyEntries')
	mergeLegacyEntries(request: MergeLegacyEntriesRequest, signal: AbortSignal): Promise<MergeLegacyEntriesResult> {
		return this.runCommand<MergeLegacyEntriesResult>('mergeLegacyEntries', request, signal);
	}

	/**
	 * `popStash` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('popStash')
	popStash(request: PopStashRequest, signal: AbortSignal): Promise<PopStashResult> {
		return this.runCommand<PopStashResult>('popStash', request, signal);
	}

	/**
	 * `pullBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('pullBranch')
	pullBranch(request: PullBranchRequest, signal: AbortSignal): Promise<PullBranchResult> {
		return this.runCommand<PullBranchResult>('pullBranch', request, signal);
	}

	/**
	 * `pushBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('pushBranch')
	pushBranch(request: PushBranchRequest, signal: AbortSignal): Promise<PushBranchResult> {
		return this.runCommand<PushBranchResult>('pushBranch', request, signal);
	}

	/**
	 * `pushStash` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('pushStash')
	pushStash(request: PushStashRequest, signal: AbortSignal): Promise<PushStashResult> {
		return this.runCommand<PushStashResult>('pushStash', request, signal);
	}

	/**
	 * `pushUpstream` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('pushUpstream')
	pushUpstream(request: PushUpstreamRequest, signal: AbortSignal): Promise<PushUpstreamResult> {
		return this.runCommand<PushUpstreamResult>('pushUpstream', request, signal);
	}

	/**
	 * `readDraft` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('readDraft')
	readDraft(request: ReadDraftRequest, signal: AbortSignal): Promise<ReadDraftResult> {
		return this.runCommand<ReadDraftResult>('readDraft', request, signal);
	}

	/**
	 * `readRepoLocations` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('readRepoLocations')
	readRepoLocations(request: ReadRepoLocationsRequest, signal: AbortSignal): Promise<ReadRepoLocationsResult> {
		return this.runCommand<ReadRepoLocationsResult>('readRepoLocations', request, signal);
	}

	/**
	 * `readState` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('readState')
	readState(request: ReadStateRequest, signal: AbortSignal): Promise<ReadStateResult> {
		return this.runCommand<ReadStateResult>('readState', request, signal);
	}

	/**
	 * `rebase` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('rebase')
	rebase(request: RebaseRequest, signal: AbortSignal): Promise<RebaseResult> {
		return this.runCommand<RebaseResult>('rebase', request, signal);
	}

	/**
	 * `removeWorktree` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('removeWorktree')
	removeWorktree(request: RemoveWorktreeRequest, signal: AbortSignal): Promise<RemoveWorktreeResult> {
		return this.runCommand<RemoveWorktreeResult>('removeWorktree', request, signal);
	}

	/**
	 * `renameBranch` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('renameBranch')
	renameBranch(request: RenameBranchRequest, signal: AbortSignal): Promise<RenameBranchResult> {
		return this.runCommand<RenameBranchResult>('renameBranch', request, signal);
	}

	/**
	 * `resetToCommit` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('resetToCommit')
	resetToCommit(request: ResetToCommitRequest, signal: AbortSignal): Promise<ResetToCommitResult> {
		return this.runCommand<ResetToCommitResult>('resetToCommit', request, signal);
	}

	/**
	 * `resolveConflict` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('resolveConflict')
	resolveConflict(request: ResolveConflictRequest, signal: AbortSignal): Promise<ResolveConflictResult> {
		return this.runCommand<ResolveConflictResult>('resolveConflict', request, signal);
	}

	/**
	 * `revertCommit` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('revertCommit')
	revertCommit(request: RevertCommitRequest, signal: AbortSignal): Promise<RevertCommitResult> {
		return this.runCommand<RevertCommitResult>('revertCommit', request, signal);
	}

	/**
	 * `setActiveWorkspaces` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('setActiveWorkspaces')
	setActiveWorkspaces(request: SetActiveWorkspacesRequest, signal: AbortSignal): Promise<SetActiveWorkspacesResult> {
		return this.runCommand<SetActiveWorkspacesResult>('setActiveWorkspaces', request, signal);
	}

	/**
	 * `sshStatus` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('sshStatus')
	sshStatus(request: SshStatusRequest, signal: AbortSignal): Promise<SshStatusResult> {
		return this.runCommand<SshStatusResult>('sshStatus', request, signal);
	}

	/**
	 * `stagePaths` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('stagePaths')
	stagePaths(request: StagePathsRequest, signal: AbortSignal): Promise<StagePathsResult> {
		return this.runCommand<StagePathsResult>('stagePaths', request, signal);
	}

	/**
	 * `submitFeedback` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('submitFeedback')
	submitFeedback(request: SubmitFeedbackRequest, signal: AbortSignal): Promise<SubmitFeedbackResult> {
		return this.runCommand<SubmitFeedbackResult>('submitFeedback', request, signal);
	}

	/**
	 * `translateAvailable` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('translateAvailable')
	translateAvailable(request: TranslateAvailableRequest, signal: AbortSignal): Promise<TranslateAvailableResult> {
		return this.runCommand<TranslateAvailableResult>('translateAvailable', request, signal);
	}

	/**
	 * `translateText` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('translateText')
	translateText(request: TranslateTextRequest, signal: AbortSignal): Promise<TranslateTextResult> {
		return this.runCommand<TranslateTextResult>('translateText', request, signal);
	}

	/**
	 * `unshallow` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('unshallow')
	unshallow(request: UnshallowRequest, signal: AbortSignal): Promise<UnshallowResult> {
		return this.runCommand<UnshallowResult>('unshallow', request, signal);
	}

	/**
	 * `unstagePaths` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('unstagePaths')
	unstagePaths(request: UnstagePathsRequest, signal: AbortSignal): Promise<UnstagePathsResult> {
		return this.runCommand<UnstagePathsResult>('unstagePaths', request, signal);
	}

	/**
	 * `writeLayout` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeLayout')
	writeLayout(request: WriteLayoutRequest, signal: AbortSignal): Promise<WriteLayoutResult> {
		return this.runCommand<WriteLayoutResult>('writeLayout', request, signal);
	}

	/**
	 * `writeRefFilters` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeRefFilters')
	writeRefFilters(request: WriteRefFiltersRequest, signal: AbortSignal): Promise<WriteRefFiltersResult> {
		return this.runCommand<WriteRefFiltersResult>('writeRefFilters', request, signal);
	}

	/**
	 * `writeRepoLocations` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeRepoLocations')
	writeRepoLocations(request: WriteRepoLocationsRequest, signal: AbortSignal): Promise<WriteRepoLocationsResult> {
		return this.runCommand<WriteRepoLocationsResult>('writeRepoLocations', request, signal);
	}

	/**
	 * `writeSettings` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeSettings')
	writeSettings(request: WriteSettingsRequest, signal: AbortSignal): Promise<WriteSettingsResult> {
		return this.runCommand<WriteSettingsResult>('writeSettings', request, signal);
	}

	/**
	 * `writeWorkspace` 命令。
	 * @param request - 命令请求。
	 * @param signal - 取消信号。
	 * @returns 命令结果。
	 */
	@Remote('writeWorkspace')
	writeWorkspace(request: WriteWorkspaceRequest, signal: AbortSignal): Promise<WriteWorkspaceResult> {
		return this.runCommand<WriteWorkspaceResult>('writeWorkspace', request, signal);
	}

	/**
	 * 读取 AI 模型目录。
	 * @returns 供应方、模型与默认模型选择。
	 */
	@Remote('models')
	models(): Promise<AiModelsResult> {
		return collectAiModels(this.aiDeps);
	}

	/**
	 * 流式生成 AI 提交信息。
	 * @param request - 生成请求。
	 * @param signal - 取消信号。
	 * @returns 告警、正文增量、统计与终止帧。
	 */
	@Remote({ mode: 'stream' })
	async *commit(request: AiCommitGenerateRequest, signal: AbortSignal): AsyncIterable<AiCommitFrame> {
		yield* generateAiCommit(request, this.aiDeps, signal);
	}
}
