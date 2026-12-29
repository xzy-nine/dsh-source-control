/**
 * Client Remote 接入：挂载本包生成的 Host-for-Client 贡献，并经 `remote:sourceControl` 关联服务调用。
 */
import contribution from 'dsh-source-control/remote';
import type * as RemoteTypes from '../../remote-types.ts';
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

/** 调试信息实时流句柄。 */
export interface DebugInfoStream extends AsyncIterable<RemoteTypes.DebugInfoFrame> {
	/** 取消并释放流。 */
	dispose?(): void;
}

/** AI 提交信息流句柄。 */
export interface AiCommitStream extends AsyncIterable<RemoteTypes.AiCommitFrame> {
	/** 取消并释放流。 */
	dispose?(): void;
}

/** 生成的 sourceControl Remote namespace 面。 */
export interface SourceControlRemoteNamespace {
	abortOperation(request: RemoteTypes.AbortOperationRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AbortOperationResult>>;
	addRemote(request: RemoteTypes.AddRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AddRemoteResult>>;
	addSafeDirectory(request: RemoteTypes.AddSafeDirectoryRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AddSafeDirectoryResult>>;
	addTag(request: RemoteTypes.AddTagRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AddTagResult>>;
	addToGitignore(request: RemoteTypes.AddToGitignoreRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AddToGitignoreResult>>;
	addToLocalExclude(request: RemoteTypes.AddToLocalExcludeRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.AddToLocalExcludeResult>>;
	applyHunk(request: RemoteTypes.ApplyHunkRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ApplyHunkResult>>;
	applyMerge(request: RemoteTypes.ApplyMergeRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ApplyMergeResult>>;
	applyStash(request: RemoteTypes.ApplyStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ApplyStashResult>>;
	branchFromStash(request: RemoteTypes.BranchFromStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.BranchFromStashResult>>;
	branchesContaining(request: RemoteTypes.BranchesContainingRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.BranchesContainingResult>>;
	cancelOperation(request: RemoteTypes.CancelOperationRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CancelOperationResult>>;
	checkoutBranch(request: RemoteTypes.CheckoutBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CheckoutBranchResult>>;
	checkoutCommit(request: RemoteTypes.CheckoutCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CheckoutCommitResult>>;
	cherrypickCommit(request: RemoteTypes.CherrypickCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CherrypickCommitResult>>;
	cleanUntrackedFiles(request: RemoteTypes.CleanUntrackedFilesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CleanUntrackedFilesResult>>;
	clearDraft(request: RemoteTypes.ClearDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ClearDraftResult>>;
	commitDetails(request: RemoteTypes.CommitDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CommitDetailsResult>>;
	commitStaged(request: RemoteTypes.CommitStagedRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CommitStagedResult>>;
	compareCommits(request: RemoteTypes.CompareCommitsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CompareCommitsResult>>;
	conflictStages(request: RemoteTypes.ConflictStagesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ConflictStagesResult>>;
	createArchive(request: RemoteTypes.CreateArchiveRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CreateArchiveResult>>;
	createBranch(request: RemoteTypes.CreateBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CreateBranchResult>>;
	createPullRequest(request: RemoteTypes.CreatePullRequestRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.CreatePullRequestResult>>;
	debugInfo(request: RemoteTypes.DebugInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DebugInfoResult>>;
	deleteBranch(request: RemoteTypes.DeleteBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DeleteBranchResult>>;
	deleteRemote(request: RemoteTypes.DeleteRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DeleteRemoteResult>>;
	deleteRemoteBranch(request: RemoteTypes.DeleteRemoteBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DeleteRemoteBranchResult>>;
	deleteTag(request: RemoteTypes.DeleteTagRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DeleteTagResult>>;
	deleteUserDetails(request: RemoteTypes.DeleteUserDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DeleteUserDetailsResult>>;
	discardPaths(request: RemoteTypes.DiscardPathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DiscardPathsResult>>;
	discoverRepositories(request: RemoteTypes.DiscoverRepositoriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DiscoverRepositoriesResult>>;
	dropStash(request: RemoteTypes.DropStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.DropStashResult>>;
	editRemote(request: RemoteTypes.EditRemoteRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.EditRemoteResult>>;
	editUserDetails(request: RemoteTypes.EditUserDetailsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.EditUserDetailsResult>>;
	enrichRepositories(request: RemoteTypes.EnrichRepositoriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.EnrichRepositoriesResult>>;
	exportRepoConfig(request: RemoteTypes.ExportRepoConfigRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ExportRepoConfigResult>>;
	feedbackInfo(request: RemoteTypes.FeedbackInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.FeedbackInfoResult>>;
	fetch(request: RemoteTypes.FetchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.FetchResult>>;
	fetchIntoLocalBranch(request: RemoteTypes.FetchIntoLocalBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.FetchIntoLocalBranchResult>>;
	fileDiffContent(request: RemoteTypes.FileDiffContentRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.FileDiffContentResult>>;
	fileHunks(request: RemoteTypes.FileHunksRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.FileHunksResult>>;
	ghAccount(request: RemoteTypes.GhAccountRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.GhAccountResult>>;
	ghCreateRepo(request: RemoteTypes.GhCreateRepoRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.GhCreateRepoResult>>;
	ghOwners(request: RemoteTypes.GhOwnersRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.GhOwnersResult>>;
	ghRepoInfo(request: RemoteTypes.GhRepoInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.GhRepoInfoResult>>;
	hooksState(request: RemoteTypes.HooksStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.HooksStateResult>>;
	initRepository(request: RemoteTypes.InitRepositoryRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.InitRepositoryResult>>;
	initSubmodule(request: RemoteTypes.InitSubmoduleRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.InitSubmoduleResult>>;
	invalidateCache(request: RemoteTypes.InvalidateCacheRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.InvalidateCacheResult>>;
	loadBranchBase(request: RemoteTypes.LoadBranchBaseRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadBranchBaseResult>>;
	loadCommits(request: RemoteTypes.LoadCommitsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadCommitsResult>>;
	loadConfig(request: RemoteTypes.LoadConfigRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadConfigResult>>;
	loadRefs(request: RemoteTypes.LoadRefsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadRefsResult>>;
	loadRepoInfo(request: RemoteTypes.LoadRepoInfoRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadRepoInfoResult>>;
	loadRepoSync(request: RemoteTypes.LoadRepoSyncRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadRepoSyncResult>>;
	loadReposSync(request: RemoteTypes.LoadReposSyncRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadReposSyncResult>>;
	loadWorkingTreeSnapshot(request: RemoteTypes.LoadWorkingTreeSnapshotRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LoadWorkingTreeSnapshotResult>>;
	localExcludeState(request: RemoteTypes.LocalExcludeStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LocalExcludeStateResult>>;
	logEvent(request: RemoteTypes.LogEventRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.LogEventResult>>;
	merge(request: RemoteTypes.MergeRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.MergeResult>>;
	mergeContents(request: RemoteTypes.MergeContentsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.MergeContentsResult>>;
	mergeIntoBranch(request: RemoteTypes.MergeIntoBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.MergeIntoBranchResult>>;
	mergeLegacyEntries(request: RemoteTypes.MergeLegacyEntriesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.MergeLegacyEntriesResult>>;
	popStash(request: RemoteTypes.PopStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.PopStashResult>>;
	pullBranch(request: RemoteTypes.PullBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.PullBranchResult>>;
	pushBranch(request: RemoteTypes.PushBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.PushBranchResult>>;
	pushStash(request: RemoteTypes.PushStashRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.PushStashResult>>;
	pushUpstream(request: RemoteTypes.PushUpstreamRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.PushUpstreamResult>>;
	readDraft(request: RemoteTypes.ReadDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ReadDraftResult>>;
	readRepoLocations(request: RemoteTypes.ReadRepoLocationsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ReadRepoLocationsResult>>;
	readState(request: RemoteTypes.ReadStateRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ReadStateResult>>;
	rebase(request: RemoteTypes.RebaseRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.RebaseResult>>;
	removeWorktree(request: RemoteTypes.RemoveWorktreeRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.RemoveWorktreeResult>>;
	renameBranch(request: RemoteTypes.RenameBranchRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.RenameBranchResult>>;
	resetToCommit(request: RemoteTypes.ResetToCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ResetToCommitResult>>;
	resolveConflict(request: RemoteTypes.ResolveConflictRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.ResolveConflictResult>>;
	revertCommit(request: RemoteTypes.RevertCommitRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.RevertCommitResult>>;
	setActiveWorkspaces(request: RemoteTypes.SetActiveWorkspacesRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.SetActiveWorkspacesResult>>;
	sshStatus(request: RemoteTypes.SshStatusRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.SshStatusResult>>;
	stagePaths(request: RemoteTypes.StagePathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.StagePathsResult>>;
	submitFeedback(request: RemoteTypes.SubmitFeedbackRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.SubmitFeedbackResult>>;
	translateAvailable(request: RemoteTypes.TranslateAvailableRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.TranslateAvailableResult>>;
	translateText(request: RemoteTypes.TranslateTextRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.TranslateTextResult>>;
	unshallow(request: RemoteTypes.UnshallowRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.UnshallowResult>>;
	unstagePaths(request: RemoteTypes.UnstagePathsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.UnstagePathsResult>>;
	writeLayout(request: RemoteTypes.WriteLayoutRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteLayoutResult>>;
	writeDraft(request: RemoteTypes.WriteDraftRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteDraftResult>>;
	writeRefFilters(request: RemoteTypes.WriteRefFiltersRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteRefFiltersResult>>;
	writeRepoLocations(request: RemoteTypes.WriteRepoLocationsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteRepoLocationsResult>>;
	writeSettings(request: RemoteTypes.WriteSettingsRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteSettingsResult>>;
	writeWorkspace(request: RemoteTypes.WriteWorkspaceRequest, signal?: AbortSignal): Promise<RemoteCallResult<RemoteTypes.WriteWorkspaceResult>>;
	models(): Promise<RemoteCallResult<RemoteTypes.AiModelsResult>>;
	commit(request: RemoteTypes.AiCommitGenerateRequest, signal?: AbortSignal): AiCommitStream;
	watchDebug(request: RemoteTypes.DebugInfoRequest, signal?: AbortSignal): DebugInfoStream;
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

/** Client Remote 接入实例：每个插件实例一份。 */
export interface ClientRemoteRuntime {
	/**
	 * 安装本包的 Remote 贡献。
	 *
	 * @param service - 页面 `remote` 服务。
	 * @param namespaceOf - 取已挂载的 `remote:sourceControl` 关联服务。
	 * @returns 卸载函数。
	 */
	install(service: ClientRemoteService, namespaceOf: () => SourceControlRemoteNamespace | undefined): () => void;
	/**
	 * 取当前 Remote namespace；贡献尚未挂载时等到挂载完成。
	 *
	 * @returns sourceControl namespace。
	 */
	sourceControlRemote(): Promise<SourceControlRemoteNamespace>;
}

/**
 * 造一份独立的 Client Remote 接入实例。
 *
 * 挂载中的贡献与等待挂载完成的 Promise 都由实例持有。
 *
 * @returns Remote 接入实例。
 */
export function createClientRemote(): ClientRemoteRuntime {
	/** 当前安装的 Remote 贡献。 */
	let installed: InstalledRemote | undefined;
	return {
		install(service, namespaceOf) {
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
					throw new Error(t("未挂载 remote:sourceControl 命名空间"));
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
		},
		async sourceControlRemote() {
			if (installed === undefined) throw new Error(t("客户端没有可用的 Remote 服务"));
			const current = installed;
			const namespace = await current.ready;
			if (installed !== current) throw new Error(t("Remote 贡献已卸载"));
			return namespace;
		},
	};
}

/** 进程内默认的 Client Remote 接入实例；由插件入口在装载时设为实例自己的那一份。 */
let defaultClientRemoteRuntime: ClientRemoteRuntime | undefined;

/**
 * 取当前默认的 Client Remote 接入实例；未显式设置时懒建一份。
 *
 * @returns Remote 接入实例。
 */
export function defaultClientRemote(): ClientRemoteRuntime {
	if (defaultClientRemoteRuntime === undefined) defaultClientRemoteRuntime = createClientRemote();
	return defaultClientRemoteRuntime;
}

/**
 * 读当前默认的 Client Remote 接入实例，不懒建。
 *
 * @returns 已设置的接入实例；未设置时为 undefined。
 */
export function currentClientRemote(): ClientRemoteRuntime | undefined {
	return defaultClientRemoteRuntime;
}

/**
 * 设置默认的 Client Remote 接入实例。
 *
 * @param runtime - 新的接入实例；传 undefined 归还懒建的那一份。
 */
export function setDefaultClientRemote(runtime: ClientRemoteRuntime | undefined): void {
	defaultClientRemoteRuntime = runtime;
}

/**
 * 安装本包的 Remote 贡献。
 *
 * @param service - 页面 `remote` 服务。
 * @param namespaceOf - 取已挂载的 `remote:sourceControl` 关联服务。
 * @returns 卸载函数。
 */
export function installClientRemote(
	service: ClientRemoteService,
	namespaceOf: () => SourceControlRemoteNamespace | undefined,
): () => void {
	return defaultClientRemote().install(service, namespaceOf);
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
	return defaultClientRemote().sourceControlRemote();
}
