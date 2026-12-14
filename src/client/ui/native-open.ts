/**
 * 原生打开：把当前文件交给宿主的桌面应用打开，或在其文件管理器中定位。
 *
 * 能力来自宿主 Remote 的 desktopFiles 命名空间：探测可用性，可用时列出该文件的注册应用。
 * 宿主不具备桌面能力时整个控件不渲染。
 */
import React from 'react';
import { errorText } from '../../shared/error-text.ts';
import {
	IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, IconRightUpOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { parseNativeFileApplications } from '@deepseek-ai/dsh-native-command/types';
import { logClient } from '../api/log.ts';
import css from '../css/native-open.module.css';
import type {
	DesktopFileOpenRequest, DesktopFileOpenValue, NativeFileApplication,
} from '@deepseek-ai/dsh-api-workspace-files/types';
import { t } from '../i18n.ts';

/**
 * Remote 调用的回投值。
 *
 * 宿主侧的业务失败以 `ok: false` 回投而不让 Promise 失败，因此每个调用点都要读 `ok`；字段按可空
 * 声明，因为客户端 `strict` 关闭、判别联合不收窄。
 */
interface RemoteAnswer<T> {
	readonly ok?: boolean;
	readonly value?: T;
	readonly error?: { readonly code?: string };
}

/** 本模块用到的桌面文件 Remote 切片。 */
interface DesktopFilesRemote {
	canOpen?: () => Promise<RemoteAnswer<boolean>>;
	applications?: (request: { path: string }, signal: AbortSignal) => Promise<RemoteAnswer<readonly NativeFileApplication[]>>;
	open?: (request: DesktopFileOpenRequest, signal: AbortSignal) => Promise<RemoteAnswer<DesktopFileOpenValue>>;
}

/**
 * 读取桌面文件 Remote；未装载时返回 undefined。
 *
 * @param ctx - Cordis 上下文。
 * @returns 具备原生打开能力的 Remote 切片。
 */
function remoteOf(ctx: unknown): DesktopFilesRemote | undefined {
	try {
		const getter = (ctx as { get?: (name: string) => unknown } | null | undefined)?.get;
		if (typeof getter !== 'function') return undefined;
		const remote = getter.call(ctx, 'remote') as { desktopFiles?: DesktopFilesRemote } | undefined | null;
		const desktopFiles = remote?.desktopFiles;
		return desktopFiles !== undefined && typeof desktopFiles.open === 'function' ? desktopFiles : undefined;
	} catch {
		return undefined;
	}
}

/**
 * 原生打开控件：主按钮执行默认动作，菜单列出注册应用与「显示文件位置」。
 *
 * @param props.ctx - Cordis 上下文，用于读取桌面文件 Remote。
 * @param props.path - 要打开的绝对路径。
 * @returns 控件；宿主不支持原生打开时不渲染任何内容。
 */
export function NativeOpenControl({ ctx, path }: { ctx: unknown; path: string }): React.ReactElement | null {
	const remote = React.useMemo(() => remoteOf(ctx), [ctx]);
	const [available, setAvailable] = React.useState(false);
	const [apps, setApps] = React.useState<readonly NativeFileApplication[]>([]);
	const [loading, setLoading] = React.useState(true);
	const [pending, setPending] = React.useState(false);
	const [menuOpen, setMenuOpen] = React.useState(false);
	React.useEffect(() => {
		const controller = new AbortController();
		let cancelled = false;
		if (remote === undefined || typeof remote.canOpen !== 'function') {
			setAvailable(false);
			setLoading(false);
			return;
		}
		void remote.canOpen()
			.then((probe) => {
				if (cancelled) return undefined;
				const usable = probe.ok === true && probe.value === true;
				setAvailable(usable);
				if (!usable || typeof remote.applications !== 'function') return undefined;
				return remote.applications({ path }, controller.signal).then((answer) => {
					if (cancelled) return;
					setApps(answer.ok === true && answer.value !== undefined ? parseNativeFileApplications(answer.value) : []);
				});
			})
			.catch(() => { if (!cancelled) setApps([]); })
			.finally(() => { if (!cancelled) setLoading(false); });
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [remote, path]);
	const run = React.useCallback((request: Pick<DesktopFileOpenRequest, 'action' | 'application'>) => {
		if (remote === undefined || typeof remote.open !== 'function' || pending) return;
		setPending(true);
		setMenuOpen(false);
		void remote.open({ path, ...request }, new AbortController().signal)
			.then((result) => {
				if (result.ok === true) return;
				logClient('W', 'open-in-app', t(`宿主拒绝原生打开 {__p0__}：{__p1__}`, { __p0__: path, __p1__: result.error?.code ?? 'unknown' }));
			})
			.catch((error: unknown) => {
				logClient('W', 'open-in-app', t(`原生打开失败 {__p0__}：{__p1__}`, { __p0__: path, __p1__: errorText(error) }));
			})
			.finally(() => { setPending(false); });
	}, [remote, path, pending]);
	if (!available) return null;
	const preferred: NativeFileApplication | undefined = apps.length === 0 ? undefined : (apps.find((app) => app.default) ?? apps[0]);
	const revealDefault = preferred === undefined;
	const disabled = pending || loading;
	const icon = revealDefault
		? React.createElement(IconFolderOpenOutlineRegular, { size: 13 })
		: preferred.icon === null
			? React.createElement(IconRightUpOutlineRegular, { size: 13 })
			: React.createElement('img', { src: preferred.icon, width: 13, height: 13, alt: '', draggable: false, className: css.appIcon });
	const hasMenu = loading || apps.length + 1 > 1;
	const primaryLabel = revealDefault ? t("在文件管理器中显示") : t(`用 {__p0__} 打开`, { __p0__: preferred.name });
	const main = React.createElement(Tooltip, {
		label: primaryLabel, side: 'bottom', delayMs: 500,
		children: React.createElement('button', {
			type: 'button', className: css.main, disabled, 'aria-label': primaryLabel, 'data-open-path-open': '',
			onClick: () => {
				if (revealDefault) { run({ action: 'reveal' }); return; }
				if (preferred.id !== apps.find((app) => app.default)?.id) { run({ application: preferred.id }); return; }
				run({});
			},
		}, icon),
	});
	const chevron = hasMenu
		? React.createElement('button', {
			type: 'button', className: css.chevron, disabled,
			'aria-haspopup': 'menu', 'aria-expanded': menuOpen && !disabled, 'aria-label': t("更多打开方式"),
			'data-open-path-more': '',
			onClick: () => { setMenuOpen((value) => !value); },
		}, React.createElement(IconChevronDownOutlineRegular, { size: 10 }))
		: null;
	return React.createElement(Menu, {
		className: css.menuAnchor,
		open: menuOpen && !disabled && hasMenu,
		autoFocus: true, portal: true, dense: true, align: 'end',
		onClose: () => { setMenuOpen(false); },
		items: apps.map((app) => ({
			id: `app:${app.id}`,
			icon: app.icon === null
				? React.createElement(IconRightUpOutlineRegular)
				: React.createElement('img', { src: app.icon, width: 14, height: 14, alt: '', draggable: false, className: css.appIcon }),
			label: app.id === preferred?.id ? t(`{__p0__}（默认）`, { __p0__: app.name }) : app.name,
		})),
		footer: [{
			id: 'reveal',
			icon: React.createElement(IconFolderOpenOutlineRegular),
			label: revealDefault ? t("在文件管理器中显示（默认）") : t("在文件管理器中显示"),
		}],
		onSelect: (id: string) => {
			if (id === 'reveal') { run({ action: 'reveal' }); return; }
			run({ application: id.slice(4) });
		},
		anchor: React.createElement('div', {
			className: css.split, 'data-open-target': 'file', 'data-state': disabled ? 'busy' : 'idle',
		}, main, chevron),
	});
}