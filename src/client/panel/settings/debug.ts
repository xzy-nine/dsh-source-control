/**
 * 调试信息页签：宿主运行态的只读展示。
 *
 * 页签可见且页面在前台时订阅宿主实时推送（事件驱动），切走页签或页面隐藏时退订；失败后可重试。
 * 页面分四组：子进程与并发、被监视的工作区、被拒绝的仓库与缓存占用、日志位置。只读不写。
 */
import React from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { subscribeDebugInfo, logClient } from '../../api/index.ts';
import type { DebugInfo } from '../../../shared/debug-info.ts';
import { Section } from './settings-rows.ts';
import css from '../../css/settings.module.css';
import { t } from '../../i18n.ts';

/**
 * 一行「名称 —— 值」。
 *
 * @param props.label - 指标名。
 * @param props.value - 显示值。
 * @param props.note - 补充说明；省略时不显示。
 * @returns 行元素。
 */
function dbgRow({ label, value, note = null }: { label: string; value: string; note?: string | null }): React.ReactElement {
	return React.createElement('div', { className: css.dbgRow },
		React.createElement('span', { className: css.dbgLabel }, label),
		React.createElement('span', { className: css.dbgValue }, value),
		note === null ? null : React.createElement('span', { className: css.dbgNote }, note),
	);
}

/**
 * 一段等宽路径文本，可换行、不截断。
 *
 * @param text - 路径文本。
 * @returns 文本元素。
 */
function dbgPath(text: string): React.ReactElement {
	return React.createElement('div', { className: css.dbgPath }, text);
}

/**
 * 时长文本。
 *
 * @param ms - 毫秒数。
 * @returns 不足一秒按毫秒、其余按秒显示。
 */
function durationText(ms: number): string {
	return ms < 1000 ? `${String(Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** 调试信息页签属性。 */
export interface DebugTabProps {
	/** 会话工作区路径；运行态与它无关。保留供调用方传入。 */
	readonly cwd: string | null;
}

/** 正在跑的子进程时长刷新节拍（毫秒）：仅本地重算，不向宿主发请求。 */
const TICK_MS = 1000;

/**
 * 调试信息页签。
 *
 * @param props - 见 {@link DebugTabProps}。
 * @returns 页签元素。
 */
export function DebugTab(_props: DebugTabProps): React.ReactElement {
	// undefined 表示尚未收到首帧，null 表示订阅失败；两者在界面上分开显示。
	const [info, setInfo] = React.useState<DebugInfo | null | undefined>(undefined);
	// 重试序号：失败后重建订阅。
	const [serial, setSerial] = React.useState(0);
	// 页面可见性：隐藏时退订，重新可见时重连。
	const [pageVisible, setPageVisible] = React.useReducer(() => document.visibilityState !== 'hidden', typeof document === 'undefined' ? true : document.visibilityState !== 'hidden');

	React.useEffect(() => {
		if (typeof document === 'undefined') return undefined;
		const onVisibility = (): void => { setPageVisible(); };
		document.addEventListener('visibilitychange', onVisibility);
		return () => { document.removeEventListener('visibilitychange', onVisibility); };
	}, []);

	// 本地时钟：实时重算「最长耗时」等随时间增长的显示值。
	const [now, setNow] = React.useState<number>(Date.now);

	// 可见时订阅宿主推送；离开页签（卸载）或页面隐藏时退订。
	React.useEffect(() => {
		if (!pageVisible) return undefined;
		const controller = new AbortController();
		let active = true;
		setInfo(undefined);
		void subscribeDebugInfo({
			onInfo: (data) => { if (active) { setInfo(data); setNow(Date.now()); } },
			onError: (message) => {
				if (!active) return;
				setInfo(null);
				logClient('W', 'debug', `读取调试信息失败：${message}`);
			},
			signal: controller.signal,
		});
		return () => { active = false; controller.abort(); };
	}, [pageVisible, serial]);

	// 有在跑的子进程时每秒本地重算一次耗时；无在跑进程时无需计时。
	const hasRunning = info !== undefined && info !== null && info.children.total > 0;
	React.useEffect(() => {
		if (!hasRunning) return undefined;
		const timer = setInterval(() => { setNow(Date.now()); }, TICK_MS);
		return () => { clearInterval(timer); };
	}, [hasRunning]);

	const reload = (): void => { setSerial((value) => value + 1); };
	if (info === undefined) return React.createElement('div', { className: css.dbgWrap }, React.createElement('div', { className: css.fbNote }, t("读取中…")));
	if (info === null) {
		return React.createElement('div', { className: css.dbgWrap },
			React.createElement('div', { className: css.fbNote }, t("读取失败，详情见宿主日志。")),
			React.createElement('div', { className: css.fbActions }, React.createElement(Button, { onClick: reload }, t("重试"))),
		);
	}
	// 最长耗时按本地时钟实时计算，不依赖宿主每次推送的静态值。
	const longestMs = info.children.longestSince !== null && info.children.longestSince !== undefined
		? Math.max(0, now - info.children.longestSince)
		: info.children.longestMs;

	const workspaceBlocks = info.workspaces.map((workspace) => React.createElement('div', { className: css.dbgBlock, key: workspace.root },
		React.createElement('div', { className: css.dbgRow },
			React.createElement('span', { className: workspace.active ? css.dbgLive : css.dbgIdle }, workspace.active ? t("显示中") : t("已切走")),
			React.createElement('span', { className: css.dbgNote }, t(`{__p0__} 个仓库`, { __p0__: String(workspace.repos.length) })),
		),
		dbgPath(workspace.root),
		...workspace.repos.map((repo) => React.createElement('div', { className: css.dbgPath, key: repo }, `· ${repo}`)),
	));
	const unsafeBlocks = info.unsafe.map((item) => React.createElement('div', { className: css.dbgBlock, key: item.repo },
		dbgPath(item.repo),
		dbgPath(t(`建议目录：{__p0__}`, { __p0__: item.directory })),
	));

	return React.createElement('div', { className: css.dbgWrap },
		React.createElement(Section, { title: t("子进程") },
			dbgRow({ label: t("运行中"), value: String(info.children.total) }),
			longestMs === null ? null : dbgRow({ label: t("最长耗时"), value: durationText(longestMs) }),
			...info.children.groups.map((group) => dbgRow({ label: group.command, value: String(group.count) })),
			info.children.total === 0 ? React.createElement('div', { className: css.fbNote }, t("没有在运行的子进程。")) : null,
		),
		React.createElement(Section, { title: t("只读并发") },
			dbgRow({ label: t("已占用"), value: `${String(info.gate.running)} / ${String(info.gate.limit)}` }),
			dbgRow({ label: t("排队"), value: String(info.gate.waiting) }),
			dbgRow({ label: t("写操作"), value: info.idle ? t("空闲") : t("进行中") }),
		),
		info.operations.length === 0 ? null : React.createElement(Section, { title: t("在跑的 git 操作") },
			...info.operations.map((operation, index) => React.createElement('div', { className: css.dbgBlock, key: `${operation.repo}${String(index)}` },
				dbgRow({ label: operation.kind + (operation.readOnly ? t("（只读）") : t("（写）")), value: '' }),
				dbgPath(operation.repo),
			)),
		),
		React.createElement(Section, { title: t(`被监视的工作区（{__p0__} 个）`, { __p0__: String(info.watchedWorkspaces) }) },
			info.workspaces.length === 0
				? React.createElement('div', { className: css.fbNote }, t("未登记工作区。"))
				: workspaceBlocks,
			dbgRow({ label: t("已登记仓库"), value: String(info.repositories) }),
		),
		React.createElement(Section, { title: t("目录所有权被拒") },
			info.unsafe.length === 0
				? React.createElement('div', { className: css.fbNote }, t("无被拒绝的仓库。"))
				: unsafeBlocks,
		),
		React.createElement(Section, { title: t("宿主缓存") },
			...info.cache.stores.map((store) => dbgRow({
				label: store.name, value: `${String(store.size)} / ${String(store.limit)}`,
			})),
			dbgRow({ label: t("超大仓库"), value: String(info.cache.oversized) }),
		),
		React.createElement(Section, { title: t("日志") },
			dbgPath(info.logDir),
			info.currentLogFile === null ? null : dbgPath(info.currentLogFile),
		),
		React.createElement('div', { className: css.dbgActions },
			React.createElement('span', { className: css.fbNote }, t("由宿主实时推送，不运行 Git 命令。")),
		),
	);
}