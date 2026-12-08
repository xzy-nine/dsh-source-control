/**
 * 仓库监视的判据与句柄数：上下文事件折算、路径归属、句柄范围。
 *
 * 监视本身依赖文件系统事件，实机契约见 repo-watcher-live.test.mjs；这里覆盖纯判据与
 * 「句柄只挂在 git 目录与工作区根」这一结构约束。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, watch as watchFs, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importHostModule } from '../lib-import.mjs';
import { serial } from '../harness.mjs';

/* 本文件的用例必须串行执行：宿主能力与监视句柄都是模块级单例 */

const module = await importHostModule('source-control/repo-watcher.js');
const {
	closeRepositoryWatchers, muteRepositoryEvents, noteContextTouch, onRepositoryTreeChange,
	onRepositoryWorktreeChange, repositoryOwningPath, watchRepositories, watchWorkspace,
} = module;
const runtime = await importHostModule('source-control/host-runtime.js');
const { installHostCapabilities, resetHostCapabilities } = runtime;

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/**
 * 造一个只观察直接子项的 `ctx.fs`，并记录它挂过的目录。
 *
 * `mounts` 记录每个目录被挂了几次：同一路径挂两次说明两层监视都给它挂了句柄。
 *
 * @returns 服务对象、当前句柄集合与挂载计数。
 */
function recordingFs() {
	const handles = new Map();
	const mounts = new Map();
	const service = {
		resolve: async (path) => ({ targetKey: path, displayPath: path }),
		stat: async (target) => {
			try {
				const info = statSync(target.displayPath);
				return { type: info.isDirectory() ? 'directory' : 'file', size: info.size };
			} catch {
				return undefined;
			}
		},
		readText: async (target) => readFileSync(target.displayPath, 'utf8'),
		listDir: async (target) => readdirSync(target.displayPath, { withFileTypes: true })
			.map((entry) => ({
				name: entry.name,
				type: entry.isDirectory() ? 'directory' : 'file',
				target: { targetKey: join(target.displayPath, entry.name), displayPath: join(target.displayPath, entry.name) },
			})),
		watch: async (target, changed) => {
			handles.set(target.displayPath, changed);
			mounts.set(target.displayPath, (mounts.get(target.displayPath) ?? 0) + 1);
			const handle = watchFs(target.displayPath, { depth: 0, persistent: false }, () => { changed(); });
			return async () => { handles.delete(target.displayPath); handle.close(); };
		},
	};
	return { service, handles, mounts };
}

/**
 * 按服务名给出假宿主。
 *
 * @param fs - 假文件系统服务。
 * @returns 取服务函数。
 */
function hostWith(fs) {
	return (name) => (name === 'fs' ? fs : name === 'subprocess' ? { spawn: () => { throw new Error('本用例不跑子进程'); } } : undefined);
}

/**
 * 等条件成立。
 *
 * @param predicate - 判定函数。
 * @param timeoutMs - 超时毫秒数。
 * @returns 成立时为 true。
 */
async function waitFor(predicate, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await new Promise((done) => setTimeout(done, 50));
	}
	return false;
}

/**
 * 建一个带提交的仓库。
 *
 * @param dir - 目录。
 * @returns 仓库路径。
 */
function makeRepo(dir) {
	mkdirSync(dir, { recursive: true });
	gitIn(dir, 'init', '-q', '-b', 'main');
	gitIn(dir, 'config', 'user.email', 'watch@example.com');
	gitIn(dir, 'config', 'user.name', 'Watch');
	writeFileSync(join(dir, 'a.txt'), 'a');
	gitIn(dir, 'add', '-A');
	gitIn(dir, 'commit', '-q', '-m', 'first');
	return dir;
}

test('未登记任何仓库时上下文事件不命中', () => {
	assert.equal(repositoryOwningPath(''), null);
	assert.equal(repositoryOwningPath(join('root', 'unknown', 'a.ts')), null);
});

serial('上下文事件按已解析路径折算到所属仓库', async () => {
	const { service } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-context-'));
	try {
		const repo = makeRepo(join(root, 'alpha'));
		watchRepositories([repo]);
		// 句柄挂载是异步的；等它登记完成再判定归属。
		assert.ok(await waitFor(() => repositoryOwningPath(repo) !== null), '仓库应已登记');
		assert.equal(repositoryOwningPath(join(repo, 'src', 'deep', 'a.ts')), repo, '仓库内的路径归属该仓库');
		assert.equal(repositoryOwningPath(join(root, 'other', 'a.ts')), null, '仓库外的路径不归属');
	} finally {
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('上下文事件触发一次内容变化通知', async () => {
	const { service } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-touch-'));
	const seen = [];
	const off = onRepositoryWorktreeChange((repo) => { seen.push(repo); });
	try {
		const repo = makeRepo(join(root, 'alpha'));
		watchRepositories([repo]);
		assert.ok(await waitFor(() => repositoryOwningPath(repo) !== null), '仓库应已登记');
		noteContextTouch(join(repo, 'src', 'a.ts'));
		assert.ok(await waitFor(() => seen.length > 0), '上下文事件应触发内容变化通知');
		assert.equal(seen[0], repo);
	} finally {
		off();
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('自触发静音期间不通知', async () => {
	const { service } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-mute-'));
	const seen = [];
	const off = onRepositoryWorktreeChange((repo) => { seen.push(repo); });
	try {
		const repo = makeRepo(join(root, 'alpha'));
		watchRepositories([repo]);
		assert.ok(await waitFor(() => repositoryOwningPath(repo) !== null), '仓库应已登记');
		muteRepositoryEvents(repo);
		noteContextTouch(join(repo, 'a.ts'));
		await new Promise((done) => setTimeout(done, 500));
		assert.equal(seen.length, 0, '静音期内不得通知');
	} finally {
		off();
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('句柄挂在 git 目录、仓库根、工作区根与其直接子目录，不递归', async () => {
	const { service, handles, mounts } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-handles-'));
	try {
		const repo = makeRepo(join(root, 'alpha'));
		mkdirSync(join(root, 'beta'), { recursive: true });
		mkdirSync(join(root, 'gamma'), { recursive: true });
		watchRepositories([repo]);
		watchWorkspace(root);
		assert.ok(await waitFor(() => handles.has(join(repo, '.git'))), '仓库的 git 目录应有句柄');
		assert.ok(await waitFor(() => handles.has(repo)), '仓库根应有句柄（`.gitmodules` 在那里）');
		assert.ok(await waitFor(() => handles.has(root)), '工作区根应有句柄');
		// 直接子目录要挂：目录句柄不递归，Linux 的 inotify 收不到子目录内部的变化。
		assert.ok(await waitFor(() => handles.has(join(root, 'beta'))), '普通直接子目录应有句柄');
		assert.ok(await waitFor(() => handles.has(join(root, 'gamma'))), '普通直接子目录应有句柄');
		assert.equal(handles.has(join(repo, 'src')), false, '仓库内的子目录不挂句柄');
		assert.equal(handles.size, 5, '仓库 2 个 + 工作区根 1 个 + 两个普通子目录');
		// 已是仓库的子目录只由仓库级监视挂一次：两层都给同一路径挂句柄会重复投递事件。
		assert.equal(mounts.get(repo), 1, '仓库目录只被挂一次');
	} finally {
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('子目录句柄在目录消失后摘掉', async () => {
	const { service, handles } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-child-rm-'));
	try {
		mkdirSync(join(root, 'gone'), { recursive: true });
		watchWorkspace(root);
		assert.ok(await waitFor(() => handles.has(join(root, 'gone'))), '子目录应有句柄');
		rmSync(join(root, 'gone'), { recursive: true, force: true });
		assert.ok(await waitFor(() => !handles.has(join(root, 'gone'))), '目录消失后句柄应摘掉');
	} finally {
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('工作区直接子项新建仓库时报告工作区', async () => {
	const { service } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-ws-'));
	const seen = [];
	const off = onRepositoryTreeChange((repo) => { seen.push(repo); });
	try {
		mkdirSync(join(root, 'existing'), { recursive: true });
		watchWorkspace(root);
		await new Promise((done) => setTimeout(done, 400));
		makeRepo(join(root, 'existing', 'new-repo'));
		assert.ok(await waitFor(() => seen.length > 0), '子目录里新建的仓库应触发结构事件');
		assert.ok(seen.every((path) => path.toLowerCase() === root.toLowerCase()), '事件给出工作区根');
	} finally {
		off();
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('普通目录增删不触发结构事件', async () => {
	const { service } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-plain-'));
	const seen = [];
	const off = onRepositoryTreeChange((repo) => { seen.push(repo); });
	try {
		watchWorkspace(root);
		await new Promise((done) => setTimeout(done, 400));
		mkdirSync(join(root, 'plain'), { recursive: true });
		await new Promise((done) => setTimeout(done, 800));
		assert.equal(seen.length, 0, '不含 .git 的新目录不算仓库集合变化');
	} finally {
		off();
		closeRepositoryWatchers();
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});

serial('关闭监视后不留下句柄', async () => {
	const { service, handles } = recordingFs();
	installHostCapabilities(hostWith(service));
	const root = mkdtempSync(join(tmpdir(), 'gg-watch-close-'));
	try {
		const repo = makeRepo(join(root, 'alpha'));
		watchRepositories([repo]);
		watchWorkspace(root);
		await waitFor(() => handles.size >= 2);
		closeRepositoryWatchers();
		assert.ok(await waitFor(() => handles.size === 0), '关闭后不应留下任何句柄');
		assert.doesNotThrow(() => { closeRepositoryWatchers(); }, '重复收尾同样安静');
	} finally {
		resetHostCapabilities();
		rmSync(root, { recursive: true, force: true });
	}
});
