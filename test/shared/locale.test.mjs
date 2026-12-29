/**
 * 语言包一致性：中英键集合一致、占位符一致、英文不含 CJK、meta 简介为单行纯文本。
 *
 * 文案规范见 Docs/实现/工作约定.md「界面文案」。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parallel } from '../harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

function locale(name) {
	return JSON.parse(readFileSync(join(root, 'locale', name + '.json'), 'utf8'));
}

function placeholdersOf(text) {
	return [...text.matchAll(/\{__(p\d+)__\}/g)].map((match) => match[1]).sort().join(',');
}

parallel('语言包一致性', (t) => {
	t.test('中英键集合完全一致', () => {
		const zh = locale('zh').messages;
		const en = locale('en').messages;
		assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), 'en 与 zh 消息键应一一对应');
	});

	t.test('每条文案占位符一致且非空', () => {
		const zh = locale('zh').messages;
		const en = locale('en').messages;
		for (const key of Object.keys(zh)) {
			assert.ok(typeof zh[key] === 'string' && zh[key].trim() !== '', `zh 文案为空：${key}`);
			assert.ok(typeof en[key] === 'string' && en[key].trim() !== '', `en 文案为空：${key}`);
			assert.equal(placeholdersOf(en[key]), placeholdersOf(key), `占位符不一致：${key}`);
		}
	});

	t.test('英文文案不含 CJK 字符', () => {
		const en = locale('en').messages;
		for (const [key, value] of Object.entries(en)) {
			assert.equal(/[\u4e00-\u9fff]/.test(value), false, `英文文案含中文：${key} => ${value}`);
		}
	});

	t.test('meta 简介为单行纯文本', () => {
		for (const name of ['zh', 'en']) {
			const { title, description } = locale(name).meta;
			assert.ok(typeof title === 'string' && title.trim() !== '', `${name} 缺少标题`);
			assert.ok(typeof description === 'string' && description.length > 0 && description.length <= 160, `${name} 简介应为单句`);
			assert.equal(/[\r\n]/.test(description), false, `${name} 简介不应换行`);
			assert.equal(/<[^>]+>/.test(description), false, `${name} 简介不应含标记`);
		}
	});
});
