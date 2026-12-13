/**
 * 批量取内容的边界与失败：含换行的路径不与其余查询同批，非法 UTF-8 字节不错位，命令整体失败抛错。
 *
 * 结论来自 git 2.55 的实测：`cat-file --batch` 的查询以换行分隔，输出按头部记载的字节数切片。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importHostModule } from '../lib-import.mjs';
import { tempPath } from '../harness.mjs';

/* 本文件的用例必须串行执行：每个用例起真实 git 子进程与隔离仓库 */

const { batchContents, contentsAt } = await importHostModule('source-control/conflict-ops.js');

/**
 * 建一个隔离仓库。
 *
 * @returns 仓库路径与执行 git 的辅助函数。
 */
function makeRepo() {
	const repo = tempPath('gg-batch-');
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'batch@example.com');
	git('config', 'user.name', 'Batch');
	return { repo, git };
}

test('含换行的查询不进成批输入，其余条目照常取回', async () => {
	/*
	 * Windows 无法建出这种文件名，因此只验证路由：该条自身按缺失处理，而它不得把同一批的
	 * 其余查询切错位 —— 那正是把它并进 `cat-file --batch` 标准输入时的后果。
	 */
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'plain.txt'), 'plain\n');
		writeFileSync(join(repo, 'after.txt'), 'after\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		const contents = await batchContents(repo, ['HEAD:plain.txt', 'HEAD:old\nname.txt', 'HEAD:after.txt']);
		assert.deepEqual(contents, ['plain\n', null, 'after\n']);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('非 UTF-8 字节的完整内容不错位，后续条目仍正确', async () => {
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'bin.txt'), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
		writeFileSync(join(repo, 'after.txt'), 'after\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		const contents = await batchContents(repo, ['HEAD:bin.txt', 'HEAD:after.txt']);
		// 原始字节 0xff 无法按 UTF-8 交付，但两条内容不得互相污染。
		assert.equal(contents[1], 'after\n', '后一条不因前一条的非法字节而错位');
		assert.notEqual(contents[0], null);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('命令整体失败时抛错，不冒充「对象都不存在」', async () => {
	const { repo } = makeRepo();
	try {
		// 非仓库路径：cat-file 以失败退出。
		await assert.rejects(() => batchContents(join(repo, 'not-a-repo'), ['HEAD:a.txt']));
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('索引阶段缺失按 null 返回，不当作异常', async () => {
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'a.txt'), 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		// 非冲突仓库里索引没有该路径，`cat-file -p :1:a.txt` 报 "is in the index, but not at stage 1"。
		const contents = await contentsAt(repo, [{ ref: ':1:', path: 'a.txt' }]);
		assert.deepEqual(contents, [null], '缺失的索引阶段是正常答案');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('根提交没有父提交时父侧按 null 返回，不当作异常', async () => {
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'a.txt'), 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'root');
		const contents = await batchContents(repo, ['HEAD:a.txt', 'HEAD~1:a.txt']);
		assert.equal(contents[0], 'one\n');
		assert.equal(contents[1], null, '根提交上解析不出的父提交是正常答案');
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});

test('contentsAt 按引用前缀取内容，缺失的一侧为 null', async () => {
	const { repo, git } = makeRepo();
	try {
		writeFileSync(join(repo, 'a.txt'), 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		const contents = await contentsAt(repo, [{ ref: 'HEAD:', path: 'a.txt' }, { ref: ':2:', path: 'a.txt' }]);
		assert.deepEqual(contents, ['one\n', null]);
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
});