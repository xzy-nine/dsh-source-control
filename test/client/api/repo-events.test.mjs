/**
 * 仓库变更事件流：帧解析与重连退避，以及事件与当前仓库的匹配。
 *
 * 分帧与解析由 `eventsource-parser` 承担；这里验证适配层对多行 data、注释、CRLF、坏帧的处理。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
const {
	createRepositoryEventParser, matchesRepository, parseRepositoryEventFrame, parseRepositoryTreeFrame,
	parseRepositoryWriteFrame, reconnectDelayMs,
} = await artifactOf("src/client/api/repo-events");
import { parallel } from '../../harness.mjs';

/** 把一组文本片段依次喂给解析器，收集全部可用事件。 */
function feedAll(chunks) {
	const events = [];
	const parser = createRepositoryEventParser((event) => { events.push(event); });
	for (const chunk of chunks) parser.feed(chunk);
	return events;
}

/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('仓库变更事件流', (t) => {
	t.test('解析 repository-write 帧', () => {
		assert.deepEqual(parseRepositoryWriteFrame('event: repository-write\ndata: {"repo":"E:/repo"}'), { repo: 'E:/repo' });
		// 字段与冒号之间允许一个空格；注释行忽略。
		assert.deepEqual(parseRepositoryWriteFrame(': ping\nevent: repository-write\ndata: {"repo":"/r"}'), { repo: '/r' });
	});

	t.test('解析 repository-tree 帧', () => {
		assert.deepEqual(parseRepositoryTreeFrame('event: repository-tree\ndata: {"repo":"E:/repo"}'), { repo: 'E:/repo' });
		assert.deepEqual(parseRepositoryEventFrame('event: repository-tree\ndata: {"repo":"/r"}'), { kind: 'tree', repo: '/r' });
		assert.deepEqual(parseRepositoryEventFrame('event: repository-write\ndata: {"repo":"/r"}'), { kind: 'write', repo: '/r' });
		// 两类帧互不认领。
		assert.equal(parseRepositoryWriteFrame('event: repository-tree\ndata: {"repo":"/r"}'), null);
		assert.equal(parseRepositoryTreeFrame('event: repository-write\ndata: {"repo":"/r"}'), null);
	});

	t.test('忽略保活、其它事件与坏数据', () => {
		assert.equal(parseRepositoryWriteFrame(': ping'), null);
		assert.equal(parseRepositoryWriteFrame(''), null);
		assert.equal(parseRepositoryWriteFrame('event: other\ndata: {"repo":"x"}'), null);
		assert.equal(parseRepositoryWriteFrame('event: repository-write\ndata: not json'), null);
		assert.equal(parseRepositoryWriteFrame('event: repository-write\ndata: {"repo":42}'), null);
		assert.equal(parseRepositoryWriteFrame('event: repository-write\ndata: {"repo":""}'), null);
	});

	t.test('解析器处理多行 data、注释与 CRLF', () => {
		const multi = feedAll(['event: repository-write\ndata: {"repo":\ndata: "E:/repo"}\n\n']);
		assert.deepEqual(multi, [{ kind: 'write', repo: 'E:/repo' }], '多行 data 合并为一条事件');
		const crlf = feedAll([': keepalive\r\nevent: repository-tree\r\ndata: {"repo":"/r"}\r\n\r\n']);
		assert.deepEqual(crlf, [{ kind: 'tree', repo: '/r' }], 'CRLF 帧与注释行被正确处理');
		const chunked = feedAll(['event: repository-write\n', 'data: {"repo":"/r"}', '\n\n']);
		assert.deepEqual(chunked, [{ kind: 'write', repo: '/r' }], '跨片段的帧在收齐后投递');
	});

	t.test('坏帧不中断后续事件', () => {
		const events = feedAll([
			'event: repository-write\ndata: not json\n\n',
			'event: repository-write\ndata: {"repo":42}\n\n',
			'event: repository-write\ndata: {"repo":"/ok"}\n\n',
		]);
		assert.deepEqual(events, [{ kind: 'write', repo: '/ok' }], '坏帧被丢弃，后续帧照常投递');
	});

	t.test('重连延迟翻倍并封顶', () => {
		assert.equal(reconnectDelayMs(1), 1000);
		assert.equal(reconnectDelayMs(2), 2000);
		assert.equal(reconnectDelayMs(3), 4000);
		assert.equal(reconnectDelayMs(99), 30000);
		// 非法次数按首次处理。
		assert.equal(reconnectDelayMs(0), 1000);
		assert.equal(reconnectDelayMs(Number.NaN), 1000);
	});

	t.test('仓库路径匹配忽略分隔符与盘符大小写', () => {
		assert.equal(matchesRepository('E:/Repo', 'e:\\Repo'), true);
		assert.equal(matchesRepository('E:/Repo/', 'E:/Repo'), true);
		// 子模块写入会让外层仓库出现改动。
		assert.equal(matchesRepository('E:/Repo', 'E:/Repo/sub/module'), true);
		assert.equal(matchesRepository('E:/Repo', 'E:/Other'), false);
		assert.equal(matchesRepository('E:/Repo', 'E:/RepoOther'), false);
		assert.equal(matchesRepository('', 'E:/Repo'), false);
		assert.equal(matchesRepository('E:/Repo', ''), false);
	});
});
