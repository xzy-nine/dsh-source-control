/**
 * 已存会话的工作区根表：迁移按会话 id 查。
 */

/**
 * 解析 sessionId 到工作区根路径。
 *
 * @param sessionId - 会话 id。
 * @returns 工作区根路径；无法还原时为 null。
 */
/** 已存会话的工作区根表；接域时从会话持久化服务读一次，迁移按会话 id 查。 */
let sessionCwds: ReadonlyMap<string, string> = new Map();

export type SessionCwdResolver = (sessionId: string) => string | null;

/**
 * 从已存会话的 header 表取工作区根。
 *
 * 会话持久化服务缺失、会话不在表里时给 null——迁移按「无法还原则丢弃该会话」处理。
 *
 * @param sessionId - 会话 id。
 * @returns 工作区根路径；无法还原时为 null。
 */
export function resolveSessionCwd(sessionId: string): string | null {
	const cwd = sessionCwds.get(sessionId);
	return cwd === undefined ? null : cwd;
}

/**
 * 存下一份会话工作区根表。
 *
 * @param map - 会话 id 到工作区根路径。
 * @returns 无。
 */
export function setSessionCwds(map: ReadonlyMap<string, string>): void {
	sessionCwds = map;
}

/**
 * 清空会话工作区根表。
 *
 * @returns 无。
 */
export function clearSessionCwds(): void {
	sessionCwds = new Map();
}
