/**
 * 依赖方向门禁的规则集与扫描入口。
 *
 * 用 dependency-cruiser 从 TypeScript 源码提取依赖，保留仅类型导入，使类型环与运行时环同样计入。
 * 规则分两类：模块与目录的循环依赖；文档约定的分层方向（客户端通用层不依赖面板实现，执行层不依赖命令分派层）。
 * 规则清单与扫描逻辑独立于此，供门禁脚本与单元测试直接导入。
 */
import { isAbsolute, resolve } from 'node:path';
import { cruise } from 'dependency-cruiser';
import { repoRoot } from './doc-system.config.ts';

/** 门禁规则集：每条违规都以 error 级别报出。 */
export const DEPENDENCY_RULES = [
	{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
	{ name: 'no-circular-folder', severity: 'error', scope: 'folder', from: {}, to: { circular: true } },
	{ name: 'client-not-to-entry', severity: 'error', from: { path: '^src/client/(?!index\\.ts$)' }, to: { path: '^src/client/index\\.ts$' } },
	{ name: 'ui-shared-not-to-panel', severity: 'error', from: { path: '^src/client/(ui|shared)/' }, to: { path: '^src/client/panel/' } },
	{ name: 'diff-not-to-panel', severity: 'error', from: { path: '^src/client/diff/' }, to: { path: '^src/client/panel/' } },
	{ name: 'graph-not-to-panel', severity: 'error', from: { path: '^src/client/graph/' }, to: { path: '^src/client/panel/' } },
	{ name: 'api-not-to-panel', severity: 'error', from: { path: '^src/client/api/' }, to: { path: '^src/client/panel/' } },
	{ name: 'shared-not-to-i18n', severity: 'error', from: { path: '^src/client/shared/' }, to: { path: '^src/client/i18n\\.ts$' } },
	{ name: 'source-control-not-to-api', severity: 'error', from: { path: '^src/source-control/(?!routes\\.ts$|routes/|api/)' }, to: { path: '^src/source-control/api/' } },
	{ name: 'source-control-not-to-entry', severity: 'error', from: { path: '^src/source-control/' }, to: { path: '^src/index\\.ts$' } },
	{ name: 'watcher-not-to-discovery', severity: 'error', from: { path: '^src/source-control/(repo-watcher\\.ts$|watch/)' }, to: { path: '^src/source-control/repo/repo-discovery\\.ts$' } },
];

/** 仓库内扫描的默认参数。 */
export const DEFAULT_SCAN = {
	target: 'src',
	includeOnly: '^src',
	tsConfigFile: 'tsconfig.client.json',
};

/**
 * 扫描目标目录的依赖并返回违规。
 *
 * @param options - 扫描参数；省略时扫描仓库的 src/。
 * @returns 规范化后的违规列表与参与扫描的模块数。
 */
export async function scanDependencies({ target = DEFAULT_SCAN.target, includeOnly = DEFAULT_SCAN.includeOnly, tsConfigFile = DEFAULT_SCAN.tsConfigFile } = {}) {
	const absolute = isAbsolute(target);
	const baseDir = absolute ? target : repoRoot;
	const arg = absolute ? '.' : target;
	const result = await cruise([arg], {
		outputType: 'json',
		tsPreCompilationDeps: true,
		baseDir,
		...(tsConfigFile === undefined ? {} : { tsConfig: { fileName: resolve(repoRoot, tsConfigFile) } }),
		...(includeOnly === null ? {} : { includeOnly }),
		validate: true,
		ruleSet: { forbidden: DEPENDENCY_RULES },
	});
	const data = typeof result.output === 'string' ? JSON.parse(result.output) : result.output;
	const violations = (data.summary?.violations ?? []).map((violation) => ({
		rule: violation.rule.name,
		from: violation.from,
		to: violation.to,
		cycle: Array.isArray(violation.cycle) ? violation.cycle.map((item) => item.name) : [],
	}));
	return { modules: data.modules?.length ?? 0, violations };
}

/**
 * 把违规折成基线指纹：规则、起点、终点与环路径；不含行号，行号随无关改动漂移。
 *
 * @param violation - 一条违规。
 * @returns 稳定指纹。
 */
export function fingerprintOf(violation) {
	const cycle = violation.cycle.length > 0 ? '|' + violation.cycle.join(' => ') : '';
	return violation.rule + '|' + violation.from + '|' + violation.to + cycle;
}

/**
 * 按出现次数比较基线与当前违规，返回基线之外的新增项。
 *
 * @param current - 当前违规列表。
 * @param baseline - 基线指纹数组。
 * @returns 超出基线次数的违规。
 */
export function newViolations(current, baseline) {
	const remaining = new Map();
	for (const item of baseline) remaining.set(item, (remaining.get(item) ?? 0) + 1);
	const added = [];
	for (const violation of current) {
		const key = fingerprintOf(violation);
		const left = remaining.get(key) ?? 0;
		if (left > 0) remaining.set(key, left - 1);
		else added.push(violation);
	}
	return added;
}

/**
 * 把一条违规格式化成可读行。
 *
 * @param violation - 一条违规。
 * @returns 规则名、依赖边与环路径。
 */
export function describeViolation(violation) {
	const cycle = violation.cycle.length > 0 ? '（环：' + violation.cycle.join(' => ') + '）' : '';
	return '[' + violation.rule + '] ' + violation.from + ' -> ' + violation.to + cycle;
}
