/**
 * 测试产物来源门禁：识别静态 TS 导入、动态源码路径与源码数据源，按指纹核销基线。
 *
 * 用例在临时目录写测试文件验证扫描器会变红，不依赖仓库当前基线。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../harness.mjs';
import {
  fingerprintOf,
  newViolations,
  scanTestArtifacts,
  scanTestFile,
} from '../../scripts/test-artifact-scan.mjs';

/* 本文件串行：每个用例建隔离目录并写文件。 */
const temps = [];
test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** 建一棵最小测试目录。 */
function makeTree(files) {
	const root = tempPath('gg-artifacts-');
	temps.push(root);
	mkdirSync(join(root, 'test'), { recursive: true });
	for (const [relative, content] of Object.entries(files)) {
		const full = join(root, relative);
		mkdirSync(join(full, '..'), { recursive: true });
		writeFileSync(full, content, 'utf8');
	}
	return root;
}

test('静态 TS 导入、动态源码路径与源码数据源都被识别', () => {
	const root = makeTree({
		'test/a.test.mjs': [
			"import { f } from '../../src/client/a.ts';",
			"const mod = await import(pathToFileURL(join(root, 'src', 'client', 'b.ts')).href);",
			"const data = JSON.parse(readFileSync(join(root, 'src', 'client', 'menu.json'), 'utf8'));",
		].join('\n') + '\n',
	});
	const found = scanTestArtifacts(root);
	assert.equal(found.length, 3);
	assert.deepEqual(found.map((item) => item.rule), ['ts-import', 'src-path', 'source-data']);
	assert.equal(found[0].line, 1);
});

test('构建产物路径不报违规', () => {
	const root = makeTree({
		'test/a.test.mjs': [
			"import { f } from '../../lib/src/source-control/a.js';",
			"const mod = await import(pathToFileURL(join(root, 'lib', 'src', 'source-control', 'b.js')).href);",
			"const client = await loadClientModule();",
		].join('\n') + '\n',
	});
	assert.deepEqual(scanTestArtifacts(root), []);
});

test('指纹不含行号，新增引用按次数核销', () => {
	const root = makeTree({
		'test/a.test.mjs': "import { f } from '../../src/client/a.ts';\n",
	});
	const found = scanTestFile(root, 'test/a.test.mjs');
	const key = fingerprintOf(found[0]);
	assert.equal(newViolations(found, [key]).length, 0);
	assert.equal(newViolations(found, []).length, 1);
});
