/**
 * 双轨门禁的状态判定：关联服务键名迁移时，点号键回退与 engines 下限的成对退出。
 *
 * 迁移期插件同时支持点号键（旧宿主）与冒号键（新宿主）：关联键名按冒号键优先、点号键回退读取。
 * 基线记录当前插件主版本与 engines 下限；插件主版本越过基线时，点号键回退必须删除且下限必须抬高。
 *
 * 用法：node scripts/check-dual-track-baseline.mjs [--update]
 *   --update  按当前状态重写基线。
 *
 * @module scripts/dual-track-scan
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 点号键回退在源码里以带引号的关联键名字符串出现。 */
export const LEGACY_KEY_MARKERS = ['remote.desktopFiles', 'remote.sourceControl'];

/** 版本片段：主次修订三段数字与可选的预发布后缀。 */
const VERSION = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/g;

/** 读插件清单。 */
export function readManifest(manifestPath) {
	return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

/** 把一处匹配转成版本四元组。 */
export function toVersion(match) {
	return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''];
}

/** 解析一个版本字符串，取首个匹配。 */
export function parseVersion(text) {
	if (typeof text !== 'string') return null;
	const match = new RegExp(VERSION.source).exec(text);
	return match === null ? null : toVersion(match);
}

/** 从 engines.dsh 区间取兼容面下限。 */
export function engineFloor(range) {
	if (typeof range !== 'string') return null;
	const starts = [...range.matchAll(new RegExp('>=' + '\\s*' + VERSION.source, 'g'))];
	if (starts.length === 0) return null;
	return starts.map(toVersion).reduce((low, item) => (compareVersion(item, low) < 0 ? item : low));
}

/** 比较两个版本，遵循 semver 的预发布优先规则。 */
export function compareVersion(a, b) {
	for (let index = 0; index < 3; index += 1) {
		if (a[index] !== b[index]) return a[index] - b[index];
	}
	const aPre = a[3] === '' ? [] : a[3].slice(1).split('.');
	const bPre = b[3] === '' ? [] : b[3].slice(1).split('.');
	if (aPre.length === 0 || bPre.length === 0) return bPre.length - aPre.length;
	for (let index = 0; index < Math.max(aPre.length, bPre.length); index += 1) {
		const left = aPre[index];
		const right = bPre[index];
		if (left === undefined) return -1;
		if (right === undefined) return 1;
		const leftNumeric = /^\d+$/.test(left);
		const rightNumeric = /^\d+$/.test(right);
		if (leftNumeric && rightNumeric) {
			if (Number(left) !== Number(right)) return Number(left) - Number(right);
			continue;
		}
		if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
		if (left !== right) return left < right ? -1 : 1;
	}
	return 0;
}

/** 把版本四元组还原成可读的版本号。 */
export function versionText(version) {
	return version.slice(0, 3).join('.') + (version[3] ?? '');
}

/** 递归列出目录下的源文件。 */
export function listSourceFiles(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) files.push(...listSourceFiles(join(dir, entry.name)));
		if (entry.isFile() && entry.name.endsWith('.ts')) files.push(join(dir, entry.name));
	}
	return files;
}

/** 扫描点号键回退出现的位置：带引号的关联键名字符串。 */
export function scanLegacyKeys(root, markers = LEGACY_KEY_MARKERS) {
	const found = [];
	for (const file of listSourceFiles(join(root, 'src'))) {
		for (const marker of markers) {
			const quoted = new RegExp("(['\"`])" + marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "\\1");
			const lines = readFileSync(file, 'utf8').split(/\r?\n/);
			lines.forEach((line, index) => {
				if (quoted.test(line)) found.push({ marker, file: relative(root, file).split('\\').join('/'), line: index + 1, text: line.trim() });
			});
		}
	}
	return found;
}

/** 读取当前状态。 */
export function readState(manifest, root) {
	const range = manifest.engines?.dsh;
	const legacy = scanLegacyKeys(root);
	return {
		version: parseVersion(manifest.version),
		versionText: typeof manifest.version === 'string' ? manifest.version : null,
		engineRange: typeof range === 'string' ? range : null,
		engineFloor: engineFloor(range),
		legacy,
	};
}

/** 判定双轨状态与基线是否一致，返回失败说明列表。 */
export function evaluateDualTrack(state, baseline) {
	const failures = [];
	if (state.version === null) {
		failures.push('package.json 的 version 无法解析：' + String(state.versionText) + '，无法判定是否已进入退出双轨的大版本');
	} else if (typeof baseline.pluginMajor !== 'number') {
		failures.push('基线缺少 pluginMajor；先执行 node scripts/check-dual-track-baseline.mjs --update');
	} else if (state.version[0] > baseline.pluginMajor) {
		if (state.legacy.length > 0) {
			const list = state.legacy.map((item) => item.marker + '（' + item.file + ':' + item.line + '）').join('、');
			failures.push('插件主版本已从基线记录的 ' + baseline.pluginMajor + '.x 升到 ' + state.version[0] + '.x，但点号键回退仍在：' + list + '，删除点号键回退，只保留冒号键');
		}
		if (state.engineFloor === null) {
			failures.push('engines.dsh 里找不到可解析的版本下限：' + String(state.engineRange));
		} else if (baseline.engineFloor !== null) {
			const baselineFloor = parseVersion(baseline.engineFloor);
			if (baselineFloor !== null && compareVersion(state.engineFloor, baselineFloor) <= 0) {
				failures.push('插件主版本已升到 ' + state.version[0] + '.x，但 engines.dsh 下限仍是 ' + versionText(state.engineFloor) + '：退出双轨后旧宿主不再被声明支持，下限必须抬高到高于基线记录的 ' + baseline.engineFloor);
			}
		}
	}
	if (baseline.legacy === false && state.legacy.length > 0) {
		failures.push('基线记录双轨已退出，但点号键回退又出现了：' + state.legacy.map((item) => item.file + ':' + item.line).join('、'));
	}
	return failures;
}
