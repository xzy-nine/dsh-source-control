/**
 * 差异正文渲染边界的测试：正文抛错时显示失败说明，重试后重新渲染。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadClientModule } from '../../helpers/client-module.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import('jsdom');
const React = (await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href)).default;
const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
const clientModule = await loadClientModule();

/** 一个带 React 所需全局的 JSDOM 环境。 */
async function withDom(run) {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) setGlobal(key, dom.window[key]);
	setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		return await run(dom);
	} finally {
		for (const [key, descriptor] of saved) {
			if (descriptor === undefined) delete globalThis[key];
			else Object.defineProperty(globalThis, key, descriptor);
		}
		dom.window.close();
	}
}

test('差异正文抛错时显示失败说明并可重试', async () => {
	await withDom(async () => {
		let fail = true;
		/** 首次渲染抛错的正文子组件。 */
		function Body() {
			if (fail) throw new Error('坏数据');
			return React.createElement('p', { 'data-ok': '' }, '正文已恢复');
		}
		const reactRoot = createRoot(document.getElementById('root'));
		await React.act(async () => {
			reactRoot.render(React.createElement(clientModule.DiffBodyBoundary, null, React.createElement(Body)));
		});
		const failed = document.querySelector('[data-sc-diff-failed]');
		assert.ok(failed !== null, '渲染失败时显示失败区');
		assert.equal(failed.getAttribute('role'), 'alert', '失败区为 alert');
		assert.ok(failed.textContent.includes('这段差异渲染失败'), '失败区包含失败说明');
		assert.ok(failed.textContent.includes('坏数据'), '失败区包含错误文本');
		const retry = failed.querySelector('button');
		assert.ok(retry !== null, '失败区提供重试按钮');
		assert.equal(retry.textContent, '重试', '重试按钮文案');
		fail = false;
		await React.act(async () => { retry.click(); });
		assert.equal(document.querySelector('[data-sc-diff-failed]'), null, '重试成功后失败区消失');
		assert.ok(document.querySelector('[data-ok]') !== null, '重试后正文重新渲染');
		await React.act(async () => { reactRoot.unmount(); });
	});
});
