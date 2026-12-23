/** 文本日志的 logcat 行格式：时间戳与多行消息的逐行时间戳。 */
import assert from 'node:assert/strict';
import { formatLogLines, formatLogSegments, formatLogTimestamp, splitToWidth } from '../../../lib/src/source-control/log/log-format.js';
import { parallel } from '../../harness.mjs';

/** logcat threadtime 的一行：`MM-DD HH:MM:SS.mmm  PID  TID LEVEL TAG: message`。 */
const LOGCAT_LINE = /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\s+\d+\s+\d+ [VDIWE] [^:]+: .*$/;


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('logcat 格式', (t) => {
	t.test('每条记录以 logcat 时间戳开头', () => {
		const time = new Date(2026, 9, 30, 9, 5, 7, 42);
		assert.equal(formatLogTimestamp(time), '10-30 09:05:07.042');
		const lines = formatLogLines({ time, pid: 1234, tid: 0, level: 'I', tag: 'source-control', message: 'hello' });
		assert.equal(lines.length, 1);
		assert.match(lines[0], LOGCAT_LINE);
		assert.equal(lines[0], '10-30 09:05:07.042  1234     0 I source-control: hello');
	});

	t.test('多行消息逐行带时间戳', () => {
		const time = new Date(2026, 0, 2, 3, 4, 5, 6);
		const lines = formatLogLines({ time, pid: 1, tid: 2, level: 'E', tag: 't', message: 'a\nb\nc' });
		assert.equal(lines.length, 3);
		for (const line of lines) assert.match(line, LOGCAT_LINE);
		assert.ok(lines.every((line) => line.startsWith('01-02 03:04:05.006')));
	});

	t.test('分段保留空行、空消息与末尾换行，拼接还原原文', () => {
		const record = { time: new Date(2026, 0, 2, 3, 4, 5, 6), pid: 1, tid: 2, level: 'I', tag: 't' };
		for (const message of ['', 'a', 'a\n', '\n', 'a\n\nb\n', 'a\n\nb']) {
			const segments = splitToWidth(record, message, 500);
			assert.equal(segments.join(''), message);
			assert.deepEqual(formatLogSegments(record, segments), formatLogLines({ ...record, message }));
		}
	});

	t.test('硬断不拆 UTF-16 代理对，每行不超过记录宽度', () => {
		const record = { time: new Date(2026, 0, 2, 3, 4, 5, 6), pid: 1234, tid: 0, level: 'I', tag: 'big' };
		const width = 1024 - 200;
		const message = '😀'.repeat(1000);
		const segments = splitToWidth(record, message, width);
		assert.equal(segments.join(''), message);
		for (const segment of segments) {
			assert.equal(segment.isWellFormed(), true, '段内不应有孤立代理项');
			assert.ok(segment.length <= width);
		}
		for (const line of formatLogSegments(record, segments)) {
			assert.ok(line.length + 1 <= width);
		}
	});
});
