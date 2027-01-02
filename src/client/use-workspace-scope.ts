/**
 * 工作区范围的 React 订阅：会话列表、工作区列表与工作区环境任一变化时重新解析。
 */
import React from 'react';
import {
	resolveWorkspaceScope, sameScope, sessionsSourceOf, subscribeAll, workspaceEnvironmentsSourceOf, workspaceListSourceOf,
	type SnapshotSourceLike, type WorkspaceScope, type WorkspaceScopeServices,
} from './workspace-scope.ts';

/**
 * 订阅并解析一个会话的工作区范围。
 *
 * @param services - 会话与工作区客户端服务。
 * @param sessionId - 会话 id。
 * @param fallbackCwd - 无服务快照时从席位 hook 取得的会话目录。
 * @returns 工作区范围；无目录时为 null。
 */
export function useWorkspaceScope(
	services: WorkspaceScopeServices | undefined,
	sessionId: string,
	fallbackCwd?: string,
	projectedWorkingDirectory?: string,
): WorkspaceScope | null {
	const [scope, setScope] = React.useState<WorkspaceScope | null>(() => resolveScope(services, sessionId, fallbackCwd, projectedWorkingDirectory));
	const latest = React.useRef(scope);
	latest.current = scope;
	React.useEffect(() => {
		const compute = (): void => {
			const next = resolveScope(services, sessionId, fallbackCwd, projectedWorkingDirectory);
			if (!sameScope(latest.current, next)) {
				latest.current = next;
				setScope(next);
			}
		};
		compute();
		const sources: Array<SnapshotSourceLike | undefined> = [
			sessionsSourceOf(services?.sessions),
			workspaceListSourceOf(services?.workspaces),
			workspaceEnvironmentsSourceOf(services?.workspaces),
		];
		return subscribeAll(sources, compute);
	}, [services, sessionId, fallbackCwd, projectedWorkingDirectory]);
	return scope;
}

/** 同步解析；会话服务快照缺失时以 fallbackCwd 作为会话行，投影值覆盖快照中的 workingDirectory。 */
function resolveScope(services: WorkspaceScopeServices | undefined, sessionId: string, fallbackCwd?: string, projectedWorkingDirectory?: string): WorkspaceScope | null {
	const sessions = services?.sessions;
	const projected = typeof projectedWorkingDirectory === 'string' && projectedWorkingDirectory !== '' ? projectedWorkingDirectory : undefined;
	if (sessions === undefined || sessionsSourceOf(sessions) === undefined) {
		if (typeof fallbackCwd !== 'string' || fallbackCwd === '') {
			return projected === undefined ? null : resolveWorkspaceScope({ sessionId, sessions: { byId: { [sessionId]: { cwd: projected } } }, workspaces: services?.workspaces });
		}
		return resolveWorkspaceScope({ sessionId, sessions: { byId: { [sessionId]: { cwd: fallbackCwd, projectionValues: projected === undefined ? undefined : { workingDirectory: projected } } } }, workspaces: services?.workspaces });
	}
	if (projected === undefined) return resolveWorkspaceScope({ sessionId, sessions, workspaces: services?.workspaces });
	const scope = resolveWorkspaceScope({ sessionId, sessions, workspaces: services?.workspaces });
	if (scope === null) return null;
	return { ...scope, sessionFolder: projected };
}