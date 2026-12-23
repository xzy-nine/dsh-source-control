/**
 * 客户端外部化模块清单：由宿主作为平台单例提供，不打进客户端产物。
 *
 * 构建脚本与产物冒烟测试共用这一份，避免两处清单漂移。
 */
export const CLIENT_EXTERNALS = [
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
