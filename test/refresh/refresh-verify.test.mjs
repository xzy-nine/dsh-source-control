/**
 * 刷新验证：提交图与工作区读取的一致性、提交集合的独立推导，以及草稿的会话级绑定。
 *
 * 宿主侧经真实路由 handler 发请求（从 lib/ 产物导入）；草稿侧直连 src/ 的 TS 模块，
 * 在 Node 下用最小 sessionStorage 桩与 fetch 桩替代浏览器环境。草稿键不落宿主，宿主里遗留的
 * 旧草稿只由调用方显式取回与删除。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempPath } from '../harness.mjs';

/* 本文件的用例必须串行执行：用例逐个替换 globalThis.sessionStorage 与 fetch */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const routesPath = join(root, 'lib', 'src', 'source-control', 'routes.js');

/**
 * 提交图取数参数：调用方未给出远程与贮藏，由宿主自行读取。
 *
 * 不带 `stashes` 与 `remotes`：首屏由宿主自行枚举，客户端不会先取一次仓库信息。给出空列表与
 * 「未提供」语义不同 —— 空列表表示仓库确实没有远程或贮藏，宿主据此跳过读取。
 */
const COMMITS_MESSAGE = {
	command: 'loadCommits', branches: null, limit: 200, skip: 0, showTags: true, showRemoteBranches: true,
	includeCommitsMentionedByReflogs: false, onlyFollowFirstParent: false, commitOrdering: 'topo',
	hideRemotes: [],
};

/**
 * 删除隔离目录，容忍 Windows 上的瞬时文件锁。
 *
 * 测试里的 git 子进程刚退出时目录可能仍被短暂占用，`rmSync` 会抛 EPERM。重试若干次即可，
 * 全部失败才抛错（真删除失败仍应暴露）。
 *
 * @param {string} dir - 待删除的目录。
 * @returns {void}
 */
function removeTemp(dir) {
	for (let attempt = 0; attempt < 5; attempt += 1) {
		try {
			rmSync(dir, { recursive: true, force: true });
			return;
		} catch (error) {
			if (attempt === 4) throw error;
			// 同步等待：这是清理路径，不需要与测试的异步节奏配合。
			const until = Date.now() + 100 * (attempt + 1);
			while (Date.now() < until) { /* 自旋等待文件锁释放 */ }
		}
	}
}

/** 建一个已配置身份的隔离仓库。 */
function makeRepo() {
	const repo = mkdtempSync(join(tmpdir(), 'gg-refresh-'));
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const write = (name, text) => writeFileSync(join(repo, name), text);
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', 'refresh@example.com');
	git('config', 'user.name', 'Refresh');
	return { repo, git, write };
}

const repoTemplate = makeRepo().repo;
test.after(() => rmSync(repoTemplate, { recursive: true, force: true }));
function freshRepo() {
	const repo = mkdtempSync(join(tmpdir(), 'gg-tmpl-'));
	rmSync(repo, { recursive: true, force: true });
	cpSync(repoTemplate, repo, { recursive: true });
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const write = (name, content) => writeFileSync(join(repo, name), content);
	return { repo, git, write };
}

/** 取一条经真实路由 handler 发请求的调用函数。 */
async function makeCaller(repo) {
	const { registerGgRoutes } = await import(pathToFileURL(routesPath).href);
	const routes = new Map();
	registerGgRoutes({
		register(spec) {
			routes.set(spec.path, spec.handler);
			return () => {};
		},
	});
	const handler = routes.get('/dsh-source-control/gg/api');
	return (message) => new Promise((resolve, reject) => {
		const body = JSON.stringify({ repo, ...message });
		const req = {
			method: 'POST',
			on(event, callback) {
				if (event === 'data') callback(Buffer.from(body, 'utf8'));
				if (event === 'end') callback();
				return req;
			},
		};
		const res = {
			writeHead() {},
			end(text) {
				try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
			},
		};
		Promise.resolve(handler(req, res)).catch(reject);
	});
}

/** 条目按契约四字段归一，便于逐条对照。 */
function normalize(entries) {
	return entries.map((entry) => ({
		path: entry.path,
		origPath: entry.origPath ?? null,
		index: entry.index,
		worktree: entry.worktree,
	}));
}

/** 独立推导：按与命令相同的起点与排序取提交哈希列表。 */
function deriveLogHashes(git, extraRefs = []) {
	return git('log', '--topo-order', '--max-count=200', '--format=%H', '--branches', '--tags', '--remotes', ...extraRefs, 'HEAD', '--')
		.split('\n').filter((line) => line !== '');
}

/** 取 git 侧的一行式列表。 */
function gitLines(git, args) {
	return git(...args).split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

test('快照条目与 git status 的独立推导逐条一致', async () => {
	const { repo, git, write } = freshRepo();
	try {
		write('a.txt', 'one\n');
		write('中文旧.md', 'cn\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'base');
		write('a.txt', 'two\n');
		git('add', 'a.txt');
		write('中文旧.md', 'cn2\n');
		git('mv', '中文旧.md', '中文新.md');
		write('untracked.txt', 'u\n');

		const call = await makeCaller(repo);
		const snapshot = await call({ command: 'loadWorkingTreeSnapshot' });
		assert.equal(snapshot.error, null);
		assert.deepEqual(normalize(snapshot.entries), deriveEntries(git));
		assert.ok(snapshot.entries.length >= 3, '应含暂存、重命名与未跟踪改动');
	} finally {
		removeTemp(repo);
	}
});

/**
 * 独立推导工作区条目：直接用 `git status --porcelain -z` 的原始输出，不经过被测解析层。
 *
 * v1 的两列与 v2 的 XY 同义（`.` 与空格都表示该侧无改动），重命名记录同样是新路径在前、
 * 旧路径在后。
 *
 * @param git - 在隔离仓库里执行 git 的函数。
 * @returns 四字段归一后的条目，按路径升序。
 */
function deriveEntries(git) {
	const records = git('status', '--porcelain', '-z', '--untracked-files=all').split('\0');
	const entries = [];
	for (let at = 0; at < records.length; at += 1) {
		const record = records[at];
		if (record.length < 4) continue;
		const index = record.slice(0, 1) === '.' ? ' ' : record.slice(0, 1);
		const worktree = record.slice(1, 2) === '.' ? ' ' : record.slice(1, 2);
		const path = record.slice(3);
		let origPath = null;
		if (index === 'R' || index === 'C') {
			at += 1;
			origPath = records[at] ?? null;
		}
		entries.push({ path, origPath, index, worktree });
	}
	return entries.sort((left, right) => left.path.localeCompare(right.path));
}

test('提交集合与顺序由 git log 独立推导，标记与伪提交符合契约', async () => {
	const { repo, git, write } = freshRepo();
	const remote = mkdtempSync(join(tmpdir(), 'gg-refresh-remote-'));
	try {
		write('a.txt', 'one\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c1');
		git('tag', '-a', 'v1', '-m', 'release one');
		git('tag', 'light');

		write('a.txt', 'two\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c2');
		git('branch', 'feature');

		git('mv', 'a.txt', 'renamed.txt');
		git('commit', '-q', '-m', 'c3 rename');

		write('renamed.txt', 'three\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c4');

		write('中文.md', 'cn\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'c5 chinese');

		execFileSync('git', ['init', '-q', '--bare', remote], { encoding: 'utf8' });
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '--set-upstream', 'origin', 'main');

		write('renamed.txt', 'stash change\n');
		write('untracked.txt', 'u\n');
		git('stash', 'push', '-u', '-m', 'wip');
		write('renamed.txt', 'modified\n');

		const call = await makeCaller(repo);
		const data = await call(COMMITS_MESSAGE);
		assert.equal(data.error, null);
		const commits = data.commits;
		const head = git('rev-parse', 'HEAD').trim();
		assert.equal(data.head, head);

		// 1) 宿主不插入未提交伪提交：该行由客户端按工作区快照补出。
		assert.equal(commits.some((commit) => commit.hash === '*'), false, '宿主提交图不含未提交伪提交');
		assert.ok(commits.some((commit) => commit.hash === head), 'HEAD 提交应在列表中');

		// 2) 提交集合与顺序与 git log 一致（贮藏提交另计）。
		const stashHash = git('rev-parse', 'refs/stash').trim();
		const stashBase = git('rev-parse', 'refs/stash^').trim();
		const expectedLog = deriveLogHashes(git, [stashBase]);
		const actualLog = commits.filter((commit) => commit.stash === null).map((commit) => commit.hash);
		assert.deepEqual(actualLog, expectedLog);

		// 3) 贮藏插入在其基提交之前，且带贮藏标记。
		const stashNode = commits.find((commit) => commit.hash === stashHash);
		assert.ok(stashNode !== undefined, '贮藏提交应出现在图中');
		assert.ok(stashNode.stash !== null && stashNode.stash !== undefined);
		assert.equal(commits.findIndex((commit) => commit.hash === stashHash) + 1, commits.findIndex((commit) => commit.hash === stashBase));

		// 4) 标记集合与 git 自身枚举一致。
		const localBranches = gitLines(git, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
		const markedHeads = [...new Set(commits.flatMap((commit) => commit.heads ?? []))].sort();
		assert.deepEqual(markedHeads, [...localBranches].sort());
		assert.equal(data.tags.length > 0, true);
		assert.deepEqual([...data.tags].sort(), gitLines(git, ['for-each-ref', '--format=%(refname:short)', 'refs/tags']).sort());
		const tagNames = [...new Set(commits.flatMap((commit) => (commit.tags ?? []).map((tag) => tag.name)))].sort();
		assert.deepEqual(tagNames, gitLines(git, ['for-each-ref', '--format=%(refname:short)', 'refs/tags']).sort());
		const remoteRefs = gitLines(git, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).filter((name) => !name.endsWith('/HEAD'));
		const markedRemotes = [...new Set(commits.flatMap((commit) => (commit.remotes ?? []).map((remoteRef) => remoteRef.name)))].sort();
		assert.deepEqual(markedRemotes, remoteRefs.sort());
		const headNode = commits.find((commit) => commit.hash === head);
		assert.deepEqual(headNode.remotes, [{ name: 'origin/main', remote: 'origin' }]);
		assert.equal(data.moreCommitsAvailable, false);
	} finally {
		removeTemp(repo);
		removeTemp(remote);
	}
});

test('无提交的仓库：提交图为空且无伪提交', async () => {
	const { repo } = freshRepo();
	try {
		const call = await makeCaller(repo);
		const data = await call(COMMITS_MESSAGE);
		assert.equal(data.commits.length, 0);
		assert.equal(data.head, null);
		assert.equal(data.error, null);
	} finally {
		removeTemp(repo);
	}
});

/* --- 草稿：会话级绑定 --- */
/** 最小 sessionStorage 桩。 */
function makeSessionStorage() {
	const map = new Map();
	return {
		getItem: (key) => (map.has(key) ? map.get(key) : null),
		setItem: (key, value) => { map.set(key, String(value)); },
		removeItem: (key) => { map.delete(key); },
		clear: () => { map.clear(); },
		key: (index) => [...map.keys()][index] ?? null,
		get length() { return map.size; },
		keys: () => [...map.keys()],
	};
}

/**
 * 安装 sessionStorage 桩并加载存储模块。
 *
 * @returns 存储模块、状态模块、桩与会话存储快照函数。
 */
let moduleGeneration = 0;

/** 本文件首次改动 sessionStorage 前的原值描述符。 */
const savedSessionStorage = new Map();

/** 本文件经 tempPath 建的目录；文件级 after 统一删除。 */
const tempDirs = [];

/** 文件级还原：sessionStorage 恢复成启动时的样子，并清掉隔离目录。 */
test.after(() => {
	const descriptor = savedSessionStorage.get('descriptor');
	if (descriptor === undefined) delete globalThis.sessionStorage;
	else Object.defineProperty(globalThis, 'sessionStorage', descriptor);
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

async function loadDraftModules() {
	moduleGeneration += 1;
	const sessionStorage = makeSessionStorage();
	// 记录原值，供用例结束后按原样还原；直接 delete 会抹掉启动时存在的全局。
	if (!savedSessionStorage.has('descriptor')) {
		savedSessionStorage.set('descriptor', Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'));
	}
	globalThis.sessionStorage = sessionStorage;
	// 带查询串导入：每次取独立模块实例，避免模块缓存让上一次的桩继续生效。
	const storage = await import(pathToFileURL(join(root, 'src', 'client', 'panel', 'storage.ts')).href + '?v=' + moduleGeneration);
	const state = await import(pathToFileURL(join(root, 'src', 'client', 'api', 'state.ts')).href + '?v=' + moduleGeneration);
	return { storage, state, sessionStorage };
}

/**
 * 安装 fetch 桩：按命令返回成功响应并记录请求。
 *
 * @param hostEntries - 宿主 entries 的可变镜像。
 * @returns 请求记录与还原函数。
 */
function installFetchStub(hostEntries) {
	const calls = [];
	const original = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		const body = JSON.parse(init.body);
		calls.push(body);
		let payload = { command: body.command, repo: body.repo, error: null };
		if (body.command === 'readState') payload = { ...payload, entries: { ...hostEntries } };
		if (body.command === 'writeState') {
			if (body.value === null || body.value === undefined) delete hostEntries[body.key];
			else hostEntries[body.key] = body.value;
		}
		if (body.command === 'readDraft') payload = { ...payload, draft: hostEntries[body.repoPath] ?? null };
		if (body.command === 'clearDraft') delete hostEntries[body.repoPath];
		return {
			ok: true,
			status: 200,
			text: async () => JSON.stringify(payload),
		};
	};
	return { calls, restore: () => { globalThis.fetch = original; } };
}

test('草稿按仓库根绑定：同一工作区两个仓库各写各的', async () => {
	const { storage, sessionStorage } = await loadDraftModules();
	const cwd = tempPath('gg-refresh-workspace-');
	tempDirs.push(cwd);
	const repoA = join(cwd, 'repo-a');
	const repoB = join(cwd, 'repo-b');

	const keyA = storage.draftKeyOf(repoA);
	const keyB = storage.draftKeyOf(repoB);
	assert.notEqual(keyA, keyB);
	assert.equal(keyA, 'ggg-commit-msg:' + repoA);
	assert.equal(keyB, 'ggg-commit-msg:' + repoB);
	assert.ok(sessionStorage.keys().includes(keyA) === false, '写入前不应存在草稿键');

	storage.saveSessionValue(keyA, 'draft-A');
	storage.saveSessionValue(keyB, 'draft-B');
	assert.equal(storage.loadSessionValue(keyA, ''), 'draft-A');
	assert.equal(storage.loadSessionValue(keyB, ''), 'draft-B');
	assert.equal(storage.loadSessionValue(storage.draftKeyOf(join(cwd, 'repo-c')), 'none'), 'none');

	// 改 B 不影响 A。
	storage.saveSessionValue(keyB, 'draft-B2');
	assert.equal(storage.loadSessionValue(keyA, ''), 'draft-A');
	assert.equal(storage.loadSessionValue(keyB, ''), 'draft-B2');

	// 置空删除后回退值生效。
	storage.saveSessionValue(keyB, null);
	assert.equal(storage.loadSessionValue(keyB, 'none'), 'none');
	assert.equal(storage.loadSessionValue(keyA, ''), 'draft-A');
});

test('切换仓库：上一个仓库的草稿写回它自己的键', async () => {
	const { storage } = await loadDraftModules();
	const cwd = tempPath('gg-refresh-switch-');
	tempDirs.push(cwd);
	const repoA = join(cwd, 'repo-a');
	const repoB = join(cwd, 'repo-b');
	const keyA = storage.draftKeyOf(repoA);
	const keyB = storage.draftKeyOf(repoB);

	// 在 A 编辑并写回，随后切到 B。
	storage.saveSessionValue(keyA, 'A-edit-1');
	const loadedForB = storage.loadSessionValue(keyB, '');
	assert.equal(loadedForB, '', 'B 的键不应读到 A 的草稿');

	// 切回 A 时写回仍落在 A 的键上。
	storage.saveSessionValue(keyA, 'A-edit-2');
	storage.saveSessionValue(keyB, 'B-edit-1');
	assert.equal(storage.loadSessionValue(keyA, ''), 'A-edit-2');
	assert.equal(storage.loadSessionValue(keyB, ''), 'B-edit-1');

	// 清 A 的键不影响 B。
	storage.clearSessionValue(keyA);
	assert.equal(storage.loadSessionValue(keyA, 'none'), 'none');
	assert.equal(storage.loadSessionValue(keyB, ''), 'B-edit-1');
});

test('草稿不落宿主：宿主 entries 不出现 ggg-commit-msg:* 新写入', async () => {
	const { storage, state, sessionStorage } = await loadDraftModules();
	const cwd = tempPath('gg-refresh-host-');
	tempDirs.push(cwd);
	const repoA = join(cwd, 'repo-a');
	const keyA = storage.draftKeyOf(repoA);

	const hostEntries = {};
	const fetchStub = installFetchStub(hostEntries);
	try {
		storage.saveSessionValue(keyA, 'session-only');
		assert.equal(fetchStub.calls.length, 0, '写草稿不应发起宿主请求');
		assert.equal(hostEntries[keyA], undefined);

		// 宿主里遗留的旧草稿：读取本身不写宿主，也不删键。
		hostEntries[repoA] = 'persisted';
		const first = await state.takePersistedDraft(cwd, repoA);
		assert.equal(first, 'persisted');
		assert.equal(hostEntries[repoA], 'persisted', '取回不应删除宿主键');
		assert.equal(
			fetchStub.calls.some((call) => call.command === 'writeState' || call.command === 'writeSettings'),
			false,
			'取回不应发起写请求',
		);

		// 草稿落到会话存储后由调用方删除宿主端原有键；删除是一次显式 clearDraft。
		storage.saveSessionValue(keyA, first);
		const writeCountBefore = fetchStub.calls.length;
		await state.clearPersistedDraft(cwd, repoA);
		const clearCall = fetchStub.calls.slice(writeCountBefore)
			.find((call) => call.command === 'clearDraft' && call.repoPath === repoA);
		assert.ok(clearCall !== undefined, '删除应发一次 clearDraft');
		assert.equal(hostEntries[repoA], undefined, '删除后宿主键应被清掉');
		assert.equal(sessionStorage.getItem(keyA), JSON.stringify('persisted'), '草稿留在会话存储');

		const second = await state.takePersistedDraft(cwd, repoA);
		assert.equal(second, null);
	} finally {
		fetchStub.restore();
	}
});
