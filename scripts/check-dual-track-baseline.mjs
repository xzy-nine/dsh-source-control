/**
 * 关联服务键名双轨门禁：点号键回退与 engines 下限的成对退出。
 *
 * 迁移期源码保留点号键回退，冒号键是主读取路径；基线记录当前插件主版本与 engines 下限。
 * 插件主版本越过基线时，点号键回退必须删除且下限必须抬高，避免新宿主上回退路径无人维护。
 *
 * 用法：node scripts/check-dual-track-baseline.mjs [--update]
 *   --update  按当前状态重写基线。
 *
 * @module scripts/check-dual-track-baseline
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateDualTrack, readManifest, readState, versionText } from './dual-track-scan.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'baselines', 'dual-track-baseline.json');
const manifestPath = join(root, 'package.json');

const manifest = readManifest(manifestPath);
const state = readState(manifest, root);

if (process.argv.includes('--update')) {
	writeFileSync(baselinePath, JSON.stringify({
		note: '记录关联服务键名双轨基线；插件主版本越过 pluginMajor 后，点号键回退须删除且 engines.dsh 下限须高于 engineFloor。',
		pluginMajor: state.version === null ? null : state.version[0],
		pluginVersion: state.versionText,
		engineFloor: state.engineFloor === null ? null : versionText(state.engineFloor),
		legacy: state.legacy.length > 0,
	}, null, 2) + '\n');
	console.log('[dual-track] 基线已更新：版本 ' + String(state.versionText) + '，引擎下限 ' + (state.engineFloor === null ? '不可解析' : versionText(state.engineFloor)) + '，' + (state.legacy.length > 0 ? '仍保留点号键回退' : '已退出双轨'));
	process.exit(0);
}

if (!existsSync(baselinePath)) {
	console.error('[dual-track] 缺少基线文件 ' + baselinePath + '；先执行 node scripts/check-dual-track-baseline.mjs --update');
	process.exit(1);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const failures = evaluateDualTrack(state, baseline);

if (failures.length > 0) {
	console.error('[dual-track] 关联服务键名双轨状态与基线不符：');
	for (const line of failures) console.error('  - ' + line);
	console.error('请先阅读对应规则再修改：');
	console.error('  Docs/实现/构建与测试.md');
	process.exit(1);
}

	const crossing = state.version !== null && state.version[0] > baseline.pluginMajor;
console.log('[dual-track] 通过：版本 ' + String(state.versionText) + '，引擎下限 ' + (state.engineFloor === null ? '不可解析' : versionText(state.engineFloor)) + '，' + (state.legacy.length > 0 ? '双轨仍在（基线主版本 ' + baseline.pluginMajor + '.x 内）' : '已退出双轨') + (crossing ? '' : ''));
