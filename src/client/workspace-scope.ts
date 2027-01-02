/**
 * 工作区范围解析：会话所属工作区、工作区环境的文件夹列表与会话当前工作目录。
 *
 * 数据来自 DSH 的公开客户端服务：`workspaces.list`、`workspaces.environments` 与
 * `sessions.list`（含会话投影）。服务缺失或会话不属于任何工作区时退回单目录。
 */
import { normalizePath, folderNameOf } from '../shared/path-key.ts';
import { sessionsListOf, subscribeAll, type SnapshotSourceLike } from './shared/sessions.ts';

/** 会话所属的工作区范围。 */
export interface WorkspaceScope {
	/** 持久化键：有工作区时为 workspaceId，否则为规范化后的主目录路径。 */
	readonly key: string;
	/** 工作区 id；旧宿主或会话不属于任何工作区时为 null。 */
	readonly workspaceId: string | null;
	/** 工作区环境的全部文件夹，顺序保持；第一个是主目录。 */
	readonly folders: readonly string[];
	/** 主目录；无文件夹时为空串。 */
	readonly mainFolder: string;
	/** 会话当前工作目录：`workingDirectory` 投影优先，其次创建时的 `cwd`。 */
	readonly sessionFolder: string;
	/** 工作区标题；没有标题时取主目录末段。 */
	readonly title: string;
}

/** 工作区视图的最小面。 */
export interface WorkspaceViewLike {
	readonly workspaceId?: unknown;
	readonly defaultEnvironmentId?: unknown;
	readonly path?: unknown;
	readonly title?: unknown;
	readonly sessionIds?: unknown;
}

/** 环境视图的最小面。 */
export interface EnvironmentViewLike {
	readonly environmentId?: unknown;
	readonly resources?: unknown;
}

export type { SnapshotSourceLike };
export { subscribeAll };

/** 工作区客户端服务的最小面。 */
export interface WorkspacesServiceLike {
	readonly list?: SnapshotSourceLike;
	readonly environments?: SnapshotSourceLike;
}

/** 本模块用到的客户端服务集合。 */
export interface WorkspaceScopeServices {
	readonly sessions?: unknown;
	readonly workspaces?: unknown;
}

/** 会话行里本模块读取的字段。 */
interface SessionRowLike {
	readonly cwd?: unknown;
	readonly origin?: unknown;
	readonly projectionValues?: { readonly workingDirectory?: unknown } | null | undefined;
}

/** 会话列表快照的最小面。 */
export interface SessionsSnapshotLike {
	readonly byId?: Readonly<Record<string, SessionRowLike | undefined>>;
	readonly projectionsBySession?: Readonly<Record<string, { readonly values?: { readonly workingDirectory?: unknown } | null } | undefined>>;
}

/** 取会话列表源。 */
export function sessionsSourceOf(service: unknown): SnapshotSourceLike | undefined {
	return sessionsListOf(service);
}

/** 取工作区服务上的一个快照源。 */
function sourceOf(service: unknown, key: 'list' | 'environments'): SnapshotSourceLike | undefined {
	const source = (service as WorkspacesServiceLike | undefined)?.[key];
	return source !== undefined && typeof source.getSnapshot === 'function' && typeof source.subscribe === 'function' ? source : undefined;
}

/** 取工作区列表源。 */
export function workspaceListSourceOf(service: unknown): SnapshotSourceLike | undefined {
	return sourceOf(service, 'list');
}

/** 取工作区环境源。 */
export function workspaceEnvironmentsSourceOf(service: unknown): SnapshotSourceLike | undefined {
	return sourceOf(service, 'environments');
}

/** 取一个快照源当前值；失败时为 null。 */
export function snapshotOf(source: SnapshotSourceLike | undefined): unknown {
	if (source === undefined) return null;
	try {
		const snapshot = source.getSnapshot();
		return snapshot !== null && typeof snapshot === 'object' ? snapshot : null;
	} catch {
		return null;
	}
}

/** 从任意路径取末段作为展示名。 */
export { folderNameOf };

/** 把会话服务或会话快照统一为快照。 */
function sessionsSnapshotOf(sessions: unknown): SessionsSnapshotLike | null | undefined {
	if (sessions === null || sessions === undefined) return null;
	const source = sessionsSourceOf(sessions);
	if (source !== undefined) return snapshotOf(source) as SessionsSnapshotLike | null;
	return typeof sessions === 'object' ? sessions : null;
}

/** 解析会话当前工作目录：投影优先，其次创建时的 cwd。 */
export function sessionFolderOf(sessions: unknown, sessionId: string): string {
	const snapshot = sessionsSnapshotOf(sessions);
	if (snapshot === null || snapshot === undefined) return '';
	const row = snapshot.byId?.[sessionId];
	const projectedSession = snapshot.projectionsBySession?.[sessionId]?.values?.workingDirectory;
	if (typeof projectedSession === 'string' && projectedSession !== '') return projectedSession;
	const projectedRow = row?.projectionValues?.workingDirectory;
	if (typeof projectedRow === 'string' && projectedRow !== '') return projectedRow;
	return typeof row?.cwd === 'string' ? row.cwd : '';
}

/** 去重并保留首个写法的文件夹列表。 */
export function normalizeFolders(paths: readonly unknown[]): string[] {
	const byKey = new Map<string, string>();
	for (const path of paths) {
		if (typeof path !== 'string' || path === '') continue;
		const key = normalizePath(path);
		if (key !== '' && !byKey.has(key)) byKey.set(key, path);
	}
	return [...byKey.values()];
}

/** 旧宿主的单目录范围。 */
export function legacyWorkspaceScope(root: string | null | undefined): WorkspaceScope | null {
	if (typeof root !== 'string' || root === '') return null;
	const key = normalizePath(root);
	if (key === '') return null;
	return { key, workspaceId: null, folders: [root], mainFolder: root, sessionFolder: root, title: folderNameOf(root) };
}

/** 从工作区视图与环境视图解析文件夹列表。 */
export function foldersOfWorkspace(workspace: WorkspaceViewLike, environments: readonly EnvironmentViewLike[]): string[] {
	const environmentId = workspace.defaultEnvironmentId;
	const environment = typeof environmentId === 'string'
		? environments.find((item) => item.environmentId === environmentId)
		: undefined;
	const resources = Array.isArray(environment?.resources) ? environment.resources as readonly unknown[] : [];
	const paths: unknown[] = [];
	for (const resource of resources) {
		if (resource !== null && typeof resource === 'object') {
			const entry = resource as { readonly kind?: unknown; readonly path?: unknown };
			if (entry.kind === 'dir' && typeof entry.path === 'string') paths.push(entry.path);
		}
	}
	if (paths.length === 0 && typeof workspace.path === 'string' && workspace.path !== '') paths.push(workspace.path);
	return normalizeFolders(paths);
}

/**
 * 解析会话所属的工作区范围。
 *
 * 有 `workspaces` 服务且会话列在某工作区 `sessionIds` 中时，以该工作区的默认环境文件夹为准，
 * 主键为 workspaceId；否则退回会话当前工作目录的单目录范围。
 */
export function resolveWorkspaceScope(input: {
	readonly sessionId: string;
	readonly sessions?: unknown;
	readonly workspaces?: unknown;
}): WorkspaceScope | null {
	const sessionFolder = sessionFolderOf(input.sessions, input.sessionId);
	const rawList = workspaceListSourceOf(input.workspaces)?.getSnapshot();
	const workspacesSnapshot = rawList !== null && typeof rawList === 'object' ? rawList as { readonly items?: readonly WorkspaceViewLike[] } : null;
	const items: readonly WorkspaceViewLike[] = Array.isArray(workspacesSnapshot?.items) ? workspacesSnapshot.items : [];
	const workspace = items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(input.sessionId));
	if (workspace !== undefined && typeof workspace.workspaceId === 'string' && workspace.workspaceId !== '') {
		const rawEnvironments = workspaceEnvironmentsSourceOf(input.workspaces)?.getSnapshot();
		const environments: readonly EnvironmentViewLike[] = Array.isArray(rawEnvironments) ? rawEnvironments as readonly EnvironmentViewLike[] : [];
		const folders = foldersOfWorkspace(workspace, environments);
		const mainFolder = folders[0] ?? (typeof workspace.path === 'string' ? workspace.path : '');
		if (folders.length > 0 || mainFolder !== '') {
			const title = typeof workspace.title === 'string' && workspace.title !== '' ? workspace.title : folderNameOf(mainFolder);
			return {
				key: workspace.workspaceId,
				workspaceId: workspace.workspaceId,
				folders: folders.length > 0 ? folders : [mainFolder],
				mainFolder,
				sessionFolder: sessionFolder !== '' ? sessionFolder : mainFolder,
				title,
			};
		}
	}
	return legacyWorkspaceScope(sessionFolder);
}

/** 从服务集合解析会话范围。 */
export function scopeOfSession(services: WorkspaceScopeServices | undefined, sessionId: string): WorkspaceScope | null {
	return resolveWorkspaceScope({
		sessionId,
		sessions: services?.sessions,
		workspaces: services?.workspaces,
	});
}

/** 两个范围是否表示同一组文件夹与同一会话目录。 */
export function sameScope(left: WorkspaceScope | null, right: WorkspaceScope | null): boolean {
	if (left === right) return true;
	if (left === null || right === null) return false;
	return left.key === right.key
		&& left.workspaceId === right.workspaceId
		&& left.mainFolder === right.mainFolder
		&& left.sessionFolder === right.sessionFolder
		&& left.folders.length === right.folders.length
		&& left.folders.every((folder, index) => folder === right.folders[index]);
}

/** 范围的全部文件夹（旧单目录范围即单元素）。 */
export function foldersOfScope(scope: WorkspaceScope | null | undefined): readonly string[] {
	return scope?.folders ?? [];
}

/** 范围的路径备用键：主目录或会话目录。 */
export function legacyPathOfScope(scope: WorkspaceScope | null | undefined): string {
	if (scope === null || scope === undefined) return '';
	return scope.mainFolder !== '' ? scope.mainFolder : scope.sessionFolder;
}
