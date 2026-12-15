/**
 * 提交信息草稿宿主持久化的测试：按仓库挂起的写入、立即刷写，以及浏览器遗留键迁移。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	clearDraftSave, draftKeyOf, flushDraftSave, migrateLegacyDrafts, scheduleDraftSave, setStorageFailureReporter,
} from '../../src/client/panel/storage.ts';
import { installLegacyClientConnection as installClientConnection } from '../client-remote.mjs';

/** 最小浏览器存储桩：Map 实现 Storage 的读、写、删、枚举。 */
function makeStore() {
	const data = new Map();
	return {
		getItem: (key) => (data.has(key) ? data.get(key) : null),
		setItem: (key, value) => { data.set(key, String(value)); },
		removeItem: (key) => { data.delete(key); },
		clear: () => { data.clear(); },
		key: (index) => [...data.keys()][index] ?? null,
		get length() { return data.size; },
		raw: (key) => (data.has(key) ? data.get(key) : null),
	};
}

/**
 * 把一个全局装成桩，返回按原值还原的卸载函数。
 *
 * @param name - 全局名。
 * @param value - 替换值。
 * @returns 还原函数。
 */
function installGlobal(name, value) {
	const saved = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
	return () => {
		if (saved === undefined) delete globalThis[name];
		else Object.defineProperty(globalThis, name, saved);
	};
}

/**
 * 安装草稿命令的 RPC 桩；宿主文档按 repoPath 存草稿。
 *
 * @param fail - 为 true 时写入失败。
 * @returns 宿主草稿表与还原函数、请求记录。
 */
function installDraftHost(fail = false) {
	const drafts = new Map();
	const calls = [];
	installClientConnection({
		rpc: {
			async call(_channel, endpoint, payload) {
				calls.push({ command: endpoint, ...payload });
				if (endpoint === 'readDraft') return { command: endpoint, error: null, draft: drafts.get(payload.repoPath) ?? null };
				if (endpoint === 'clearDraft') { drafts.delete(payload.repoPath); return { command: endpoint, error: null }; }
				if (endpoint === 'writeDraft') {
					if (fail) return { command: endpoint, error: 'disk full' };
					if (payload.draft === '') drafts.delete(payload.repoPath);
					else drafts.set(payload.repoPath, payload.draft);
					return { command: endpoint, error: null };
				}
				return { command: endpoint, error: null };
			},
		},
	});
	return { drafts, calls, restore: () => { installClientConnection(undefined); } };
}

test('draftKeyOf 以固定前缀加仓库根路径为键', () => {
	assert.equal(draftKeyOf('E:\\GitHubCode\\repo'), 'ggg-commit-msg:E:\\GitHubCode\\repo');
	assert.equal(draftKeyOf('/home/user/repo'), 'ggg-commit-msg:/home/user/repo');
});

test('scheduleDraftSave 合并连续输入，flushDraftSave 立即写入宿主', async () => {
	const host = installDraftHost();
	try {
		const repo = 'E:/repo/a';
		scheduleDraftSave('E:/cwd', repo, 'a');
		scheduleDraftSave('E:/cwd', repo, 'ab');
		scheduleDraftSave('E:/cwd', repo, 'abc');
		assert.equal(host.calls.length, 0, '防抖期间不发送请求');
		flushDraftSave(repo);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(host.drafts.get(repo), 'abc');
		assert.equal(host.calls.filter((call) => call.command === 'writeDraft').length, 1, '连续输入只写最后一次');
		clearDraftSave('E:/cwd', repo);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(host.drafts.get(repo), undefined, '空串清除草稿');
	} finally {
		host.restore();
	}
});

test('草稿写入失败上报持久化失败', async () => {
	const host = installDraftHost(true);
	const reasons = [];
	setStorageFailureReporter((reason) => { reasons.push(reason); });
	try {
		scheduleDraftSave('E:/cwd', 'E:/repo/fail', 'text');
		flushDraftSave('E:/repo/fail');
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.ok(reasons.length === 1 && reasons[0].includes('disk full'));
	} finally {
		setStorageFailureReporter(undefined);
		host.restore();
	}
});

test('migrateLegacyDrafts 把浏览器旧草稿写入宿主并清除浏览器键', async () => {
	const session = makeStore();
	const local = makeStore();
	const uninstallSession = installGlobal('sessionStorage', session);
	const uninstallLocal = installGlobal('localStorage', local);
	const host = installDraftHost();
	try {
		local.setItem(draftKeyOf('E:\\a'), JSON.stringify('local-draft'));
		local.setItem('dsh-source-control-repo-open', 'true');
		session.setItem(draftKeyOf('E:\\b'), JSON.stringify('session-draft'));
		await migrateLegacyDrafts('E:/cwd');
		assert.equal(host.drafts.get('E:\\a'), 'local-draft');
		assert.equal(host.drafts.get('E:\\b'), 'session-draft');
		assert.equal(local.getItem(draftKeyOf('E:\\a')), null);
		assert.equal(session.getItem(draftKeyOf('E:\\b')), null);
		assert.equal(local.getItem('dsh-source-control-repo-open'), 'true', '非草稿键不动');
	} finally {
		host.restore();
		uninstallLocal();
		uninstallSession();
	}
});

test('migrateLegacyDrafts 在宿主写入失败时保留浏览器键', async () => {
	const local = makeStore();
	const uninstallLocal = installGlobal('localStorage', local);
	const uninstallSession = installGlobal('sessionStorage', undefined);
	const host = installDraftHost(true);
	setStorageFailureReporter(() => {});
	try {
		local.setItem(draftKeyOf('E:\\a'), JSON.stringify('local-draft'));
		await migrateLegacyDrafts('E:/cwd');
		assert.equal(local.getItem(draftKeyOf('E:\\a')), JSON.stringify('local-draft'));
	} finally {
		setStorageFailureReporter(undefined);
		host.restore();
		uninstallSession();
		uninstallLocal();
	}
});
