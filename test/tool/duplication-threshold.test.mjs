/**
 * 重复代码门禁的阈值边界。
 *
 * 保留一条负向用例：故意写入恰好达到期望行数的重复必须被检出，证明门禁会变红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

import { join } from 'node:path';
import { tempPath } from '../harness.mjs';
import { EXPECTED_MIN_LINES, scanClones } from '../../scripts/duplication-scan.mjs';

/* 本文件串行：每个用例建隔离目录并起一次 jscpd 扫描。 */

/** 隔离目录登记表。 */
const temps = [];

test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/**
 * 造一对只差函数名的 TypeScript 文件。
 *
 * @param unique - 目录名后缀，避免并发用例撞目录。
 * @param lines - 函数体总行数。
 * @returns 扫描目录。
 */
function makePair(unique, lines) {
	const dir = tempPath(`gg-dup-${unique}-`);
	temps.push(dir);
	mkdirSync(dir, { recursive: true });
	const body = ['export function alpha(a: number, b: number, c: number): number {'];
	const inner = ['\tconst first = a + b + c;', '\tconst second = first * c - a;', '\treturn second + b - first;'];
	for (let index = 0; index < Math.max(0, lines - 2); index += 1) body.push(inner[index % inner.length]);
	body.push('}');
	const source = `${body.join('\n')}\n`;
	writeFileSync(join(dir, 'a.ts'), source, 'utf8');
	writeFileSync(join(dir, 'b.ts'), source.replace('alpha', 'gamma'), 'utf8');
	return dir;
}

test('恰好三行的重复会被检出', async () => {
	const dir = makePair('three', EXPECTED_MIN_LINES);
	const clones = await scanClones(dir);
	assert.ok(clones.length > 0, '恰好三行的重复必须被检出');
});
