/**
 * 命令形态判定：只读与否、操作类别、查询型命令与写影响面。
 */
import { isNetworkCommand } from './environment.js';
import type { GitOperationKind, WriteSurface } from './state.js';

/**
 * 规范化仓库路径，作为闸门与缓存的键。
 *
 * 大小写与结尾分隔符在 Windows 上等价，不归一会被当成两个仓库，各自占用一份并发额度。
 *
 * @param cwd - 工作目录。
 * @returns 规范化后的路径。
 */
export function normalizeRepo(cwd: string): string {
	return cwd.replace(/[\\/]+$/, '').toLowerCase();
}

/**
 * 按命令推断操作类别。
 *
 * @param args - 完整参数数组。
 * @returns 操作类别。
 */
export function kindOf(args: readonly string[]): GitOperationKind {
	const subcommand = args[0] ?? '';
	if (subcommand === 'status') return 'status';
	if (subcommand === 'log' || subcommand === 'show' || subcommand === 'rev-list') return 'log';
	if (subcommand === 'for-each-ref' || subcommand === 'rev-parse' || subcommand === 'symbolic-ref' || subcommand === 'reflog') return 'refs';
	if (subcommand === 'config') return 'config';
	if (subcommand === 'diff') return 'diff';
	if (isNetworkCommand(args)) return 'network';
	if (!isReadOnly(args)) return 'write';
	return 'other';
}

/**
 * 输出取决于工作区或索引当前内容的只读子命令：它们不进结果缓存。
 *
 * 缓存的失效只覆盖插件自己执行的写命令，插件之外的写（编辑器、外部命令）无从感知，
 * 缓存期内读到的因此可能是旧值。子模块的内部改动更会改变父仓库 `status` 的结果，
 * 失效范围再宽也覆盖不到。因此这类命令一律现读现用。
 */
const WORKTREE_DEPENDENT_SUBCOMMANDS: ReadonlySet<string> = new Set(['status', 'diff', 'ls-files']);

/**
 * 只读命令的精确形态：子命令 + 允许出现的开关前缀。
 *
 * 不能只看第一个子命令名：`git remote`（读远程列表）与 `git remote add/remove/prune`（写）同首参，
 * `branch`/`tag`/`worktree`/`config` 也都如此；按名字放行会把写操作当只读缓存，写后读到旧值。
 * 因此这里逐一列出确认只读的形态，未列出的一律当作写操作（不缓存、并失效该仓库缓存）。
 */
const READ_ONLY_FORMS: ReadonlyArray<{ subcommand: string; allow?: readonly string[]; deny?: readonly string[] }> = [
	// 总是只读：这些子命令没有写形态。
	{ subcommand: 'status' },
	{ subcommand: 'diff' },
	{ subcommand: 'diff-tree' },
	{ subcommand: 'log' },
	{ subcommand: 'show' },
	{ subcommand: 'for-each-ref' },
	{ subcommand: 'rev-list' },
	{ subcommand: 'reflog' },
	{ subcommand: 'ls-files' },
	{ subcommand: 'cat-file' },
	{ subcommand: 'describe' },
	{ subcommand: 'symbolic-ref' },
	{ subcommand: 'rev-parse' },
	{ subcommand: 'remote', deny: ['add', 'remove', 'rm', 'rename', 'set-url', 'set-branches', 'set-head', 'prune', 'update'] },
	{ subcommand: 'branch', deny: ['-d', '-D', '-m', '-M', '-c', '-C', '--delete', '--move', '--copy', '--set-upstream-to', '--unset-upstream', '--edit-description'] },
	{ subcommand: 'tag', deny: ['-d', '-a', '-s', '-m', '-f', '--delete', '--annotate', '--force'] },
	{ subcommand: 'worktree', deny: ['add', 'remove', 'prune', 'move', 'lock', 'unlock', 'repair'] },
	{ subcommand: 'config', allow: ['--list', '-l', '--get', '--get-all', '--get-regexp', '--get-urlmatch'] },
];

/**
 * 取子命令在参数数组中的下标。
 *
 * git 允许全局选项出现在子命令前，本仓库传入的是 `-c key=value`（见 `git-query.ts` 的
 * `getLog`）。函数跳过已识别的全局选项，取第一个非选项参数作为子命令；未识别的全局选项
 * 不跳过，这类命令按写操作处理。
 *
 * @param args - 完整参数数组。
 * @returns 子命令的下标。
 */
export function subcommandIndex(args: readonly string[]): number {
	let index = 0;
	while (args[index] === '-c' && index + 1 < args.length) index += 2;
	return index;
}

/**
 * 判断一条命令是否只读。
 *
 * @param args - 完整参数数组。
 * @returns 确认只读时为 true。
 */
export function isReadOnly(args: readonly string[]): boolean {
	const start = subcommandIndex(args);
	const form = READ_ONLY_FORMS.find((entry) => entry.subcommand === (args[start] ?? ''));
	if (form === undefined) return false;
	const rest = args.slice(start + 1);
	if (form.deny !== undefined && rest.some((arg) => form.deny?.includes(arg))) return false;
	// 有 allow 清单的子命令必须命中其一，避免 `git config key value`（写）被放行。
	if (form.allow !== undefined && !rest.some((arg) => form.allow?.includes(arg))) return false;
	return true;
}

/**
 * 判断一条只读命令的输出是否随工作区或索引的当前内容变化。
 *
 * @param args - 完整参数数组。
 * @returns 依赖当前内容时为 true。
 */
export function dependsOnWorktree(args: readonly string[]): boolean {
	return WORKTREE_DEPENDENT_SUBCOMMANDS.has(args[subcommandIndex(args)] ?? '');
}

/** 只影响索引与工作区的写子命令；不在表内的一律按 `history`。 */
const INDEX_ONLY_WRITES: ReadonlySet<string> = new Set(['add', 'restore', 'clean', 'rm', 'update-index', 'mv', 'checkout-index']);

/**
 * 判定一条写命令的影响面。
 *
 * @param args - 完整参数数组。
 * @returns 影响面。
 */
export function writeSurfaceOf(args: readonly string[]): WriteSurface {
	return INDEX_ONLY_WRITES.has(args[subcommandIndex(args)] ?? '') ? 'index' : 'history';
}

/**
 * 查询型只读命令：非零退出表示「没有这个值」，不是错误。
 *
 * 覆盖 `config --get`、`rev-parse --verify`、`symbolic-ref`、`show-ref --quiet` 与
 * `check-ref-format` 这类用法 —— 它们的失败是调用方的正常分支之一。
 *
 * @param args - 完整参数数组。
 * @returns 属于查询型命令时为 true。
 */
export function isProbeCommand(args: readonly string[]): boolean {
	const command = args[0];
	const flags = args.slice(1);
	const quiet = flags.includes('--quiet') || flags.includes('-q');
	if (command === 'config') return flags.includes('--get');
	if (command === 'rev-parse') return flags.includes('--verify');
	if (command === 'symbolic-ref' || command === 'check-ref-format') return true;
	if (command === 'show-ref') return quiet;
	return false;
}
