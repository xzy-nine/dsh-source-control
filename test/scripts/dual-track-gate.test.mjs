/**
 * 双轨门禁的规则与基线判定：点号键回退在基线主版本内放行，主版本越过基线后要求删除回退并抬高引擎下限。
 *
 * 用例在临时目录里写源文件与清单验证扫描器会变红，不依赖仓库当前状态。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../harness.mjs';
import { compareVersion, engineFloor, evaluateDualTrack, parseVersion, scanLegacyKeys } from '../../scripts/dual-track-scan.mjs';

/* 本文件串行：每个用例建隔离目录并扫描。 */

const temps = [];

test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function makeTree(files) {
	const dir = tempPath('gg-dual-');
	temps.push(dir);
	for (const [relative, content] of Object.entries(files)) {
		const full = join(dir, relative);
		mkdirSync(join(full, '..'), { recursive: true });
		writeFileSync(full, content, 'utf8');
	}
	return dir;
}

const state = (overrides = {}) => ({ version: parseVersion('3.1.0'), versionText: '3.1.0', engineRange: '>=0.3.0-rc.2 <0.3.1-0', engineFloor: parseVersion('0.3.0-rc.2'), legacy: [], ...overrides });
const baseline = { pluginMajor: 3, pluginVersion: '3.1.0', engineFloor: '0.3.0-rc.2', legacy: true };

test('版本比较遵循预发布优先规则', () => {
	assert.ok(compareVersion(parseVersion('0.4.0-alpha.1'), parseVersion('0.4.0-alpha.2')) < 0);
	assert.ok(compareVersion(parseVersion('0.4.0-alpha.2'), parseVersion('0.4.0-beta.1')) < 0);
	assert.ok(compareVersion(parseVersion('0.4.0-alpha.1'), parseVersion('0.4.0')) < 0);
});

test('引擎下限取区间里最低的 >= 起点，不取上界', () => {
	assert.equal(engineFloor('>=0.3.0-rc.2 <0.3.1-0 || >=0.4.0-alpha.1 <0.4.0-alpha.2').join('|'), '0|3|0|-rc.2');
	assert.equal(engineFloor('0.4.0-alpha.1'), null);
});

test('扫描器只认带引号的点号关联键名', () => {
	const dir = makeTree({
		'src/client/a.ts': "export const keys = ['remote:desktopFiles', 'remote.desktopFiles'];\n",
		'src/client/b.ts': 'export const label = remote.sourceControl;\n',
	});
	const found = scanLegacyKeys(dir);
	assert.equal(found.length, 1);
	assert.equal(found[0].file, 'src/client/a.ts');
	assert.equal(found[0].marker, 'remote.desktopFiles');
});

test('主版本仍在基线内时点号键回退放行', () => {
	assert.deepEqual(evaluateDualTrack(state({ legacy: [{ marker: 'remote.desktopFiles', file: 'src/client/a.ts', line: 1, text: '' }] }), baseline), []);
});

test('主版本越过基线且回退仍在时报出位置', () => {
	const failures = evaluateDualTrack(state({ version: parseVersion('4.0.0'), versionText: '4.0.0', engineFloor: parseVersion('0.4.0-alpha.1'), legacy: [{ marker: 'remote.desktopFiles', file: 'src/client/a.ts', line: 3, text: '' }] }), baseline);
	assert.equal(failures.length, 1);
	assert.match(failures[0], /remote\.desktopFiles/);
	assert.match(failures[0], /src\/client\/a\.ts:3/);
});

test('主版本越过基线且引擎下限未抬高时报出', () => {
	const failures = evaluateDualTrack(state({ version: parseVersion('4.0.0'), versionText: '4.0.0' }), baseline);
	assert.equal(failures.length, 1);
	assert.match(failures[0], /0\.3\.0-rc\.2/);
});

test('主版本越过基线、回退已删且下限抬高时通过', () => {
	const failures = evaluateDualTrack(state({ version: parseVersion('4.0.0'), versionText: '4.0.0', engineFloor: parseVersion('0.4.0-alpha.1') }), baseline);
	assert.deepEqual(failures, []);
});

test('基线记录已退出双轨后回退不得重新出现', () => {
	const failures = evaluateDualTrack(state({ legacy: [{ marker: 'remote.sourceControl', file: 'src/client/a.ts', line: 2, text: '' }] }), { ...baseline, legacy: false });
	assert.equal(failures.length, 1);
	assert.match(failures[0], /src\/client\/a\.ts:2/);
});
