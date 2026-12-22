/**
 * 远程相关动作：SSH 校验、发布、同步、双向覆盖与同步按钮的右键菜单。
 *
 * 这些动作只依赖当前仓库、远端列表、推送钩子勾选与面板的 run/withProgress，
 * 因此集中在一个 hook 里；面板只接线，不持有过程状态。
 */
import React from 'react';
import {
	addRemote, fetchRepo, ghAccount, ghCreateRepo, merge, pushBranch, pushUpstream, resetToCommit,
	sshStatus, throwIfError,
} from '../api/index.ts';
import type { SshStatusInfo } from '../api/index.ts';
import { showCheckbox, showMessage, showSelect, showTabbedForm, type CheckboxOptions, type FormPage } from '../ui/dialog.ts';
import { showContextMenu } from '../ui/context-menu.ts';
import { refIdOf } from '../shared/ref-id.ts';
import { upstreamPartsFromRef, upstreamPartsFromShortName } from '../../shared/upstream-ref.ts';
import { remoteHostOf, toHttpsRemoteUrl, toSshRemoteUrl } from '../git/remote-url.ts';
import { checkoutFailureText } from './git-messages.ts';
import { REMOTE_PROTOCOLS } from '../ui/settings-model.ts';
import type { HookSelection } from './hook-selection.ts';
import { textOf, trimmedTextOf } from '../shared/text.ts';
import type { BusyFlags, RepoSync, Settings } from '../shared/types.ts';
import type { PanelActionDeps } from './action-deps.ts';
import { t } from '../i18n.ts';

/** 远程动作的依赖面。 */
export interface RemoteSyncDeps extends HookSelection {
	/** 当前选中的工作树路径。 */
	readonly workingTreePath: string | null;
	/** 所属仓库节点名称；发布时预填仓库名。 */
	readonly selectedRepoName: string;
	/** 当前分支的领先/落后与上游。 */
	readonly currentSync: RepoSync | undefined;
	/** 面板状态里的远端列表与当前分支名。 */
	readonly remotes: readonly { readonly name: string; readonly url?: string | null }[];
	readonly head: string | null;
	/** 当前设置。 */
	readonly settings: Settings;
	/** 忙碌分级。 */
	readonly busyFlags: BusyFlags;
	/** 面板动作依赖：run、withProgress 与 announce。 */
	readonly actions: PanelActionDeps;
}

/** 远程动作。 */
export interface RemoteSync {
	/** 读取本地 SSH 状态。 */
	readonly handleCheckSsh: (host: string, sshUrl: string, refresh?: boolean) => Promise<SshStatusInfo | null>;
	/** 发布当前本地分支。 */
	readonly handlePublish: () => void;
	/** 同步：抓取后按领先/落后合并或推送。 */
	readonly handleSync: () => void;
	/** 同步按钮的右键菜单。 */
	readonly handleSyncContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
	/** 推送某个仓库的当前分支到其上游，失败时报错。 */
	readonly pushCurrentBranch: (
		repoPath?: string, skipHooks?: boolean, cancelKey?: string,
		target?: { readonly remote: string; readonly branch: string } | null,
	) => Promise<void>;
	/** 是否可用同步按钮的右键覆盖项。 */
	readonly overwriteChoicesAvailable: boolean;
}

/** 一次「整体覆盖」的目标：当前同步状态、工作树路径与上游的远程/分支拆分。 */
interface OverwriteTarget {
	readonly sync: RepoSync;
	readonly path: string;
	readonly parts: { remote: string; branch: string };
}

/**
 * 推送一个分支，失败时抛出首个错误。
 *
 * `pushBranch` 把失败收集成列表返回而不抛错；面板的 `run` 用异常决定是否报错，因此
 * 两者之间需要这一层。四处推送都经它，错误改写的时机只有一处。
 *
 * @param path - 仓库路径。
 * @param branch - 本地分支名。
 * @param remotes - 目标远程。
 * @param skipHooks - 是否跳过推送钩子。
 * @param mode - 推送模式；省略时按配置。
 * @returns 推送完成。
 */
async function pushOrThrow(
	path: string,
	branch: string,
	remotes: readonly string[],
	skipHooks: boolean,
	mode?: 'force',
): Promise<void> {
	const errors = await pushBranch(path, branch, remotes, skipHooks, mode);
	if (errors.length > 0) throw new Error(errors.join('\n'));
}

/**
 * 把上游短名写成交给 git 的完整引用。
 *
 * 本地分支名可能形如 `远程名/分支名`，与同名的远程跟踪分支撞名，短名会被 git 解析到本地分支。
 *
 * @param upstream - 上游短名。
 * @returns 完整引用名。
 */
function remoteTrackingRef(sync: RepoSync): string {
	// 完整引用由宿主给出（git 的 %(upstream) / branch.upstream），有则直接用它；缺失时按短名拼远程跟踪引用。
	return sync.upstreamRef ?? refIdOf(sync.upstream ?? '', 'remote');
}

/**
 * 把上游名拆成远程名与分支名。
 *
 * 上游记作 `<远程>/<分支>`（如 `origin/main`），远程名可能含斜杠以外字符；
 * 没有斜杠时无法判定远程，返回 null。
 *
 * @param upstream - 上游引用名；null 表示没有上游。
 * @returns 远程名与该远程上的分支名。
 */
export function upstreamPartsOf(sync: RepoSync | undefined): { remote: string; branch: string } | null {
	if (sync === undefined) return null;
	// 优先用完整引用：远程名与源分支由 git 给出，不必从短名猜种类或拆前缀。
	const fromRef = upstreamPartsFromRef(sync.upstreamRef);
	if (fromRef !== null) return fromRef.remote === null ? null : { remote: fromRef.remote, branch: fromRef.branch };
	// 宿主未给出完整引用时退回短名拆分。
	return upstreamPartsFromShortName(sync.upstream);
}

/**
 * 组装远程动作。
 *
 * @param deps - 见 {@link RemoteSyncDeps}。
 * @returns 远程动作。
 */
export function useRemoteSync(deps: RemoteSyncDeps): RemoteSync {
	const {
		workingTreePath, selectedRepoName, currentSync, remotes, head, settings, busyFlags,
		pushHookActive, runHooks, setRunHooks, actions,
	} = deps;
	const { run, withProgress, announce } = actions;

	/**
	 * 推送某个仓库的当前分支到其上游，失败时报错。
	 *
	 * `pushUpstream` 把失败放在返回值里而不抛错，因此这里显式检查，避免静默失败。
	 * 未配置远程或当前分支没有上游时，git 给出的是多行长文，这里替换为可读提示；
	 * 这两类提示按 git 的实际措辞匹配，措辞变化时退回原文。
	 *
	 * @param repoPath - 目标仓库路径；省略时用当前选中的工作树。
	 * @param skipHooks - 是否跳过推送钩子（`--no-verify`）。
	 * @returns 无。
	 */
	const pushCurrentBranch = React.useCallback(async (
		repoPath?: string, skipHooks = false, cancelKey = '',
		target: { readonly remote: string; readonly branch: string } | null = null,
	): Promise<void> => {
		const error = await pushUpstream(repoPath ?? (workingTreePath as string), skipHooks, cancelKey, target);
		if (error === null) return;
		if (/no configured push destination|no configured remote/i.test(error)) {
			throw new Error(t("未配置远程仓库，请先在设置中添加远程。"));
		}
		if (/has no upstream branch/i.test(error)) {
			throw new Error(t("当前分支没有上游分支，请先设置上游后再推送。"));
		}
		throw new Error(error);
	}, [workingTreePath]);

	/**
	 * 读取本地 SSH 状态；结果由宿主按探测目标缓存，设置面板与发布流程共用这一入口。
	 *
	 * @param host - 目标主机名。
	 * @param sshUrl - 该主机的 SSH 远程地址；空串时宿主退回 ssh 握手探测。
	 * @param refresh - 为 true 时忽略宿主缓存重新探测。
	 * @returns SSH 状态；没有工作区或请求失败时为 null。
	 */
	const handleCheckSsh = React.useCallback(async (host: string, sshUrl: string, refresh = false) => (
		workingTreePath === null ? null : withProgress('network', () => sshStatus(workingTreePath, host, refresh, sshUrl))
	), [workingTreePath, withProgress]);

	/**
	 * 校验目标主机的 SSH 可用性：客户端、私钥与认证。
	 *
	 * @param host - 目标主机名。
	 * @param sshUrl - 该主机的 SSH 远程地址；空串时按主机名探测。
	 * @returns 就绪时为 true；否则说明原因并返回 false。
	 */
	const ensureSshReady = React.useCallback(async (host: string, sshUrl: string): Promise<boolean> => {
		const status = await handleCheckSsh(host, sshUrl);
		if (status !== null && status.ready) return true;
		await showMessage({
			title: t("SSH 未就绪"),
			message: status === null ? t("无法获取本地 SSH 状态，请稍后重试。") : status.message ?? t(`本地 SSH 无法用于 {__p0__}。`, { __p0__: status.host }),
		});
		return false;
	}, [handleCheckSsh]);

	const askRemoteSource = React.useCallback(async (branch: string): Promise<
		| { kind: 'manual'; name: string; url: string; protocol: 'https' | 'ssh' }
		| { kind: 'github'; owner: string; name: string; private: boolean; description: string; protocol: 'https' | 'ssh' }
		| null
	> => {
		const account = await withProgress('network', () => ghAccount(workingTreePath as string));
		const ghReady = account !== null && account.loggedIn
			&& account.owners.length > 0
			&& !account.unavailable.some((item) => item.feature === 'create-repo');
		// 仓库名预填存储库区域显示的名称，即所选节点的末段目录名。
		const repoName = selectedRepoName;
		const user = account?.user ?? '';
		const orgs = (account?.owners ?? []).filter((owner) => owner !== user);
		const protocolField = {
			type: 'select' as const, name: 'protocol', label: t("协议"), value: 'https', options: REMOTE_PROTOCOLS,
		};

		const manualPage: FormPage = {
			value: 'manual',
			label: t("手动输入地址"),
			message: t("填写已有远程仓库的地址。"),
			fields: [
				{ type: 'text', name: 'name', label: t("远程名"), value: 'origin', placeholder: 'origin' },
				{ type: 'text', name: 'url', label: t("远程地址"), placeholder: t("https://github.com/owner/repo.git 或 git@github.com:owner/repo.git") },
				protocolField,
			],
		};
		const unavailableNote = account !== null && account.loggedIn
			? account.unavailable.find((item) => item.feature === 'create-repo')?.message ?? ''
			: t("未检测到可用的 GitHub 登录，请先运行 gh auth login。");

		const pages: [FormPage, ...FormPage[]] = ghReady
			? [
				{
					value: 'github',
					label: t("新建 GitHub 仓库"),
					message: t(`仓库将创建在所选账号下，并把分支 {__p0__} 推送上去。`, { __p0__: branch }),
					fields: [
						{
							// 账户类型决定下一级：个人账号直接用当前账号，组织再选具体组织。
							// 没有加入任何组织时不显示该字段，避免出现无选项的分支。
							type: 'select', name: 'accountType', label: t("账户类型"), value: 'user',
							options: [
								{ value: 'user', label: t(`个人（{__p0__}）`, { __p0__: user }) },
								{ value: 'org', label: t("组织") },
							],
							visibleWhen: () => orgs.length > 0,
						},
						{
							type: 'dropdown', name: 'owner', label: t("组织"), value: orgs[0] ?? '',
							options: orgs.map((org) => ({ value: org, label: org })),
							visibleWhen: (values: Record<string, unknown>) => orgs.length > 0 && values.accountType === 'org',
						},
						{ type: 'text', name: 'name', label: t("仓库名"), value: repoName, placeholder: 'my-repo' },
						{
							type: 'select', name: 'visibility', label: t("可见性"), value: 'private', options: [
								{ value: 'private', label: t("私有") },
								{ value: 'public', label: t("公开") },
							],
						},
						protocolField,
						{ type: 'text', name: 'description', label: t("简介（可选）"), placeholder: '' },
					],
				},
				manualPage,
			]
			: [
				{
					...manualPage,
					message: t(`当前仓库还没有远程仓库，请输入地址后发布。\n{__p0__}`, { __p0__: unavailableNote }).trim(),
				},
			];

		const form = await showTabbedForm({ title: t("发布"), pages, confirmLabel: t("发布") });
		if (form === null) return null;
		if (form.page === 'github') {
			const name = trimmedTextOf(form.name);
			if (name === '') return null;
			// 个人账号固定为当前登录用户；组织取所选组织。组织为空时退回个人账号。
			const chosenOrg = trimmedTextOf(form.owner);
			const owner = form.accountType === 'org' && chosenOrg !== '' ? chosenOrg : user;
			if (owner === '') return null;
			// 选 SSH 时先确认本机可认证，避免仓库已建好却推送失败。
			if (form.protocol === 'ssh' && !await ensureSshReady('github.com', '')) return null;
			return {
				kind: 'github',
				owner,
				name,
				private: textOf(form.visibility, 'private') !== 'public',
				description: trimmedTextOf(form.description),
				protocol: form.protocol === 'ssh' ? 'ssh' : 'https',
			};
		}
		const name = trimmedTextOf(form.name) === '' ? 'origin' : trimmedTextOf(form.name);
		let url = trimmedTextOf(form.url);
		if (url === '') return null;
		if (form.protocol === 'ssh') {
			const sshUrl = toSshRemoteUrl(url);
			if (sshUrl === null) {
				await showMessage({ title: t("无法转换"), message: t("该地址不是 HTTP(S) 或 SSH 形态的远程地址，无法按 SSH 发布。") });
				return null;
			}
			const host = remoteHostOf(url);
			if (sshUrl !== url && !await ensureSshReady(host === '' ? 'github.com' : host, sshUrl)) return null;
			url = sshUrl;
		} else {
			// 选择 HTTPS 时把 SSH 形态的地址换算回 HTTPS；不可换算的地址按原样使用。
			url = toHttpsRemoteUrl(url) ?? url;
		}
		return { kind: 'manual', name, url, protocol: form.protocol === 'ssh' ? 'ssh' : 'https' };
	}, [workingTreePath, selectedRepoName, withProgress, ensureSshReady]);

	/**
	 * 发布当前本地分支：推送到选定远程并建立上游。
	 *
	 * 单一远程直接推送；多个远程弹窗选择；没有远程时可选 GitHub 建仓或手工输入地址。
	 */
	const handlePublish = React.useCallback(() => {
		if (busyFlags.network || workingTreePath === null || currentSync === undefined || currentSync.branch === null) return;
		const branch = currentSync.branch;
		const path = workingTreePath;
		// 推送钩子激活且取消勾选时该次跳过；推送完成后回到默认勾选。
		const skipHooks = pushHookActive && !runHooks;
		const publishDone = (): void => { setRunHooks(true); };
		void (async () => {
			let remote = '';
			if (remotes.length === 1) {
				remote = remotes[0].name;
			} else if (remotes.length > 1) {
				const picked = await showSelect({
					title: t("发布到远程仓库"),
					message: t(`把分支 {__p0__} 推送到哪个远程仓库？`, { __p0__: branch }),
					// 段内只放名称（过长时截断），地址放在控件下方整行显示。
					options: remotes.map((item) => ({
						value: item.name,
						label: item.name,
						description: item.url ?? '',
					})),
				});
				if (picked === null || picked === '') return;
				remote = picked;
			} else {
				const source = await askRemoteSource(branch);
				if (source === null) return;
				if (source.kind === 'github') {
					await run('network', async () => {
						const url = await ghCreateRepo(path, {
							name: source.name, owner: source.owner, private: source.private, description: source.description,
							protocol: source.protocol,
						});
						await announce(t(`已发布到 {__p0__}`, { __p0__: url }), 'success');
					}, undefined, undefined, { intent: t("发布到 GitHub 新仓库") });
					return;
				}
				await run('network', async () => {
					const addError = await addRemote(path, source.name, source.url, null, false);
					if (addError !== null) throw new Error(addError);
					await pushOrThrow(path, branch, [source.name], skipHooks);
				}, undefined, undefined, { intent: t("添加远程并推送（发布）") });
				publishDone();
				return;
			}
			await run('network', async () => { await pushOrThrow(path, branch, [remote], skipHooks); }, undefined, undefined, { intent: t(`推送分支 {__p0__}`, { __p0__: branch }) });
			publishDone();
		})();
	}, [busyFlags.network, remotes, currentSync, workingTreePath, run, askRemoteSource, announce, pushHookActive, runHooks, setRunHooks]);

	/**
	 * 同步：抓取当前分支的上游后再按领先/落后合并或推送。
	 *
	 * 只抓当前分支的上游那一个远程分支。抓全部远程会连同无关远程的全部分支一起传输，
	 * 另起一个分支全在本地没有的远程时一次抓取就要数分钟，把同步按钮拖到超时。
	 * 需要抓其他远程时用「抓取」入口。
	 */
	const handleSync = (): void => {
		if (busyFlags.network || workingTreePath === null) return;
		const skipHooks = pushHookActive && !runHooks;
		const parts = upstreamPartsOf(currentSync);
		void run('network', async (cancelKey, reportPhase) => {
			// 三个阶段各自声明：等待时能看出卡在哪一段，而不是只看到「同步」。
			// 每个阶段都用同一个停止键登记，用户在任意一段停止都能落到当时在跑的那个进程上。
			reportPhase(t("抓取"));
			if (parts === null) {
				await fetchRepo(workingTreePath, null, settings.fetchAndPrune, settings.fetchAndPruneTags, null, cancelKey);
			} else {
				await fetchRepo(workingTreePath, parts.remote, false, false, parts.branch, cancelKey);
			}
			if (currentSync !== undefined && currentSync.behind > 0 && currentSync.upstream !== null) {
				reportPhase(t("合并"));
				throwIfError(await merge(workingTreePath, remoteTrackingRef(currentSync), false, false, false, cancelKey), checkoutFailureText);
			}
			if (currentSync !== undefined && currentSync.ahead > 0 && head !== null) {
				reportPhase(t("推送"));
				/*
				 * 显式给出上游的远程与分支：上游分支名与本地分支名不同时，不带 refspec 的推送会被
				 * push.default=simple 拒绝。只在这条同步路径上传，其余调用保持原有语义。
				 */
				await pushCurrentBranch(undefined, skipHooks, cancelKey, parts);
			}
		}, undefined, undefined, { intent: t("同步（抓取 + 合并或推送）"), cancellable: true }).finally(() => { setRunHooks(true); });
	};

	/**
	 * 取当前分支与其上游的拆分结果；不可用时为 null。
	 *
	 * 两项「整体覆盖」都要先做这一判定：本地与上游都必须存在，且都带分支名。
	 *
	 * @returns 上游拆分与本地分支名；不可用时为 null。
	 */
	const overwriteTarget = (): OverwriteTarget | null => {
		const sync = currentSync;
		const parts = upstreamPartsOf(sync);
		if (sync === undefined || workingTreePath === null || parts === null || sync.branch === null) return null;
		return { sync, path: workingTreePath, parts };
	};

	/**
	 * 两项整体覆盖的公共流程：目标不可用时直接返回，否则进入勾选确认。
	 *
	 * 确认框的文案与执行体由调用方给出；本函数只负责目标判定、判空与「未确认即不执行」。
	 *
	 * @param act - 拿到目标后的执行体；`withCheckbox` 在用户勾选并确认后调用 `run`。
	 * @returns 无。
	 */
	const confirmOverwrite = (act: (target: OverwriteTarget & {
		readonly branch: string;
		readonly withCheckbox: (options: CheckboxOptions, exec: () => Promise<void>) => void;
	}) => void): void => {
		const target = overwriteTarget();
		if (target === null) return;
		act({
			...target,
			branch: target.sync.branch as string,
			// 点击处理函数不返回 promise：未确认或执行中的失败都在 run 内部收口。
			withCheckbox: (options, exec) => {
				void (async () => {
					if (await showCheckbox(options)) await exec();
				})();
			},
		});
	};

	/** 一次覆盖的完整目标：同步状态、工作树路径、上游拆分与本地分支名。 */
	type OverwriteCall = OverwriteTarget & { readonly branch: string };

	/**
	 * 一项整体覆盖：确认框文案与执行体由调用方给出。
	 *
	 * 两项覆盖共用同一个骨架：目标不可用时直接返回，否则进入勾选确认，未勾选即不执行。
	 *
	 * @param optionsOf - 由覆盖目标给出确认框文案；上游为空时由调用方兜底。
	 * @param exec - 用户勾选并确认后的执行体。
	 * @returns 点击处理函数。
	 */
	const overwriteAction = (
		optionsOf: (target: OverwriteCall) => CheckboxOptions,
		exec: (target: OverwriteCall) => Promise<void>,
	): (() => void) => () => {
		confirmOverwrite((target) => {
			const call: OverwriteCall = { ...target };
			const { withCheckbox } = target;
			withCheckbox(optionsOf(call), async () => { await exec(call); });
		});
	};

	/** 用本地分支覆盖远程分支：远程独有的提交会被丢弃。 */
	const overwriteRemoteWithLocal = React.useCallback(() => {
		const skipHooks = pushHookActive && !runHooks;
		overwriteAction(
			({ sync, parts, branch }) => ({
				title: t("用本地覆盖远程"),
				message: t(`把本地 {__p0__} 强制推送到 {__p1__}/{__p2__}：远程分支上独有的 {__p3__} 个提交会被丢弃，推送后无法恢复。`, { __p0__: branch, __p1__: parts.remote, __p2__: parts.branch, __p3__: String(sync.behind) }),
				checkboxLabel: t("我确认用本地分支覆盖远程分支"),
				confirmLabel: t("覆盖远程"), danger: true,
			}),
			async ({ path, parts, branch }) => {
				await run('network', async () => { await pushOrThrow(path, branch, [parts.remote], skipHooks, 'force'); }, undefined, undefined, { intent: t("用本地覆盖远程（强制推送）") });
			},
		)();
	}, [currentSync, workingTreePath, pushHookActive, runHooks, run, overwriteAction]);

	/** 用远程分支覆盖本地分支：本地独有的提交与已跟踪改动会被丢弃。 */
	const overwriteLocalWithRemote = React.useCallback(() => {
		overwriteAction(
			({ sync, branch }) => ({
				title: t("用远程覆盖本地"),
				message: t(`把本地 {__p0__} 重置到 {__p1__}：本地独有的 {__p2__} 个提交与已跟踪文件的未提交改动都会被丢弃（未跟踪文件保留），重置后无法恢复。`, { __p0__: branch, __p1__: String(sync.upstream), __p2__: String(sync.ahead) }),
				checkboxLabel: t("我确认用远程分支覆盖本地分支"),
				confirmLabel: t("覆盖本地"), danger: true,
			}),
			async ({ sync, path, parts }) => {
				await run('history', async () => {
					// 只抓要被采用的那一个远程分支：整包抓取会把它名下其他分支的缺失对象一并下载。
					await fetchRepo(path, parts.remote, false, false, parts.branch);
					const error = await resetToCommit(path, remoteTrackingRef(sync), 'hard');
					if (error !== null) throw new Error(error);
				}, undefined, undefined, { intent: t("用远程覆盖本地（硬重置）") });
			},
		)();
	}, [currentSync, workingTreePath, run, overwriteAction]);

	/** 同步按钮的右键菜单：双向分叉时给出两种整体覆盖。 */
	const handleSyncContextMenu = React.useCallback((event: React.MouseEvent<HTMLElement>) => {
		event.preventDefault();
		event.stopPropagation();
		const { clientX, clientY } = event;
		showContextMenu({
			x: clientX, y: clientY,
			items: [
				{
					title: t("用本地覆盖远程（强制推送）"), danger: true,
					onClick: () => { overwriteRemoteWithLocal(); },
				},
				{
					title: t("用远程覆盖本地（硬重置）"), danger: true,
					onClick: () => { overwriteLocalWithRemote(); },
				},
			],
		});
	}, [currentSync, overwriteRemoteWithLocal, overwriteLocalWithRemote]);

	const overwriteChoicesAvailable = leadGapOf(currentSync);

	return {
		handleCheckSsh, handlePublish, handleSync, handleSyncContextMenu, overwriteChoicesAvailable, pushCurrentBranch,
	};
}

/**
 * 本地与上游是否各有对方没有的提交。
 *
 * @param sync - 当前分支的同步状态。
 * @returns 双向分叉时为 true。
 */
function leadGapOf(sync: RepoSync | undefined): boolean {
	return sync !== undefined && sync.ahead > 0 && sync.behind > 0;
}