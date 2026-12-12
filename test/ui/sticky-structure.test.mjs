/**
 * 变更树吸顶的渲染测试。
 *
 * 每层只有一个文件夹行、且行上直接显示从仓库根起的完整路径：吸顶时不再另插一行，
 * 未吸顶时也不会多出占位的行。这条行为由元素数量与文案决定，因此从构建产物挂载组件、
 * 按真实 DOM 断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const { JSDOM } = await import('jsdom');

/** 平台模块的测试替身。 */
async function platformModules() {
	const React = await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href);
	const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
	const reactDom = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'index.js')).href);
	const jsxRuntime = await import(pathToFileURL(join(root, 'node_modules', 'react', 'jsx-runtime.js')).href);
	const Stub = (props) => React.createElement('div', null, props?.children ?? null);
	const icon = () => React.createElement('span', null);
	const primitives = new Proxy({
		Button: (p) => React.createElement('button', { onClick: p.onClick, disabled: p.disabled }, p.children),
		Tooltip: (p) => React.createElement('span', null, p.children),
		PathLabel: Stub, FileTypeIcon: Stub, writeClipboard: async () => true, Menu: Stub, Checkbox: Stub,
	}, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' && /^Icon/.test(k) ? icon : Stub) });
	return {
		react: React, 'react/jsx-runtime': jsxRuntime, 'react-dom': reactDom,
		'react-dom/client': { createRoot },
		'@deepseek-ai/dsh-client-ui-primitives/client': primitives,
		'@deepseek-ai/dsh-client-store': { defineStore: () => ({}), createSnapshotStore: (v) => ({ getSnapshot: () => v, set: () => {}, subscribe: () => () => {} }) },
		zod: await import(pathToFileURL(join(root, 'node_modules', 'zod', 'index.js')).href),
	};
}

/** 从构建产物实例化本插件的浏览器半边。 */
async function loadClientModule() {
	const bundle = readFileSync(join(root, 'lib', 'client.js'), 'utf8');
	const regs = [];
	globalThis.window = { __ModuleLoader__: { load: (r) => { regs.push(r); } } };
	try { new Function(bundle)(); } finally { delete globalThis.window; }
	const registration = regs.find((r) => r.id === 'dsh-source-control');
	assert.ok(registration !== undefined, 'lib/client.js 必须注册本插件');
	const platform = await platformModules();
	const require = (spec) => {
		if (!(spec in platform)) throw new Error(`测试的平台模块表缺少 ${spec}`);
		return platform[spec];
	};
	require.async = async (s) => require(s);
	require.asset = (reference) => reference;
	return registration.factory(require);
}

const clientModule = await loadClientModule();
const changesStyles = clientModule.changesStyles;

/** 一个 JSDOM 环境，带 React 需要的全局。 */
async function withDom(run) {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle',
		'requestAnimationFrame', 'cancelAnimationFrame', 'IntersectionObserver', 'ResizeObserver'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) setGlobal(key, dom.window[key]);
	setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	setGlobal('requestAnimationFrame', (fn) => setTimeout(fn, 0));
	setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
	setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	setGlobal('IntersectionObserver', undefined);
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

/** 装一棵变更树并返回容器。 */
async function mountTree(entries) {
	const React = await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href);
	const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
	const { changeRowsOf, nestedRowsOf, changeTreeNodes } = clientModule;
	const reactRoot = createRoot(document.getElementById('root'));
	reactRoot.render(React.createElement('div', null,
		...changeTreeNodes(nestedRowsOf(changeRowsOf(entries, new Set())), () => ({ onClick: () => {}, children: [] }))));
	await new Promise((resolve) => setTimeout(resolve, 50));
	return document.getElementById('root');
}

test('每层只有一个文件夹行，不额外插入吸顶占位行', async () => {
	await withDom(async () => {
		const container = await mountTree([{ path: 'src/client/a.ts' }, { path: 'test/b.mjs' }]);
		const subtrees = [...container.querySelectorAll('[data-change-folder]')];
		assert.equal(subtrees.length, 2, '两棵顶层子树');
		for (const box of subtrees) {
			// 子树自接的孩子只有文件夹行与它的子行，没有多出来的路径条。
			const row = box.children[0];
			assert.ok(row.className.includes(changesStyles.folder), `${box.dataset.changeFolder} 首项应为文件夹行`);
			assert.equal(box.children.length, 2, '文件夹行 + 子内容，没有第三行');
		}
	});
});

test('文件夹行常态显示自身名字，吸顶那一段是同一条完整路径', async () => {
	await withDom(async () => {
		const container = await mountTree([{ path: 'src/client/a.ts' }, { path: 'test/b.mjs' }]);
		const rows = [...container.querySelectorAll(`.${changesStyles.stickyFolder}`)];
		const names = rows.map((row) => row.querySelector(`.${changesStyles.folderName}`).textContent);
		// 层次已由缩进表达，常态再重复完整路径只是噪声。
		assert.deepEqual(names.sort(), ['src/client', 'test'], '常态显示行自身的名字');
		const sticky = rows.map((row) => row.querySelector(`.${changesStyles.folderStickyName}`).textContent);
		// 吸顶时上游各级被压到该行上方，只有完整路径读得出它在哪里。
		assert.deepEqual(sticky.sort(), ['src/client/', 'test/'], '吸顶改用带尾斜杠的完整路径');
	});
});
