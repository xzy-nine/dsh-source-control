/**
 * 客户端产物冒烟：在模拟的浏览器环境与 ModuleLoader 下加载 lib/client.js，
 * 校验包络、外部模块请求与 apply 注册行为。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zodStub from 'zod';

/* 本文件的用例必须串行执行：用例逐个覆写浏览器全局并求值产物 */

/* jsdom 是 devDependencies 的固定依赖：装不上就让用例失败，不用 skip 掩盖。 */
const { JSDOM } = await import('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const bundlePath = join(root, 'lib', 'client.js');

/** 造一个最小的 React 替身：只记录 createElement 的调用。 */
function makeReact() {
	const created = [];
	const React = {
		createElement: (...args) => ({ __element: true, args, created: created.push(args) }),
		useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
		useEffect: () => {},
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn,
		useRef: (init) => ({ current: init ?? null }),
		// 真实 React 的 memo 返回组件；冒烟只关心调用形态，原样返回。
		memo: (component) => component,
		// 类组件只在错误边界上用到；冒烟只需要它可被继承。
		Component: class Component { constructor(props) { this.props = props; } setState() {} },
		Fragment: Symbol('Fragment'),
		createContext: (defaultValue) => ({ _currentValue: defaultValue, Provider: ({ children }) => children, Consumer: ({ children }) => children(defaultValue) }),
		useContext: (context) => context?._currentValue,
		useLayoutEffect: () => {},
		useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
		forwardRef: (render) => render,
	};
	return React;
}

/** 被 loadBundle 覆写的浏览器全局；每个用例结束后按原值还原。 */
const GLOBALS = ['window', 'document', 'sessionStorage', 'localStorage', 'navigator'];

/**
 * 记录浏览器全局的当前值，供用例结束后还原。
 *
 * 这些全局是进程级单例：不还原时，同进程后续用例看到的是上一个用例留下的桩。
 *
 * @returns 还原函数。
 */
function snapshotGlobals() {
	const saved = new Map();
	for (const name of GLOBALS) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	return () => {
		for (const [name, descriptor] of saved) {
			if (descriptor === undefined) delete globalThis[name];
			else Object.defineProperty(globalThis, name, descriptor);
		}
	};
}

/**
 * 在模拟环境里加载产物。
 *
 * @returns 记录到的外部模块请求与注册信息。
 */
function loadBundle() {
	const source = readFileSync(bundlePath, 'utf8');
	const requested = [];
	const registrations = [];
	let captured = null;
	const react = makeReact();
	const primitives = new Proxy({}, {
		get: (_target, name) => {
			if (name === '__esModule') return false;
			return function Stub() { return null; };
		},
	});
	/*
	 * 快照 store 的平台模块桩：产物只用到 createSnapshotStore，取快照与订阅按最小面给出。
	 * 每个 store 是一个持有当前值的对象，订阅者集合随订阅增减。
	 */
	const clientStore = {
		createSnapshotStore: (init) => {
			let value = init;
			const listeners = new Set();
			return {
				getSnapshot: () => value,
				subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
				set: (next) => { value = next; for (const listener of [...listeners]) listener(); },
				update: (recipe) => { value = recipe(value); for (const listener of [...listeners]) listener(); },
			};
		},
	};
	const load = ({ id, factory }) => {
		registrations.push(id);
		captured = factory((name) => {
			requested.push(name);
			if (name === 'react') return { ...react, default: react };
			if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') };
			if (name === 'react-dom') return { flushSync: (fn) => fn() };
			if (name === 'react-dom/client') return { createRoot: () => ({ render: () => {}, unmount: () => {} }) };
			if (name === 'zod') return zodStub;
			if (name === '@deepseek-ai/dsh-client-store') return clientStore;
			if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives;
			throw new Error(`未预期的外部模块请求：${name}`);
		});
	};
	globalThis.window = { __ModuleLoader__: { load } };
	globalThis.document = {
		getElementById: () => null,
		createElement: () => ({
			style: {}, classList: { add: () => {}, remove: () => {} },
			// 样式的归属标记经 setAttribute 写入。
			setAttribute: () => {},
			appendChild: () => {}, remove: () => {}, replaceWith: () => {},
		}),
		head: { appendChild: () => {} },
		body: { appendChild: () => {}, removeChild: () => {} },
	};
	globalThis.sessionStorage = { getItem: () => null, setItem: () => {} };
	globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
	// Node 的 navigator 是只读取值器，须用 defineProperty 覆盖。
	Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
	// eslint-disable-next-line no-eval
	const module = { exports: {} };
	new Function('module', 'exports', 'window', 'document', source)(module, module.exports, globalThis.window, globalThis.document);
	return { requested, registrations, client: captured ?? module.exports };
}

test('产物包络注册为包名并只请求平台模块表内的模块', () => {
	// 浏览器模块表的 seed 只含 DSH 的平台模块；请求表外的包会直接抛错，因此这张
	// 清单必须与 @deepseek-ai/dsh-client-web 的 PLATFORM_MODULES 一致。
	const PLATFORM_MODULES = [
		'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
		'zod', '@tanstack/react-virtual',
		'@deepseek-ai/dsh-client-store',
		'@deepseek-ai/dsh-client-ui-slots',
		'@deepseek-ai/dsh-client-ui-primitives/client',
		'@deepseek-ai/dsh-client-ui-dockkit',
	];
	const restore = snapshotGlobals();
	try {
		const { requested, registrations } = loadBundle();
		assert.deepEqual(registrations, ['dsh-source-control']);
		for (const name of requested) {
			assert.ok(PLATFORM_MODULES.includes(name), `产物请求了平台模块表之外的模块：${name}`);
		}
		assert.ok(requested.includes('react'), '产物应请求 react');
		assert.ok(requested.includes('@deepseek-ai/dsh-client-store'), '产物应请求 client-store');
		assert.ok(requested.includes('@deepseek-ai/dsh-client-ui-primitives/client'), '产物应请求 ui-primitives');
	} finally {
		restore();
	}
});

test('产物不引入共享菜单包的运行时依赖', () => {
	// 菜单包不是平台模块表里的运行时模块：它是 devDependency，只供类型；实体引用会把整包
	// 打进产物，或请求一个宿主不提供的模块。
	const source = readFileSync(bundlePath, 'utf8');
	assert.equal(source.includes('dsh-client-ui-context-menu'), false, '产物不得包含共享菜单包的运行时引用');
});

test('apply 注册右侧栏页类型与 header 入口', () => {
	const restore = snapshotGlobals();
	try {
	const { client } = loadBundle();
	assert.equal(typeof client.apply, 'function', '入口应导出 apply');
	assert.deepEqual(client.inject, ['sessions', 'slots', 'sidebarRight', 'sidebarRightTabs', 'remote', 'remote.desktopFiles']);
	const registered = [];
	const effects = [];
	const slots = {
		inject: (seat, register) => { registered.push(seat); return register(); },
		register: (spec) => ({ spec }),
	};
	const rightTabs = { register: (spec) => { registered.push(spec.id); return spec; } };
	const injected = [];
	const ctx = {
		slots,
		sidebarRightTabs: rightTabs,
		sidebarRight: { openTab: () => {} },
		effect: (fn) => { effects.push(fn); fn(); },
		inject: (deps, run) => { injected.push(deps); run({ contextMenus: undefined, effect: () => {}, get: () => undefined }); },
	};
	client.apply(ctx);
	assert.deepEqual(injected, [['remote'], ['locale'], ['contextMenus']], 'apply 应取 remote 与 locale 并探测宿主的共享菜单服务');
	assert.ok(effects.length > 0, 'apply 必须通过 ctx.effect 注册');
	assert.ok(registered.includes('dsh-source-control/panel'), '应注册面板页类型');
	assert.ok(registered.includes('dsh-source-control/diff'), '应注册差异页类型');
	assert.ok(registered.includes('sidebar.right.pane.tab'), '应注册侧栏正文席位');
	assert.ok(registered.includes('sidebar.right.pane.tab.title'), '应注册侧栏标题席位');
	assert.ok(registered.includes('conversation.session.header.utilities'), '应注册 header 入口');
	} finally {
		restore();
	}
});

test('apply 的 effect 安装样式节点，清理后移除且可重新安装', () => {
	const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
	const { window } = dom;
	const source = readFileSync(bundlePath, 'utf8');
	const restore = snapshotGlobals();
	try {
		const requested = [];
		const react = makeReact();
		const primitives = new Proxy({}, {
			get: (_target, name) => {
				if (name === '__esModule') return false;
				return function Stub() { return null; };
			},
		});
		const clientStore = {
			createSnapshotStore: (init) => {
				let value = init;
				const listeners = new Set();
				return {
					getSnapshot: () => value,
					subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
					set: (next) => { value = next; for (const listener of [...listeners]) listener(); },
					update: (recipe) => { value = recipe(value); for (const listener of [...listeners]) listener(); },
				};
			},
		};
		let client = null;
		window.__ModuleLoader__ = {
			load: ({ factory }) => {
				client = factory((name) => {
					requested.push(name);
					if (name === 'react') return { ...react, default: react };
					if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') };
					if (name === 'react-dom') return { flushSync: (fn) => fn() };
					if (name === 'react-dom/client') return { createRoot: () => ({ render: () => {}, unmount: () => {} }) };
					if (name === 'zod') return zodStub;
					if (name === '@deepseek-ai/dsh-client-store') return clientStore;
					if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives;
					throw new Error(`未预期的外部模块请求：${name}`);
				});
			},
		};
		Object.defineProperty(globalThis, 'document', { value: window.document, configurable: true, writable: true });
		Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
		const module = { exports: {} };
		// eslint-disable-next-line no-eval
		new Function('module', 'exports', 'window', 'document', source)(module, module.exports, window, window.document);
		assert.equal(window.document.querySelectorAll('style').length, 0, '模块求值不应写入样式表');
		assert.match(source, /__DSH_SOURCE_CONTROL_CSS__/, '样式文本应由模块常量携带');
		const styleCount = () => window.document.querySelectorAll('style[data-dsh-source-control-style]').length;
		const runApply = () => {
			const cleanups = [];
			const injected = [];
			const slots = {
				inject: (seat, register) => { injected.push(seat); return register(); },
				register: (spec) => ({ spec }),
			};
			const ctx = {
				slots,
				sidebarRightTabs: { register: () => ({}) },
				sidebarRight: { openTab: () => {} },
				effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose); },
				inject: (deps, run) => { run({ contextMenus: undefined, effect: () => {}, get: () => undefined }); },
				get: () => undefined,
			};
			(client ?? module.exports).apply(ctx);
			return () => { for (const dispose of cleanups) dispose(); };
		};
		const disposeFirst = runApply();
		assert.equal(styleCount(), 1, 'apply 安装后恰有一个归属样式节点');
		disposeFirst();
		assert.equal(styleCount(), 0, 'effect 清理后没有样式节点');
		const disposeSecond = runApply();
		assert.equal(styleCount(), 1, '重新安装后仍恰有一个归属样式节点');
		disposeSecond();
	} finally {
		restore();
	}
});
