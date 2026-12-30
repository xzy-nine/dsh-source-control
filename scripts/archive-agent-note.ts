/**
 * 归档一份已实施的 Agent Note：把移动、插入 `Archived:` 日期行与重记封存哈希合成一条命令。
 *
 * 只做确定的机械步骤；删除、保留与入站链接的去留仍是语义判断，脚本只列出
 * 入站链接供决定。用法：`pnpm run archive-agent-note -- implemented/<class>/<file>.md`。
 *
 * 规则页见 `.agents/notes/archived/AGENTS.md`。
 *
 * @module scripts/archive-agent-note
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { docSystem, repoRoot } from './doc-system.config.ts'
import { splitLines, uniqueRepoFiles } from './repo-files.ts'

const root = repoRoot

/** 一份待归档记录的源路径与归档目标路径。 */
interface Plan {
  /** 相对仓库的源路径。 */
  readonly from: string
  /** 相对仓库的目标路径。 */
  readonly to: string
  /** 写入 `Status: implemented` 下方的日期行。 */
  readonly archivedLine: string
}

/** 校验参数并算出归档路径；不合法时抛出带原因的错误。 */
function planOf(input: string): Plan {
  const normalized = input.replaceAll('\\', '/').replace(/^\.\//, '')
  const segments = normalized.split('/')
  if (segments.length !== 5 || segments[0] !== '.agents' || segments[1] !== 'notes') {
    throw new Error('expected .agents/notes/implemented/<class>/<yyyy-mm-dd-topic>.md, got ' + input)
  }
  const lifecycle = segments[2] ?? ''
  const cls = segments[3] ?? ''
  const file = segments[4] ?? ''
  if (lifecycle !== 'implemented') throw new Error('only implemented notes can be archived, got ' + lifecycle)
  if (!docSystem.agentNotes.classes.includes(cls)) {
    throw new Error('unknown class "' + cls + '" (allowed: ' + docSystem.agentNotes.classes.join(', ') + ')')
  }
  if (!/^\d{4}-\d{2}-\d{2}-.+\.md$/.test(file)) throw new Error('filename must be yyyy-mm-dd-topic.md, got ' + file)
  const source = resolve(root, normalized)
  if (!existsSync(source)) throw new Error('source note does not exist: ' + normalized)
  const archivedRoot = '.agents/notes/' + docSystem.agentNotes.archived + '/' + cls
  const target = archivedRoot + '/' + file
  if (existsSync(resolve(root, target))) throw new Error('archive target already exists: ' + target)
  const today = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate())
  return { from: normalized, to: target, archivedLine: 'Archived: ' + date }
}

/** 把 `Archived:` 行插到 `Status: implemented` 紧下方；已有该行时抛出错误。 */
function withArchivedLine(source: string, archivedLine: string): string {
  const lines = splitLines(source)
  const statusIndex = lines.findIndex(line => line.trim() === 'Status: implemented')
  if (statusIndex === -1) throw new Error('note has no "Status: implemented" line')
  if (lines.some(line => /^Archived:/.test(line))) throw new Error('note already carries an Archived: line')
  lines.splice(statusIndex + 1, 0, archivedLine)
  return lines.join('\n')
}

/** 运行 git 子命令；失败时带 stderr 抛出。 */
function git(args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** 列出活跃文档中指向该源路径或归档路径的引用。 */
function inboundLinks(from: string, to: string): string[] {
  const hits: string[] = []
  const files = uniqueRepoFiles(root, ['AGENTS.md', 'Docs/**/*.md', '.agents/skills/**/*.md', '.agents/notes/**/*.md'])
  for (const file of files) {
    const repoPath = relative(root, file.abs).split(sep).join('/')
    if (repoPath === from) continue
    const lines = splitLines(readFileSync(file.abs, 'utf8'))
    lines.forEach((line, index) => {
      if (line.includes(from) || line.includes(to)) hits.push(repoPath + ':' + String(index + 1))
    })
  }
  return hits
}

const argument = process.argv.slice(2).find(value => !value.startsWith('-'))
if (argument === undefined) {
  console.error('usage: pnpm run archive-agent-note -- .agents/notes/implemented/<class>/<file>.md')
  process.exit(1)
}

let plan: Plan
try {
  plan = planOf(argument)
} catch (error) {
  console.error('archive-agent-note: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}

const source = readFileSync(resolve(root, plan.from), 'utf8')
let updated: string
try {
  updated = withArchivedLine(source, plan.archivedLine)
} catch (error) {
  console.error('archive-agent-note: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}

execFileSync('git', ['mv', plan.from, plan.to], { cwd: root, stdio: 'inherit' })
writeFileSync(resolve(root, plan.to), updated)
git(['add', '--', plan.to])

const seal = resolve(root, 'scripts/verify-archived-agent-notes.ts')
execFileSync(process.execPath, [
  resolve(root, 'node_modules/tsx/dist/cli.mjs'),
  seal,
  '--write',
], { cwd: root, stdio: 'inherit' })

console.log('archive-agent-note: archived ' + plan.from + ' -> ' + plan.to + ' (' + plan.archivedLine + ')')
const links = inboundLinks(plan.from, plan.to)
if (links.length === 0) {
  console.log('archive-agent-note: no inbound links found in active documents')
} else {
  console.log('archive-agent-note: inbound links to review (retarget, switch to the archived path, or delete):')
  for (const link of links) console.log('  ' + link)
}
