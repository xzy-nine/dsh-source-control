/**
 * 调试信息页签：宿主运行态的只读展示。
 *
 * 打开即取一次，另有手动刷新。页面分四组：子进程与闸门、被监视的工作区、被拒绝的仓库与缓存
 * 占用、日志位置。这里只读不写，也不提供任何会改动现场的操作。
 */
import React from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { loadDebugInfo, logClient } from '../../api/index.ts';
import type { DebugInfo } from '../../../shared/debug-info.ts';
import { errorText } from '../../../shared/error-text.ts';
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
	/** 会话工作区路径；未知时传 null。运行态与它无关，请求只需一个存在的目录。 */
	readonly cwd: string | null;
}

/**
 * 调试信息页签。
 *
 * @param props - 见 {@link DebugTabProps}。
 * @returns 页签元素。
 */
export function DebugTab({ cwd }: DebugTabProps): React.ReactElement {
	// undefined 表示读取中，null 表示读取失败；两者在界面上分开显示。
	const [info, setInfo] = React.useState<DebugInfo | null | undefined>(undefined);
	// 手动刷新序号：变化时重新发起一次读取。
	const [serial, setSerial] = React.useState(0);

	React.useEffect(() => {
		let cancelled = false;
		setInfo(undefined);
		void loadDebugInfo(cwd)
			.then((data) => { if (!cancelled) setInfo(data); })
			.catch((error: unknown) => {
				if (cancelled) return;
				setInfo(null);
				logClient('W', 'debug', t(`读取调试信息失败：{__p0__}`, { __p0__: errorText(error) }));
			});
		return () => { cancelled = true; };
	}, [cwd, serial]);

	const reload = (): void => { setSerial((value) => value + 1); };
	if (info === undefined) return React.createElement('div', { className: css.dbgWrap }, React.createElement('div', { className: css.fbNote }, t("读取中…")));
	if (info === null) {
		return React.createElement('div', { className: css.dbgWrap },
			React.createElement('div', { className: css.fbNote }, t("读取失败。宿主日志里会有这一条记录。")),
			React.createElement('div', { className: css.fbActions }, React.createElement(Button, { onClick: reload }, t("重试"))),
		);
	}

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
			dbgRow({ label: t("在跑总数"), value: String(info.children.total) }),
			info.children.longestMs === null ? null : dbgRow({ label: t("最长已持续"), value: durationText(info.children.longestMs) }),
			...info.children.groups.map((group) => dbgRow({ label: group.command, value: String(group.count) })),
			info.children.total === 0 ? React.createElement('div', { className: css.fbNote }, t("当前没有在跑的子进程。")) : null,
		),
		React.createElement(Section, { title: t("只读闸门") },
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
				? React.createElement('div', { className: css.fbNote }, t("当前没有登记工作区。"))
				: workspaceBlocks,
			dbgRow({ label: t("已登记仓库"), value: String(info.repositories) }),
		),
		React.createElement(Section, { title: t("目录所有权被拒") },
			info.unsafe.length === 0
				? React.createElement('div', { className: css.fbNote }, t("没有被拒绝的仓库。"))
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
			React.createElement(Button, { onClick: reload }, t("刷新")),
			React.createElement('span', { className: css.fbNote }, t("数据取自宿主内存计数，这一页不发 git 命令。")),
		),
	);
}