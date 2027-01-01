/**
 * ANSI 配色渲染：把 ssh 与 git 的输出按它自己的颜色显示。
 *
 * 只解释 SGR 序列（前景 / 背景色、加粗、暗淡、斜体、下划线），其余转义序列
 * 与未识别的装饰忽略；文本一字不改地保留。解析委托给 `anser`。
 */
import React from 'react';
import Anser from 'anser';

/** 一段带样式的文本。 */
export interface AnsiChunk {
	/** 文本内容。 */
	readonly text: string;
	/** 该段生效的样式；无样式时为空对象。 */
	readonly style: React.CSSProperties;
}

/**
 * 把 `anser` 的 `"r, g, b"` 颜色转成十六进制。
 *
 * @param rgb - 颜色文本。
 * @returns `#rrggbb`；缺失或无法解析时为 null。
 */
function hexColor(rgb: string | null | undefined): string | null {
	if (rgb === null || rgb === undefined) return null;
	const parts = rgb.split(',').map((part) => Number.parseInt(part.trim(), 10));
	if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
	return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 把 `anser` 的条目装饰转成样式。
 *
 * @param entry - `anser` 的条目。
 * @returns 样式对象。
 */
function styleOf(entry: Anser.AnserJsonEntry): React.CSSProperties {
	const style: React.CSSProperties = {};
	const color = hexColor(entry.fg);
	const background = hexColor(entry.bg);
	if (color !== null) style.color = color;
	if (background !== null) style.background = background;
	if (entry.decorations.includes('bold')) style.fontWeight = 600;
	if (entry.decorations.includes('dim')) style.opacity = 0.7;
	if (entry.decorations.includes('italic')) style.fontStyle = 'italic';
	if (entry.decorations.includes('underline')) style.textDecoration = 'underline';
	return style;
}

/**
 * 把带 ANSI 转义序列的文本切成带样式的片段。
 *
 * @param text - 原文。
 * @returns 片段列表；没有转义序列时是一段无样式文本。
 */
export function parseAnsi(text: string): AnsiChunk[] {
	if (text === '') return [];
	const chunks: AnsiChunk[] = [];
	for (const entry of Anser.ansiToJson(text)) {
		if (entry.content === '') continue;
		chunks.push({ text: entry.content, style: styleOf(entry) });
	}
	return chunks;
}

/**
 * 按 ANSI 颜色渲染文本。
 *
 * @param props.text - 原文。
 * @returns 彩色文本。
 */
export function AnsiText({ text }: { readonly text: string }): React.ReactElement {
	return React.createElement(
		React.Fragment,
		null,
		...parseAnsi(text).map((chunk, index) => React.createElement('span', { key: String(index), style: chunk.style }, chunk.text)),
	);
}
