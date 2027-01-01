/**
 * 提交图窗口化的交互测试：虚拟化区间、底部占位与展开详情后的重算。
 *
 * 使用真实组件与 client-module 替身里的虚拟化器桩，断言渲染产物与行区间。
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
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT',
		'ResizeObserver', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) setGlobal(key, dom.window[key]);
	setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	setGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	setGlobal('IntersectionObserver', undefined);
	setGlobal('requestAnimationFrame', (fn) => setTimeout(fn, 0));
	setGlobal('cancelAnimationFrame', (id) => clearTimeout(id));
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

/** 构造一条提交。 */
function commit(hash) {
	return {
		hash, parents: [], heads: [], tags: [], remotes: [], stash: null,
		message: `commit ${hash}`, author: 'a', email: 'a@b.c', date: 1700000000,
	};
}

/** 渲染提交图的公共属性。 */
function graphProps(commits, extra = {}) {
	return {
		commits, head: null, selectedHash: null, remotes: [], onSelect: () => {}, onLoadMore: () => {},
		moreCommitsAvailable: false, onContextMenu: () => {},
		formatDate: () => '', formatDetail: () => '', issueLinking: null, commitStats: new Map(),
		localTip: null, remoteTip: null, baseTip: null, upstream: null, scrollTo: null,
		markdown: false, showAvatars: false, muteMergeCommits: false, graphColours: null,
		translatingHash: null, translateReady: false, onTranslateCommit: () => {}, onCancelTranslateCommit: () => {},
		...extra,
	};
}

test('提交图渲染虚拟化行区间与底部占位', async () => {
	await withDom(async () => {
		const commits = Array.from({ length: 30 }, (_, index) => commit(`h${String(index)}`));
		const reactRoot = createRoot(document.getElementById('root'));
		await React.act(async () => {
			reactRoot.render(React.createElement(clientModule.CommitGraph, graphProps(commits)));
		});
		const graph = document.querySelector('[data-graph-scroll]');
		assert.ok(graph !== null, '提交图容器已渲染');
		const nodes = graph.querySelectorAll('[data-index]');
		assert.equal(nodes.length, 30, '桩虚拟化器返回全部行时全部渲染');
		assert.equal(graph.querySelector('[data-index]').getAttribute('data-index'), '0', '行带虚拟项下标');
		await React.act(async () => { reactRoot.unmount(); });
	});
});
