/**
 * 设置数据状态：设置、远端、用户身份与模型目录读取。
 *
 * 规范设置页经此 hook 独立加载，不依赖面板实例。
 */
import React from 'react';
import { loadSettings, saveSettings } from '../../ui/settings-model.ts';
import { useAiModelCatalog } from './settings-ai.ts';
import { callApi, loadConfig, sshStatus } from '../../api/index.ts';
import type { Remote, Settings } from '../../shared/types.ts';
import type { UserDetails } from './settings-types.ts';
import type { SettingsSectionCallbacks } from './settings-sections.ts';

/** 设置面板的数据面：设置分区回调加仓库数据。 */
export interface SettingsData extends Pick<SettingsSectionCallbacks,
	'settings' | 'onChange' | 'userDetails' | 'aiModelRead' | 'onEditUserDetails' | 'onDeleteUserDetails' | 'onCheckSsh'> {
	readonly remotes: readonly Remote[];
}

/** 规范设置页读取仓库上下文时传给数据 hook 的可选仓库路径。 */
export interface RepoContext {
	readonly cwd?: string | null | undefined;
	readonly workingTreePath?: string | null | undefined;
}

/**
 * 读取指定仓库的只读数据：远端列表与用户身份；失败时保留空值。
 *
 * @param repo - 仓库路径；缺席时不请求。
 * @returns 远端列表与用户身份。
 */
async function readRepoProfile(repo: string | null): Promise<{ remotes: readonly Remote[]; userDetails: UserDetails | null }> {
	if (repo === null) return { remotes: [], userDetails: null };
	let remotes: Remote[] = [];
	try {
		const payload = await callApi(repo, { command: 'loadRepoInfo', showRemoteBranches: true, showStashes: true, hideRemotes: [] });
		if (Array.isArray(payload.remotes)) remotes = payload.remotes as Remote[];
	} catch { /* 远端读取失败时保留空列表 */ }
	try {
		const { config } = await loadConfig(repo, remotes.map((item) => item.name));
		const identity = (config as { user?: { name?: UserDetails['userName']; email?: UserDetails['userEmail'] } } | undefined)?.user;
		return { remotes, userDetails: { userName: identity?.name, userEmail: identity?.email } };
	} catch {
		return { remotes, userDetails: null };
	}
}

/**
 * 读取并持有设置数据。
 *
 * 仓库上下文缺席时仍加载全局设置与模型目录，远端与用户身份保持空值。
 *
 * @param repoContext - 当前仓库上下文；缺席时只提供全局数据。
 * @returns 设置数据面。
 */
export function useSettingsData(repoContext?: RepoContext | null): SettingsData {
	const repo = repoContext?.workingTreePath ?? repoContext?.cwd ?? null;
	const [remotes, setRemotes] = React.useState<readonly Remote[]>([]);
	const [identity, setIdentity] = React.useState<UserDetails | null>(null);
	const [settings, setSettings] = React.useState<Settings>(loadSettings());
	const aiModelRead = useAiModelCatalog();
	React.useEffect(() => {
		let active = true;
		void readRepoProfile(repo).then((next) => { if (!active) return; setRemotes(next.remotes); setIdentity(next.userDetails); });
		return (): void => { active = false; };
	}, [repo]);
	const onChange = React.useCallback((next: Settings): void => { setSettings(next); saveSettings(next); }, []);
	const send = (command: string, payload: Record<string, unknown>): void => {
		if (repo !== null) void callApi(repo, { command, ...payload }).catch(() => {});
	};
	const editUser = (name: string, email: string, location: string, deleteLocalName: boolean, deleteLocalEmail: boolean): void => {
		send('editUserDetails', { name, email, location, deleteLocalName, deleteLocalEmail });
	};
	const deleteUser = (delName: boolean, delEmail: boolean, location: string): void => {
		send('deleteUserDetails', { name: delName, email: delEmail, location });
	};
	const checkSsh = async (host: string, sshUrl: string, refresh = false): Promise<Awaited<ReturnType<typeof sshStatus>> | null> => {
		if (repo === null) return null;
		try { return await sshStatus(repo, host, refresh, sshUrl); } catch { return null; }
	};
	return {
		settings, onChange, remotes, userDetails: identity, aiModelRead,
		onEditUserDetails: editUser, onDeleteUserDetails: deleteUser, onCheckSsh: checkSsh,
	};
}
