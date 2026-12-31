/**
 * 宿主缓存契约：提交图窗口键含 HEAD、命中即最近使用、按仓库失效的范围、快照的 HEAD 守卫。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { importHostModule } from '../../lib-import.mjs';

const cache = await importHostModule('source-control/git/host-cache.js');

/** 一组默认的提交图取数参数。偏移不参与缓存键，因此不出现在参数里。 */
function graphParams(overrides = {}) {
	return {
		head: 'aaa',
		maxCommits: 100,
		ordering: 'topo',
		showTags: true,
		showRemoteBranches: true,
		showStashes: true,
		onlyFollowFirstParent: false,
		includeCommitsMentionedByReflogs: false,
		hideRemotes: [],
		branches: null,
		remotes: [],
		stashes: [],
		...overrides,
	};
}

/** 一个提交图窗口值。 */
function graphValue(head = 'aaa') {
	return {
		commits: [{ hash: head }], head, tags: [],
		moreCommitsAvailable: false, nextSkip: 1, foreignBranches: [],
	};
}

/** 一个工作区快照值。 */
function snapshotValue(head) {
	return { entries: [], head, branch: 'main', upstream: null, ahead: 0, behind: 0, operation: null, error: null };
}


/** 用例共享进程级缓存与固定 TTL 定时器，串行执行以保证指纹与过期判据稳定。 */
test('宿主缓存', { concurrency: false }, (t) => {
	t.test('graphKey：HEAD 参与键，HEAD 变化后同一组参数不再命中', () => {
		const before = cache.graphKey('/repo/a', graphParams({ head: 'aaa' }));
		const after = cache.graphKey('/repo/a', graphParams({ head: 'bbb' }));
		assert.notEqual(before, after, 'HEAD 变化应改变键');
	});

	t.test('graphKey：HEAD 未知统一编码为哨兵，不与真实哈希碰撞', () => {
		// 未知 HEAD 与字面 '*' 同属「未知」：真实哈希是十六进制，不可能等于 '*'。
		assert.equal(
			cache.graphKey('/repo/a', graphParams({ head: null })),
			cache.graphKey('/repo/a', graphParams({ head: '*' })),
		);
		assert.notEqual(
			cache.graphKey('/repo/a', graphParams({ head: null })),
			cache.graphKey('/repo/a', graphParams({ head: 'abc123' })),
		);
	});

	t.test('提交图窗口：HEAD 未变命中，HEAD 变了不命中', () => {
		cache.clearHostCache();
		cache.writeGraph('/repo/a', graphParams({ head: 'aaa' }), graphValue('aaa'));
		assert.equal(cache.readGraph('/repo/a', graphParams({ head: 'aaa' }))?.head, 'aaa');
		assert.equal(cache.readGraph('/repo/a', graphParams({ head: 'bbb' })), undefined);
	});

	t.test('提交图窗口：命中即最近使用，容量淘汰落在最久未用的一项', () => {
		cache.clearHostCache();
		// 窗口按「仓库 + 取数参数」区分；这里用 maxCommits 造出容量上限那么多条不同的窗口。
		const limit = 8;
		for (let index = 0; index < limit; index += 1) {
			cache.writeGraph('/repo/a', graphParams({ maxCommits: 10 + index }), graphValue(`h${index}`));
		}
		// 命中第一项，使其成为最近使用。
		assert.notEqual(cache.readGraph('/repo/a', graphParams({ maxCommits: 10 })), undefined);
		// 再写入一项，淘汰应落在第二项而不是第一项。
		cache.writeGraph('/repo/a', graphParams({ maxCommits: 10 + limit }), graphValue('hnew'));
		assert.notEqual(cache.readGraph('/repo/a', graphParams({ maxCommits: 10 })), undefined, '刚访问过的窗口保留');
		assert.equal(cache.readGraph('/repo/a', graphParams({ maxCommits: 11 })), undefined, '最久未用的窗口被淘汰');
	});

	t.test('invalidateRepo：只清目标仓库，别的仓库保留', () => {
		cache.clearHostCache();
		cache.writeGraph('/repo/a', graphParams(), graphValue());
		cache.writeGraph('/repo/b', graphParams(), graphValue());
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'));
		cache.writeSnapshot('/repo/b', snapshotValue('aaa'));

		cache.invalidateRepo('/repo/a');

		assert.equal(cache.readGraph('/repo/a', graphParams()), undefined);
		assert.equal(cache.readSnapshot('/repo/a', 'aaa'), undefined);
		assert.notEqual(cache.readGraph('/repo/b', graphParams()), undefined, '别的仓库的窗口保留');
		assert.notEqual(cache.readSnapshot('/repo/b', 'aaa'), undefined, '别的仓库的快照保留');
	});

	t.test('invalidateRepo：子仓库的写使父仓库失效，父仓库的写使子仓库失效', () => {
		cache.clearHostCache();
		cache.writeGraph('/repo/parent', graphParams(), graphValue());
		cache.writeGraph('/repo/parent/sub', graphParams(), graphValue());

		cache.invalidateRepo('/repo/parent/sub');
		assert.equal(cache.readGraph('/repo/parent', graphParams()), undefined, '父仓库受影响');
		assert.equal(cache.readGraph('/repo/parent/sub', graphParams()), undefined);
	});

	t.test('invalidateRepo：路径写法不同（尾分隔符与大小写）同样命中', () => {
		cache.clearHostCache();
		cache.writeGraph('/Repo/A', graphParams(), graphValue());
		cache.invalidateRepo('/repo/a/');
		assert.equal(cache.readGraph('/Repo/A', graphParams()), undefined);
	});

	t.test('工作区快照：HEAD 变化后不命中旧条目', () => {
		cache.clearHostCache();
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'));
		assert.notEqual(cache.readSnapshot('/repo/a', 'aaa'), undefined);
		assert.equal(cache.readSnapshot('/repo/a', 'bbb'), undefined, 'HEAD 已变，不命中');
	});

	t.test('工作区快照：未给 HEAD 时按写入时的键读', () => {
		cache.clearHostCache();
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'));
		assert.equal(cache.readSnapshot('/repo/a'), undefined, '未知 HEAD 不与任何具体 HEAD 混用');
		assert.equal(cache.readSnapshot('/repo/a', null), undefined);
	});

	t.test('仓库信息：命中后可按仓库失效', () => {
		cache.clearHostCache();
		const params = { showRemoteBranches: true, showStashes: true, hideRemotes: [] };
		cache.writeRepoInfo('/repo/a', params, { branches: [], head: null, remotes: [], stashes: [], error: null });
		assert.notEqual(cache.readRepoInfo('/repo/a', params), undefined);
		cache.invalidateRepo('/repo/a');
		assert.equal(cache.readRepoInfo('/repo/a', params), undefined);
	});

	t.test('钩子路径：未命中为 undefined，写入后按归一化路径命中', () => {
		cache.clearHostCache();
		assert.equal(cache.readHooksPath('/repo/a'), undefined);
		cache.writeHooksPath('/repo/a', '.githooks');
		assert.equal(cache.readHooksPath('/Repo/A/'), '.githooks', '尾分隔符与大小写不影响命中');
		assert.equal(cache.readHooksPath('/repo/b'), undefined, '只按仓库区分');
	});

	t.test('钩子路径：按仓库失效，祖先与后代一并覆盖', () => {
		cache.clearHostCache();
		cache.writeHooksPath('/repo/parent', '');
		cache.writeHooksPath('/repo/parent/sub', '.hooks');
		cache.invalidateRepo('/repo/parent/sub');
		assert.equal(cache.readHooksPath('/repo/parent'), undefined, '父仓库受影响');
		assert.equal(cache.readHooksPath('/repo/parent/sub'), undefined);
		cache.writeHooksPath('/repo/parent', '');
		cache.clearHostCache();
		assert.equal(cache.readHooksPath('/repo/parent'), undefined, '清空后不再命中');
	});

	t.test('写命令按仓库作废：别的仓库缓存保留', () => {
		cache.clearHostCache();
		const params = { showRemoteBranches: true, showStashes: true, hideRemotes: [] };
		for (const repo of ['/repo/a', '/repo/b']) {
			cache.writeGraph(repo, graphParams(), graphValue());
			cache.writeRepoInfo(repo, params, { branches: [], head: null, remotes: [], stashes: [], error: null });
			cache.writeSnapshot(repo, snapshotValue('aaa'));
			cache.writeHooksPath(repo, '');
		}
		cache.invalidateOnWrite('/repo/a');
		for (const read of [
			() => cache.readGraph('/repo/a', graphParams()),
			() => cache.readRepoInfo('/repo/a', params),
			() => cache.readSnapshot('/repo/a', 'aaa'),
			() => cache.readHooksPath('/repo/a'),
		]) assert.equal(read(), undefined, '写入仓库的全部缓存应失效');
		assert.notEqual(cache.readGraph('/repo/b', graphParams()), undefined, '别的仓库的提交图应保留');
		assert.notEqual(cache.readRepoInfo('/repo/b', params), undefined, '别的仓库的仓库信息应保留');
		assert.notEqual(cache.readSnapshot('/repo/b', 'aaa'), undefined, '别的仓库的快照应保留');
		assert.notEqual(cache.readHooksPath('/repo/b'), undefined, '别的仓库的钩子路径应保留');
		cache.clearHostCache();
	});

	t.test('写命令按仓库作废：同一公共目录的工作树一并失效', () => {
		cache.clearHostCache();
		const params = { showRemoteBranches: true, showStashes: true, hideRemotes: [] };
		cache.noteRepoCommonDir('/repo/main', '/repo/main/.git');
		cache.noteRepoCommonDir('/repo/linked', '/repo/main/.git');
		cache.noteRepoCommonDir('/repo/other', '/repo/other/.git');
		for (const repo of ['/repo/main', '/repo/linked', '/repo/other']) {
			cache.writeGraph(repo, graphParams(), graphValue());
		}
		// 写链接工作树：路径不同但共享同一公共目录，主工作树的窗口也必须失效。
		cache.invalidateOnWrite('/repo/linked');
		assert.equal(cache.readGraph('/repo/linked', graphParams()), undefined, '写入路径自身应失效');
		assert.equal(cache.readGraph('/repo/main', graphParams()), undefined, '同一公共目录的主工作树应失效');
		assert.notEqual(cache.readGraph('/repo/other', graphParams()), undefined, '其它仓库不受影响');
		cache.clearHostCache();
	});

	t.test('索引类写只清工作区快照，保留提交图与仓库信息', () => {
		cache.clearHostCache();
		const params = { showRemoteBranches: true, showStashes: true, hideRemotes: [] };
		cache.writeGraph('/repo/a', graphParams(), graphValue());
		cache.writeRepoInfo('/repo/a', params, { branches: [], head: null, remotes: [], stashes: [], error: null });
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'));
		cache.writeHooksPath('/repo/a', '');
		cache.invalidateOnWrite('/repo/a', 'index');
		assert.equal(cache.readSnapshot('/repo/a', 'aaa'), undefined, '快照随索引写失效');
		assert.notEqual(cache.readGraph('/repo/a', graphParams()), undefined, '提交图窗口与索引写无关，应保留');
		assert.notEqual(cache.readRepoInfo('/repo/a', params), undefined, '仓库信息应保留');
		assert.notEqual(cache.readHooksPath('/repo/a'), undefined, '钩子路径应保留');
		cache.clearHostCache();
	});

	t.test('索引类写同样按祖先与公共目录覆盖快照', () => {
		cache.clearHostCache();
		cache.noteRepoCommonDir('/repo/main', '/repo/main/.git');
		cache.noteRepoCommonDir('/repo/linked', '/repo/main/.git');
		cache.writeSnapshot('/repo/main', snapshotValue('aaa'));
		cache.writeSnapshot('/repo/linked', snapshotValue('aaa'));
		cache.writeSnapshot('/repo/other', snapshotValue('aaa'));
		cache.invalidateOnWrite('/repo/linked', 'index');
		assert.equal(cache.readSnapshot('/repo/linked', 'aaa'), undefined, '写入路径自身应失效');
		assert.equal(cache.readSnapshot('/repo/main', 'aaa'), undefined, '同一公共目录的主工作树应失效');
		assert.notEqual(cache.readSnapshot('/repo/other', 'aaa'), undefined, '其它仓库不受影响');
		cache.clearHostCache();
	});

	t.test('工作区指纹：指纹未变时复用过期快照，指纹变化后失效', (t2) => {
		t2.mock.timers.enable({ apis: ['Date'] });
		cache.clearHostCache();
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'), 'stamp-1');
		t2.mock.timers.tick(510);
		assert.equal(cache.readSnapshot('/repo/a', 'aaa', 'stamp-1')?.head, 'aaa', '指纹未变可复用');
		assert.equal(cache.readSnapshot('/repo/a', 'aaa', 'stamp-2'), undefined, '指纹变化应重新取数');
		cache.clearHostCache();
	});

	t.test('工作区指纹：写入意图作废后即使指纹未变也重新取数', (t2) => {
		t2.mock.timers.enable({ apis: ['Date'] });
		cache.clearHostCache();
		cache.writeSnapshot('/repo/a', snapshotValue('aaa'), 'stamp-1');
		cache.invalidateSnapshotStamps('/repo/a');
		t2.mock.timers.tick(510);
		assert.equal(cache.readSnapshot('/repo/a', 'aaa', 'stamp-1'), undefined, '指纹作废后不复用');
		cache.clearHostCache();
	});
});
