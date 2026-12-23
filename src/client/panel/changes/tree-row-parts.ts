/**
 * 树行共用的展示基元：路径拆分与层级竖线占位。
 */
import React from 'react';
import { forKey } from '../../shared/cache.ts';
import shared from '../../css/shared.module.css';

/**
 * 拆分路径为「目录 + 文件名」，用于右侧对齐显示。
 *
 * @param path - 仓库内相对路径。
 * @returns 目录部分（含末尾斜杠，无目录时为空串）与文件名。
 */
export function splitPath(path: string): { dir: string; name: string } {
	const at = path.lastIndexOf('/');
	return at === -1 ? { dir: '', name: path } : { dir: path.slice(0, at + 1), name: path.slice(at + 1) };
}

/**
 * 按 depth 生成的竖线层级占位；元素数组按 depth 缓存，同一深度复用同一份元素。
 *
 * 每根竖线带 `data-guide` 属性，供吸顶行的属性选择器识别。
 */
export const guidesOf = forKey((depth: number): React.ReactElement[] => {
	const guides: React.ReactElement[] = [];
	for (let index = 0; index < depth; index++) {
		guides.push(React.createElement('span', { key: index, className: shared.repoGuide, 'data-guide': '' }));
	}
	return guides;
}, { limit: 64 });
