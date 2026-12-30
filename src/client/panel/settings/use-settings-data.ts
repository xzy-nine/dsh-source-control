/**
 * 设置数据状态：设置、远端与用户身份读取。
 *
 * 规范设置页经此 hook 独立加载，不依赖面板实例。
 */
import React from 'react';
import { loadSettings, saveSettings } from '../../ui/settings-model.ts';
import { callApi, loadConfig, migrateLegacyState, sshStatus } from '../../api/index.ts';
import { primeStorage, registerStorageFailureReporter } from '../../store/storage.ts';
import { showError } from '../../ui/dialog.ts';
import { errorText } from '../../../shared/error-text.ts';
import { t } from '../../i18n.ts';
import type { Remote, Settings } from '../../shared/types.ts';
import type { UserDetails } from './settings-types.ts';
import type { SettingsSectionCallbacks } from './settings-sections.ts';

/** 设置面板的数据面：设置分区回调加仓库数据。 */
export interface SettingsData extends Pick<SettingsSectionCallbacks,
	'settings' | 'onChange' | 'userDetails' | 'onEditUserDetails' | 'onDeleteUserDetails' | 'onCheckSsh'> {
	readonly remotes: readonly Remote[];
}

/** 规范设置页读取仓库上下文时传给数据 hook 的可选仓库路径。 */
export interface RepoContext {
	readonly cwd?: string | null | undefined;
	readonly workingTreePath?: string | null | undefined;
}

/**
 * 从配置载荷取用户身份；配置缺失时为 null。
 *
 * @param config - `loadConfig` 的 config 字段。
 * @returns 用户身份。
 */
function identityOf(config: unknown): UserDetails | null {
	const identity = (config as { user?: { name?: UserDetails['userName']; email?: UserDetails['userEmail'] } } | undefined)?.user;
	return { userName: identity?.name, userEmail: identity?.email };
}

/**
 * 读取指定仓库的只读数据：远端列表与用户身份；失败时保留空值。
 *
 * 仓库路径缺席时只读全局配置，用户身份取全局值。
 *
 * @param repo - 仓库路径；缺席时读取全局配置。
 * @returns 远端列表与用户身份。
 */
async function readRepoProfile(repo: string | null): Promise<{ remotes: readonly Remote[]; userDetails: UserDetails | null }> {
	if (repo === null) {
		try {
			const { config } = await loadConfig('', []);
			return { remotes: [], userDetails: identityOf(config) };
		} catch {
			return { remotes: [], userDetails: null };
		}
	}
	let remotes: Remote[] = [];
	try {
		const payload = await callApi(repo, { command: 'loadRepoInfo', showRemoteBranches: true, showStashes: true, hideRemotes: [] });
		if (Array.isArray(payload.remotes)) remotes = payload.remotes as Remote[];
	} catch { /* 远端读取失败时保留空列表 */ }
	try {
		const { config } = await loadConfig(repo, remotes.map((item) => item.name));
		return { remotes, userDetails: identityOf(config) };
	} catch {
		return { remotes, userDetails: null };
	}
}

/**
 * 读取并持有设置数据。
 *
 * 仓库上下文缺席时仍加载全局插件设置与全局 git 用户身份，远端保持空值。
 *
 * @param repoContext - 当前仓库上下文；缺席时只提供全局数据。
 * @returns 设置数据面。
 */
export function useSettingsData(repoContext?: RepoContext | null): SettingsData {
	const repo = repoContext?.workingTreePath ?? repoContext?.cwd ?? null;
	const [remotes, setRemotes] = React.useState<readonly Remote[]>([]);
	const [identity, setIdentity] = React.useState<UserDetails | null>(null);
	const [settings, setSettings] = React.useState<Settings>(loadSettings());
	const [reloadSerial, setReloadSerial] = React.useState(0);
	const settingsDirty = React.useRef(false);
	React.useEffect(() => {
		let active = true;
		void readRepoProfile(repo).then((next) => { if (!active) return; setRemotes(next.remotes); setIdentity(next.userDetails); });
		return (): void => { active = false; };
	}, [repo, reloadSerial]);
	React.useEffect(() => {
		let active = true;
		const isActive = (): boolean => active;
		void (async () => {
			try {
				await migrateLegacyState(repo ?? '');
				await primeStorage(repo ?? '');
				if (isActive() && !settingsDirty.current) setSettings(loadSettings());
			} catch {
				/* 预取失败时保留当前设置 */
			}
		})();
		return (): void => { active = false; };
	}, [repo]);
	React.useEffect(() => registerStorageFailureReporter((reason) => {
		void showError(t('状态未能保存到宿主：{__p0__}', { __p0__: reason }));
	}), []);
	const onChange = React.useCallback((next: Settings): void => {
		settingsDirty.current = true;
		setSettings(next);
		saveSettings(next);
	}, []);
	const send = React.useCallback(async (command: string, payload: Record<string, unknown>, location: string): Promise<void> => {
		if (location !== 'global' && repo === null) return;
		try {
			await callApi(repo ?? '', { command, ...payload, location });
			setReloadSerial((value) => value + 1);
		} catch (error) {
			void showError(errorText(error));
		}
	}, [repo]);
	const runUserDetail = React.useCallback((command: string, payload: Record<string, unknown>, location: string): void => {
		const configLocation = location === 'global' ? 'global' : 'local';
		if (configLocation === 'local' && repo === null) return;
		void send(command, payload, configLocation);
	}, [repo, send]);
	const editUser = React.useCallback((name: string, email: string, location: string, deleteLocalName: boolean, deleteLocalEmail: boolean): void => {
		runUserDetail('editUserDetails', { name, email, deleteLocalName, deleteLocalEmail }, location);
	}, [runUserDetail]);
	const deleteUser = React.useCallback((delName: boolean, delEmail: boolean, location: string): void => {
		runUserDetail('deleteUserDetails', { name: delName, email: delEmail }, location);
	}, [runUserDetail]);
	const checkSsh = async (host: string, sshUrl: string, refresh = false): Promise<Awaited<ReturnType<typeof sshStatus>> | null> => {
		if (repo === null) return null;
		try { return await sshStatus(repo, host, refresh, sshUrl); } catch { return null; }
	};
	return {
		settings, onChange, remotes, userDetails: identity,
		onEditUserDetails: editUser, onDeleteUserDetails: deleteUser, onCheckSsh: checkSsh,
	};
}
