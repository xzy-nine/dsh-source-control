/**
 * 「仓库属于其他用户」的判定与解除：解析 git 的报错文本，并把目录写入全局 safe.directory。
 *
 * 报错文本取自 git 2.55 的原文；写入用 \`GIT_CONFIG_GLOBAL\` 指到隔离文件，不碰用户真实的
 * 全局配置。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { unsafeRepositoryOf } from '../../src/shared/safe-directory.ts';
import { importHostModule } from '../lib-import.mjs';

/* 本文件的用例必须串行执行：写入全局配置与起真实 git 子进程都按进程隔离 */

const temps = [];
const originalConfigGlobal = process.env.GIT_CONFIG_GLOBAL;

/*
 * 隔离的全局配置文件：执行层的子进程环境按「语言取值」缓存一次，因此必须在第一个 git
 * 子进程之前设定，且全文件共用一个路径，否则后一次写入会落到缓存里的旧路径上。
 */
const configHome = mkdtempSync(join(tmpdir(), 'gg-safe-home-'));
const configPath = join(configHome, 'gitconfig');
writeFileSync(configPath, '');
process.env.GIT_CONFIG_GLOBAL = configPath;

test.after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
	rmSync(configHome, { recursive: true, force: true });
	if (originalConfigGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
	else process.env.GIT_CONFIG_GLOBAL = originalConfigGlobal;
});

/** 读隔离的全局配置里已登记的 safe.directory。 */
function safeDirectories() {
	try {
		return execFileSync('git', ['config', '--global', '--get-all', 'safe.directory'], {
			env: { ...process.env, GIT_CONFIG_GLOBAL: configPath }, encoding: 'utf8',
		}).split('\n').filter(Boolean);
	} catch {
		// 该项尚未写入时 git 以 1 退出、无输出。
		return [];
	}
}

/** git 对「目录属于其他用户」的原始报错：Windows 与类 Unix 的 SID 段不同，措辞一致。 */
const UNSAFE_STDERR = [
	"fatal: detected dubious ownership in repository at 'E:/gamedata/AutoGAME/MihoyoBBSTools'",
	"'E:/gamedata/AutoGAME/MihoyoBBSTools' is owned by:",
	'\t(inconvertible) (S-1-5-21-2334189816-3872315408-68927316-1001)',
	'but the current user is:',
	'\t9500F-PC/WINDOWS (S-1-5-21-2563773573-3347776347-1748795199-1002)',
	'To add an exception for this directory, call:',
	'',
	'\tgit config --global --add safe.directory E:/gamedata/AutoGAME/MihoyoBBSTools',
	'',
].join('\n');

test('从 git 报错里读出仓库根与建议的 safe.directory 路径', () => {
	assert.deepEqual(unsafeRepositoryOf(UNSAFE_STDERR), {
		root: 'E:/gamedata/AutoGAME/MihoyoBBSTools',
		directory: 'E:/gamedata/AutoGAME/MihoyoBBSTools',
	});
});

test('带空格的路径按 git 的引号写法原样读出', () => {
	const text = UNSAFE_STDERR
		.replaceAll('E:/gamedata/AutoGAME/MihoyoBBSTools', 'E:/my data/BBSTools')
		.replace('safe.directory E:/my data/BBSTools', "safe.directory 'E:/my data/BBSTools'");
	const parsed = unsafeRepositoryOf(text);
	assert.equal(parsed?.root, 'E:/my data/BBSTools');
	assert.equal(parsed?.directory, 'E:/my data/BBSTools');
});

test('路径含单引号时完整读出，建议命令里的 shell 转义被还原', () => {
	// git 2.55 原文：根目录那一段不转义，建议命令里的单引号写成 `'\''`。
	const text = [
		"fatal: detected dubious ownership in repository at '/tmp/o'brien repo'",
		'To add an exception for this directory, call:',
		'',
		"\tgit config --global --add safe.directory '/tmp/o'\\''brien repo'",
	].join('\n');
	assert.deepEqual(unsafeRepositoryOf(text), { root: "/tmp/o'brien repo", directory: "/tmp/o'brien repo" });
});

test('登记后回投的失败文本能被同一解析器还原成同一个目录', async () => {
	const { unsafeRepositoryFailure } = await importHostModule('source-control/unsafe-repos.js');
	const root = "/tmp/o'brien repo";
	const parsed = unsafeRepositoryOf(unsafeRepositoryFailure(root, root));
	assert.deepEqual(parsed, { root, directory: root }, '回投文本里的单引号不丢');
});

test('目录名首尾的空白属于路径本身，不修剪', () => {
	// POSIX 目录名可以以空格结尾：git 用引号保留它，修剪会把授权写到另一个目录。
	const text = [
		"fatal: detected dubious ownership in repository at '/tmp/tail '",
		'To add an exception for this directory, call:',
		'',
		"\tgit config --global --add safe.directory '/tmp/tail '",
	].join('\n');
	assert.deepEqual(unsafeRepositoryOf(text), { root: '/tmp/tail ', directory: '/tmp/tail ' });
});

test('其他失败文本不被当成目录所有权问题', () => {
	assert.equal(unsafeRepositoryOf('fatal: not a git repository (or any of the parent directories): .git'), null);
	assert.equal(unsafeRepositoryOf('error: 权限不足'), null);
});

test('addSafeDirectory 写入全局 safe.directory', async () => {
	const { addSafeDirectory } = await importHostModule('source-control/safe-directory.js');
	const directory = 'E:/gamedata/AutoGAME/MihoyoBBSTools';
	await addSafeDirectory(directory);
	assert.deepEqual(safeDirectories(), [directory]);
});

test('addSafeDirectory 命令经路由可用', async () => {
	const repo = mkdtempSync(join(tmpdir(), 'gg-safe-repo-'));
	temps.push(repo);
	const { registerGgRoutes } = await importHostModule('source-control/routes.js');
	const routes = new Map();
	registerGgRoutes({ register(spec) { routes.set(spec.path, spec.handler); return () => {}; } });
	const handler = routes.get('/dsh-source-control/gg/api');
	const call = (message) => new Promise((resolve, reject) => {
		const body = JSON.stringify({ repo, ...message });
		const req = {
			method: 'POST',
			on(event, callback) {
				if (event === 'data') callback(Buffer.from(body, 'utf8'));
				if (event === 'end') callback();
				return req;
			},
		};
		const res = { writeHead() {}, end(text) { try { resolve(JSON.parse(text)); } catch (error) { reject(error); } } };
		Promise.resolve(handler(req, res)).catch(reject);
	});
	const directory = 'E:/gamedata/AutoGAME/MihoyoBBSTools2';
	const result = await call({ command: 'addSafeDirectory', directory });
	assert.equal(result.error, null);
	assert.ok(safeDirectories().includes(directory));
});

test('用户主目录本身被登记为拒绝时，全局授权命令仍然执行', async () => {
	const home = homedir();
	const { runGit } = await importHostModule('source-control/git-exec.js');
	const { noteUnsafeRepository, clearUnsafeRepositories } = await importHostModule('source-control/unsafe-repos.js');
	const { addSafeDirectory } = await importHostModule('source-control/safe-directory.js');
	const directory = 'E:/gamedata/AutoGAME/HomeAsRepo';
	try {
		noteUnsafeRepository(home, 'E:/gamedata/AutoGAME/HomeAsRepo');
		const blocked = await runGit(['status', '--porcelain'], home);
		assert.equal(blocked.code, -1, '前提：普通命令仍被仓库级登记短路');
		await addSafeDirectory(directory);
		assert.ok(safeDirectories().includes(directory), '全局配置写入不受仓库级登记影响');
	} finally {
		clearUnsafeRepositories(home);
	}
});

test('登记过的仓库不再起子进程，解除后照常执行', async () => {
	const repo = mkdtempSync(join(tmpdir(), 'gg-unsafe-repo-'));
	temps.push(repo);
	writeFileSync(join(repo, 'a.txt'), 'a\n');
	execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
	const { runGit } = await importHostModule('source-control/git-exec.js');
	const { noteUnsafeRepository, clearUnsafeRepositories } = await importHostModule('source-control/unsafe-repos.js');
	const statusArgs = ['status', '--porcelain'];

	noteUnsafeRepository(repo, 'E:/gamedata/AutoGAME/MihoyoBBSTools');
	const blocked = await runGit(statusArgs, repo);
	assert.equal(blocked.code, -1, '登记过的仓库按失败返回');
	assert.match(blocked.stderr, /detected dubious ownership/);
	assert.match(blocked.stderr, /safe\.directory/);

	clearUnsafeRepositories(repo);
	const released = await runGit(statusArgs, repo);
	assert.equal(released.code, 0, '解除后照常执行');
	assert.match(released.stdout, /a\.txt/);
});
