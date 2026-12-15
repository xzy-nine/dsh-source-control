/**
 * Client Remote 接入：挂载本包生成的 Host-for-Client 贡献，并经 `remote.sourceControl` 调用。
 */
import contribution from 'dsh-source-control/remote';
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
} from '../../remote-types.ts';
import { t } from '../i18n.ts';

/** Remote 调用的失败分支。 */
export interface RemoteCallFailure {
	readonly code?: string;
	readonly message?: string;
}

/** Remote 调用结果。 */
export type RemoteCallResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly error: RemoteCallFailure };

/** AI 提交信息流句柄。 */
export interface AiCommitStream extends AsyncIterable<AiCommitFrame> {
	/** 取消并释放流。 */
	dispose?(): void;
}

/** 生成的 sourceControl Remote namespace 面。 */
export interface SourceControlRemoteNamespace {
	abortOperation(request: AbortOperationRequest, signal?: AbortSignal): Promise<RemoteCallResult<AbortOperationResult>>;
	addRemote(request: AddRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<AddRemoteResult>>;
	addSafeDirectory(request: AddSafeDirectoryRequest, signal?: AbortSignal): Promise<RemoteCallResult<AddSafeDirectoryResult>>;
	addTag(request: AddTagRequest, signal?: AbortSignal): Promise<RemoteCallResult<AddTagResult>>;
	addToGitignore(request: AddToGitignoreRequest, signal?: AbortSignal): Promise<RemoteCallResult<AddToGitignoreResult>>;
	addToLocalExclude(request: AddToLocalExcludeRequest, signal?: AbortSignal): Promise<RemoteCallResult<AddToLocalExcludeResult>>;
	applyHunk(request: ApplyHunkRequest, signal?: AbortSignal): Promise<RemoteCallResult<ApplyHunkResult>>;
	applyMerge(request: ApplyMergeRequest, signal?: AbortSignal): Promise<RemoteCallResult<ApplyMergeResult>>;
	applyStash(request: ApplyStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<ApplyStashResult>>;
	branchFromStash(request: BranchFromStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<BranchFromStashResult>>;
	branchesContaining(request: BranchesContainingRequest, signal?: AbortSignal): Promise<RemoteCallResult<BranchesContainingResult>>;
	cancelOperation(request: CancelOperationRequest, signal?: AbortSignal): Promise<RemoteCallResult<CancelOperationResult>>;
	checkoutBranch(request: CheckoutBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<CheckoutBranchResult>>;
	checkoutCommit(request: CheckoutCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<CheckoutCommitResult>>;
	cherrypickCommit(request: CherrypickCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<CherrypickCommitResult>>;
	cleanUntrackedFiles(request: CleanUntrackedFilesRequest, signal?: AbortSignal): Promise<RemoteCallResult<CleanUntrackedFilesResult>>;
	clearDraft(request: ClearDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<ClearDraftResult>>;
	commitDetails(request: CommitDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<CommitDetailsResult>>;
	commitStaged(request: CommitStagedRequest, signal?: AbortSignal): Promise<RemoteCallResult<CommitStagedResult>>;
	compareCommits(request: CompareCommitsRequest, signal?: AbortSignal): Promise<RemoteCallResult<CompareCommitsResult>>;
	conflictStages(request: ConflictStagesRequest, signal?: AbortSignal): Promise<RemoteCallResult<ConflictStagesResult>>;
	createArchive(request: CreateArchiveRequest, signal?: AbortSignal): Promise<RemoteCallResult<CreateArchiveResult>>;
	createBranch(request: CreateBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<CreateBranchResult>>;
	createPullRequest(request: CreatePullRequestRequest, signal?: AbortSignal): Promise<RemoteCallResult<CreatePullRequestResult>>;
	debugInfo(request: DebugInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<DebugInfoResult>>;
	deleteBranch(request: DeleteBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<DeleteBranchResult>>;
	deleteRemote(request: DeleteRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<DeleteRemoteResult>>;
	deleteRemoteBranch(request: DeleteRemoteBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<DeleteRemoteBranchResult>>;
	deleteTag(request: DeleteTagRequest, signal?: AbortSignal): Promise<RemoteCallResult<DeleteTagResult>>;
	deleteUserDetails(request: DeleteUserDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<DeleteUserDetailsResult>>;
	discardPaths(request: DiscardPathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<DiscardPathsResult>>;
	discoverRepositories(request: DiscoverRepositoriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<DiscoverRepositoriesResult>>;
	dropStash(request: DropStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<DropStashResult>>;
	editRemote(request: EditRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<EditRemoteResult>>;
	editUserDetails(request: EditUserDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<EditUserDetailsResult>>;
	enrichRepositories(request: EnrichRepositoriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<EnrichRepositoriesResult>>;
	exportRepoConfig(request: ExportRepoConfigRequest, signal?: AbortSignal): Promise<RemoteCallResult<ExportRepoConfigResult>>;
	feedbackInfo(request: FeedbackInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<FeedbackInfoResult>>;
	fetch(request: FetchRequest, signal?: AbortSignal): Promise<RemoteCallResult<FetchResult>>;
	fetchIntoLocalBranch(request: FetchIntoLocalBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<FetchIntoLocalBranchResult>>;
	fileDiffContent(request: FileDiffContentRequest, signal?: AbortSignal): Promise<RemoteCallResult<FileDiffContentResult>>;
	fileHunks(request: FileHunksRequest, signal?: AbortSignal): Promise<RemoteCallResult<FileHunksResult>>;
	ghAccount(request: GhAccountRequest, signal?: AbortSignal): Promise<RemoteCallResult<GhAccountResult>>;
	ghCreateRepo(request: GhCreateRepoRequest, signal?: AbortSignal): Promise<RemoteCallResult<GhCreateRepoResult>>;
	ghOwners(request: GhOwnersRequest, signal?: AbortSignal): Promise<RemoteCallResult<GhOwnersResult>>;
	ghRepoInfo(request: GhRepoInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<GhRepoInfoResult>>;
	hooksState(request: HooksStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<HooksStateResult>>;
	initRepository(request: InitRepositoryRequest, signal?: AbortSignal): Promise<RemoteCallResult<InitRepositoryResult>>;
	initSubmodule(request: InitSubmoduleRequest, signal?: AbortSignal): Promise<RemoteCallResult<InitSubmoduleResult>>;
	invalidateCache(request: InvalidateCacheRequest, signal?: AbortSignal): Promise<RemoteCallResult<InvalidateCacheResult>>;
	loadBranchBase(request: LoadBranchBaseRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadBranchBaseResult>>;
	loadCommits(request: LoadCommitsRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadCommitsResult>>;
	loadConfig(request: LoadConfigRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadConfigResult>>;
	loadRefs(request: LoadRefsRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadRefsResult>>;
	loadRepoInfo(request: LoadRepoInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadRepoInfoResult>>;
	loadRepoSync(request: LoadRepoSyncRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadRepoSyncResult>>;
	loadReposSync(request: LoadReposSyncRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadReposSyncResult>>;
	loadWorkingTreeSnapshot(request: LoadWorkingTreeSnapshotRequest, signal?: AbortSignal): Promise<RemoteCallResult<LoadWorkingTreeSnapshotResult>>;
	localExcludeState(request: LocalExcludeStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<LocalExcludeStateResult>>;
	logEvent(request: LogEventRequest, signal?: AbortSignal): Promise<RemoteCallResult<LogEventResult>>;
	merge(request: MergeRequest, signal?: AbortSignal): Promise<RemoteCallResult<MergeResult>>;
	mergeContents(request: MergeContentsRequest, signal?: AbortSignal): Promise<RemoteCallResult<MergeContentsResult>>;
	mergeIntoBranch(request: MergeIntoBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<MergeIntoBranchResult>>;
	mergeLegacyEntries(request: MergeLegacyEntriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<MergeLegacyEntriesResult>>;
	popStash(request: PopStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<PopStashResult>>;
	pullBranch(request: PullBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<PullBranchResult>>;
	pushBranch(request: PushBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<PushBranchResult>>;
	pushStash(request: PushStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<PushStashResult>>;
	pushUpstream(request: PushUpstreamRequest, signal?: AbortSignal): Promise<RemoteCallResult<PushUpstreamResult>>;
	readDraft(request: ReadDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<ReadDraftResult>>;
	readRepoLocations(request: ReadRepoLocationsRequest, signal?: AbortSignal): Promise<RemoteCallResult<ReadRepoLocationsResult>>;
	readState(request: ReadStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<ReadStateResult>>;
	rebase(request: RebaseRequest, signal?: AbortSignal): Promise<RemoteCallResult<RebaseResult>>;
	removeWorktree(request: RemoveWorktreeRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoveWorktreeResult>>;
	renameBranch(request: RenameBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RenameBranchResult>>;
	resetToCommit(request: ResetToCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<ResetToCommitResult>>;
	resolveConflict(request: ResolveConflictRequest, signal?: AbortSignal): Promise<RemoteCallResult<ResolveConflictResult>>;
	revertCommit(request: RevertCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<RevertCommitResult>>;
	setActiveWorkspaces(request: SetActiveWorkspacesRequest, signal?: AbortSignal): Promise<RemoteCallResult<SetActiveWorkspacesResult>>;
	sshStatus(request: SshStatusRequest, signal?: AbortSignal): Promise<RemoteCallResult<SshStatusResult>>;
	stagePaths(request: StagePathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<StagePathsResult>>;
	submitFeedback(request: SubmitFeedbackRequest, signal?: AbortSignal): Promise<RemoteCallResult<SubmitFeedbackResult>>;
	translateAvailable(request: TranslateAvailableRequest, signal?: AbortSignal): Promise<RemoteCallResult<TranslateAvailableResult>>;
	translateText(request: TranslateTextRequest, signal?: AbortSignal): Promise<RemoteCallResult<TranslateTextResult>>;
	unshallow(request: UnshallowRequest, signal?: AbortSignal): Promise<RemoteCallResult<UnshallowResult>>;
	unstagePaths(request: UnstagePathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<UnstagePathsResult>>;
	writeLayout(request: WriteLayoutRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteLayoutResult>>;
	writeDraft(request: WriteDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteDraftResult>>;
	writeRefFilters(request: WriteRefFiltersRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteRefFiltersResult>>;
	writeRepoLocations(request: WriteRepoLocationsRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteRepoLocationsResult>>;
	writeSettings(request: WriteSettingsRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteSettingsResult>>;
	writeWorkspace(request: WriteWorkspaceRequest, signal?: AbortSignal): Promise<RemoteCallResult<WriteWorkspaceResult>>;
	models(): Promise<RemoteCallResult<AiModelsResult>>;
	commit(request: AiCommitGenerateRequest, signal?: AbortSignal): AiCommitStream;
}

/** Client Remote 服务面。 */
export interface ClientRemoteService {
	$mount(contribution: unknown): Promise<() => void | Promise<void>>;
	sourceControl?: SourceControlRemoteNamespace;
}

interface InstalledRemote {
	readonly ready: Promise<SourceControlRemoteNamespace>;
	dispose(): void;
}

/** 当前安装的 Remote 贡献。 */
let installed: InstalledRemote | undefined;

/**
 * 安装本包的 Remote 贡献。
 *
 * @param service - 页面 `remote` 服务。
 * @param namespaceOf - 取已挂载的 `remote.sourceControl` 子服务。
 * @returns 卸载函数。
 */
export function installClientRemote(
	service: ClientRemoteService,
	namespaceOf: () => SourceControlRemoteNamespace | undefined,
): () => void {
	let closed = false;
	let disposeMount: (() => void | Promise<void>) | undefined;
	const ready = service.$mount(contribution).then(async (dispose) => {
		if (closed) {
			await dispose();
			throw new Error(t("Remote 贡献已卸载"));
		}
		disposeMount = dispose;
		let namespace: SourceControlRemoteNamespace | undefined;
		try {
			namespace = namespaceOf() ?? service.sourceControl;
		} catch {
			namespace = undefined;
		}
		if (namespace === undefined) {
			await dispose();
			throw new Error(t("未挂载 remote.sourceControl 命名空间"));
		}
		return namespace;
	});
	ready.catch((error: unknown) => {
		if (!closed) console.error(t("[dsh-source-control] Remote 贡献挂载失败"), error);
	});
	const handle: InstalledRemote = {
		ready,
		dispose() {
			closed = true;
			void ready.then(() => disposeMount?.()).catch(() => {});
		},
	};
	installed = handle;
	return () => {
		if (installed === handle) installed = undefined;
		handle.dispose();
	};
}

/**
 * 判断一次 Remote 调用是否落在失败分支。
 *
 * @param result - Remote 调用结果。
 * @returns 失败时为 true。
 */
export function isRemoteFailure<T>(result: RemoteCallResult<T>): result is { readonly ok: false; readonly error: RemoteCallFailure } {
	return 'error' in result;
}

/**
 * 取当前 Remote namespace；贡献尚未挂载时等到挂载完成。
 *
 * @returns sourceControl namespace。
 */
export async function sourceControlRemote(): Promise<SourceControlRemoteNamespace> {
	if (installed === undefined) throw new Error(t("客户端没有可用的 Remote 服务"));
	const current = installed;
	const namespace = await current.ready;
	if (installed !== current) throw new Error(t("Remote 贡献已卸载"));
	return namespace;
}
