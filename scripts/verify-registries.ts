/**
 * 文档索引与根指令结构的一致性门禁。
 *
 * `Docs/README.md` 的索引表格必须覆盖 `Docs/` 的每篇文档且无陈旧行，`Docs/` 的顶层
 * 目录与根文件由配置封闭；根 `AGENTS.md` 的二级标题集合等于配置声明的集合。
 *
 * 检查器只报差异，不改写任何文件。规则页见 `Docs/实现/构建与测试.md`。
 *
 * @module scripts/verify-registries
 */

import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type { Nodes } from 'mdast'
import { docSystem, repoRoot } from './doc-system.config.ts'
import { markdownHeadingLines, parseMarkdown, visitMarkdown } from './markdown.ts'

const root = repoRoot

/** 比对键：斜杠分隔且大小写不敏感，避免检出平台与历史改名造成假差异。 */
function compareKey(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase()
}

/** 把索引表格里的相对链接解析为相对仓库的路径。 */
function indexPathOf(url: string): string | null {
  const path = url.replace(/[#?].*$/, '')
  if (path === '' || path.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return null
  const docsDir = resolve(root, docSystem.docsIndex.indexPath, '..')
  return relative(root, resolve(docsDir, path)).split(sep).join('/')
}

/** 索引表格中每条相对 Markdown 目标及其 1 基行号。 */
function indexEntries(): { line: number; path: string }[] {
  const source = readFileSync(resolve(root, docSystem.docsIndex.indexPath), 'utf8')
  const entries: { line: number; path: string }[] = []
  visitMarkdown(parseMarkdown(source), (node: Nodes): boolean | void => {
    if (node.type !== 'table') return undefined
    visitMarkdown(node, (child: Nodes): void => {
      if (child.type !== 'link') return
      const path = indexPathOf(child.url)
      if (path !== null) entries.push({ line: child.position?.start.line ?? 0, path })
    })
    return false
  })
  return entries
}

/** 收集 `Docs/` 下的全部 Markdown 文件，相对仓库且斜杠分隔。 */
function docsFiles(): string[] {
  const files: string[] = []
  const visit = (dirRel: string): void => {
    for (const entry of readdirSync(resolve(root, dirRel), { withFileTypes: true })) {
      const childRel = dirRel + '/' + entry.name
      if (entry.isDirectory()) visit(childRel)
      else if (entry.name.endsWith('.md')) files.push(childRel)
    }
  }
  visit('Docs')
  return files.sort()
}

const errors: string[] = []

const allDocs = docsFiles()
const index = docSystem.docsIndex
for (const path of allDocs) {
  const segments = path.split('/')
  if (segments.length === 2) {
    if (!index.rootAllow.includes(segments[1] ?? '')) {
      errors.push('docs-index: ' + path + ' is neither indexed nor listed in docsIndex.rootAllow (Docs/AGENTS.md)')
    }
    continue
  }
  if (segments.length > 3) {
    errors.push('docs-index: ' + path + ' is deeper than Docs/{section}/page.md')
    continue
  }
  if (!index.sections.includes(segments[1] ?? '')) {
    errors.push('docs-index: ' + path + ' is outside the declared sections (' + index.sections.join(', ') + ')')
  }
}
const indexed = allDocs.filter(path => !index.rootAllow.includes(path.split('/')[1] ?? ''))
const declared = indexEntries()
const seen = new Map<string, number>()
for (const entry of declared) {
  const key = compareKey(entry.path)
  const first = seen.get(key)
  if (first !== undefined) {
    errors.push('docs-index: ' + entry.path + ' is listed twice (' + index.indexPath + ':' + first + ' and :' + entry.line + ')')
  } else {
    seen.set(key, entry.line)
  }
}
const indexedKeys = new Set(indexed.map(compareKey))
for (const path of indexed) {
  if (!seen.has(compareKey(path))) errors.push('docs-index: ' + path + ' has no row in ' + index.indexPath)
}
for (const entry of declared) {
  if (!indexedKeys.has(compareKey(entry.path))) {
    errors.push('docs-index: ' + entry.path + ' is listed in ' + index.indexPath + ':' + entry.line + ' but is not a Docs page')
  }
}

const instructions = readFileSync(resolve(root, docSystem.rootInstructions.path), 'utf8')
const instructionTree = parseMarkdown(instructions)
const headings = new Set(markdownHeadingLines(instructions).filter(heading => heading.depth === 2).map(heading => heading.text.trim()))
for (const section of docSystem.rootInstructions.sections) {
  if (!headings.has(section)) {
    errors.push('root-instructions: missing ## ' + section + ' (DocSystemConfig.rootInstructions.sections)')
  }
}
for (const heading of headings) {
  if (!docSystem.rootInstructions.sections.includes(heading)) {
    errors.push('root-instructions: unexpected ## ' + heading + ' — declare it in DocSystemConfig.rootInstructions.sections or move the rule to its owning doc')
  }
}
const instructionLines = instructions.split(/\r?\n/)
for (let index = 0; index < instructionLines.length; index++) {
  const line = instructionLines[index] ?? ''
  if (!/^\s*[-*] /.test(line)) continue
  let last = index
  while (last + 1 < instructionLines.length && !/^\s*([-*] |\d+\. |#|$)/.test(instructionLines[last + 1] ?? '')) last += 1
  const physical = last - index + 1
  if (physical > docSystem.rootInstructions.bulletMaxLines) {
    errors.push('root-instructions: ' + docSystem.rootInstructions.path + ':' + (index + 1) + ' bullet spans ' + String(physical) + ' physical lines, limit is ' + String(docSystem.rootInstructions.bulletMaxLines) + ' — ' + line.trim().slice(0, 60))
  }
}

if (errors.length === 0) {
  console.log('verify-registries: ' + indexed.length + ' doc page(s) and ' + headings.size + ' root section(s) match their declarations.')
  process.exit(0)
}
console.error('verify-registries: declarations disagree with the repository:')
for (const error of errors) console.error('  ' + error)
process.exit(1)