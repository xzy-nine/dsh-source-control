/**
 * 行键盘交互与模态弹层接入的测试。
*/
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadClientModule, modalLayerCalls } from '../../helpers/client-module.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import('jsdom');
const { handleRowKeyDown } = await artifactOf('src/client/ui/row-keys');
const React = (await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href)).default;
const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
const clientModule = await loadClientModule();

/** 与默认设置同形的测试设置对象，覆盖 Settings 的全部字段。 */
const SETTINGS = {
	commitOrdering: 'topo', dateFormat: { type: 0, iso: false }, showStashes: true, showTags: true,
	showRemoteBranches: true, onlyFollowFirstParent: false, includeCommitsMentionedByReflogs: false,
	issueLinkingConfig: null, markdown: true, muteMergeCommits: false, fetchAndPrune: false,
	fetchAndPruneTags: false, autoRefresh: true, autoFetch: true, autoFetchPeriod: 1800,
	pollIdleSeconds: 60, cleanupSeconds: 3600, onRepoLoadScrollToHead: false, showAvatars: true,
	diffWrap: true, graphColours: null, aiCommitRules: '',
};

/** 一个记录默认行为是否被阻止的键盘事件。 */
function keyEvent(key, extra = {}) {
	const target = extra.target ?? { closest: () => null };
	return {
		key, shiftKey: false, target, currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 22 }) },
		prevented: false, preventDefault() { this.prevented = true; }, ...extra,
	};
}

test('行键盘交互：Enter、Space、菜单键与左右方向键', () => {
	let activated = 0;
	let toggled = 0;
	let menuAt = null;
	const run = (event, options) => handleRowKeyDown(event, {
		onActivate: () => { activated += 1; },
		onContextMenu: (menuEvent) => { menuAt = menuEvent; },
		expanded: false,
		onToggle: () => { toggled += 1; },
		...options,
	});
	const enter = keyEvent('Enter');
	run(enter);
	assert.equal(activated, 1);
	assert.equal(enter.prevented, true);
	run(keyEvent(' '));
	assert.equal(activated, 2);
	run(keyEvent('ArrowRight'));
	assert.equal(toggled, 1);
	run(keyEvent('ArrowLeft'), { expanded: true });
	assert.equal(toggled, 2);
	run(keyEvent('ArrowLeft'), { expanded: false });
	assert.equal(toggled, 2, '已折叠时不重复切换');
	run(keyEvent('ContextMenu'));
	assert.ok(menuAt !== null && typeof menuAt.clientX === 'number' && typeof menuAt.clientY === 'number');
	run(keyEvent('F10', { shiftKey: true }));
	assert.ok(menuAt !== null);
	run(keyEvent('Enter', { target: { closest: (selector) => selector.includes('button') ? {} : null } }));
	assert.equal(activated, 2, '行内按钮的 Enter 不激活整行');
});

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

/** 在 JSDOM 中挂载一个元素并返回卸载函数。 */
async function mount(element) {
	const reactRoot = createRoot(document.getElementById('root'));
	await React.act(async () => { reactRoot.render(element); });
	return async () => { await React.act(async () => { reactRoot.unmount(); }); };
}

test('模态弹层：三个弹窗挂载时调用 useModalLayer 并传入 active 与 onClose', async () => {
	await withDom(async () => {
		let closed = 0;
		const onClose = () => { closed += 1; };

		modalLayerCalls.length = 0;
		let unmount = await mount(React.createElement(clientModule.CancelDialog, {
			busy: [{ repo: 'r', scope: 'read', cancelKey: 'k1', label: '读取' }],
			onCancel: () => {},
			onClose,
		}));
		const cancelCall = modalLayerCalls.at(-1);
		assert.ok(cancelCall !== undefined, 'CancelDialog 必须调用 useModalLayer');
		assert.equal(cancelCall.open, true, '有阻塞项时 active 为 true');
		assert.equal(cancelCall.onClose, onClose, 'onClose 原样传入');
		assert.ok(document.querySelector('dialog[aria-modal="true"]') !== null, '保留 dialog 与 aria-modal 标记');
		await unmount();

		modalLayerCalls.length = 0;
		unmount = await mount(React.createElement(clientModule.CancelDialog, { busy: [], onCancel: () => {}, onClose }));
		assert.equal(modalLayerCalls.at(-1)?.open, false, '无阻塞项时 active 为 false');
		await unmount();

		modalLayerCalls.length = 0;
		unmount = await mount(React.createElement(clientModule.RefFilterDialog, {
			refs: [{ id: 'r1', type: 'branch', name: 'main', hash: 'abc1234' }],
			selected: new Set(['r1']), search: '', onSearch: () => {}, onToggle: () => {},
			onSelectAll: () => {}, allChecked: true, autoChecked: true, onToggleAuto: () => {}, onClose,
		}));
		const filterCall = modalLayerCalls.at(-1);
		assert.ok(filterCall !== undefined, 'RefFilterDialog 必须调用 useModalLayer');
		assert.equal(filterCall.open, true, '引用筛选弹窗 active 为 true');
		assert.equal(filterCall.onClose, onClose, 'onClose 原样传入');
		assert.ok(document.querySelector('[role="dialog"][aria-modal="true"]') !== null, '保留 role=dialog 与 aria-modal');
		await unmount();

		modalLayerCalls.length = 0;
		unmount = await mount(React.createElement(clientModule.SettingsPanel, {
			open: true, onClose, settings: SETTINGS, onChange: () => {},
			remotes: [], onDeleteRemote: () => {}, userDetails: null,
			onEditUserDetails: () => {}, onDeleteUserDetails: () => {},
		}));
		const settingsCall = modalLayerCalls.at(-1);
		assert.ok(settingsCall !== undefined, 'SettingsPanel 必须调用 useModalLayer');
		assert.equal(settingsCall.open, true, '设置弹窗 active 跟随 open');
		assert.equal(settingsCall.onClose, onClose, 'onClose 原样传入');
		assert.ok(document.querySelector('[role="dialog"][aria-modal="true"]') !== null, '保留 role=dialog 与 aria-modal');
		await unmount();
		assert.equal(closed, 0, 'onClose 只作为回调传入，挂载阶段不触发');
	});
});
