/**
 * 依赖方向门禁：扫描 src/ 的依赖关系，出现基线之外的循环或分层方向违规即失败。
 *
 * 规则与指纹算法见 `scripts/dependency-scan.mjs`；基线存于 `baselines/dependencies-baseline.json`。
 * 基线只允许调低；消除违规后重跑，新增违规先改依赖方向，确需保留时用 `--update` 并说明理由。
 *
 * 用法：tsx scripts/verify-dependencies.ts [--update]
 *   --update  按当前扫描结果重写基线。
 *
 * @module scripts/verify-dependencies
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gateHint } from './gate-hint.ts'
import { repoRoot } from './doc-system.config.ts'
import { describeViolation, fingerprintOf, newViolations, scanDependencies } from './dependency-scan.mjs'

const baselinePath = join(repoRoot, 'baselines', 'dependencies-baseline.json')
const { modules, violations } = await scanDependencies()

if (process.argv.includes('--update')) {
	const entries = violations.map(fingerprintOf).sort()
	writeFileSync(baselinePath, `${JSON.stringify({
		note: '已接受的依赖方向违规；只允许调低。新增违规先消除；确需保留时用 --update 调高并说明理由。',
		count: entries.length,
		violations: entries,
	}, null, 2)}\n`)
	console.log(`verify-dependencies: 基线已更新，${entries.length} 处`)
	process.exit(0)
}

const baseline: string[] = existsSync(baselinePath)
	? (JSON.parse(readFileSync(baselinePath, 'utf8')) as { violations?: string[] }).violations ?? []
	: []
const added = newViolations(violations, baseline)

if (added.length === 0) {
	console.log(`verify-dependencies: ${modules} 个模块已扫描，无新增依赖违规（基线 ${baseline.length} 处）。`)
	process.exit(0)
}

console.error(`verify-dependencies: 新增 ${added.length} 处依赖违规（基线 ${baseline.length} 处，当前 ${violations.length} 处）：`)
for (const violation of added) console.error(`  ${describeViolation(violation)}`)
console.error('消除循环或反向依赖后重试；确需保留时用 --update 调高基线并说明理由。')
console.error(gateHint('verify-dependencies'))
process.exit(1)
