/**
 * 构建浏览器半边：把 src/client/index.ts 用 esbuild 打成 DSH 的模块包络。
 *
 * react 与 @deepseek-ai/dsh-client-ui-primitives 是 shell 共享的平台模块，
 * 因此外部化；其余依赖一律打进包内。宿主半边仍由 tsc 从 src/ 编译。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/**
 * 与 @deepseek-ai/dsh-client-web 的 PLATFORM_MODULES 保持一致的外部模块。
 *
 * 只有这张表里的模块由 shell 作为平台单例提供；浏览器模块表的 seed 只含这些，
 * 视图 require 到表外的包会直接抛错。因此差异视图用到的 zod 走外部化（它本来
 * 就在平台表里），而 clsx 与 util 包打进产物。
 */
const CLIENT_EXTERNALS = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-dom/client',
	'@deepseek-ai/cordis',
	'zod',
	'@tanstack/react-virtual',
	'@deepseek-ai/dsh-client-store',
	'@deepseek-ai/dsh-client-ui-slots',
	'@deepseek-ai/dsh-client-ui-primitives',
	'@deepseek-ai/dsh-client-ui-primitives/client',
	'@deepseek-ai/dsh-client-ui-dockkit',
];

const bundled = await build({
	entryPoints: [join(root, 'src', 'client', 'index.ts')],
	bundle: true,
	format: 'cjs',
	platform: 'browser',
	target: ['chrome100'],
	jsx: 'automatic',
	charset: 'utf8',
	loader: { '.svg': 'text', '.css': 'local-css' },
	external: CLIENT_EXTERNALS,
	outdir: join(root, 'lib'),
	write: false,
	minifyWhitespace: true,
	minifySyntax: true,
	legalComments: 'none',
	// 版本号由 package.json 注入：反馈正文据此报告插件版本。
	define: { __DSH_PLUGIN_VERSION__: JSON.stringify(pkg.version) },
});

const outputs = bundled.outputFiles ?? [];
const jsFile = outputs.find((file) => file.path.endsWith('.js'));
const cssFiles = outputs.filter((file) => file.path.endsWith('.css'));
if (jsFile === undefined || jsFile.text.length === 0) throw new Error('esbuild 没有产出 JS');
const css = cssFiles.map((file) => file.text).join('\n');

const body = jsFile.text;

const bundle = `/**
 * ${pkg.name} 浏览器半边 —— 由 scripts/build-client.mjs 从 src/client/ 生成，请勿手改。
 * ModuleLoader 包络：id 为包名，工厂函数收到 web 运行时的 require。
 */
${css === '' ? '' : `(function () {
  if (typeof document === 'undefined') return;
  var id = 'dsh-source-control-module-style';
  var style = document.createElement('style');
  style.id = id;
  style.textContent = ${JSON.stringify(css)};
  // 不加 data-plugin：模块系统在就地替换时先执行新脚本、再移除 style[data-plugin=包名]，
  // 标记归属会让刚注入的这份样式被一并删掉。每次求值整份替换，样式表因此既不残留旧内容也不丢失。
  var previous = document.getElementById(id);
  if (previous !== null) previous.replaceWith(style);
  else document.head.appendChild(style);
})();
`}window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${body}
    return module.exports;
  },
});
`;

mkdirSync(join(root, 'lib'), { recursive: true });
writeFileSync(join(root, 'lib', 'client.js'), bundle);
console.log(`[${pkg.name}] lib/client.js ${Buffer.byteLength(bundle)} 字节${css === '' ? '' : `（含内联样式 ${Buffer.byteLength(css)} 字节）`}`);
