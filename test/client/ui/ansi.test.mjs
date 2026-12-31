/**
 * ANSI 配色渲染测试。
 *
 * 覆盖 SGR 的颜色、加粗与复位；其它转义序列只丢弃，文本原样保留。
 * 颜色期望按 `anser` 的默认调色板给出。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';
const { parseAnsi } = await artifactOf("src/client/ui/ansi");


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('ANSI 配色', (t) => {
	t.test('无色文本是一段无样式片段', () => {
		assert.deepEqual(parseAnsi('plain'), [{ text: 'plain', style: {} }]);
		assert.deepEqual(parseAnsi(''), []);
	});

	t.test('gitee 横幅按颜色切开', () => {
		const chunks = parseAnsi("Hi \u001b[36;01myang(@xzy_nine)\u001b[0m! You've \u001b[32msuccessfully\u001b[0m authenticated.");
		assert.deepEqual(chunks, [
			{ text: 'Hi ', style: {} },
			{ text: 'yang(@xzy_nine)', style: { color: '#00bbbb', fontWeight: 600 } },
			{ text: "! You've ", style: {} },
			{ text: 'successfully', style: { color: '#00bb00' } },
			{ text: ' authenticated.', style: {} },
		]);
	});

	t.test('非 SGR 转义序列丢弃，文本照常保留', () => {
		assert.deepEqual(parseAnsi('a\u001b[2Kb'), [{ text: 'a', style: {} }, { text: 'b', style: {} }]);
	});

	t.test('背景色与样式复位', () => {
		assert.deepEqual(parseAnsi('\u001b[41;1mx\u001b[22;49my'), [
			{ text: 'x', style: { background: '#bb0000', fontWeight: 600 } },
			{ text: 'y', style: {} },
		]);
	});

	t.test('高亮色、暗淡、斜体与下划线', () => {
		assert.deepEqual(parseAnsi('\u001b[91;3;4mx\u001b[0m'), [
			{ text: 'x', style: { color: '#ff5555', fontStyle: 'italic', textDecoration: 'underline' } },
		]);
		assert.deepEqual(parseAnsi('\u001b[2mx\u001b[0m'), [{ text: 'x', style: { opacity: 0.7 } }]);
	});

	t.test('24 位真彩色转十六进制', () => {
		assert.deepEqual(parseAnsi('\u001b[38;2;10;20;30mx\u001b[0m'), [{ text: 'x', style: { color: '#0a141e' } }]);
	});
});
