/**
 * 构建测试产物：把客户端源码编译到 lib/test-artifacts 下对应目录，
 * 与宿主 tsc 产物同一形态，测试按对应路径导入构建产物。
 *
 * 每个模块各自一份文件，同一进程内共享模块级默认单例；
 * 构建前清目录，保证产物与当前源码一致。
 */

import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'lib', 'test-artifacts');
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const tsconfig = join(root, 'tsconfig.test-artifacts.json');
// 客户端转译沿用 tsconfig.client.json 的路径映射；本步骤只产 JS，类型检查由 pnpm typecheck 承担。
try {
	execFileSync(process.execPath, [tsc, '-p', tsconfig], { cwd: root, stdio: 'pipe' });
} catch (error) {
	if (typeof error !== 'object' || error === null || !('stdout' in error) || !String(error.stdout).includes('error TS')) throw error;
}

// 数据源 JSON 与构建产物同目录布局，供产物按相对路径读取。
for (const path of ['src/client/panel/menu-actions.json', 'src/client/panel/commit-menu.json', 'src/source-control/ai/ai-commit-prompts.json']) {
	const from = join(root, path);
	const to = join(outdir, path);
	try { cpSync(from, to); } catch {}
}
writeFileSync(join(outdir, 'package.json'), '{"type":"module"}\n');
const nodeModules = join(outdir, 'node_modules');
mkdirSync(nodeModules, { recursive: true });
try { symlinkSync(root, join(nodeModules, 'dsh-source-control'), 'junction'); } catch {}
console.log(`[test-artifacts] ${outdir} 已构建`);
