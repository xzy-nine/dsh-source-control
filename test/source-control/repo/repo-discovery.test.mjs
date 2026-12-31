/**
 * 仓库发现契约回归（扫描）：逐层扫描的节点排序、depth、children 与目录数上限。
 *
 * `repo-discovery.ts` 有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此一律从 `lib/` 产物导入；
 * `pretest` 会先重建产物。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempPath } from '../../harness.mjs';
import { createRepoFixture } from '../../helpers/repo-fixture.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const discoveryPath = join(root, 'lib', 'src', 'source-control', 'repo', 'repo-discovery.js');
const statePath = join(root, 'lib', 'src', 'source-control', 'state-store.js');

/** 隔离目录登记表；文件级 after 统一删除。 */
const temps = [];
test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
	if (ISOLATED_HOME === undefined) delete process.env.DSH_SOURCE_CONTROL_HOME;
	else process.env.DSH_SOURCE_CONTROL_HOME = ISOLATED_HOME;
});

/** 本进程启动时 setup.mjs 注入的隔离根。 */
const ISOLATED_HOME = process.env.DSH_SOURCE_CONTROL_HOME;

/* 状态文档隔离：本文件的 discoverWorkspace 会写宿主持久化，落到隔离目录，避免动到真实 state.json。 */
const stateHome = tempPath('gg-disc-home-');
temps.push(stateHome);
process.env.DSH_SOURCE_CONTROL_HOME = stateHome;

const { makeTree, normalizePath, submodulesOf, worktreesOf , makeTemp, makeRepoAt } = createRepoFixture(temps);

test('discoverRepositories：节点排序、children 与 truncated', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = makeTree();

	const result = await discoverRepositories(tree.root);

	assert.equal(result.truncated, false);
	const repos = result.nodes.filter((node) => node.kind === 'repo');
	assert.equal(repos.length, 2, '应发现两个仓库');
	assert.deepEqual(repos.map((node) => node.path), [tree.mid, tree.top], '仓库节点按 path 升序');

	const byPath = new Map(result.nodes.map((node) => [node.path, node]));
	assert.equal(byPath.get(tree.top).name, 'top-repo');
	assert.equal(byPath.get(tree.top).kind, 'repo');
	assert.equal(byPath.get(tree.top).available, true);

	assert.deepEqual(
		worktreesOf(byPath.get(tree.top)).map((node) => normalizePath(node.path)),
		[normalizePath(tree.linked)],
		'工作树挂在所属仓库下',
	);
	assert.equal(byPath.get(tree.linked), undefined, '工作树不作为独立顶层节点');

	const submodules = submodulesOf(byPath.get(tree.mid));
	assert.equal(submodules.length, 1);
	assert.equal(submodules[0].path, join(tree.mid, 'sub'));
	assert.equal(submodules[0].available, true);
	assert.deepEqual(submodules[0].children, []);
});

test('discoverRepositories：maxDirectories 极小值时 truncated 为 true', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = makeTree();

	const result = await discoverRepositories(tree.root, { maxDirectories: 1 });
	assert.equal(result.truncated, true);
	// 只够访问工作区根，其子目录一个也没进：根本身不是仓库，因此不产生仓库节点。
	assert.equal(result.nodes.filter((node) => node.kind === 'repo').length, 0);
});

test('discoverRepositories：TTL 缓存返回同一对象，clearDiscoveryCache 后失效', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = makeTree();

	const first = await discoverRepositories(tree.root);
	const second = await discoverRepositories(tree.root);
	assert.equal(first, second, '同参数未过期时命中同一结果对象');

	clearDiscoveryCache();
	const third = await discoverRepositories(tree.root);
	assert.notEqual(third, first, '作废后应重新扫描');
	assert.notEqual(third.nodes, first.nodes);
	assert.deepEqual(third.nodes.map((node) => node.path), first.nodes.map((node) => node.path));

	const scoped = await discoverRepositories(tree.root, { maxDepth: 1 });
	assert.notEqual(scoped, first, '不同 maxDepth 不共用缓存');
});
/** 仓库模板：一次建好已提交仓库，用例按下标克隆到原位，断言与目录布局不变。 */
const wideRepoTemplate = makeTemp('gg-disc-tmpl-');
makeRepoAt(wideRepoTemplate, 'repo');
const wideTemplateRepo = join(wideRepoTemplate, 'repo');

function cloneRepoAt(parent, name) {
	const repo = join(parent, name);
	mkdirSync(repo, { recursive: true });
	cpSync(wideTemplateRepo, repo, { recursive: true });
	return repo;
}

test('discoverRepositories：同层目录多时结果与串行语义一致', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	const wide = makeTemp('gg-disc-wide-');
	const expected = [];
	for (let i = 0; i < 30; i++) {
		const repo = cloneRepoAt(wide, `r${String(i).padStart(2, '0')}`);
		expected.push(repo);
	}

	clearDiscoveryCache();
	const result = await discoverRepositories(wide, { maxDepth: 1 });

	const paths = result.nodes.map((node) => node.path);
	assert.deepEqual(paths, [...paths].sort((left, right) => left.localeCompare(right)), '节点按 path 升序');
	assert.deepEqual(paths, expected, '同层 30 个仓库全部发现');
	assert.equal(result.truncated, false);
	assert.ok(result.nodes.every((node) => node.kind === 'repo'), '同层仓库都是仓库节点');
});
