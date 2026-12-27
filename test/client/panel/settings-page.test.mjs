/**
 * 规范设置页：注册 settings.section 条目与图标；无仓库上下文时隐藏仓库页签并落在全局设置。
 */
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { parallel } from '../../harness.mjs';
import { loadClientModule } from '../../helpers/client-module.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const { JSDOM } = await import(pathToFileURL(join(root, 'node_modules', 'jsdom', 'lib', 'api.js')).href);
const { createRoot: createDomRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
const clientModule = await loadClientModule();

/** 收集注册项与注入清理的席位替身。 */
function fakeSlots() {
	const entries = [];
	return {
		entries,
		inject(_name, register) { return register(); },
		register(meta, component) {
			entries.push({ meta, component });
			return () => { const at = entries.findIndex((e) => e.meta === meta); if (at >= 0) entries.splice(at, 1); };
		},
	};
}

/** 经客户端入口安装构建产物里的真实注册逻辑。 */
function registerInto(slots) {
	const disposers = [];
	clientModule.apply({
		effect(run) { const dispose = run(); if (typeof dispose === 'function') disposers.push(dispose); },
		inject() {},
		get() { return undefined; },
		slots,
	});
	return () => { for (const dispose of disposers.reverse()) dispose(); };
}

/** 一个带必要全局的 JSDOM 环境。 */
async function withDom(run) {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', 'Blob'];
	const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	const set = (key, value) => { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
	for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node']) set(key, dom.window[key]);
	set('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
	set('IS_REACT_ACT_ENVIRONMENT', true);
	set('Blob', dom.window.Blob);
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

parallel('规范设置页', (t) => {
	t.test('注册组合包设置页、settings.section 条目与图标，卸载一并撤销', () => {
		const slots = fakeSlots();
		const dispose = registerInto(slots);
		const bundle = slots.entries.find((e) => e.meta.name === 'plugins.bundle.config' && e.meta.key === 'dsh-source-control');
		assert.ok(bundle !== undefined, 'plugins.bundle.config 按组合包名 dsh-source-control 认领');
		assert.equal(typeof bundle.component, 'function');
		const section = slots.entries.find((e) => e.meta.name === 'settings.section' && e.meta.id === 'source-control');
		assert.ok(section !== undefined, 'settings.section 条目 id 为 source-control');
		assert.equal(typeof section.meta.label, 'function');
		assert.equal(section.meta.label(), '源代码管理', 'label 可翻译');
		assert.equal(typeof section.component, 'function');
		assert.ok(slots.entries.some((e) => e.meta.name === 'settings.section.icon' && e.meta.id === 'source-control'), '图标 id 与设置页一致');
		dispose();
		assert.equal(slots.entries.some((e) => e.meta.name === 'plugins.bundle.config' || e.meta.name === 'settings.section' || e.meta.name === 'settings.section.icon'), false, '卸载时撤销全部注册');
	});

	t.test('组合包设置页组件：无 close prop 也渲染全局设置且无仓库页签', async () => {
		const slots = fakeSlots();
		const dispose = registerInto(slots);
		const bundle = slots.entries.find((e) => e.meta.name === 'plugins.bundle.config');
		await withDom(async () => {
			try {
				const container = document.getElementById('root');
				const reactRoot = createDomRoot(container);
				await React.act(async () => {
					reactRoot.render(React.createElement(bundle.component, { view: 'page' }));
				});
				const text = container.textContent ?? '';
				assert.ok(text.includes('源代码管理'), '渲染规范设置页标题');
				assert.ok(text.includes('全局设置'), '默认落在全局设置');
				assert.equal(text.includes('仓库设置'), false, '无仓库上下文不显示仓库设置页签');
				await React.act(async () => { reactRoot.unmount(); });
			} finally {
				dispose();
			}
		});
	});

	t.test('页签项随仓库上下文显示或隐藏「仓库设置」', () => {
		const withRepo = clientModule.settingsTabItems(true).map((tab) => tab.value);
		const withoutRepo = clientModule.settingsTabItems(false).map((tab) => tab.value);
		assert.deepEqual(withRepo, ['repo', 'global', 'feedback', 'debug'], '有仓库上下文时仓库页签照常显示');
		assert.deepEqual(withoutRepo, ['global', 'feedback', 'debug'], '无仓库上下文时隐藏仓库页签');
	});

	t.test('无仓库上下文：规范设置页默认落在全局设置，展示全局、反馈、调试三个页签', async () => {
		const slots = fakeSlots();
		const dispose = registerInto(slots);
		const entry = slots.entries.find((e) => e.meta.name === 'settings.section' && e.meta.id === 'source-control');
		await withDom(async () => {
			try {
				const container = document.getElementById('root');
				const reactRoot = createDomRoot(container);
				await React.act(async () => {
					reactRoot.render(React.createElement(entry.component, { id: 'source-control', close() {} }));
				});
				const tabLabels = [...container.querySelectorAll('[role="tab"], button')].map((el) => el.textContent ?? '');
				assert.ok(tabLabels.some((label) => label.includes('全局设置')), '显示全局设置页签');
				assert.ok(tabLabels.some((label) => label.includes('反馈')), '显示反馈页签');
				assert.ok(tabLabels.some((label) => label.includes('调试信息')), '显示调试信息页签');
				assert.equal(tabLabels.some((label) => label.includes('仓库设置')), false, '无仓库上下文时不显示仓库设置页签');
				const panel = container.querySelector('[role="tabpanel"]');
				assert.equal(panel?.id, 'ggg-set-panel-global', '默认落在全局设置面板');
				assert.ok(container.outerHTML.includes('常规') || container.outerHTML.includes('AI 提交信息'), '全局设置内容已渲染');
				await React.act(async () => { reactRoot.unmount(); });
			} finally {
				dispose();
			}
		});
	});
});
