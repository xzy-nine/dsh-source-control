/**
 * 提交信息草稿宿主持久化的测试：按仓库挂起的写入、立即刷写，以及浏览器遗留键迁移。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const {
	clearDraftSave, draftKeyOf, flushDraftSave, migrateLegacyDrafts, registerStorageFailureReporter, scheduleDraftSave,
} = await artifactOf("src/client/store/storage");
import { installLegacyClientConnection as installClientConnection } from '../../client-remote.mjs';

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
function installDraftHost(initialFail = false) {
	const drafts = new Map();
	const calls = [];
	const state = { fail: initialFail };
	installClientConnection({
		rpc: {
			async call(_channel, endpoint, payload) {
				calls.push({ command: endpoint, ...payload });
				if (endpoint === 'readDraft') return { command: endpoint, error: null, draft: drafts.get(payload.repoPath) ?? null };
				if (endpoint === 'clearDraft') { drafts.delete(payload.repoPath); return { command: endpoint, error: null }; }
				if (endpoint === 'writeDraft') {
					if (state.fail) return { command: endpoint, error: 'disk full' };
					const existing = drafts.get(payload.repoPath);
					if (!(payload.ifAbsent === true && typeof existing === 'string' && existing !== '')) {
						if (payload.draft === '') drafts.delete(payload.repoPath);
						else drafts.set(payload.repoPath, payload.draft);
					}
					return { command: endpoint, error: null };
				}
				return { command: endpoint, error: null };
			},
		},
	});
	return { drafts, calls, setFail: (value) => { state.fail = value; }, restore: () => { installClientConnection(undefined); } };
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
	const unregister = registerStorageFailureReporter((reason) => { reasons.push(reason); });
	try {
		scheduleDraftSave('E:/cwd', 'E:/repo/fail', 'text');
		flushDraftSave('E:/repo/fail');
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.ok(reasons.length === 1 && reasons[0].includes('disk full'));
	} finally {
		unregister();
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
	const unregister = registerStorageFailureReporter(() => {});
	try {
		local.setItem(draftKeyOf('E:\\a'), JSON.stringify('local-draft'));
		await migrateLegacyDrafts('E:/cwd');
		assert.equal(local.getItem(draftKeyOf('E:\\a')), JSON.stringify('local-draft'));
	} finally {
		unregister();
		host.restore();
		uninstallSession();
		uninstallLocal();
	}
});

test('migrateLegacyDrafts 不覆盖宿主已有草稿', async () => {
	const local = makeStore();
	const uninstallLocal = installGlobal('localStorage', local);
	const uninstallSession = installGlobal('sessionStorage', undefined);
	const host = installDraftHost();
	try {
		host.drafts.set('E:\\a', 'newer-host-draft');
		local.setItem(draftKeyOf('E:\\a'), JSON.stringify('stale-browser-draft'));
		await migrateLegacyDrafts('E:/cwd');
		assert.equal(host.drafts.get('E:\\a'), 'newer-host-draft');
		assert.equal(local.getItem(draftKeyOf('E:\\a')), null, '宿主成功接收后清除浏览器键');
		const writeCall = host.calls.find((call) => call.command === 'writeDraft' && call.repoPath === 'E:\\a');
		assert.equal(writeCall?.ifAbsent, true);
	} finally {
		host.restore();
		uninstallSession();
		uninstallLocal();
	}
});

test('失败在没有报告器时保留，注册后展示，成功后再失败可重新展示', async () => {
	const host = installDraftHost(true);
	const reasons = [];
	const repo = 'E:/repo/retry';
	try {
		scheduleDraftSave('E:/cwd', repo, 'text');
		flushDraftSave(repo);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(reasons.length, 0, '没有报告器时不消费失败');
		const unregister = registerStorageFailureReporter((reason) => { reasons.push(reason); });
		assert.ok(reasons.length === 1 && reasons[0].includes('disk full'), '注册时展示待展示失败');
		host.setFail(false);
		scheduleDraftSave('E:/cwd', repo, 'ok');
		flushDraftSave(repo);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(host.drafts.get(repo), 'ok');
		host.setFail(true);
		scheduleDraftSave('E:/cwd', repo, 'fail-again');
		flushDraftSave(repo);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(reasons.length, 2, '成功后再次失败重新展示');
		unregister();
	} finally {
		host.restore();
	}
});

test('多个报告器各自注销，存活报告器保留', async () => {
	const host = installDraftHost();
	const first = [];
	const second = [];
	const unregisterFirst = registerStorageFailureReporter((reason) => { first.push(reason); });
	const unregisterSecond = registerStorageFailureReporter((reason) => { second.push(reason); });
	try {
		unregisterFirst();
		host.setFail(true);
		scheduleDraftSave('E:/cwd', 'E:/repo/multi', 'text');
		flushDraftSave('E:/repo/multi');
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(first.length, 0);
		assert.ok(second.length === 1 && second[0].includes('disk full'));
		unregisterSecond();
	} finally {
		host.restore();
	}
});
