/**
 * 宿主命令集回归（子模块）：未检出子模块的初始化与丢弃条目。
 *
 * 被测模块有内部 `.js` 相对导入，无法由 `src/` 直连 `.ts`，因此从 `lib/` 产物导入；
 * `pretest` 会先重建宿主与客户端产物。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRouteCaller } from '../../helpers/route-caller.mjs';
import { cloneTemplate, makeRepoTemplate } from '../../helpers/repo-maker.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库，串行便于定位失败 */

/** 子模块源仓库模板：含两个提交，供用例复制后作为子模块挂载。 */
const sourceTemplate = makeRepoTemplate({
	prefix: 'gg-api-subsrc-', email: 'sub@example.com', name: 'Sub',
	setup({ git, write }) {
		write('dep.txt', 'one');
		write('other.txt', 'stable');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		write('dep.txt', 'two');
		git('add', '-A');
		git('commit', '-q', '-m', 'second');
	},
});

/** 父仓库模板：已挂载子模块源仓库的当前提交，并带一个普通文件。 */
const parentTemplate = makeRepoTemplate({
	prefix: 'gg-api-sub-', email: 'api@example.com', name: 'Api',
	setup({ git, write }) {
		write('a.txt', 'a');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sourceTemplate.repo, 'lib/dep');
		git('commit', '-q', '-m', 'add submodule');
	},
});

test.after(() => {
	rmSync(sourceTemplate.repo, { recursive: true, force: true });
	rmSync(parentTemplate.repo, { recursive: true, force: true });
});

/** 在指定目录执行一次 git。 */
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

test('初始化未检出的子模块：路径可给相对仓库根，也可给绝对路径', async () => {
	const { repo: parent } = cloneTemplate(parentTemplate.repo, { prefix: 'gg-api-sub-copy-' });
	const sub = join(parent, 'lib', 'dep');
	try {
		// 模拟未检出的子模块：删掉工作区目录，登记项仍在索引里。
		rmSync(sub, { recursive: true, force: true });

		const call = await makeRouteCaller(parent);
		assert.equal((await call({ command: 'initSubmodule', submodulePath: 'lib/dep' })).error, null);
		assert.ok(existsSync(join(sub, 'dep.txt')), '相对路径初始化出工作区');

		// 再删一次，按绝对路径初始化：宿主向上找到声明它的父仓库。
		rmSync(sub, { recursive: true, force: true });
		const absolute = await makeRouteCaller(sub);
		assert.equal((await absolute({ command: 'initSubmodule', submodulePath: sub })).error, null);
		assert.ok(existsSync(join(sub, 'dep.txt')), '绝对路径初始化出工作区');
	} finally {
		rmSync(parent, { recursive: true, force: true });
	}
});

test('丢弃子模块条目：只移动其指向的提交，不清理内部改动', async () => {
	const { repo: parent } = cloneTemplate(parentTemplate.repo, { prefix: 'gg-api-subdiscard-copy-' });
	const read = (path) => readFileSync(path, 'utf8');
	try {
		const sub = join(parent, 'lib', 'dep');
		const subGit = (...args) => gitIn(sub, ...args);
		const recorded = subGit('rev-parse', 'HEAD').trim();
		const older = subGit('rev-parse', 'HEAD~1').trim();
		const subHead = () => subGit('rev-parse', 'HEAD').trim();
		const call = await makeRouteCaller(parent);
		const discard = (paths) => call({ command: 'discardPaths', paths, untracked: false });

		// 1. 子模块 HEAD 被移动到别的提交：丢弃后应回到索引记录的提交。
		subGit('checkout', '-q', older);
		assert.notEqual(subHead(), recorded, '前置条件：子模块 HEAD 已偏离');
		const moved = await discard(['lib/dep']);
		assert.equal(moved.error, null);
		assert.equal(subHead(), recorded, '子模块 HEAD 应回到索引记录的提交');
		assert.deepEqual(moved.discarded, ['lib/dep'], '该条目应随后消失');
		assert.equal(moved.submodules[0].status, 'moved');
		assert.equal(moved.submodules[0].dirty, false);
		assert.deepEqual((await call({ command: 'loadWorkingTreeSnapshot', noCache: true })).entries, [], '工作区应干净');

		// 2. 只有内部未提交改动（HEAD 未动）：不清理，条目保留。
		writeFileSync(join(sub, 'other.txt'), 'local edit');
		const unchanged = await discard(['lib/dep']);
		assert.equal(read(join(sub, 'other.txt')), 'local edit', '子模块内部的改动不得被清理');
		assert.equal(unchanged.submodules[0].status, 'unchanged');
		assert.equal(unchanged.submodules[0].dirty, true);
		assert.deepEqual(unchanged.discarded, [], '条目应留在列表里');
		assert.equal((await call({ command: 'loadWorkingTreeSnapshot', noCache: true })).entries.length, 1, '子模块条目仍在变更列表');

		// 3. HEAD 需要移动且内部改动不冲突：移动成功，改动保留。
		subGit('checkout', '-q', older);
		writeFileSync(join(sub, 'other.txt'), 'kept');
		const kept = await discard(['lib/dep']);
		assert.equal(subHead(), recorded, '不冲突时仍应移动 HEAD');
		assert.equal(read(join(sub, 'other.txt')), 'kept', '内部改动应原样保留');
		assert.equal(kept.submodules[0].status, 'moved');
		assert.equal(kept.submodules[0].dirty, true);
		assert.deepEqual(kept.discarded, [], '仍有内部改动时条目保留');

		// 4. 内部改动会被覆盖：git 拒绝移动，按 blocked 回报原文。
		writeFileSync(join(sub, 'dep.txt'), 'conflict');
		const blocked = await discard(['lib/dep']);
		assert.equal(subHead(), recorded, '前置条件：HEAD 已与索引一致');
		assert.equal(blocked.submodules[0].status, 'unchanged');
		assert.equal(blocked.submodules[0].dirty, true);
		// 清掉本地改动并退到前一提交，随后在该提交上制造会被覆盖的改动。
		subGit('checkout', '-q', '--', '.');
		subGit('checkout', '-q', older);
		writeFileSync(join(sub, 'dep.txt'), 'conflict');
		const conflict = await discard(['lib/dep']);
		assert.equal(subHead(), older, '被拒绝时 HEAD 不得移动');
		assert.equal(conflict.submodules[0].status, 'blocked');
		assert.match(conflict.submodules[0].reason, /would be overwritten|local changes/i, '应回报 git 原文');
		assert.deepEqual(conflict.discarded, []);

		// 5. 文件夹路径：同目录普通文件照常还原，子模块 HEAD 一并移动。
		subGit('checkout', '-q', '--', '.');
		subGit('checkout', '-q', older);
		writeFileSync(join(parent, 'a.txt'), 'changed');
		const folder = await discard(['a.txt', 'lib/dep']);
		assert.equal(read(join(parent, 'a.txt')), 'a', '普通文件应还原');
		assert.equal(subHead(), recorded, '文件夹丢弃同样移动子模块 HEAD');
		assert.deepEqual(folder.discarded.sort(), ['a.txt', 'lib/dep']);

		// 5b. 目录型 pathspec：命中的子模块同样处置，不留静默残留。
		subGit('checkout', '-q', older);
		const directory = await discard(['lib']);
		assert.equal(subHead(), recorded, '目录型 pathspec 命中的子模块也要移动 HEAD');
		assert.deepEqual(directory.discarded, ['lib/dep']);

		// 6. 未初始化（工作区目录不存在）：不动，也不隐式初始化。
		rmSync(sub, { recursive: true, force: true });
		const uninitialized = await discard(['lib/dep']);
		assert.equal(uninitialized.submodules[0].status, 'uninitialized');
		assert.equal(existsSync(sub), false, '未初始化的子模块不得被隐式检出');
		assert.deepEqual(uninitialized.discarded, []);

		// 7. 未跟踪的嵌套仓库：git clean 会跳过，回报为未删除。
		const nested = mkdtempSync(join(parent, 'nested-repo-'));
		gitIn(nested, 'init', '-q', '-b', 'main');
		writeFileSync(join(nested, 'inner.txt'), 'inner');
		const nestedName = nested.slice(parent.length + 1);
		const untracked = await call({ command: 'discardPaths', paths: [nestedName], untracked: true });
		assert.ok(untracked.skippedRepositories.includes(nestedName), '嵌套仓库应回报为未删除');
		assert.ok(existsSync(nested), '嵌套仓库不得被删除');
		assert.deepEqual(untracked.discarded, []);
	} finally {
		rmSync(parent, { recursive: true, force: true });
	}
});
