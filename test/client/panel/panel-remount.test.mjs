/**
 * 面板重挂载的客户端渲染态：切会话会让面板整体重新挂载，重新挂载后首帧要能直接取回
 * 上次画出来的标量位置与已加载提交数上限。
 *
 * 这里只覆盖客户端渲染态与取数参数的行为。数据缓存在宿主内存里（见
 * host-cache.test.mjs），模块边界由 [代码结构](../../Docs/实现/代码结构.md) 持有。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const {
	dropGraphWindows, dropRenderedGraph, rememberedMaxCommits, rememberedFieldsOf,
	rememberPanelState, rememberedPanelState, rememberRepoInfo, rememberedRepoInfo, repoKeyOf,
} = await artifactOf("src/client/panel/graph-window-cache");

/** 一个最小可用的面板状态。 */
function state(head = 'main') {
	return {
		phase: 'ready', entriesPhase: 'ready', error: null,
		commits: [], head, headHash: null, upstream: null, upstreamRef: null, ahead: 0, behind: 0,
		more: false, nextSkip: 0, entries: [], entriesTruncated: false,
		selectedHash: null, detail: null, busy: [], remotes: [], foreignBranches: [], operation: null,
		background: [], lastRefreshAt: 0,
	};
}

/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('面板重挂载的渲染态', (t) => {
	t.test('记下的标量状态与提交数上限可按仓库取回', () => {
		const stored = state();
		rememberPanelState('/work/a', rememberedFieldsOf(stored), 300);
		assert.deepEqual(rememberedPanelState('/work/a'), rememberedFieldsOf(stored), '重新挂载时首帧取回标量位置');
		assert.equal(rememberedMaxCommits('/work/a'), 300, '提交数上限一并取回，宿主缓存键因此不变');
	});

	t.test('渲染态不含提交与条目列表', () => {
		const stored = state();
		stored.commits = [{ hash: 'deadbeef' }];
		stored.entries = [{ path: 'a.ts', index: ' ', worktree: 'M' }];
		rememberPanelState('/work/data', rememberedFieldsOf(stored), 100);
		const back = rememberedPanelState('/work/data');
		assert.equal(back.commits, undefined, '提交列表不进客户端缓存');
		assert.equal(back.entries, undefined, '工作区条目不进客户端缓存');
	});

	t.test('仓库键忽略大小写与尾分隔符', () => {
		rememberPanelState('E:/Repo/A', rememberedFieldsOf(state('one')), 100);
		assert.equal(rememberedMaxCommits('e:/repo/a/'), 100, '尾分隔符与大小写不同仍是同一仓库');
		assert.deepEqual(rememberedPanelState('E:/Repo/A'), rememberedPanelState('e:/repo/a'));
		assert.equal(repoKeyOf('E:/Repo/A/'), 'e:/repo/a');
	});

	t.test('从未渲染过的仓库取回 undefined', () => {
		assert.equal(rememberedPanelState('/work/never'), undefined);
		assert.equal(rememberedMaxCommits('/work/never'), undefined);
	});

	t.test('超出上限时按插入序淘汰最旧的仓库', () => {
		for (let index = 0; index < 20; index += 1) rememberPanelState(`/work/lru-${index}`, rememberedFieldsOf(state()), index);
		assert.notEqual(rememberedPanelState('/work/lru-19'), undefined, '最新的仍在');
		assert.equal(rememberedPanelState('/work/lru-0'), undefined, '最旧的被淘汰');
	});

	t.test('dropGraphWindows 丢弃渲染态与已知仓库信息', () => {
		rememberPanelState('/work/b', rememberedFieldsOf(state()), 50);
		rememberRepoInfo('/work/b', { remotes: [], stashes: [] });
		dropGraphWindows('/work/b');
		assert.equal(rememberedPanelState('/work/b'), undefined, '写操作后界面按新数据重建');
		assert.equal(rememberedRepoInfo('/work/b'), undefined, '贮藏与远程随写操作变化，一并作废');
	});

	t.test('dropRenderedGraph 只丢渲染态，已知仓库信息保留', () => {
		rememberPanelState('/work/c', rememberedFieldsOf(state()), 50);
		const info = { remotes: [], stashes: [] };
		rememberRepoInfo('/work/c', info);
		dropRenderedGraph('/work/c');
		assert.equal(rememberedPanelState('/work/c'), undefined);
		assert.equal(rememberedRepoInfo('/work/c'), info, '换引用筛选不改变远程与贮藏');
	});
});
