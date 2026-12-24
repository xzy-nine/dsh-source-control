/**
 * 重复代码门禁：委托仓库已有的强门禁 `scripts/check-duplication.mjs`。
 *
 * 该门禁的语料、阈值（minLines/minTokens）、指纹算法与分层基线由
 * `scripts/duplication-scan.mjs` 拥有，阈值比模板更严格，基线为仓库制品。
 * 本文件只提供模板基线 8522d42 的 `verify-duplication` 脚本入口。
 *
 * @module scripts/verify-duplication
 */

import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, [join(root, 'scripts', 'check-duplication.mjs')], {
	cwd: root,
	stdio: 'inherit',
})
process.exit(result.status ?? 1)
