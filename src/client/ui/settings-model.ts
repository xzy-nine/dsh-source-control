/**
 * 设置模型：默认值、持久化读写与日期格式化。
 *
 * 设置由宿主持久化（见 ./storage.ts 的预取），因此换浏览器与标签页都保留。
 */
import type { DateFormat, Settings } from '../shared/types.ts';
import {
	AUTO_FETCH_PERIOD_SECONDS_DEFAULT,
	CLEANUP_PERIOD_SECONDS_DEFAULT,
	FALLBACK_POLL_INTERVAL_SECONDS_DEFAULT,
} from '../shared/change-events.ts';
import { getSettings, setSettings } from '../store/storage.ts';
import { t } from '../i18n.ts';

/** 提交排序选项，三档与 git 的 `--order` 参数一致。 */
export const ORDERING = [
	{ value: 'topo', get label() { return t("拓扑"); }, get title() { return t("按拓扑排序（同一分支的提交相邻）"); } },
	{ value: 'date', get label() { return t("时间"); }, get title() { return t("按提交时间排序"); } },
	{ value: 'author-date', get label() { return t("作者时间"); }, get title() { return t("按作者时间排序"); } },
];

/** 日期格式选项：类型与是否使用 ISO。值用字符串，适配 SegmentedControl 的取值约定。 */
export const DATE_FORMAT_TYPE = [
	{ value: '0', get label() { return t("日期和时间"); }, get title() { return t("显示完整日期与时间"); } },
	{ value: '1', get label() { return t("相对"); }, get title() { return t("显示相对时间（如「3 天前」）"); } },
	{ value: '2', get label() { return t("绝对"); }, get title() { return t("显示绝对日期"); } },
];

/** 远程地址协议档位选项：HTTP(S) 与 git:// 归入 HTTPS 档，其余为 SSH 档。 */
export const REMOTE_PROTOCOLS = [
	{ value: 'https', label: 'HTTPS', get title() { return t("以 HTTP(S) 形式访问远程"); } },
	{ value: 'ssh', label: 'SSH', get title() { return t("以 SSH 形式访问远程"); } },
];

/**
 * 默认设置，取值与 createDefaultViewConfig 对齐。
 *
 * @returns 设置对象。
 */
export function defaultSettings(): Settings {
	return {
		commitOrdering: 'topo',
		dateFormat: { type: 0, iso: false },
		showStashes: true,
		showTags: true,
		showRemoteBranches: true,
		onlyFollowFirstParent: false,
		includeCommitsMentionedByReflogs: false,
		issueLinkingConfig: null,
		markdown: true,
		muteMergeCommits: false,
		fetchAndPrune: false,
		fetchAndPruneTags: false,
		autoRefresh: true,
		autoFetch: true,
		autoFetchPeriod: AUTO_FETCH_PERIOD_SECONDS_DEFAULT,
		pollIdleSeconds: FALLBACK_POLL_INTERVAL_SECONDS_DEFAULT,
		cleanupSeconds: CLEANUP_PERIOD_SECONDS_DEFAULT,
		onRepoLoadScrollToHead: false,
		showAvatars: true,
		diffWrap: true,
		graphColours: null,
		aiCommitProvider: '',
		aiCommitModel: '',
		aiCommitRules: '',
	};
}
/**
 * 读取设置，缺项以默认补齐。
 *
 * 设置由宿主持久化（见 ./storage.ts 的预取），因此换浏览器与标签页都保留。
 *
 * @returns 设置对象。
 */
export function loadSettings(): Settings {
	const base = defaultSettings();
	const parsed = getSettings();
	if (parsed === null) return base;
	const dateFormat = parsed.dateFormat;
	return {
		...base,
		...parsed,
		dateFormat: dateFormat !== null && typeof dateFormat === 'object'
			? { ...base.dateFormat, ...dateFormat as Partial<DateFormat> }
			: base.dateFormat,
		issueLinkingConfig: parsed.issueLinkingConfig ?? null,
		graphColours: Array.isArray(parsed.graphColours) ? parsed.graphColours : null,
	};
}

/**
 * 把设置写入宿主。
 *
 * @param settings - 设置对象。
 * @returns 无。
 */
export function saveSettings(settings: Settings): void {
	setSettings({ ...settings });
}
/**
 * 把时间戳格式化为提交行展示文本。
 *
 * @param unixSeconds - 提交时间（秒）。
 * @param dateFormat - 日期格式设置。
 * @returns 格式化文本。
 */
export function formatDate(unixSeconds: number, dateFormat: DateFormat): string {
	const date = new Date(unixSeconds * 1000);
	const type = dateFormat.type;
	if (type === 1) {
		const diff = Math.max(0, Date.now() / 1000 - unixSeconds);
		if (diff < 60) return t("刚刚");
		if (diff < 3600) {
			const n = Math.floor(diff / 60);
			return t(n === 1 ? "1 分钟前" : `{__p0__} 分钟前`, { __p0__: n });
		}
		if (diff < 86400) {
			const n = Math.floor(diff / 3600);
			return t(n === 1 ? "1 小时前" : `{__p0__} 小时前`, { __p0__: n });
		}
		if (diff < 86400 * 30) {
			const n = Math.floor(diff / 86400);
			return t(n === 1 ? "1 天前" : `{__p0__} 天前`, { __p0__: n });
		}
		if (diff < 86400 * 365) {
			const n = Math.floor(diff / (86400 * 30));
			return t(n === 1 ? "1 个月前" : `{__p0__} 个月前`, { __p0__: n });
		}
		const n = Math.floor(diff / (86400 * 365));
		return t(n === 1 ? "1 年前" : `{__p0__} 年前`, { __p0__: n });
	}
	let text: string;
	if (dateFormat.iso) {
		text = date.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '');
	} else {
		const pad = (n: number): string => String(n).padStart(2, '0');
		const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
		if (type === 2) {
			text = ymd;
		} else {
			text = `${ymd} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
		}
	}
	return text;
}
