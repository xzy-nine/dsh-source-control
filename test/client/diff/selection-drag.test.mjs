/**
 * 拖动选区的交互测试：按下 → 划过若干行 → 松开，区间必须保持，不能塌回起始行。
 *
 * 这条用例守着一次真实回归：松开时若按起始行落定，拖动过程中的高亮正确、一松手区间
 * 就退回单行。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadClientModule } from '../../helpers/client-module.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import('jsdom');

const clientModule = await loadClientModule();
const adapter = clientModule.__forgeAdapter;

/** 一个 hunk 覆盖第 10 到 20 行，便于验证跨 hunk 的拖动。 */
const TEXT_DIFF = {
	path: 'src/app.ts',
	oldText: 'a\nb\nc\nd\n',
	newText: 'a\nb\nc\nd\ne\nf\ng\n',
	binary: false,
	hunks: [{
		oldStart: 10, oldLines: 4, newStart: 10, newLines: 7,
		lines: [' a', ' b', ' c', '-d', '+d2', '+e', '+f', '+g'],
	}],
};

/**
 * 装一个差异视图，并把手势需要的全局与指针事件工具一并给出。
 *
 * @returns 视图、行元素、拖拽函数与清理函数。
 */
async function mountDiff() {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle',
		'requestAnimationFrame', 'cancelAnimationFrame', 'IntersectionObserver', 'PointerEvent', 'MouseEvent', 'Event'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const setGlobal = (key, value) => {
		Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	};
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'PointerEvent', 'MouseEvent', 'Event']) {
		setGlobal(key, dom.window[key]);
	}
	setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	/** 待执行的重绘回调：由 frame() 显式刷新，不等真实定时器。 */
	const frames = new Map();
	let nextFrameId = 1;
	setGlobal('requestAnimationFrame', (fn) => {
		const id = nextFrameId++;
		frames.set(id, fn);
		return id;
	});
	setGlobal('cancelAnimationFrame', (id) => { frames.delete(id); });
	/** 执行当前排队的重绘回调并让出一轮事件循环。 */
	const frame = async () => {
		const pending = [...frames.entries()];
		frames.clear();
		for (const [, fn] of pending) fn(performance.now());
		await new Promise((resolve) => setImmediate(resolve));
	};
	setGlobal('IntersectionObserver', undefined);

	const React = await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href);
	const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
	const reactRoot = createRoot(document.getElementById('root'));
	reactRoot.render(React.createElement(adapter.ForgeDiffView, {
		path: 'src/app.ts',
		content: TEXT_DIFF,
		scope: { kind: 'worktree', staged: false },
		wrap: true,
		state: { expanded: true, revealed: false, open: new Map() },
		setState: () => {},
		reach: adapter.createSectionReach(),
		addToInput: () => true,
	}));
	// 等行真正落到 DOM：观察器回执到绘制之间还有若干渲染轮次，固定延时在慢机器上会偶发偏早。
	// 并排布局画的是配对行，因此这里等配对行而不是统一行。
	const ROW = '[data-diff-pair], [data-diff-line]';
	for (let round = 0; round < 200 && document.querySelector(ROW) === null; round += 1) {
		await frame();
	}
	if (document.querySelector(ROW) === null) throw new Error('等待超时：差异行');
	/**
	 * 从一行的行号按下、划过另一行、松开。
	 *
	 * 起手位置必须是行号列：正文区的按下留给浏览器做文本选区与复制，不进入行选区。
	 *
	 * @param from - 起始行元素。
	 * @param to - 结束行元素。
	 */
	const drag = async (from, to) => {
		const gutter = from.querySelector('[data-review-code]')?.previousElementSibling ?? from;
		gutter.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, pointerId: 1 }));
		await frame();
		to.dispatchEvent(new dom.window.PointerEvent('pointerover', { bubbles: true, buttons: 1, pointerId: 1 }));
		await frame();
		window.dispatchEvent(new dom.window.PointerEvent('pointerup', { bubbles: true, buttons: 0, pointerId: 1 }));
		await frame();
		await frame();
	};
	const dispose = async () => {
		await reactRoot.unmount();
		await new Promise((resolve) => setImmediate(resolve));
		for (const [key, descriptor] of saved) {
			if (descriptor === undefined) delete globalThis[key];
			else Object.defineProperty(globalThis, key, descriptor);
		}
		dom.window.close();
	};
	const found = [...document.querySelectorAll(ROW)];
	/*
	 * jsdom 不做布局，所有 getBoundingClientRect 都是 0；避让要判断上下两侧够不够空间，
	 * 全 0 会让它按规则翻侧。这里按真实排布给出几何：视口 800 高，外层从 300 起
	 * （真实面板里内容不会贴着视口顶），每行 22 高、行间不重叠。
	 */
	const HOST_TOP = 300;
	const hostElement = document.querySelector('[data-sc-host]');
	const hostBox = {
		left: 100, top: HOST_TOP, width: 600,
		height: found.length * 22, right: 700, bottom: HOST_TOP + found.length * 22,
	};
	hostElement.getBoundingClientRect = () => hostBox;
	for (const [index, row] of found.entries()) {
		const top = HOST_TOP + index * 22;
		const box = { left: 100, top, width: 600, height: 22, right: 700, bottom: top + 22 };
		row.getBoundingClientRect = () => box;
	}
	return { dom, rows: found, drag, dispose, frame };
}

test('松开鼠标后区间保持，不塌回起始行', async () => {
	const { dom, rows, drag, dispose, frame } = await mountDiff();
	try {
		assert.ok(rows.length >= 3, `行应已绘制，实际 ${rows.length}`);
		const [first, , third] = rows;

		// 起手落在行号列：正文区的按下交给浏览器的原生文本选区。
		const gutter = first.querySelector('[data-review-code]')?.previousElementSibling ?? first;
		gutter.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, pointerId: 1 }));
		await frame();
		third.dispatchEvent(new dom.window.PointerEvent('pointerover', { bubbles: true, buttons: 1, pointerId: 1 }));
		await frame();
		// 拖动过程中应有多行高亮，但不应出现按钮——按钮只在松手后出现。
		assert.equal(document.querySelectorAll('[data-sc-range]').length, 3, '拖动中应选中三行');
		assert.equal(document.querySelector('[data-sc-add-to-input]'), null, '拖动中不应显示按钮');
		window.dispatchEvent(new dom.window.PointerEvent('pointerup', { bubbles: true, buttons: 0, pointerId: 1 }));
		await frame();
		await frame();

		// 松开后区间必须保持三行，而不是退回一行。
		assert.equal(document.querySelectorAll('[data-sc-range]').length, 3, '松开后区间应保持三行');

		// 浮层里只有一个「加入对话」按钮，不带任何输入框。
		const action = document.querySelector('[data-sc-action]');
		assert.ok(action !== null, '应浮出操作层');
		assert.ok(action.querySelector('[data-sc-add-to-input]') !== null, '浮层内应有「加入对话」按钮');
		assert.equal(action.querySelector('textarea'), null, '不再有评论输入框');

		assert.equal(action.style.top === '', false, '悬浮位置应已量出并写入');
		// 向下拖：指针停在选区下方，按钮浮在选区上缘。
		const side = action.getAttribute('data-sc-side');
		assert.equal(side, 'above', '向下拖时按钮应浮在选区上方，实际 ' + side + ' top=' + action.style.top);
	} finally {
		await dispose();
	}
});

test('向上拖动时按钮浮在选区下方', async () => {
	const { dom, rows, drag, dispose } = await mountDiff();
	try {
		assert.ok(rows.length >= 3, `行应已绘制，实际 ${rows.length}`);
		// 从第三行向上拖到第一行：指针停在选区上方。
		await drag(rows[2], rows[0]);
		assert.equal(document.querySelectorAll('[data-sc-range]').length, 3, '向上拖也应选中三行');
		const action = document.querySelector('[data-sc-action]');
		assert.ok(action !== null, '应浮出操作层');
		assert.equal(action.getAttribute('data-sc-side'), 'below', '向上拖时按钮应浮在选区下方');
		assert.equal(action.style.top === '', false, 'fixed 定位下位置由适配层算好后写入');
	} finally {
		await dispose();
	}
});