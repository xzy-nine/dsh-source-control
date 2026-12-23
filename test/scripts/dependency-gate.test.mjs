/**
 * 依赖方向门禁的规则与基线比对：指纹按规则、边与环路径稳定生成，按出现次数核销，新增即报出。
 *
 * 同时用临时目录里的真实循环验证扫描器会变红；规则本身由 scripts/dependency-scan.mjs 一处给出。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../harness.mjs';
import { DEPENDENCY_RULES, describeViolation, fingerprintOf, newViolations, scanDependencies } from '../../scripts/dependency-scan.mjs';

/* 本文件串行：每个用例建隔离目录并起一次依赖扫描。 */

/** 隔离目录登记表。 */
const temps = [];

test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/**
 * 在隔离目录里写几个源文件。
 *
 * @param files - 相对路径到内容的映射。
 * @returns 扫描目录。
 */
function makeSources(files) {
	const dir = tempPath('gg-deps-');
	temps.push(dir);
	for (const [relative, content] of Object.entries(files)) {
		const full = join(dir, relative);
		mkdirSync(join(full, '..'), { recursive: true });
		writeFileSync(full, content, 'utf8');
	}
	return dir;
}

/** 一条只含规则与依赖边的违规。 */
const violation = (rule, from, to, cycle = []) => ({ rule, from, to, cycle });

test('规则表包含模块级与目录级循环规则', () => {
	const names = DEPENDENCY_RULES.map((rule) => rule.name);
	assert.ok(names.includes('no-circular'));
	assert.ok(names.includes('no-circular-folder'));
	for (const rule of DEPENDENCY_RULES) {
		assert.equal(rule.severity, 'error', `${rule.name} 必须以 error 级别报出`);
	}
});

test('指纹不含行号，按规则、起点、终点与环路径稳定生成', () => {
	const a = violation('no-circular', 'src/a.ts', 'src/b.ts', ['src/b.ts', 'src/a.ts']);
	const b = violation('no-circular', 'src/a.ts', 'src/b.ts', ['src/b.ts', 'src/a.ts']);
	assert.equal(fingerprintOf(a), fingerprintOf(b));
	assert.equal(fingerprintOf(a), 'no-circular|src/a.ts|src/b.ts|src/b.ts => src/a.ts');
	assert.notEqual(fingerprintOf(a), fingerprintOf(violation('no-circular', 'src/a.ts', 'src/b.ts')));
});

test('基线按出现次数核销：未超出时放行，超出的报出', () => {
	const current = [
		violation('no-circular', 'src/a.ts', 'src/b.ts'),
		violation('no-circular', 'src/a.ts', 'src/b.ts'),
		violation('no-circular-folder', 'src/x', 'src/y'),
	];
	const baseline = [fingerprintOf(current[0])];
	const added = newViolations(current, baseline);
	assert.equal(added.length, 2);
	assert.equal(added[0].rule, 'no-circular');
	assert.equal(added[1].rule, 'no-circular-folder');
	assert.equal(newViolations(current, current.map(fingerprintOf)).length, 0);
});

test('描述包含规则、依赖边与环路径', () => {
	const text = describeViolation(violation('no-circular', 'src/a.ts', 'src/b.ts', ['src/b.ts', 'src/a.ts']));
	assert.match(text, /no-circular/);
	assert.match(text, /src\/a\.ts -> src\/b\.ts/);
	assert.match(text, /src\/b\.ts => src\/a\.ts/);
});

test('真实循环依赖会被扫描器检出', async () => {
	const dir = makeSources({
		'a.ts': "import { b } from './b.ts';\nexport const a = b;\n",
		'b.ts': "import { a } from './a.ts';\nexport const b = a;\n",
	});
	const { violations } = await scanDependencies({ target: dir, includeOnly: null, tsConfigFile: undefined });
	const circular = violations.filter((item) => item.rule === 'no-circular');
	assert.ok(circular.length > 0, '双向值导入必须触发 no-circular');
});

test('仅类型导入的循环同样会被检出', async () => {
	const dir = makeSources({
		'a.ts': "import type { B } from './b.ts';\nexport interface A { readonly b: B | null }\n",
		'b.ts': "import type { A } from './a.ts';\nexport interface B { readonly a: A | null }\n",
	});
	const { violations } = await scanDependencies({ target: dir, includeOnly: null, tsConfigFile: undefined });
	const circular = violations.filter((item) => item.rule === 'no-circular');
	assert.ok(circular.length > 0, '双向类型导入必须触发 no-circular');
});

test('单向依赖不会报出违规', async () => {
	const dir = makeSources({
		'a.ts': "import { b } from './b.ts';\nexport const a = b;\n",
		'b.ts': 'export const b = 1;\n',
	});
	const { violations } = await scanDependencies({ target: dir, includeOnly: null, tsConfigFile: undefined });
	assert.equal(violations.filter((item) => item.rule === 'no-circular').length, 0);
});
