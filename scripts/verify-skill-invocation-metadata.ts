/**
 * 使仓库技能的 Claude Code 与 Codex 调用元数据保持一致。
 * @module scripts/verify-skill-invocation-metadata
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { load } from 'js-yaml'
import { splitLines } from './repo-files.ts'

const ROOT = resolve(import.meta.dirname, '..')

/** 技能 description 的长度上限，防止摘要挤占常驻上下文。 */
const DESCRIPTION_LIMIT = 320

/** 返回对象形状的 YAML 值；其他形状一律返回 undefined。 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** 把技能的 YAML frontmatter 解析为对象。 */
function parseSkillFrontmatter(source: string): Record<string, unknown> {
  const lines = splitLines(source)
  if (lines[0] !== '---') throw new Error('SKILL.md must start with YAML frontmatter')
  const end = lines.indexOf('---', 1)
  if (end < 0) throw new Error('SKILL.md frontmatter is not closed')
  const metadata = asRecord(load(lines.slice(1, end).join('\n')))
  if (metadata === undefined) throw new Error('SKILL.md frontmatter must be a YAML object')
  return metadata
}

/** 找出带 Codex 产品元数据的仓库技能目录。 */
function skillDirectories(root: string): string[] {
  const skillsRoot = resolve(root, '.agents/skills')
  if (!existsSync(skillsRoot)) return []
  return readdirSync(skillsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(resolve(skillsRoot, entry.name, 'agents/openai.yaml')))
    .map(entry => entry.name)
    .sort()
}

/**
 * 报告仓库技能跨产品的调用策略不一致。
 * @param root - 含 `.agents/skills` 的仓库根路径。
 * @returns 元数据畸形、或策略使某技能暴露方式不一致时的诊断。
 */
export function collectSkillInvocationMetadataViolations(root: string): string[] {
  const violations: string[] = []

  const allSkillsRoot = resolve(root, '.agents/skills')
  if (existsSync(allSkillsRoot)) {
    for (const entry of readdirSync(allSkillsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const relativeRoot = '.agents/skills/' + entry.name
      const skillFile = resolve(root, relativeRoot, 'SKILL.md')
      if (!existsSync(skillFile)) {
        violations.push(relativeRoot + ': skill directory has no SKILL.md')
        continue
      }
      let frontmatter: Record<string, unknown>
      try {
        frontmatter = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'))
      } catch (error) {
        violations.push(relativeRoot + '/SKILL.md: ' + (error instanceof Error ? error.message : String(error)))
        continue
      }
      if (frontmatter.name !== entry.name) {
        violations.push(relativeRoot + '/SKILL.md: frontmatter name must equal the directory name "' + entry.name + '"')
      }
      const description = frontmatter.description
      if (typeof description !== 'string' || description.trim() === '') {
        violations.push(relativeRoot + '/SKILL.md: description must be a non-empty string')
      } else {
        if (/[\r\n]/.test(description)) violations.push(relativeRoot + '/SKILL.md: description must be a single line')
        if (description.length > DESCRIPTION_LIMIT) {
          violations.push(relativeRoot + '/SKILL.md: description is ' + String(description.length) + ' characters, limit is ' + String(DESCRIPTION_LIMIT))
        }
      }
      const referencesRoot = resolve(root, relativeRoot, 'references')
      if (existsSync(referencesRoot)) {
        const skillSource = readFileSync(skillFile, 'utf8')
        for (const reference of readdirSync(referencesRoot, { withFileTypes: true })) {
          if (!reference.isFile() || !reference.name.endsWith('.md')) continue
          if (!skillSource.includes('references/' + reference.name)) {
            violations.push(relativeRoot + '/references/' + reference.name + ' is not linked from SKILL.md')
          }
        }
      }
    }
  }

  for (const skill of skillDirectories(root)) {
    const relativeRoot = `.agents/skills/${skill}`
    const skillFile = resolve(root, relativeRoot, 'SKILL.md')
    const openaiFile = resolve(root, relativeRoot, 'agents/openai.yaml')
    if (!existsSync(skillFile)) {
      violations.push(`${relativeRoot}: agents/openai.yaml has no sibling SKILL.md`)
      continue
    }

    let frontmatter: Record<string, unknown>
    let openai: Record<string, unknown>
    try {
      frontmatter = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'))
    }
    catch (error) {
      violations.push(`${relativeRoot}/SKILL.md: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    try {
      const parsed = asRecord(load(readFileSync(openaiFile, 'utf8')))
      if (parsed === undefined) throw new Error('agents/openai.yaml must be a YAML object')
      openai = parsed
    }
    catch (error) {
      violations.push(`${relativeRoot}/agents/openai.yaml: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }

    const disableModelInvocation = frontmatter['disable-model-invocation']
    if (disableModelInvocation !== undefined && typeof disableModelInvocation !== 'boolean') {
      violations.push(`${relativeRoot}/SKILL.md: disable-model-invocation must be a boolean`)
      continue
    }
    const userInvocable = frontmatter['user-invocable']
    if (userInvocable !== undefined && typeof userInvocable !== 'boolean') {
      violations.push(`${relativeRoot}/SKILL.md: user-invocable must be a boolean`)
      continue
    }

    const policy = asRecord(openai.policy)
    const allowImplicitInvocation = policy?.allow_implicit_invocation
    if (allowImplicitInvocation !== undefined && typeof allowImplicitInvocation !== 'boolean') {
      violations.push(`${relativeRoot}/agents/openai.yaml: policy.allow_implicit_invocation must be a boolean`)
      continue
    }

    const claudeManualOnly = disableModelInvocation === true
    const codexManualOnly = allowImplicitInvocation === false
    if (claudeManualOnly !== codexManualOnly) {
      violations.push(
        `${relativeRoot}: Claude Code manual-only=${String(claudeManualOnly)}`
        + ` but Codex manual-only=${String(codexManualOnly)}`,
      )
    }
    if (claudeManualOnly && userInvocable === false) {
      violations.push(`${relativeRoot}/SKILL.md: a manual-only skill must remain user-invocable`)
    }
  }

  return violations
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const skills = skillDirectories(ROOT)
  const violations = collectSkillInvocationMetadataViolations(ROOT)
  if (violations.length > 0) {
    process.stderr.write('verify-skill-invocation-metadata: violations found:\n')
    for (const violation of violations) process.stderr.write(`  ${violation}\n`)
    process.exit(1)
  }

  process.stdout.write(
    `verify-skill-invocation-metadata: ${String(skills.length)} cross-product skill policy pair(s) aligned.\n`,
  )
}
