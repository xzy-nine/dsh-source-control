/**
 * 变更树吸顶的行为测试。
 *
 * 文件夹行常态只显示自身名字，吸顶时改显示从仓库根起的完整路径；每层只有一个文件夹行，不另插吸顶占位行。
 * 用例挂载真实组件并安装构建产物里的样式，经吸顶逻辑的公开入口驱动状态，按可访问性属性定位行、
 * 按计算样式下的可见文字断言，不引用内部类名与行内分段结构。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadClientModule } from '../../helpers/client-module.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import('jsdom');
const React = (await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href));
const { createRoot } = (await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href));
const { watchStuckFolders, ROW_HEIGHT } = await artifactOf('src/client/shared/use-stuck-folders');
const { act } = React;

const clientModule = await loadClientModule();

/** 带嵌套目录的条目：`src/client` 与 `src/server` 的行名与完整路径不同。 */
const ENTRIES = [
	{ path: 'src/client/a.ts' },
	{ path: 'src/server/b.ts' },
	{ path: 'test/c.mjs' },
];

/** 一个 JSDOM 环境，带 React 需要的全局。 */
async function withDom(run) {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle',
		'requestAnimationFrame', 'cancelAnimationFrame', 'IntersectionObserver', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) setGlobal(key, dom.window[key]);
	setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	setGlobal('requestAnimationFrame', (fn) => setTimeout(fn, 0));
	setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
	setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	setGlobal('IntersectionObserver', undefined);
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

/** 装一棵变更树并返回容器与卸载函数；挂载包在 act 里，等待提交落地而不是固定毫秒。 */
async function mountTree(entries) {
	const { changeRowsOf, nestedRowsOf, changeTreeNodes } = clientModule;
	const reactRoot = createRoot(document.getElementById('root'));
	await act(async () => {
		reactRoot.render(React.createElement('div', null,
			...changeTreeNodes(nestedRowsOf(changeRowsOf(entries, new Set())), () => ({ onClick: () => {}, children: [] }))));
	});
	return {
		container: document.getElementById('root'),
		async unmount() { await act(async () => { reactRoot.unmount(); }); },
	};
}

/** 经客户端入口安装构建产物里的真实样式，返回移除函数。 */
function installStyles() {
	const disposers = [];
	clientModule.apply({
		effect(run) {
			const dispose = run();
			if (typeof dispose === 'function') disposers.push(dispose);
		},
		inject() {},
	});
	return () => {
		for (const dispose of disposers.reverse()) dispose();
	};
}

/** 树中可交互的行：文件夹行与文件行。 */
function rowsOf(container) {
	return [...container.querySelectorAll('[role="button"], button, a[href]')];
}

/** 文件夹行带展开态，文件行不带。 */
function folderRowsOf(container) {
	return rowsOf(container).filter((row) => row.hasAttribute('aria-expanded'));
}

/** 按计算样式取元素当前可见的文字：display:none 的子树不计入。 */
function visibleText(element, view) {
	if (view.getComputedStyle(element).display === 'none') return '';
	let text = '';
	for (const node of element.childNodes) {
		if (node.nodeType === 3) text += node.textContent;
		else if (node.nodeType === 1) text += visibleText(node, view);
	}
	return text;
}

/** 写死一个元素的布局矩形；jsdom 不做布局，吸顶判定依赖这些几何值。 */
function stubRect(element, top, bottom) {
	const rect = { left: 0, top, bottom, right: 600, width: 600, height: bottom - top };
	element.getBoundingClientRect = () => rect;
}

/** 按给定几何摆放各行及其子树；键是文件夹行的完整路径，值是行顶边与所属子树底边。 */
function placeRows(container, geometry) {
	stubRect(container, 0, 600);
	for (const row of folderRowsOf(container)) {
		const box = geometry[row.title];
		assert.ok(box !== undefined, `缺少 ${row.title} 的布局`);
		stubRect(row, box.top, box.top + ROW_HEIGHT);
		stubRect(row.parentElement, box.top, box.bottom);
	}
}

test('每层只有一个文件夹行，不额外插入吸顶占位行', async () => {
	await withDom(async () => {
		const { container, unmount } = await mountTree(ENTRIES);
		try {
			assert.deepEqual(rowsOf(container).map((row) => row.title).sort(), [
				'src', 'src/client', 'src/server', 'src/client/a.ts', 'src/server/b.ts', 'test', 'test/c.mjs',
			].sort(), '每个文件夹与文件各占一行，没有额外的吸顶占位行');
			assert.deepEqual(folderRowsOf(container).map((row) => row.title).sort(),
				['src', 'src/client', 'src/server', 'test'], '每层文件夹行各出现一次');
		} finally {
			await unmount();
		}
	});
});

test('文件夹行常态显示自身名字，吸顶时显示从仓库根起的完整路径', async () => {
	await withDom(async (dom) => {
		const disposeStyles = installStyles();
		const { container, unmount } = await mountTree(ENTRIES);
		let unwatch;
		try {
			const labels = () => Object.fromEntries(folderRowsOf(container).map((row) => [row.title, visibleText(row, dom.window)]));
			placeRows(container, {
				src: { top: 100, bottom: 600 },
				'src/client': { top: 122, bottom: 300 },
				'src/server': { top: 322, bottom: 500 },
				test: { top: 522, bottom: 600 },
			});
			unwatch = watchStuckFolders(container, ROW_HEIGHT);
			assert.deepEqual(labels(), {
				src: 'src2',
				'src/client': 'client1',
				'src/server': 'server1',
				test: 'test1',
			}, '未吸顶时每行只显示自身名字');

			placeRows(container, {
				src: { top: 0, bottom: 600 },
				'src/client': { top: 0, bottom: 180 },
				'src/server': { top: 220, bottom: 400 },
				test: { top: 500, bottom: 600 },
			});
			container.dispatchEvent(new dom.window.Event('scroll'));
			assert.deepEqual(labels(), {
				src: 'src2',
				'src/client': 'src/client/1',
				'src/server': 'server1',
				test: 'test1',
			}, '吸顶的深层行显示从仓库根起的完整路径');

			placeRows(container, {
				src: { top: 0, bottom: 600 },
				'src/client': { top: 120, bottom: 300 },
				'src/server': { top: 322, bottom: 500 },
				test: { top: 522, bottom: 600 },
			});
			container.dispatchEvent(new dom.window.Event('scroll'));
			assert.deepEqual(labels(), {
				src: 'src/2',
				'src/client': 'client1',
				'src/server': 'server1',
				test: 'test1',
			}, '吸顶切到浅层行时只该行改显示完整路径');
		} finally {
			unwatch?.();
			await unmount();
			disposeStyles();
		}
	});
});
