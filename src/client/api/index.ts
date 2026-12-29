/**
 * 宿主 API 客户端：把命令发到 POST /dsh-source-control/gg/api。
 *
 * 命令集覆盖提交图查询、分支/标签/贮藏操作、仓库配置与工作区变更。
 * 所有调用都以 JSON 往返，失败以抛出携带 error 文本的 Error 表示。
 * 实现按命令域拆分在同目录下，本文件只列调用方实际使用的导出。
 */
export { callApi, type ApiError } from './http.ts';
export { installClientRemote, type ClientRemoteService, type SourceControlRemoteNamespace } from './remote.ts';
export {
	addSafeDirectory, discoverRepositories, enrichRepositories, initRepository, loadBranchBase, loadGraph, loadRefs,
	loadReposSync, loadWorkingTreeSnapshot, REF_KIND_LABEL, setActiveWorkspaces,
	type GraphData, type GraphStash, type WorkingTreeSnapshot,
} from './repos.ts';
export {
	EMPTY_SNAPSHOT, migrateLegacyState, readState, takePersistedDraft, writeDraft, writeLayout, writeRefFilters, writeSettings,
	writeWorkspace, type PanelLayoutSnapshot, type StateSnapshot,
} from './state.ts';
export {
	applyStash, branchFromStash, commitStaged, discardPaths, dropStash, initSubmodule, loadHooksState, popStash, pushStash,
	removeWorktree, restoreFullHistory, stagePaths, unstagePaths, type HooksState,
} from './working-tree.ts';
export { resolveConflict } from './conflicts.ts';
export { CONFLICT_ACTION_TEXT, loadConflictStagesOf } from './conflict-stages.ts';
export { applyHunk, applyMergeChoices, loadMergeContents, type FileHunk, type MergeContentsPayload } from './merge.ts';
export { addToGitignore, addToLocalExclude, localExcludeState, type IgnoreWriteResult, type LocalExcludeState } from './ignore.ts';
export {
	branchesContaining, compareCommits, fileDiffContent, loadCommitFiles, loadCommitMessage, loadCommitStatsAndMessage,
	type FileDiffContent,
} from './commits.ts';
export {
	abortOperation, checkoutBranch, checkoutCommit, cherrypickCommit, createBranch, deleteBranch, deleteRemoteBranch,
	fetchIntoLocalBranch, merge, mergeIntoBranch, rebase, renameBranch, resetToCommit, revertCommit,
} from './branches.ts';
export { addTag, deleteTag } from './tags.ts';
export {
	addRemote, cancelOperation, createArchive, deleteRemote, deleteUserDetails, editRemote, editUserDetails, exportRepoConfig,
	fetchRepo, loadConfig, pushBranch, pushUpstream,
} from './remotes.ts';
export {
	ghAccount, ghCreatePullRequest, ghCreateRepo, ghRepoInfo, sshStatus, type SshStatusInfo,
} from './github.ts';
export { fetchAiModels, generateCommitMessage, translateAvailable, translateText, type AiModelCatalog } from './ai.ts';
export { matchesRepository, subscribeRepositoryWrites } from './repo-events.ts';
export {
	loadFeedbackInfo, submitFeedback, type FeedbackInfo, type FeedbackType, type LogFileInfo,
} from './feedback.ts';
export { loadDebugInfo, subscribeDebugInfo, type DebugInfoHandlers } from './debug.ts';
export { installClientLog, logClient } from './log.ts';
