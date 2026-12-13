/**
 * 仓库发现契约回归（缓存）：TTL 命中与作废范围、已知路径快路径与回退。
 *
 * `repo-discovery.ts` 有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此一律从 `lib/` 产物导入；
 * `pretest` 会先重建产物。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRepoFixture } from '../helpers/repo-fixture.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const discoveryPath = join(root, 'lib', 'src', 'source-control', 'repo-discovery.js');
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
const stateHome = mkdtempSync(join(tmpdir(), 'gg-disc-home-'));
temps.push(stateHome);
process.env.DSH_SOURCE_CONTROL_HOME = stateHome;

const { makeTree, shapeOf } = createRepoFixture(temps, statePath);

// 只读用例共享同一棵树；各用例调用前都清空发现缓存，缓存不跨用例串扰。写操作用例各自建树。
const sharedTree = makeTree();

test('invalidateDiscoveryCacheFor：只作废受影响的工作区，别的目录保留', async () => {
	const { discoverRepositories, clearDiscoveryCache, invalidateDiscoveryCacheFor } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const inside = makeTree();
	const other = makeTree();

	const insideFirst = await discoverRepositories(inside.root);
	const otherFirst = await discoverRepositories(other.root);

	// 目标位于第一个工作区之内：该工作区受影响，另一个不受影响。
	const repoInside = insideFirst.nodes.find((node) => node.kind === 'repo');
	assert.notEqual(repoInside, undefined);
	invalidateDiscoveryCacheFor(repoInside.path);

	const insideAgain = await discoverRepositories(inside.root);
	const otherAgain = await discoverRepositories(other.root);
	assert.notEqual(insideAgain, insideFirst, '受影响的工作区应重新扫描');
	assert.equal(otherAgain, otherFirst, '别的工作区继续命中缓存');
});

test('invalidateDiscoveryCacheFor：工作区根位于目标仓库之内时同样作废', async () => {
	const { discoverRepositories, clearDiscoveryCache, invalidateDiscoveryCacheFor } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = sharedTree;
	const first = await discoverRepositories(tree.root);

	// 目标取工作区根的祖先：工作区根落在该目标之内。
	invalidateDiscoveryCacheFor(dirname(tree.root));
	const again = await discoverRepositories(tree.root);
	assert.notEqual(again, first, '祖先路径的写应作废该工作区的缓存');
});

test('discoverRepositories：knownRepos 快路径与全部失效时回退完整扫描', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = sharedTree;
	const found = await discoverRepositories(tree.root);
	const repoPaths = found.nodes.filter((node) => node.kind === 'repo').map((node) => node.path);

	clearDiscoveryCache();
	const fast = await discoverRepositories(tree.root, { knownRepos: repoPaths });
	assert.deepEqual(
		fast.nodes.filter((node) => node.kind === 'repo').map((node) => node.path),
		repoPaths,
		'已知路径快路径返回同样的顶层仓库',
	);
	assert.equal(fast.truncated, false);

	clearDiscoveryCache();
	const fallback = await discoverRepositories(tree.root, { knownRepos: [join(tree.root, 'absent-a'), join(tree.root, 'absent-b')] });
	assert.deepEqual(
		fallback.nodes.filter((node) => node.kind === 'repo').map((node) => node.path),
		repoPaths,
		'已知路径全部失效时回退完整扫描',
	);
});

/**
 * 记录既有差异：完整扫描的仓库节点带工作树与子模块，knownRepos 快路径同样补齐。
 *
 * 两条路都不产出层级字段：仓库树的缩进由 flattenVisible 按嵌套层级自算。
 */
test('discoverRepositories：快路径与完整扫描的节点字段一致', async () => {
	const { discoverRepositories, clearDiscoveryCache } = await import(pathToFileURL(discoveryPath).href);
	clearDiscoveryCache();
	const tree = sharedTree;

	const found = await discoverRepositories(tree.root);
	const kindByPath = new Map(found.nodes.map((node) => [node.path, node.kind]));
	assert.equal(kindByPath.get(tree.top), 'repo');
	assert.equal(kindByPath.get(tree.mid), 'repo');

	clearDiscoveryCache();
	const fast = await discoverRepositories(tree.root, { knownRepos: [tree.top, tree.mid] });
	const fastRepos = fast.nodes.filter((node) => node.kind === 'repo');
	assert.equal(fastRepos.length, 2);
	assert.deepEqual(
		fastRepos.map((node) => shapeOf(node)),
		[tree.mid, tree.top].map((path) => shapeOf(found.nodes.find((node) => node.path === path))),
		'快路径的节点与完整扫描同形',
	);
});
