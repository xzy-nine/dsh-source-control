/**
 * 规范设置页：只注册 plugins.bundle.config；无仓库上下文时隐藏仓库页签并落在全局设置。
 */
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { serial } from '../../harness.mjs';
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

/** 经客户端入口安装构建产物里的真实注册逻辑；options 可注入 remote 替身。 */
function registerInto(slots, options = {}) {
	const disposers = [];
	clientModule.apply({
		effect(run) { const dispose = run(); if (typeof dispose === 'function') disposers.push(dispose); },
		inject(_deps, callback) {
			const scope = {
				get(name) {
					if (name === 'remote') return options.remote;
					if (name === 'remote:sourceControl') return options.namespace;
					return undefined;
				},
				effect(run) { const dispose = run(); if (typeof dispose === 'function') disposers.push(dispose); },
			};
			callback(scope);
		},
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

serial('规范设置页', async (t) => {
	await t.test('只注册组合包设置页，卸载一并撤销', () => {
		const slots = fakeSlots();
		const dispose = registerInto(slots);
		const bundle = slots.entries.find((e) => e.meta.name === 'plugins.bundle.config' && e.meta.key === 'dsh-source-control');
		assert.ok(bundle !== undefined, 'plugins.bundle.config 按组合包名 dsh-source-control 认领');
		assert.equal(typeof bundle.component, 'function');
		assert.equal(slots.entries.some((e) => e.meta.name === 'settings.section' || e.meta.name === 'settings.section.icon'), false, '不注册 settings.section 与图标');
		dispose();
		assert.equal(slots.entries.some((e) => e.meta.name === 'plugins.bundle.config'), false, '卸载时撤销注册');
	});

	await t.test('组合包设置页组件：无 close prop 也渲染全局设置且无仓库页签', async () => {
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

	await t.test('页签项随仓库上下文显示或隐藏「仓库设置」', () => {
		const withRepo = clientModule.settingsTabItems(true).map((tab) => tab.value);
		const withoutRepo = clientModule.settingsTabItems(false).map((tab) => tab.value);
		assert.deepEqual(withRepo, ['repo', 'global', 'feedback', 'debug'], '有仓库上下文时仓库页签照常显示');
		assert.deepEqual(withoutRepo, ['global', 'feedback', 'debug'], '无仓库上下文时隐藏仓库页签');
	});

	await t.test('无仓库上下文：规范设置页默认落在全局设置，展示全局、反馈、调试三个页签', async () => {
		const slots = fakeSlots();
		const dispose = registerInto(slots);
		const entry = slots.entries.find((e) => e.meta.name === 'plugins.bundle.config' && e.meta.key === 'dsh-source-control');
		await withDom(async () => {
			try {
				const container = document.getElementById('root');
				const reactRoot = createDomRoot(container);
				await React.act(async () => {
					reactRoot.render(React.createElement(entry.component, { view: 'page' }));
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

	await t.test('无仓库上下文：全局设置读取 Git 全局身份，不发送仓库路径', async () => {
		const calls = [];
		const slots = fakeSlots();
		const namespace = new Proxy({}, {
			get(_target, prop) {
				if (prop === 'then' || typeof prop !== 'string') return undefined;
				return async (request) => {
					const command = prop;
					calls.push({ command, ...request });
					if (command === 'loadConfig') {
						return {
							ok: true,
							value: {
								command, error: null,
								config: {
									branches: {}, diffTool: null, guiDiffTool: null, pushDefault: null, remotes: [],
									user: {
										name: { local: null, global: 'GlobalUser' },
										email: { local: null, global: 'global@example.com' },
									},
								},
							},
						};
					}
					if (command === 'readState') return { ok: true, value: { command, settings: null, layout: null, refFilters: {}, workspaces: {} } };
					return { ok: true, value: { command, error: null } };
				};
			},
		});
		const dispose = registerInto(slots, { remote: { $mount: async () => () => {}, sourceControl: namespace } });
		const entry = slots.entries.find((e) => e.meta.name === 'plugins.bundle.config' && e.meta.key === 'dsh-source-control');
		try {
			await withDom(async () => {
				const container = document.getElementById('root');
				const reactRoot = createDomRoot(container);
				try {
					await React.act(async () => {
						reactRoot.render(React.createElement(entry.component, { view: 'page' }));
					});
					const deadline = Date.now() + 2000;
					while (Date.now() < deadline && calls.filter((call) => call.command === 'loadConfig').length === 0) {
						await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
					}
					await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
					assert.ok((container.textContent ?? '').includes('GlobalUser'), '无仓库上下文仍显示全局用户名');
					const load = calls.find((call) => call.command === 'loadConfig');
					assert.ok(load !== undefined, '调用 loadConfig 读取全局配置');
					assert.equal(load.repo, '', '全局读取不携带仓库路径');
					assert.equal(load.remotes.length, 0);
				} finally {
					await React.act(async () => { reactRoot.unmount(); });
				}
			});
		} finally {
			dispose();
		}
	});
});
