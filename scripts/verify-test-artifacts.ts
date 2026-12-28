/**
 * 测试产物来源门禁：拒绝测试文件新增对源码的静态导入或动态路径引用。
 *
 * 规则见 Docs/实现/构建与测试.md「测试产物来源」。基线存于
 * `baselines/test-artifacts-baseline.json`，只允许调低。
 *
 * 用法：tsx scripts/verify-test-artifacts.ts [--update]
 *   --update  按当前扫描结果重写基线。
 *
 * @module scripts/verify-test-artifacts
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gateHint } from './gate-hint.ts'
import { repoRoot } from './doc-system.config.ts'
import {
  fingerprintOf,
  newViolations,
  scanTestArtifacts,
} from './test-artifact-scan.mjs'

const baselinePath = join(repoRoot, 'baselines', 'test-artifacts-baseline.json')
const current = scanTestArtifacts(repoRoot)

if (process.argv.includes('--update')) {
  const entries = current.map(fingerprintOf).sort()
  writeFileSync(baselinePath, `${JSON.stringify({
    note: '当前已接受的测试源码引用；目标为只允许构建产物。新增引用拒绝，消除后须用 --update 调低基线。',
    count: entries.length,
    violations: entries,
  }, null, 2)}\n`)
  console.log(`verify-test-artifacts: 基线已更新，${entries.length} 处`)
  process.exit(0)
}

const baseline: string[] = existsSync(baselinePath)
  ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as { violations?: string[] }).violations ?? []
  : []
const added = newViolations(current, baseline)

if (added.length === 0) {
  console.log(`verify-test-artifacts: 通过，无新增测试源码引用（基线 ${baseline.length} 处）。`)
  process.exit(0)
}

console.error(`verify-test-artifacts: 新增 ${added.length} 处测试源码引用（基线 ${baseline.length} 处，当前 ${current.length} 处）：`)
for (const violation of added) {
  console.error(`  ${violation.file}:${violation.line}  [${violation.rule}] ${violation.ref}`)
}
console.error('测试只能从 lib/ 构建产物导入被测实现；消除源码引用后重试。')
console.error(gateHint('verify-test-artifacts'))
process.exit(1)
