/**
 * 提交悬浮卡片的正文：头部（作者、时间、翻译与托管站打开入口）、完整提交信息、改动统计、
 * 引用标记与短哈希。图形区与面板左侧外部浮层共用这一份内容。
 */
import React from 'react';
import {
	IconArchiveOutlineRegular, IconClockOutlineRegular, IconCopyOutlineRegular, IconGoalOutlineRegular, IconRightUpOutlineRegular,
	IconUserOutlineRegular, MarkdownText, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { GitGraphIcon } from '../ui/plugin-icon.ts';
import { RemoteRefIcon, TagRefIcon, TranslateIcon } from '../ui/ref-icons.ts';
import { interfaceLanguage, showTranslateEntry, translatedTitle } from '../ui/language.ts';
import { openExternal } from '../ui/context-menu.ts';
import { OPEN_ON_FORGE_TEXT } from '../shared/forge.ts';
import { forgeCommitForBranches } from '../shared/github.ts';
import { avatarUrlsOf, titleOf, type RefLabel } from './row-model.ts';
import { placeCardArrow, sameCardArrowPlacement, type CardArrowPlacement } from './card-arrow.ts';
import css from '../css/graph.module.css';
import { cx } from '../css/cx.ts';
import { t } from '../i18n.ts';
import type { ForgeRemote } from '../shared/forge.ts';
import type { Commit, CommitStats } from '../shared/types.ts';

/** MarkdownText 所需的本地化标签。 */
const MD_LABELS = { code: { copyLabel: "复制", copiedLabel: "已复制" }, footnotes: "脚注" };

/** 默认只显示图标、名称进 title 的种类；本地分支、HEAD 与标记始终带名称。 */
const ROUND_KINDS = new Set(['remote', 'stash']);

/** 只显示图标、独占一行也不带名称的种类：贮藏行的提交信息已经说明它的来源。 */
const ICON_ONLY_KINDS = new Set(['stash']);

/** 引用种类到样式类名的对应；种类来自 refLabels。 */
const REF_CLASSES: Record<string, string> = {
	head: css.refHead, branch: css.refBranch, remote: css.refRemote, tag: css.refTag, stash: css.refStash,
};

/** 卡片正文的日期与翻译字段。 */
export interface CommitCardTextFields {
	readonly formatDate: (seconds: number) => string;
	readonly formatDetail: (seconds: number) => string;
	readonly translation: string | null;
	readonly translatedFrom: string | null;
	readonly translating: boolean;
	readonly translateReady: boolean;
}

/** 卡片正文的构建参数。 */
export interface CommitCardBodyProps extends CommitCardTextFields {
	readonly commit: Commit;
	readonly labels: readonly RefLabel[];
	readonly stats: CommitStats | null;
	readonly remotes: readonly ForgeRemote[];
	readonly remoteBranches: readonly string[];
	readonly markdown: boolean;
	readonly showAvatars: boolean;
	readonly message: string | null;
	readonly onTranslate?: ((text: string) => void) | undefined;
	readonly onCancelTranslate?: (() => void) | undefined;
	/** 所悬停提交行的元素；给出时在卡片上渲染指向该行中心的尖角。 */
	readonly anchorRef?: React.RefObject<HTMLElement | null> | undefined;
}

/**
 * 画作者头像：依次尝试候选地址，全部失败时回退到用户图标。
 *
 * @param props.urls - 候选地址，按优先次序。
 * @returns 头像元素。
 */
function AvatarImage({ urls }: { readonly urls: readonly string[] }) {
	const [index, setIndex] = React.useState(0);
	const [failed, setFailed] = React.useState(false);
	if (failed || index >= urls.length) {
		return React.createElement(IconUserOutlineRegular, { size: 13, className: css.cardIcon });
	}
	return React.createElement('img', {
		className: css.cardAvatar,
		src: urls[index],
		alt: '',
		width: 20,
		height: 20,
		loading: 'lazy',
		onError: () => { if (index + 1 < urls.length) setIndex(index + 1); else setFailed(true); },
	});
}

/**
 * 画卡片里的一个引用标记。
 *
 * @param label - refLabels 给出的标记。
 * @returns 标记元素。
 */
function CardChip({ label }: { readonly label: RefLabel }) {
	const icon = label.kind === 'remote'
		? React.createElement(RemoteRefIcon)
		: label.kind === 'tag'
			? React.createElement(TagRefIcon)
			: label.kind === 'stash'
				? React.createElement(IconArchiveOutlineRegular, { size: 12 })
				: label.kind === 'head'
					? React.createElement(IconGoalOutlineRegular, { size: 12 })
					: React.createElement(GitGraphIcon, { size: 12 });
	const named = !ICON_ONLY_KINDS.has(label.kind);
	return React.createElement(
		'span',
		{
			className: cx(css.ref, REF_CLASSES[label.kind], named && ROUND_KINDS.has(label.kind) && css.refWide),
			title: label.title,
			'data-ref-type': label.refType,
			'data-ref-name': label.refName,
			...(named ? {} : { role: 'img', 'aria-label': label.title }),
		},
		icon,
		named ? React.createElement('span', { className: css.refText }, label.text) : null,
	);
}

/**
 * 渲染提交悬浮卡片的正文。
 *
 * @param props - 见 {@link CommitCardBodyProps}。
 * @returns 卡片正文元素。
 */
export function CommitCardBody({
	commit, labels, stats, remotes, remoteBranches, formatDate, formatDetail, markdown, showAvatars, message,
 	translation, translatedFrom, translating, translateReady, onTranslate, onCancelTranslate, anchorRef,
}: CommitCardBodyProps) {
	const cardRef = React.useRef<HTMLDivElement>(null);
	const [arrow, setArrow] = React.useState<CardArrowPlacement | null>(null);
	const anchorElement = anchorRef?.current ?? null;
	/* 卡片高度随正文、统计与译文变化，位置在每次提交后按行与卡片的矩形重算。 */
	React.useLayoutEffect(() => {
		if (anchorElement === null) { setArrow(null); return undefined; }
		const update = (): void => {
			const card = cardRef.current;
			if (card === null) return;
			const next = placeCardArrow(card.getBoundingClientRect(), anchorElement.getBoundingClientRect());
			setArrow((previous) => (sameCardArrowPlacement(previous, next) ? previous : next));
		};
		update();
		window.addEventListener('scroll', update, true);
		window.addEventListener('resize', update);
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
		if (cardRef.current !== null) observer?.observe(cardRef.current);
		return () => {
			window.removeEventListener('scroll', update, true);
			window.removeEventListener('resize', update);
			observer?.disconnect();
		};
	}, [anchorElement]);
	const arrowStyle = arrow === null ? undefined : {
		...(arrow.top === undefined ? {} : { top: arrow.top }),
		...(arrow.bottom === undefined ? {} : { bottom: arrow.bottom }),
		...(arrow.left === undefined ? {} : { left: arrow.left }),
		...(arrow.right === undefined ? {} : { right: arrow.right }),
	};
	const isUncommitted = commit.hash === '*';
	const dated = typeof commit.date === 'number' && Number.isFinite(commit.date);
	const timeText = dated ? formatDate(commit.date) : '';
	const detail = dated ? formatDetail(commit.date) : '';
	const timeLabel = detail === '' || detail === timeText ? timeText : `${timeText}（${detail}）`;
	const original = typeof message === 'string' && message !== '' ? message : (commit.message ?? '');
	const fullTranslated = translation !== null && translatedFrom === original;
	const fullMessage = fullTranslated ? translation : original;
	const [originalTitle, ...bodyLines] = fullMessage.split('\n');
	const titleLine = translatedTitle(
		titleOf(commit), original, translation, translatedFrom ?? null,
	) ?? originalTitle;
	const body = bodyLines.filter((line: string) => line.trim() !== '');
	const avatars = showAvatars && !isUncommitted ? avatarUrlsOf(commit.email ?? commit.author, 40) : [];
	const avatarEl = avatars.length > 0
		? React.createElement(AvatarImage, { key: avatars[0], urls: avatars })
		: React.createElement(IconUserOutlineRegular, { size: 13, className: css.cardIcon });
	const translatable = !isUncommitted && showTranslateEntry({
		ready: translateReady, busy: false, text: original,
		locale: interfaceLanguage(), translatedFrom,
	});
	const showTranslate = !isUncommitted && (fullTranslated || translating || translatable);
	const forgeCommit = isUncommitted ? null : forgeCommitForBranches(remotes, remoteBranches, commit.hash);
	const openOnForgeLabel = forgeCommit === null ? '' : t(OPEN_ON_FORGE_TEXT, { name: forgeCommit.name });
	return React.createElement(
		'div',
		{ className: css.card, ref: cardRef, 'data-arrow-side': arrow?.side ?? 'right' },
		anchorRef !== undefined && React.createElement('span', {
			className: css.cardArrow,
			'aria-hidden': 'true',
			style: arrowStyle,
		}),
		React.createElement(
			'div',
			{ className: css.cardHead },
			avatarEl,
			React.createElement('span', { className: css.cardAuthor }, commit.author ?? ''),
			dated && React.createElement(IconClockOutlineRegular, { size: 13, className: css.cardIcon }),
			dated && React.createElement('span', { className: css.cardTime }, timeLabel),
			showTranslate && React.createElement('button', {
				type: 'button',
				className: cx(css.cardAction, fullTranslated && css.cardActionOn),
				title: fullTranslated
					? t("取消翻译，显示原文")
					: (translating ? t("正在翻译…") : t("把提交信息翻译为当前语言")),
				'aria-label': fullTranslated ? t("取消翻译") : t("翻译"),
				'data-translated': fullTranslated ? '1' : undefined,
				'data-translating': translating ? '1' : undefined,
				onClick: () => {
					if (translating || fullTranslated) onCancelTranslate?.();
					else onTranslate?.(original);
				},
			}, React.createElement(TranslateIcon, { inverted: fullTranslated }),
				fullTranslated ? t("取消翻译") : (translating ? t("翻译中…") : t("翻译"))),
			forgeCommit !== null && React.createElement('button', {
				type: 'button',
				className: css.cardAction,
				title: openOnForgeLabel,
				'aria-label': openOnForgeLabel,
				onClick: () => { openExternal(forgeCommit.url); },
			}, React.createElement(IconRightUpOutlineRegular, { size: 13, className: css.cardIcon }), openOnForgeLabel),
		),
		React.createElement(
			'div',
			{ className: css.cardMessage },
			React.createElement('div', { className: css.cardTitle }, titleLine === '' ? '\u00a0' : titleLine),
			body.length > 0 && (markdown
				? React.createElement('div', { className: css.cardBody },
					React.createElement(MarkdownText, { text: body.join('\n'), labels: { code: { copyLabel: t(MD_LABELS.code.copyLabel), copiedLabel: t(MD_LABELS.code.copiedLabel) }, footnotes: t(MD_LABELS.footnotes) }, variant: 'compact' }))
				: React.createElement('div', { className: css.cardBody },
					...body.map((line, index) => React.createElement('div', { key: `line-${index}` }, line)))),
		),
		stats !== null && React.createElement(
			'div',
			{ className: css.cardStats },
			t(`已更改 {__p0__} 个文件，{__p1__} 行插入（+），{__p2__} 行删除（-）`, { __p0__: stats.files, __p1__: stats.additions, __p2__: stats.deletions }),
		),
		labels.length > 0 && React.createElement(
			'div',
			{ className: css.cardRefs },
			...labels.map((label) => React.createElement(CardChip, { key: label.key, label })),
		),
		!isUncommitted && React.createElement(
			'div',
			{ className: css.cardHash },
			React.createElement('span', null, commit.hash.slice(0, 7)),
			React.createElement('button', {
				type: 'button',
				className: css.cardCopy,
				title: t("复制完整哈希"),
				'aria-label': t("复制完整哈希"),
				onClick: () => { void writeClipboard(commit.hash); },
			}, React.createElement(IconCopyOutlineRegular, { size: 13 })),
		),
	);
}
