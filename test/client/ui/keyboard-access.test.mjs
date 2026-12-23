/**
 * 行键盘交互与自建模态对话框焦点管理的测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import('jsdom');
const { handleRowKeyDown } = await import(pathToFileURL(join(root, 'src', 'client', 'ui', 'row-keys.ts')).href);
const { useModalFocus } = await import(pathToFileURL(join(root, 'src', 'client', 'ui', 'modal-focus.ts')).href);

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

test('模态对话框焦点：进入、Tab 循环、Escape 关闭、焦点归还', async () => {
	const dom = new JSDOM('<!doctype html><html><body><button id="opener">open</button><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) setGlobal(key, dom.window[key]);
	const React = (await import('react')).default;
	const { createRoot } = await import('react-dom/client');
	const opener = document.getElementById('opener');
	opener.focus();
	let closed = 0;
	/** 对话框测试组件。 */
	function Dialog() {
		const ref = useModalFocus(true, () => { closed += 1; });
		return React.createElement('div', { role: 'dialog', 'aria-modal': 'true', tabIndex: -1, ref, id: 'dialog' },
			React.createElement('button', { id: 'first' }, 'first'),
			React.createElement('button', { id: 'last' }, 'last'));
	}
	const reactRoot = createRoot(document.getElementById('root'));
	reactRoot.render(React.createElement(Dialog));
	await new Promise((resolve) => setTimeout(resolve, 30));
	try {
		const dialog = document.getElementById('dialog');
		assert.equal(document.activeElement, dialog, '打开后焦点落在对话框上');
		const first = document.getElementById('first');
		const last = document.getElementById('last');
		document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		assert.equal(document.activeElement, first, 'Tab 从对话框进入第一个控件');
		last.focus();
		document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		assert.equal(document.activeElement, first, '末尾 Tab 回到开头');
		document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
		assert.equal(document.activeElement, last, '开头 Shift+Tab 回到末尾');
		const menu = document.createElement('div');
		menu.setAttribute('role', 'menu');
		menu.innerHTML = '<button id="menu-item">item</button>';
		document.body.appendChild(menu);
		const menuItem = document.getElementById('menu-item');
		menuItem.focus();
		menuItem.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		assert.equal(closed, 0, '本地菜单打开时 Escape 不关闭设置');
		menu.remove();
		first.focus();
		document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		assert.equal(closed, 1, 'Escape 调用关闭');
	} finally {
		reactRoot.unmount();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(document.activeElement, opener, '卸载后焦点归还打开者');
		for (const [key, descriptor] of saved) {
			if (descriptor === undefined) delete globalThis[key];
			else Object.defineProperty(globalThis, key, descriptor);
		}
		dom.window.close();
	}
});
