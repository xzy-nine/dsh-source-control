/*
 * 客户端模块替身夹具：从构建产物 `lib/client.js` 实例化本插件的浏览器半边，平台模块由这里提供替身。
 *
 * ui-primitives 的产物会 `import` CSS 文件，Node 无法直接加载；测试断言的是本插件自己的映射与渲染，
 * 不依赖这些控件的外观，因此这里给出可渲染的占位实现。平台模块清单增减时替身面只需在此处同步。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 平台替身 useModalLayer 的调用记录；每个用例前清空。 */
export const modalLayerCalls = [];

/**
 * 平台模块的测试替身。
 *
 * `Button` 渲染真实按钮并转发点击与禁用态，`Tooltip` 渲染包裹子节点的 span，其余控件为占位组件或空函数；
 * 未列出的导出经 Proxy 回落到占位组件，`Icon` 开头的名字回落为空 span。
 *
 * @returns 平台模块表。
 */
export async function platformModules() {
	const React = await import(pathToFileURL(join(root, 'node_modules', 'react', 'index.js')).href);
	const { createRoot } = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'client.js')).href);
	const reactDom = await import(pathToFileURL(join(root, 'node_modules', 'react-dom', 'index.js')).href);
	const jsxRuntime = await import(pathToFileURL(join(root, 'node_modules', 'react', 'jsx-runtime.js')).href);
	/** 一个渲染成 div 的占位控件，接受任意 props。 */
	const Stub = (props) => React.createElement('div', null, props?.children ?? null);
	/** 任何图标名都渲染成空的 span。 */
	const icon = () => React.createElement('span', null);
	const primitives = new Proxy({
		Button: (props) => React.createElement('button', { onClick: props.onClick, disabled: props.disabled }, props.children),
		useModalLayer: (ref, open, onClose) => {
			modalLayerCalls.push({ ref, open, onClose });
		},
		Tag: Stub,
		Tooltip: (props) => React.createElement('span', null, props.children),
		Menu: Stub,
		MenuItemButton: Stub,
		PathLabel: Stub,
		FileTypeIcon: Stub,
		FoldToggle: Stub,
		CodeToolbar: Stub,
		Checkbox: Stub,
		SegmentedTabs: (props) => React.createElement('div', { role: 'tablist' },
			(props.items ?? []).map((item) => React.createElement('button', { key: item.value, role: 'tab', type: 'button' }, item.label))),
		useCodeHighlighter: () => () => undefined,
		languageForPath: () => undefined,
		relativeTime: () => '',
		writeClipboard: async () => true,
	}, {
		get(target, key) {
			if (key in target) return target[key];
			if (typeof key === 'string' && /^Icon/.test(key)) return icon;
			return Stub;
		},
	});
	return {
		react: React,
		'react/jsx-runtime': jsxRuntime,
		'react-dom': reactDom,
		'react-dom/client': { createRoot },
		'@deepseek-ai/dsh-client-ui-primitives/client': primitives,
		'@tanstack/react-virtual': {
			useVirtualizer: (options) => {
				const items = [];
				const count = options?.count ?? 0;
				for (let index = 0; index < count; index += 1) {
					items.push({ index, key: index, start: index * 24, size: 24, end: (index + 1) * 24, lane: 0 });
				}
				return {
					getVirtualItems: () => items,
					getTotalSize: () => count * 24,
					measureElement: () => {},
					measure: () => {},
					scrollToIndex: () => {},
				};
			},
		},
		'@deepseek-ai/dsh-client-store': {
			defineStore: () => ({ getSnapshot: () => ({}), subscribe: () => () => {} }),
			createSnapshotStore: (value) => ({ getSnapshot: () => value, set: () => {}, subscribe: () => () => {} }),
		},
		zod: await import(pathToFileURL(join(root, 'node_modules', 'zod', 'index.js')).href),
	};
}

/**
 * 从构建产物里取出本插件的模块工厂并实例化。
 *
 * `lib/client.js` 是 ModuleLoader 包络：它把工厂交给 `window.__ModuleLoader__.load`。
 * 这里用一个最小的假装载器接住工厂，再喂平台模块替身，即可在 Node 里实例化同一个
 * 模块体——与浏览器里跑的是同一份代码。包络只做注册，不执行模块体；顶层的样式注入在无 document 时自行返回。
 *
 * @returns 模块导出的对象。
 */
export async function loadClientModule() {
	const bundle = readFileSync(join(root, 'lib', 'client.js'), 'utf8');
	const registrations = [];
	globalThis.window = { __ModuleLoader__: { load: (registration) => { registrations.push(registration); } } };
	try {
		new Function(bundle)();
	} finally {
		delete globalThis.window;
	}
	const registration = registrations.find((item) => item.id === 'dsh-source-control');
	assert.ok(registration !== undefined, 'lib/client.js 必须注册本插件的模块');
	const platform = await platformModules();
	const require = (spec) => {
		if (!(spec in platform)) throw new Error(`测试的平台模块表缺少 ${spec}`);
		return platform[spec];
	};
	require.async = async (spec) => require(spec);
	require.asset = (reference) => reference;
	return registration.factory(require);
}
