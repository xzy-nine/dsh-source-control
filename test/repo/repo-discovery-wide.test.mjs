/**
 * 仓库发现契约回归（同层多目录）：结果与串行语义一致。
 *
 * `repo-discovery.ts` 有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此一律从 `lib/` 产物导入；
 * `pretest` 会先重建产物。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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

const { makeTemp, makeRepoAt } = createRepoFixture(temps, statePath);

/** 仓库模板：一次建好已提交仓库，用例按下标克隆到原位，断言与目录布局不变。 */
const repoTemplate = makeTemp('gg-disc-tmpl-');
makeRepoAt(repoTemplate, 'repo');
const templateRepo = join(repoTemplate, 'repo');

function cloneRepoAt(parent, name) {
	const repo = join(parent, name);
	mkdirSync(repo, { recursive: true });
	cpSync(templateRepo, repo, { recursive: true });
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
