/**
 * 测试产物来源扫描：检查测试文件是否从构建产物取被测实现。
 *
 * 规则见 Docs/实现/构建与测试.md「测试」与「测试产物来源」。
 * 扫描仅识别指向源码的静态导入与动态路径，不判断断言内容。
 *
 * @module scripts/test-artifact-scan
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 测试文件 glob 的根目录，相对仓库根。 */
export const TEST_ROOT = 'test';

/** 门禁自身的单元测试需要构造违规样本，不纳入扫描语料。 */
export const EXCLUDED_TEST_FILES = [
	'test/scripts/test-artifacts-gate.test.mjs',
	'test/scripts/dependency-gate.test.mjs',
];

/** 源码引用的识别规则：带扩展名的 TS 导入或指向 src 的动态路径。 */
const TS_IMPORT = /(?:from\s+|import\s*\(\s*)['"]([^'"]+\.ts(?:\?[^'"]*)?)['"]/g;
const DYNAMIC_SRC = /(?:pathToFileURL\(join\((?![^)]*?['"]lib['"])[^)]*?['"]src['"][^)]*?\)|new URL\(['"]src\/[^'"]+['"])/g;
const JSON_DATA = /readFileSync\(join\(root,\s*['"](?:src|scripts)['"]/g;

/** 递归列出目录下的 .test.mjs 文件，返回相对仓库的斜杠路径。 */
export function listTestFiles(root) {
	const out = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
				const rel = relative(root, full).split('\\').join('/');
				if (!EXCLUDED_TEST_FILES.includes(rel)) out.push(rel);
			}
		}
	};
	walk(join(root, TEST_ROOT));
	return out.sort();
}

/**
 * 扫描单个测试文件的源码引用。
 *
 * @param root - 仓库根绝对路径。
 * @param file - 相对仓库的测试文件路径。
 * @returns 违规数组，每项含 file、line、ref、rule。
 */
export function scanTestFile(root, file) {
	const source = readFileSync(join(root, file), 'utf8');
	const out = [];
	const rules = [
		{ pattern: TS_IMPORT, rule: 'ts-import' },
		{ pattern: DYNAMIC_SRC, rule: 'src-path' },
		{ pattern: JSON_DATA, rule: 'source-data' },
	];
	const lines = source.split(/\r?\n/);
	for (const { pattern, rule } of rules) {
		for (let index = 0; index < lines.length; index += 1) {
			for (const match of lines[index].matchAll(new RegExp(pattern.source, 'g'))) {
				out.push({ file, line: index + 1, ref: match[0].replace(/\s+/g, ' '), rule });
			}
		}
	}
	return out.sort((a, b) => a.line - b.line || a.ref.localeCompare(b.ref));
}

/** 扫描全部测试文件。 */
export function scanTestArtifacts(root) {
	return listTestFiles(root).flatMap((file) => scanTestFile(root, file));
}

/** 一条违规的稳定指纹：不含行号，路径与引用原文参与比对。 */
export function fingerprintOf(violation) {
	return JSON.stringify([violation.file, violation.rule, violation.ref]);
}

/** 基线之外的违规：按指纹计数核销。 */
export function newViolations(current, baseline) {
	const known = new Map();
	for (const entry of baseline) known.set(entry, (known.get(entry) ?? 0) + 1);
	const seen = new Map();
	const added = [];
	for (const item of current) {
		const key = fingerprintOf(item);
		const times = (seen.get(key) ?? 0) + 1;
		seen.set(key, times);
		if (times > (known.get(key) ?? 0)) added.push(item);
	}
	return added;
}
