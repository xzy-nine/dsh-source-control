/**
 * 面向智能体文本的引用门禁：文中点名的脚本、仓库内路径与 `package.json` 字段必须存在。
 *
 * 扫描 `AGENTS.md`、`Docs/`、技能与 Agent Note 的指令文件。反引号里的单个词按路径或
 * 清单字段核对；`pnpm`、`tsx` 命令按脚本名与文件核对；围栏代码块里的命令行同样核对。
 * 外部 URL、含通配符或占位符的模板不判定。
 *
 * 检查器只报差异，不改写任何文件。规则页见 `Docs/实现/构建与测试.md`。
 *
 * @module scripts/verify-agent-text-references
 */

import { existsSync, readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { GATE_RULES } from './gate-hint.ts'
import { markdownFences } from './markdown.ts'
import { docSystem, repoRoot } from './doc-system.config.ts'
import { matchesRepoGlob, splitLines, uniqueRepoFiles } from './repo-files.ts'

const root = repoRoot

/** 被视为仓库内路径的词前缀。 */
const PATH_PREFIXES = ['scripts/', 'test/', 'Docs/', '.agents/', 'src/']

/** 不是脚本名的 pnpm 子命令。 */
const PNPM_BUILTINS = new Set([
  'install', 'i', 'add', 'remove', 'update', 'up', 'exec', 'dlx', 'publish', 'pack',
  'why', 'list', 'ls', 'outdated', 'prune', 'store', 'link', 'unlink', 'dedupe', 'run',
])

/** 一个被拒绝的引用。 */
interface Violation {
  /** 相对仓库的斜杠路径。 */
  readonly file: string
  /** 1 基行号。 */
  readonly line: number
  /** 引用原文。 */
  readonly ref: string
  /** 失败原因。 */
  readonly reason: string
}

/** 去掉占位符、通配符与查询串后的候选路径；不判定时返回 null。 */
function pathCandidate(token: string): string | null {
  if (token.includes('*') || token.includes('{') || token.includes('<') || token.includes('|')) return null
  const stripped = token.replace(/[#?].*$/, '').replace(/[.,;:)\]]+$/, '')
  if (stripped === '' || stripped.endsWith('/')) return stripped === '' ? null : stripped
  return stripped
}

/** 解析 `package.json` 内的点分字段路径。 */
function manifestHas(pkg: Record<string, unknown>, segments: readonly string[]): boolean {
  let node: unknown = pkg
  for (const segment of segments) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return false
    if (!Object.prototype.hasOwnProperty.call(node, segment)) return false
    node = (node as Record<string, unknown>)[segment]
  }
  return true
}

/** 本包名，用于识别以产品名而非 `package.json` 键命名的字段。 */
const PACKAGE_NAME = 'dsh-source-control'

/** 门禁或构建脚本的裸名字形：有对应 npm 脚本或 `scripts/<name>.(ts|mjs)` 才算存在。 */
const SCRIPT_NAME = /^(?:verify|check)[:-][a-z0-9-]+$/

/** 出现即视为文件名的末段，避免把 `types.ts` 这类文件名读成字段路径。 */
const FILE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'mjs', 'cjs', 'json', 'md', 'css', 'yml', 'yaml', 'svg', 'html'])

/** 单个反引号词的判定；返回失败原因，无法判定时返回 null。 */
function reasonOfToken(token: string, pkg: Record<string, unknown>, scripts: Record<string, string>): string | null {
  const words = token.trim().split(/\s+/).filter(Boolean)
  const head = words[0] ?? ''
  if (head === 'pnpm') {
    const name = words[1]
    if (name === undefined) return null
    const script = words[1] === 'run' ? words[2] : name
    if (script === undefined) return null
    if (words[1] !== 'run' && PNPM_BUILTINS.has(name)) return null
    return script in scripts ? null : 'package.json has no script named ' + script
  }
  if (head === 'tsx' || head === 'node') {
    const target = words[1]
    if (target === undefined || target.startsWith('-')) return null
    const candidate = pathCandidate(target)
    if (candidate === null) return null
    return existsSync(resolve(root, candidate)) ? null : 'no such file: ' + candidate
  }
  if (words.length !== 1) return null

  const single = pathCandidate(token)
  if (single === null) return null
  if (SCRIPT_NAME.test(single)) {
    if (single in scripts) return null
    const candidate = resolve(root, 'scripts', single.replace(':', '-') + '.ts')
    const fallback = resolve(root, 'scripts', single.replace(':', '-') + '.mjs')
    return existsSync(candidate) || existsSync(fallback) ? null : 'no such gate script: ' + single
  }
  if (PATH_PREFIXES.some(prefix => single.startsWith(prefix))) {
    const target = resolve(root, single)
    if (existsSync(target)) return null
    // 目录引用允许以斜杠结尾；其余按文件判定。
    return 'no such path: ' + single
  }
  const segments = single.split('.').filter(Boolean)
  if (segments.length < 2) return null
  // 末段是文件扩展名时，该词是文件名而不是 `package.json` 字段路径。
  if (FILE_EXTENSIONS.has((segments[segments.length - 1] ?? '').toLowerCase())) return null
  const owner = segments[0] ?? ''
  if (Object.prototype.hasOwnProperty.call(pkg, owner)) {
    return manifestHas(pkg, segments) ? null : 'package.json has no field ' + single
  }
  // 以本包名命名却查不到键，是把产品名当成 `package.json` 键的信号。
  if (owner.length >= 4 && PACKAGE_NAME.includes(owner.toLowerCase())) {
    return 'package.json has no field ' + single + ' (the package field is dsh.*)'
  }
  return null
}

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as Record<string, unknown>
const scripts = (pkg.scripts ?? {}) as Record<string, string>
const patterns = [
  'AGENTS.md',
  'Docs/**/*.md',
  '.agents/skills/**/*.md',
  '.agents/notes/AGENTS.md',
  '.agents/notes/README.md',
  '.agents/notes/**/AGENTS.md',
]
const files = uniqueRepoFiles(root, patterns)
const violations: Violation[] = []

for (const file of files) {
  const repoPath = relative(root, file.abs).split(sep).join('/')
  const source = readFileSync(file.abs, 'utf8')
  const lines = splitLines(source)
  lines.forEach((raw, index) => {
    for (const match of raw.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1]
      if (token === undefined) continue
      const reason = reasonOfToken(token, pkg, scripts)
      if (reason !== null) violations.push({ file: repoPath, line: index + 1, ref: token, reason })
    }
  })
  for (const fence of markdownFences(source)) {
    const codeLines = splitLines(fence.code)
    codeLines.forEach((codeLine, offset) => {
      const command = codeLine.trim().replace(/^[$>]s*/, '')
      if (!command.startsWith('pnpm') && !command.startsWith('tsx') && !command.startsWith('node ')) return
      const reason = reasonOfToken(command, pkg, scripts)
      if (reason !== null) {
        violations.push({ file: repoPath, line: fence.line + offset, ref: command, reason })
      }
    })
  }
}

// 门禁登记：文中点名的门禁名与 \`test:docs\` 实际运行的清单必须一致。
const gateErrors: string[] = []
const gateSource = readFileSync(resolve(root, 'scripts/verify-all.ts'), 'utf8')
const listed = [...gateSource.matchAll(/\{ script: '([^']+)'/g)].map(match => match[1] ?? '')
for (const name of listed) {
  if (!(name in scripts)) {
    gateErrors.push('gate-registry: verify-all.ts runs ' + name + ' but package.json has no such script')
  }
  if (!(name in GATE_RULES)) {
    gateErrors.push('gate-registry: ' + name + ' has no rule page in scripts/gate-hint.ts GATE_RULES')
  }
}
/** 是 `verify-all` 的替代入口或非 `verify-all` 门禁的脚本后缀：前者由 `verify-all` 自身覆盖，后者独立运行。 */
const STANDALONE_SUFFIXES = [':docs', ':dual-track']
for (const name of Object.keys(scripts)) {
  if (!name.startsWith('verify-') || listed.includes(name)) continue
  if (STANDALONE_SUFFIXES.some(suffix => name.endsWith(suffix))) continue
  gateErrors.push('gate-registry: package.json script ' + name + ' is not in verify-all.ts, so test:docs never runs it')
}
const budgets = JSON.parse(readFileSync(resolve(root, docSystem.budgetManifest), 'utf8')) as Record<string, number>
const budgetKeys = new Set(Object.keys(budgets).map(name => name.replaceAll('\\', '/').toLowerCase()))
for (const [gate, doc] of Object.entries(GATE_RULES)) {
  if (!(gate in scripts)) {
    gateErrors.push('gate-registry: GATE_RULES registers ' + gate + ' which is not a package.json script')
  }
  if (!existsSync(resolve(root, doc))) {
    gateErrors.push('gate-registry: GATE_RULES points ' + gate + ' at missing file ' + doc)
    continue
  }
  if (!docSystem.markdownPatterns.some(pattern => matchesRepoGlob(doc, pattern))) {
    gateErrors.push('gate-registry: GATE_RULES points ' + gate + ' at ' + doc + ', outside docSystem.markdownPatterns')
  }
  if (docSystem.budgetCoveragePatterns.some(pattern => matchesRepoGlob(doc, pattern)) && !budgetKeys.has(doc.toLowerCase())) {
    gateErrors.push('gate-registry: GATE_RULES points ' + gate + ' at the standing doc ' + doc + ' which has no budget entry')
  }
}

if (violations.length === 0 && gateErrors.length === 0) {
  console.log('verify-agent-text-references: ' + files.length + ' instruction file(s) checked, every cited script, path, manifest field and gate registration resolves.')
  process.exit(0)
}
if (violations.length > 0) {
  console.error('verify-agent-text-references: agent-facing text cites things that do not exist:')
  for (const violation of violations) {
    console.error('  ' + violation.file + ':' + violation.line + '  ' + violation.ref + '  (' + violation.reason + ')')
  }
}
for (const error of gateErrors) console.error('  ' + error)
process.exit(1)
