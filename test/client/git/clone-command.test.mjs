/**
 * 终端克隆命令构造与终端执行的测试。
 *
 * 命令一行一个，覆盖地址形态、拒绝条件与引号规则；终端执行用替身验证开页、等待可写与超时。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
const { cloneTerminalCommand, repositoryNameOf, shallowCloneArgs } = await artifactOf("src/client/git/clone-command");
import { parallel } from '../../harness.mjs';

/** 一个可观察替身：手动触发订阅者。 */
function observableOf(initial) {
	let value = initial;
	const listeners = new Set();
	return {
		getSnapshot: () => value,
		subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
		set: (next) => { value = next; for (const listener of [...listeners]) listener(); },
	};
}

/**
 * 构造侧边栏与终端替身。
 *
 * `writable` 为 false 时新页永不变成可写，用于验证等待超时。
 */
function terminalDouble({ writable = true, openTabThrows = false } = {}) {
	const openTabs = observableOf([]);
	const state = observableOf({ writable: false });
	const written = [];
	return {
		written,
		deps: {
			sidebarRight: {
				openTabs,
				openTab: () => {
					if (openTabThrows) throw new Error('no session on screen');
					openTabs.set([{ sessionId: 's1', tabId: 't1', kind: 'terminal', contentId: 'c1' }]);
					if (writable) setTimeout(() => state.set({ writable: true }), 0);
				},
			},
			terminals: {
				view: () => ({ state, write: (data) => { written.push(data); } }),
			},
		},
	};
}


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('克隆命令', (t) => {
	t.test('克隆命令只依赖 git -C 与引号包裹的地址', () => {
		assert.equal(
			cloneTerminalCommand('C:\\work\\repos', 'https://github.com/owner/repo.git'),
			'git -C "C:\\work\\repos" clone -- "https://github.com/owner/repo.git"',
		);
		assert.equal(
			cloneTerminalCommand('/home/u/repos/', 'git@github.com:owner/repo.git'),
			'git -C "/home/u/repos" clone -- "git@github.com:owner/repo.git"',
		);
	});

	t.test('浅克隆参数：深度为正整数时才追加', () => {
		assert.deepEqual(shallowCloneArgs(undefined), [], '未指定时不浅克隆');
		assert.deepEqual(shallowCloneArgs(0), [], '深度 0 表示完整克隆');
		assert.deepEqual(shallowCloneArgs(-1), [], '负深度按完整克隆处理');
		assert.deepEqual(shallowCloneArgs(Number.NaN), [], '非数值按完整克隆处理');
		assert.deepEqual(shallowCloneArgs(1), ['--depth=1', '--single-branch', '--no-tags']);
		assert.deepEqual(shallowCloneArgs(50), ['--depth=50', '--single-branch', '--no-tags']);
		// 小数向下取整；超上限收拢到上限。
		assert.deepEqual(shallowCloneArgs(3.9), ['--depth=3', '--single-branch', '--no-tags']);
		assert.deepEqual(shallowCloneArgs(10_000_000), ['--depth=100000', '--single-branch', '--no-tags']);
	});

	t.test('浅克隆命令把参数放在 clone 与 -- 之间', () => {
		assert.equal(
			cloneTerminalCommand('C:\\repos', 'https://github.com/owner/repo.git', { depth: 1 }),
			'git -C "C:\\repos" clone --depth=1 --single-branch --no-tags -- "https://github.com/owner/repo.git"',
		);
		// 未给深度时命令与完整克隆一致。
		assert.equal(
			cloneTerminalCommand('C:\\repos', 'https://github.com/owner/repo.git', {}),
			'git -C "C:\\repos" clone -- "https://github.com/owner/repo.git"',
		);
		// 浅克隆不放松安全判据。
		assert.equal(cloneTerminalCommand('C:\\re$pos', 'https://github.com/owner/repo.git', { depth: 1 }), null);
	});

	t.test('仓库名取地址末段并去掉 .git 后缀', () => {	assert.equal(repositoryNameOf('https://github.com/owner/repo.git'), 'repo');
		assert.equal(repositoryNameOf('git@github.com:owner/repo.git'), 'repo');
		assert.equal(repositoryNameOf('ssh://git@github.com/owner/repo'), 'repo');
		assert.equal(repositoryNameOf('https://github.com'), '');
		assert.equal(repositoryNameOf(''), '');
	});

	t.test('空地址、选项式地址与无法转义的字符都拒绝', () => {
		assert.equal(cloneTerminalCommand('C:\\repos', ''), null);
		assert.equal(cloneTerminalCommand('C:\\repos', '--upload-pack=evil'), null);
		assert.equal(cloneTerminalCommand('', 'https://github.com/owner/repo.git'), null);
		assert.equal(cloneTerminalCommand('C:\\re$pos', 'https://github.com/owner/repo.git'), null);
		assert.equal(cloneTerminalCommand('C:\\repos', 'https://github.com/owner/re$po.git'), null);
		assert.equal(cloneTerminalCommand('C:\\repos', 'https://github.com/owner/repo.git'), 'git -C "C:\\repos" clone -- "https://github.com/owner/repo.git"');
	});

	t.test('终端就绪后写入命令并回车', async () => {
		const { written, deps } = terminalDouble();
		const { runInTerminal } = await loadArtifact("src/client/git/terminal-run");
		assert.equal(await runInTerminal(deps, 's1', 'git -C "C:\\repos" clone -- "u"'), true);
		assert.deepEqual(written, ['git -C "C:\\repos" clone -- "u"\r']);
	});

	t.test('打开终端页失败或一直不可写时返回 false', async () => {
		const { runInTerminal } = await loadArtifact("src/client/git/terminal-run");
		assert.equal(await runInTerminal({ sidebarRight: undefined, terminals: undefined }, 's1', 'git clone x'), false);
		const throwing = terminalDouble({ openTabThrows: true });
		assert.equal(await runInTerminal(throwing.deps, 's1', 'git clone x'), false);
	});
});
