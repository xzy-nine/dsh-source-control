/**
 * 所有文档门禁扫描范围的唯一来源。
 *
 * 各门禁从此处读取扫描模式、预算清单与 Agent Note 布局，不硬编码仓库路径；
 * 采用本系统的项目只改这一个文件，无需逐个改九个脚本。
 *
 * @module scripts/doc-system.config
 */

import { resolve } from 'node:path'

/** 所有门禁共享的仓库绝对根路径。 */
export const repoRoot = resolve(import.meta.dirname, '..')

/** 一棵 Agent Note 树的封闭布局。 */
export interface AgentNoteLayout {
  /** 相对仓库的笔记根目录。 */
  readonly root: string
  /** 根目录下直接存在的生命周期文件夹封闭集合。 */
  readonly lifecycles: readonly string[]
  /** 每个生命周期下均存在的分类文件夹封闭集合。 */
  readonly classes: readonly string[]
  /** 冻结历史的文件夹名；其中的笔记永不编辑。 */
  readonly archived: string
}

/** 文档门禁读取的全部范围决策。 */
export interface DocSystemConfig {
  /**
   * 散文门禁扫描的相对仓库 glob，顺序固定。归档 Agent Note 由遍历器
   * 排除，不由这些模式排除。
   */
  readonly markdownPatterns: readonly string[]
  /** 词数上限清单的相对仓库路径。 */
  readonly budgetManifest: string
  /**
   * 必须逐篇出现在预算清单里的常驻文档 glob。覆盖范围由脚本强制，不靠
   * 散文约定：清单缺其中任何一篇，预算门禁即失败。技能按场景加载、
   * Agent Note 记录不在文档结构规则范围内，两者都不在此列。
   */
  readonly budgetCoveragePatterns: readonly string[]
  /** Agent Note 树布局。 */
  readonly agentNotes: AgentNoteLayout
  /** `Docs/` 索引门禁读取的布局。 */
  readonly docsIndex: DocsIndexConfig
  /** 根指令文件的结构声明。 */
  readonly rootInstructions: RootInstructionsConfig
}

/**
 * `Docs/` 的封闭布局：索引文档、允许的顶层目录与根目录白名单。
 *
 * 索引门禁按此比对文档树与索引表格，新增目录或根文件必须同时登记，
 * 因此分类不靠散文约定。
 */
export interface DocsIndexConfig {
  /** 承载索引表格的文档，相对仓库根路径。 */
  readonly indexPath: string
  /** `Docs/` 下允许的顶层目录，封闭集合。 */
  readonly sections: readonly string[]
  /** 允许直接位于 `Docs/` 根的文件；这些文件不进入索引。 */
  readonly rootAllow: readonly string[]
}

/** 根 `AGENTS.md` 的二级标题声明。 */
export interface RootInstructionsConfig {
  /** 指令文件路径，相对仓库根。 */
  readonly path: string
  /** 允许出现的二级标题文本，封闭集合。 */
  readonly sections: readonly string[]
  /** 每条列表项允许占用的物理行数上限。 */
  readonly bulletMaxLines: number
}

/** 文档系统配置的范围。 */
export const docSystem: DocSystemConfig = {
  markdownPatterns: [
    'README.md',
    'AGENTS.md',
    'Docs/**/*.md',
    '.agents/notes/**/*.md',
    '.agents/skills/**/*.md',
  ],
  budgetManifest: 'scripts/doc-budgets.manifest.json',
  budgetCoveragePatterns: [
    'README.md',
    'README.en.md',
    'AGENTS.md',
    'Docs/**/*.md',
    '.agents/notes/README.md',
    '.agents/notes/**/AGENTS.md',
  ],
  agentNotes: {
    root: '.agents/notes',
    lifecycles: ['proposed', 'implemented', 'rejected'],
    classes: ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing'],
    archived: 'archived',
  },
  docsIndex: {
    indexPath: 'Docs/README.md',
    sections: ['功能', '实现'],
    rootAllow: ['AGENTS.md', 'README.md'],
  },
  rootInstructions: {
    path: 'AGENTS.md',
    sections: ['分层', '命令', '正家', '校验'],
    bulletMaxLines: 3,
  },
}
