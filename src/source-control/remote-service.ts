/**
 * Typert Remote 服务：把源代码管理的各条命令与 AI 提交信息流暴露给 Client。
 *
 * 每条命令有独立的强类型 @Remote 方法；业务实现仍由本地命令分派与 AI 提交信息模块承担。
 */
import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { createCoalesceTimer } from '../shared/coalesce-timer.js';
import type { AiCommitDeps } from './ai/ai-deps.js';
import { collectAiModels, debugSnapshot, generateAiCommit, handleApi, onDebugChanged } from './routes.js';
import type * as RemoteTypes from '../remote-types.js';

/** 读取取消信号的状态；包一层避免类型检查把循环内的值收窄为初始 false。 */
function aborted(signal: AbortSignal): boolean {
	return signal.aborted;
}

/** 调试快照合并窗口（毫秒）：突发计数变化只推最新一份快照。 */
const DEBUG_COALESCE_MS = 250;

/** 把调试快照转成可跨 wire 传输的纯 JSON 值。 */
function debugFrame(): RemoteTypes.DebugInfoFrame {
	return { type: 'info', info: debugSnapshot() };
}

declare module '@deepseek-ai/cordis' {
	interface Context {
		/** 源代码管理 Remote 服务。 */
		sourceControl: SourceControlRemote;
	}
}

/**
 * 向 Client 暴露源代码管理能力的 Host 服务。
 *
 * 每条 `@Remote` 方法是对应命令的强类型转发：参数与返回类型由签名给出，实现由命令分派与
 * AI 提交信息模块承担；`models` 与流式 `commit` 直接委托给 AI 依赖。
 */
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
		// 返回结果已是纯 JSON 载荷，由 Gateway 负责 wire 校验与序列化。
		return await handleApi(command, request, signal, this.aiDeps) as T;
	}

	@Remote('abortOperation')
	abortOperation(request: RemoteTypes.AbortOperationRequest, signal: AbortSignal): Promise<RemoteTypes.AbortOperationResult> {
		return this.runCommand<RemoteTypes.AbortOperationResult>('abortOperation', request, signal);
	}

	@Remote('addRemote')
	addRemote(request: RemoteTypes.AddRemoteRequest, signal: AbortSignal): Promise<RemoteTypes.AddRemoteResult> {
		return this.runCommand<RemoteTypes.AddRemoteResult>('addRemote', request, signal);
	}

	@Remote('addSafeDirectory')
	addSafeDirectory(request: RemoteTypes.AddSafeDirectoryRequest, signal: AbortSignal): Promise<RemoteTypes.AddSafeDirectoryResult> {
		return this.runCommand<RemoteTypes.AddSafeDirectoryResult>('addSafeDirectory', request, signal);
	}

	@Remote('addTag')
	addTag(request: RemoteTypes.AddTagRequest, signal: AbortSignal): Promise<RemoteTypes.AddTagResult> {
		return this.runCommand<RemoteTypes.AddTagResult>('addTag', request, signal);
	}

	@Remote('addToGitignore')
	addToGitignore(request: RemoteTypes.AddToGitignoreRequest, signal: AbortSignal): Promise<RemoteTypes.AddToGitignoreResult> {
		return this.runCommand<RemoteTypes.AddToGitignoreResult>('addToGitignore', request, signal);
	}

	@Remote('addToLocalExclude')
	addToLocalExclude(request: RemoteTypes.AddToLocalExcludeRequest, signal: AbortSignal): Promise<RemoteTypes.AddToLocalExcludeResult> {
		return this.runCommand<RemoteTypes.AddToLocalExcludeResult>('addToLocalExclude', request, signal);
	}

	@Remote('applyHunk')
	applyHunk(request: RemoteTypes.ApplyHunkRequest, signal: AbortSignal): Promise<RemoteTypes.ApplyHunkResult> {
		return this.runCommand<RemoteTypes.ApplyHunkResult>('applyHunk', request, signal);
	}

	@Remote('applyMerge')
	applyMerge(request: RemoteTypes.ApplyMergeRequest, signal: AbortSignal): Promise<RemoteTypes.ApplyMergeResult> {
		return this.runCommand<RemoteTypes.ApplyMergeResult>('applyMerge', request, signal);
	}

	@Remote('applyStash')
	applyStash(request: RemoteTypes.ApplyStashRequest, signal: AbortSignal): Promise<RemoteTypes.ApplyStashResult> {
		return this.runCommand<RemoteTypes.ApplyStashResult>('applyStash', request, signal);
	}

	@Remote('branchFromStash')
	branchFromStash(request: RemoteTypes.BranchFromStashRequest, signal: AbortSignal): Promise<RemoteTypes.BranchFromStashResult> {
		return this.runCommand<RemoteTypes.BranchFromStashResult>('branchFromStash', request, signal);
	}

	@Remote('branchesContaining')
	branchesContaining(request: RemoteTypes.BranchesContainingRequest, signal: AbortSignal): Promise<RemoteTypes.BranchesContainingResult> {
		return this.runCommand<RemoteTypes.BranchesContainingResult>('branchesContaining', request, signal);
	}

	@Remote('cancelOperation')
	cancelOperation(request: RemoteTypes.CancelOperationRequest, signal: AbortSignal): Promise<RemoteTypes.CancelOperationResult> {
		return this.runCommand<RemoteTypes.CancelOperationResult>('cancelOperation', request, signal);
	}

	@Remote('checkoutBranch')
	checkoutBranch(request: RemoteTypes.CheckoutBranchRequest, signal: AbortSignal): Promise<RemoteTypes.CheckoutBranchResult> {
		return this.runCommand<RemoteTypes.CheckoutBranchResult>('checkoutBranch', request, signal);
	}

	@Remote('checkoutCommit')
	checkoutCommit(request: RemoteTypes.CheckoutCommitRequest, signal: AbortSignal): Promise<RemoteTypes.CheckoutCommitResult> {
		return this.runCommand<RemoteTypes.CheckoutCommitResult>('checkoutCommit', request, signal);
	}

	@Remote('cherrypickCommit')
	cherrypickCommit(request: RemoteTypes.CherrypickCommitRequest, signal: AbortSignal): Promise<RemoteTypes.CherrypickCommitResult> {
		return this.runCommand<RemoteTypes.CherrypickCommitResult>('cherrypickCommit', request, signal);
	}

	@Remote('cleanUntrackedFiles')
	cleanUntrackedFiles(request: RemoteTypes.CleanUntrackedFilesRequest, signal: AbortSignal): Promise<RemoteTypes.CleanUntrackedFilesResult> {
		return this.runCommand<RemoteTypes.CleanUntrackedFilesResult>('cleanUntrackedFiles', request, signal);
	}

	@Remote('clearDraft')
	clearDraft(request: RemoteTypes.ClearDraftRequest, signal: AbortSignal): Promise<RemoteTypes.ClearDraftResult> {
		return this.runCommand<RemoteTypes.ClearDraftResult>('clearDraft', request, signal);
	}

	@Remote('writeDraft')
	writeDraft(request: RemoteTypes.WriteDraftRequest, signal: AbortSignal): Promise<RemoteTypes.WriteDraftResult> {
		return this.runCommand<RemoteTypes.WriteDraftResult>('writeDraft', request, signal);
	}

	@Remote('commitDetails')
	commitDetails(request: RemoteTypes.CommitDetailsRequest, signal: AbortSignal): Promise<RemoteTypes.CommitDetailsResult> {
		return this.runCommand<RemoteTypes.CommitDetailsResult>('commitDetails', request, signal);
	}

	@Remote('commitStaged')
	commitStaged(request: RemoteTypes.CommitStagedRequest, signal: AbortSignal): Promise<RemoteTypes.CommitStagedResult> {
		return this.runCommand<RemoteTypes.CommitStagedResult>('commitStaged', request, signal);
	}

	@Remote('compareCommits')
	compareCommits(request: RemoteTypes.CompareCommitsRequest, signal: AbortSignal): Promise<RemoteTypes.CompareCommitsResult> {
		return this.runCommand<RemoteTypes.CompareCommitsResult>('compareCommits', request, signal);
	}

	@Remote('conflictStages')
	conflictStages(request: RemoteTypes.ConflictStagesRequest, signal: AbortSignal): Promise<RemoteTypes.ConflictStagesResult> {
		return this.runCommand<RemoteTypes.ConflictStagesResult>('conflictStages', request, signal);
	}

	@Remote('createArchive')
	createArchive(request: RemoteTypes.CreateArchiveRequest, signal: AbortSignal): Promise<RemoteTypes.CreateArchiveResult> {
		return this.runCommand<RemoteTypes.CreateArchiveResult>('createArchive', request, signal);
	}

	@Remote('createBranch')
	createBranch(request: RemoteTypes.CreateBranchRequest, signal: AbortSignal): Promise<RemoteTypes.CreateBranchResult> {
		return this.runCommand<RemoteTypes.CreateBranchResult>('createBranch', request, signal);
	}

	@Remote('createPullRequest')
	createPullRequest(request: RemoteTypes.CreatePullRequestRequest, signal: AbortSignal): Promise<RemoteTypes.CreatePullRequestResult> {
		return this.runCommand<RemoteTypes.CreatePullRequestResult>('createPullRequest', request, signal);
	}

	@Remote('debugInfo')
	debugInfo(request: RemoteTypes.DebugInfoRequest, signal: AbortSignal): Promise<RemoteTypes.DebugInfoResult> {
		return this.runCommand<RemoteTypes.DebugInfoResult>('debugInfo', request, signal);
	}

	@Remote('deleteBranch')
	deleteBranch(request: RemoteTypes.DeleteBranchRequest, signal: AbortSignal): Promise<RemoteTypes.DeleteBranchResult> {
		return this.runCommand<RemoteTypes.DeleteBranchResult>('deleteBranch', request, signal);
	}

	@Remote('deleteRemote')
	deleteRemote(request: RemoteTypes.DeleteRemoteRequest, signal: AbortSignal): Promise<RemoteTypes.DeleteRemoteResult> {
		return this.runCommand<RemoteTypes.DeleteRemoteResult>('deleteRemote', request, signal);
	}

	@Remote('deleteRemoteBranch')
	deleteRemoteBranch(request: RemoteTypes.DeleteRemoteBranchRequest, signal: AbortSignal): Promise<RemoteTypes.DeleteRemoteBranchResult> {
		return this.runCommand<RemoteTypes.DeleteRemoteBranchResult>('deleteRemoteBranch', request, signal);
	}

	@Remote('deleteTag')
	deleteTag(request: RemoteTypes.DeleteTagRequest, signal: AbortSignal): Promise<RemoteTypes.DeleteTagResult> {
		return this.runCommand<RemoteTypes.DeleteTagResult>('deleteTag', request, signal);
	}

	@Remote('deleteUserDetails')
	deleteUserDetails(request: RemoteTypes.DeleteUserDetailsRequest, signal: AbortSignal): Promise<RemoteTypes.DeleteUserDetailsResult> {
		return this.runCommand<RemoteTypes.DeleteUserDetailsResult>('deleteUserDetails', request, signal);
	}

	@Remote('discardPaths')
	discardPaths(request: RemoteTypes.DiscardPathsRequest, signal: AbortSignal): Promise<RemoteTypes.DiscardPathsResult> {
		return this.runCommand<RemoteTypes.DiscardPathsResult>('discardPaths', request, signal);
	}

	@Remote('discoverRepositories')
	discoverRepositories(request: RemoteTypes.DiscoverRepositoriesRequest, signal: AbortSignal): Promise<RemoteTypes.DiscoverRepositoriesResult> {
		return this.runCommand<RemoteTypes.DiscoverRepositoriesResult>('discoverRepositories', request, signal);
	}

	@Remote('dropStash')
	dropStash(request: RemoteTypes.DropStashRequest, signal: AbortSignal): Promise<RemoteTypes.DropStashResult> {
		return this.runCommand<RemoteTypes.DropStashResult>('dropStash', request, signal);
	}

	@Remote('editRemote')
	editRemote(request: RemoteTypes.EditRemoteRequest, signal: AbortSignal): Promise<RemoteTypes.EditRemoteResult> {
		return this.runCommand<RemoteTypes.EditRemoteResult>('editRemote', request, signal);
	}

	@Remote('editUserDetails')
	editUserDetails(request: RemoteTypes.EditUserDetailsRequest, signal: AbortSignal): Promise<RemoteTypes.EditUserDetailsResult> {
		return this.runCommand<RemoteTypes.EditUserDetailsResult>('editUserDetails', request, signal);
	}

	@Remote('enrichRepositories')
	enrichRepositories(request: RemoteTypes.EnrichRepositoriesRequest, signal: AbortSignal): Promise<RemoteTypes.EnrichRepositoriesResult> {
		return this.runCommand<RemoteTypes.EnrichRepositoriesResult>('enrichRepositories', request, signal);
	}

	@Remote('exportRepoConfig')
	exportRepoConfig(request: RemoteTypes.ExportRepoConfigRequest, signal: AbortSignal): Promise<RemoteTypes.ExportRepoConfigResult> {
		return this.runCommand<RemoteTypes.ExportRepoConfigResult>('exportRepoConfig', request, signal);
	}

	@Remote('feedbackInfo')
	feedbackInfo(request: RemoteTypes.FeedbackInfoRequest, signal: AbortSignal): Promise<RemoteTypes.FeedbackInfoResult> {
		return this.runCommand<RemoteTypes.FeedbackInfoResult>('feedbackInfo', request, signal);
	}

	@Remote('fetch')
	fetch(request: RemoteTypes.FetchRequest, signal: AbortSignal): Promise<RemoteTypes.FetchResult> {
		return this.runCommand<RemoteTypes.FetchResult>('fetch', request, signal);
	}

	@Remote('fetchIntoLocalBranch')
	fetchIntoLocalBranch(request: RemoteTypes.FetchIntoLocalBranchRequest, signal: AbortSignal): Promise<RemoteTypes.FetchIntoLocalBranchResult> {
		return this.runCommand<RemoteTypes.FetchIntoLocalBranchResult>('fetchIntoLocalBranch', request, signal);
	}

	@Remote('fileDiffContent')
	fileDiffContent(request: RemoteTypes.FileDiffContentRequest, signal: AbortSignal): Promise<RemoteTypes.FileDiffContentResult> {
		return this.runCommand<RemoteTypes.FileDiffContentResult>('fileDiffContent', request, signal);
	}

	@Remote('fileHunks')
	fileHunks(request: RemoteTypes.FileHunksRequest, signal: AbortSignal): Promise<RemoteTypes.FileHunksResult> {
		return this.runCommand<RemoteTypes.FileHunksResult>('fileHunks', request, signal);
	}

	@Remote('ghAccount')
	ghAccount(request: RemoteTypes.GhAccountRequest, signal: AbortSignal): Promise<RemoteTypes.GhAccountResult> {
		return this.runCommand<RemoteTypes.GhAccountResult>('ghAccount', request, signal);
	}

	@Remote('ghCreateRepo')
	ghCreateRepo(request: RemoteTypes.GhCreateRepoRequest, signal: AbortSignal): Promise<RemoteTypes.GhCreateRepoResult> {
		return this.runCommand<RemoteTypes.GhCreateRepoResult>('ghCreateRepo', request, signal);
	}

	@Remote('ghOwners')
	ghOwners(request: RemoteTypes.GhOwnersRequest, signal: AbortSignal): Promise<RemoteTypes.GhOwnersResult> {
		return this.runCommand<RemoteTypes.GhOwnersResult>('ghOwners', request, signal);
	}

	@Remote('ghRepoInfo')
	ghRepoInfo(request: RemoteTypes.GhRepoInfoRequest, signal: AbortSignal): Promise<RemoteTypes.GhRepoInfoResult> {
		return this.runCommand<RemoteTypes.GhRepoInfoResult>('ghRepoInfo', request, signal);
	}

	@Remote('hooksState')
	hooksState(request: RemoteTypes.HooksStateRequest, signal: AbortSignal): Promise<RemoteTypes.HooksStateResult> {
		return this.runCommand<RemoteTypes.HooksStateResult>('hooksState', request, signal);
	}

	@Remote('initRepository')
	initRepository(request: RemoteTypes.InitRepositoryRequest, signal: AbortSignal): Promise<RemoteTypes.InitRepositoryResult> {
		return this.runCommand<RemoteTypes.InitRepositoryResult>('initRepository', request, signal);
	}

	@Remote('initSubmodule')
	initSubmodule(request: RemoteTypes.InitSubmoduleRequest, signal: AbortSignal): Promise<RemoteTypes.InitSubmoduleResult> {
		return this.runCommand<RemoteTypes.InitSubmoduleResult>('initSubmodule', request, signal);
	}

	@Remote('invalidateCache')
	invalidateCache(request: RemoteTypes.InvalidateCacheRequest, signal: AbortSignal): Promise<RemoteTypes.InvalidateCacheResult> {
		return this.runCommand<RemoteTypes.InvalidateCacheResult>('invalidateCache', request, signal);
	}

	@Remote('loadBranchBase')
	loadBranchBase(request: RemoteTypes.LoadBranchBaseRequest, signal: AbortSignal): Promise<RemoteTypes.LoadBranchBaseResult> {
		return this.runCommand<RemoteTypes.LoadBranchBaseResult>('loadBranchBase', request, signal);
	}

	@Remote('loadCommits')
	loadCommits(request: RemoteTypes.LoadCommitsRequest, signal: AbortSignal): Promise<RemoteTypes.LoadCommitsResult> {
		return this.runCommand<RemoteTypes.LoadCommitsResult>('loadCommits', request, signal);
	}

	@Remote('loadConfig')
	loadConfig(request: RemoteTypes.LoadConfigRequest, signal: AbortSignal): Promise<RemoteTypes.LoadConfigResult> {
		return this.runCommand<RemoteTypes.LoadConfigResult>('loadConfig', request, signal);
	}

	@Remote('loadRefs')
	loadRefs(request: RemoteTypes.LoadRefsRequest, signal: AbortSignal): Promise<RemoteTypes.LoadRefsResult> {
		return this.runCommand<RemoteTypes.LoadRefsResult>('loadRefs', request, signal);
	}

	@Remote('loadRepoInfo')
	loadRepoInfo(request: RemoteTypes.LoadRepoInfoRequest, signal: AbortSignal): Promise<RemoteTypes.LoadRepoInfoResult> {
		return this.runCommand<RemoteTypes.LoadRepoInfoResult>('loadRepoInfo', request, signal);
	}

	@Remote('loadRepoSync')
	loadRepoSync(request: RemoteTypes.LoadRepoSyncRequest, signal: AbortSignal): Promise<RemoteTypes.LoadRepoSyncResult> {
		return this.runCommand<RemoteTypes.LoadRepoSyncResult>('loadRepoSync', request, signal);
	}

	@Remote('loadReposSync')
	loadReposSync(request: RemoteTypes.LoadReposSyncRequest, signal: AbortSignal): Promise<RemoteTypes.LoadReposSyncResult> {
		return this.runCommand<RemoteTypes.LoadReposSyncResult>('loadReposSync', request, signal);
	}

	@Remote('loadWorkingTreeSnapshot')
	loadWorkingTreeSnapshot(request: RemoteTypes.LoadWorkingTreeSnapshotRequest, signal: AbortSignal): Promise<RemoteTypes.LoadWorkingTreeSnapshotResult> {
		return this.runCommand<RemoteTypes.LoadWorkingTreeSnapshotResult>('loadWorkingTreeSnapshot', request, signal);
	}

	@Remote('localExcludeState')
	localExcludeState(request: RemoteTypes.LocalExcludeStateRequest, signal: AbortSignal): Promise<RemoteTypes.LocalExcludeStateResult> {
		return this.runCommand<RemoteTypes.LocalExcludeStateResult>('localExcludeState', request, signal);
	}

	@Remote('logEvent')
	logEvent(request: RemoteTypes.LogEventRequest, signal: AbortSignal): Promise<RemoteTypes.LogEventResult> {
		return this.runCommand<RemoteTypes.LogEventResult>('logEvent', request, signal);
	}

	@Remote('merge')
	merge(request: RemoteTypes.MergeRequest, signal: AbortSignal): Promise<RemoteTypes.MergeResult> {
		return this.runCommand<RemoteTypes.MergeResult>('merge', request, signal);
	}

	@Remote('mergeContents')
	mergeContents(request: RemoteTypes.MergeContentsRequest, signal: AbortSignal): Promise<RemoteTypes.MergeContentsResult> {
		return this.runCommand<RemoteTypes.MergeContentsResult>('mergeContents', request, signal);
	}

	@Remote('mergeIntoBranch')
	mergeIntoBranch(request: RemoteTypes.MergeIntoBranchRequest, signal: AbortSignal): Promise<RemoteTypes.MergeIntoBranchResult> {
		return this.runCommand<RemoteTypes.MergeIntoBranchResult>('mergeIntoBranch', request, signal);
	}

	@Remote('mergeLegacyEntries')
	mergeLegacyEntries(request: RemoteTypes.MergeLegacyEntriesRequest, signal: AbortSignal): Promise<RemoteTypes.MergeLegacyEntriesResult> {
		return this.runCommand<RemoteTypes.MergeLegacyEntriesResult>('mergeLegacyEntries', request, signal);
	}

	@Remote('popStash')
	popStash(request: RemoteTypes.PopStashRequest, signal: AbortSignal): Promise<RemoteTypes.PopStashResult> {
		return this.runCommand<RemoteTypes.PopStashResult>('popStash', request, signal);
	}

	@Remote('pullBranch')
	pullBranch(request: RemoteTypes.PullBranchRequest, signal: AbortSignal): Promise<RemoteTypes.PullBranchResult> {
		return this.runCommand<RemoteTypes.PullBranchResult>('pullBranch', request, signal);
	}

	@Remote('pushBranch')
	pushBranch(request: RemoteTypes.PushBranchRequest, signal: AbortSignal): Promise<RemoteTypes.PushBranchResult> {
		return this.runCommand<RemoteTypes.PushBranchResult>('pushBranch', request, signal);
	}

	@Remote('pushStash')
	pushStash(request: RemoteTypes.PushStashRequest, signal: AbortSignal): Promise<RemoteTypes.PushStashResult> {
		return this.runCommand<RemoteTypes.PushStashResult>('pushStash', request, signal);
	}

	@Remote('pushUpstream')
	pushUpstream(request: RemoteTypes.PushUpstreamRequest, signal: AbortSignal): Promise<RemoteTypes.PushUpstreamResult> {
		return this.runCommand<RemoteTypes.PushUpstreamResult>('pushUpstream', request, signal);
	}

	@Remote('readDraft')
	readDraft(request: RemoteTypes.ReadDraftRequest, signal: AbortSignal): Promise<RemoteTypes.ReadDraftResult> {
		return this.runCommand<RemoteTypes.ReadDraftResult>('readDraft', request, signal);
	}

	@Remote('readRepoLocations')
	readRepoLocations(request: RemoteTypes.ReadRepoLocationsRequest, signal: AbortSignal): Promise<RemoteTypes.ReadRepoLocationsResult> {
		return this.runCommand<RemoteTypes.ReadRepoLocationsResult>('readRepoLocations', request, signal);
	}

	@Remote('readState')
	readState(request: RemoteTypes.ReadStateRequest, signal: AbortSignal): Promise<RemoteTypes.ReadStateResult> {
		return this.runCommand<RemoteTypes.ReadStateResult>('readState', request, signal);
	}

	@Remote('rebase')
	rebase(request: RemoteTypes.RebaseRequest, signal: AbortSignal): Promise<RemoteTypes.RebaseResult> {
		return this.runCommand<RemoteTypes.RebaseResult>('rebase', request, signal);
	}

	@Remote('removeWorktree')
	removeWorktree(request: RemoteTypes.RemoveWorktreeRequest, signal: AbortSignal): Promise<RemoteTypes.RemoveWorktreeResult> {
		return this.runCommand<RemoteTypes.RemoveWorktreeResult>('removeWorktree', request, signal);
	}

	@Remote('renameBranch')
	renameBranch(request: RemoteTypes.RenameBranchRequest, signal: AbortSignal): Promise<RemoteTypes.RenameBranchResult> {
		return this.runCommand<RemoteTypes.RenameBranchResult>('renameBranch', request, signal);
	}

	@Remote('resetToCommit')
	resetToCommit(request: RemoteTypes.ResetToCommitRequest, signal: AbortSignal): Promise<RemoteTypes.ResetToCommitResult> {
		return this.runCommand<RemoteTypes.ResetToCommitResult>('resetToCommit', request, signal);
	}

	@Remote('resolveConflict')
	resolveConflict(request: RemoteTypes.ResolveConflictRequest, signal: AbortSignal): Promise<RemoteTypes.ResolveConflictResult> {
		return this.runCommand<RemoteTypes.ResolveConflictResult>('resolveConflict', request, signal);
	}

	@Remote('revertCommit')
	revertCommit(request: RemoteTypes.RevertCommitRequest, signal: AbortSignal): Promise<RemoteTypes.RevertCommitResult> {
		return this.runCommand<RemoteTypes.RevertCommitResult>('revertCommit', request, signal);
	}

	@Remote('setActiveWorkspaces')
	setActiveWorkspaces(request: RemoteTypes.SetActiveWorkspacesRequest, signal: AbortSignal): Promise<RemoteTypes.SetActiveWorkspacesResult> {
		return this.runCommand<RemoteTypes.SetActiveWorkspacesResult>('setActiveWorkspaces', request, signal);
	}

	@Remote('sshStatus')
	sshStatus(request: RemoteTypes.SshStatusRequest, signal: AbortSignal): Promise<RemoteTypes.SshStatusResult> {
		return this.runCommand<RemoteTypes.SshStatusResult>('sshStatus', request, signal);
	}

	@Remote('stagePaths')
	stagePaths(request: RemoteTypes.StagePathsRequest, signal: AbortSignal): Promise<RemoteTypes.StagePathsResult> {
		return this.runCommand<RemoteTypes.StagePathsResult>('stagePaths', request, signal);
	}

	@Remote('submitFeedback')
	submitFeedback(request: RemoteTypes.SubmitFeedbackRequest, signal: AbortSignal): Promise<RemoteTypes.SubmitFeedbackResult> {
		return this.runCommand<RemoteTypes.SubmitFeedbackResult>('submitFeedback', request, signal);
	}

	@Remote('translateAvailable')
	translateAvailable(request: RemoteTypes.TranslateAvailableRequest, signal: AbortSignal): Promise<RemoteTypes.TranslateAvailableResult> {
		return this.runCommand<RemoteTypes.TranslateAvailableResult>('translateAvailable', request, signal);
	}

	@Remote('translateText')
	translateText(request: RemoteTypes.TranslateTextRequest, signal: AbortSignal): Promise<RemoteTypes.TranslateTextResult> {
		return this.runCommand<RemoteTypes.TranslateTextResult>('translateText', request, signal);
	}

	@Remote('unshallow')
	unshallow(request: RemoteTypes.UnshallowRequest, signal: AbortSignal): Promise<RemoteTypes.UnshallowResult> {
		return this.runCommand<RemoteTypes.UnshallowResult>('unshallow', request, signal);
	}

	@Remote('unstagePaths')
	unstagePaths(request: RemoteTypes.UnstagePathsRequest, signal: AbortSignal): Promise<RemoteTypes.UnstagePathsResult> {
		return this.runCommand<RemoteTypes.UnstagePathsResult>('unstagePaths', request, signal);
	}

	@Remote('writeLayout')
	writeLayout(request: RemoteTypes.WriteLayoutRequest, signal: AbortSignal): Promise<RemoteTypes.WriteLayoutResult> {
		return this.runCommand<RemoteTypes.WriteLayoutResult>('writeLayout', request, signal);
	}

	@Remote('writeRefFilters')
	writeRefFilters(request: RemoteTypes.WriteRefFiltersRequest, signal: AbortSignal): Promise<RemoteTypes.WriteRefFiltersResult> {
		return this.runCommand<RemoteTypes.WriteRefFiltersResult>('writeRefFilters', request, signal);
	}

	@Remote('writeRepoLocations')
	writeRepoLocations(request: RemoteTypes.WriteRepoLocationsRequest, signal: AbortSignal): Promise<RemoteTypes.WriteRepoLocationsResult> {
		return this.runCommand<RemoteTypes.WriteRepoLocationsResult>('writeRepoLocations', request, signal);
	}

	@Remote('writeSettings')
	writeSettings(request: RemoteTypes.WriteSettingsRequest, signal: AbortSignal): Promise<RemoteTypes.WriteSettingsResult> {
		return this.runCommand<RemoteTypes.WriteSettingsResult>('writeSettings', request, signal);
	}

	@Remote('writeWorkspace')
	writeWorkspace(request: RemoteTypes.WriteWorkspaceRequest, signal: AbortSignal): Promise<RemoteTypes.WriteWorkspaceResult> {
		return this.runCommand<RemoteTypes.WriteWorkspaceResult>('writeWorkspace', request, signal);
	}

	/**
	 * 读取 AI 模型目录。
	 * @returns 供应方、模型与默认模型选择。
	 */
	@Remote('models')
	models(): Promise<RemoteTypes.AiModelsResult> {
		return collectAiModels(this.aiDeps);
	}

	/**
	 * 流式生成 AI 提交信息。
	 * @param request - 生成请求。
	 * @param signal - 取消信号。
	 * @returns 告警、正文增量、统计与终止帧。
	 */
	@Remote({ mode: 'stream' })
	async *commit(request: RemoteTypes.AiCommitGenerateRequest, signal: AbortSignal): AsyncIterable<RemoteTypes.AiCommitFrame> {
		yield* generateAiCommit(request, this.aiDeps, signal);
	}
	/**
	 * 调试信息实时流：连上先推当前快照，此后宿主运行态计数变化时推一帧完整快照。
	 * @param _request - 免仓库调试信息请求。
	 * @param signal - 取消信号。
	 * @returns 调试信息快照帧。
	 */
	@Remote({ mode: 'stream' })
	async *watchDebug(_request: RemoteTypes.DebugInfoRequest, signal: AbortSignal): AsyncIterable<RemoteTypes.DebugInfoFrame> {
		/** 待冲刷的快照；连接建立时先推当前快照。 */
		let pending: RemoteTypes.DebugInfoFrame | null = debugFrame();
		let wake: (() => void) | undefined;
		const timer = createCoalesceTimer(DEBUG_COALESCE_MS, () => {
			const resume = wake;
			wake = undefined;
			resume?.();
		});
		const flush = (): void => {
			timer.cancel();
			const resume = wake;
			wake = undefined;
			resume?.();
		};
		const off = onDebugChanged(() => {
			pending = debugFrame();
			timer.schedule();
		});
		const onAbort = (): void => {
			flush();
		};
		signal.addEventListener('abort', onAbort);
		try {
			while (!aborted(signal)) {
				if (pending === null) await new Promise<void>((resolve) => { wake = resolve; });
				if (aborted(signal)) break;
				const frame = pending;
				pending = null;
				if (frame !== null) yield frame;
			}
		} finally {
			timer.cancel();
			signal.removeEventListener('abort', onAbort);
			off();
		}
	}
}
