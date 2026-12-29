/**
 * 托管站远端判定与提交页地址：从远端列表里取仓库标识与提交页地址。
 *
 * 识别 HTTPS、HTTP、`git://`、`ssh://` 与 scp 形态的远端地址，按 GitHub 提交页格式生成地址。
 */
import { parseRemoteAddress } from '../git/remote-url.ts';

/** 一个远端条目：url 可能为 null。 */
export interface ForgeRemote {
	readonly name: string;
	readonly url?: string | null;
}

/** 托管站打开入口的菜单名称模板，在中文源文案表里登记。 */
export const OPEN_ON_FORGE_TEXT = '在 {name} 上打开';

/** 已知托管站的名称，其余主机显示去掉顶级域名后的部分。 */
const KNOWN_NAMES: Readonly<Record<string, string>> = {
	'github.com': 'GitHub',
	'gitlab.com': 'GitLab',
	'gitee.com': 'Gitee',
	'bitbucket.org': 'Bitbucket',
};

/** 已知托管站的提交页路径段；其余站点用 `commit`。 */
const KNOWN_COMMIT_PATHS: Readonly<Record<string, string>> = {
	'bitbucket.org': 'commits',
};

/** 一个远端对应的托管站提交页信息。 */
export interface ForgeCommit {
	/** 托管站名称。 */
	readonly name: string;
	/** 提交页地址。 */
	readonly url: string;
}

/** 一个远端解析出的托管站信息。 */
export interface ForgeTarget {
	/** 主机名。 */
	readonly host: string;
	/** HTTP(S) 远端的显式端口；其余为 null。 */
	readonly port: string | null;
	/** 托管站名称。 */
	readonly name: string;
	/** `owner/repo` 仓库路径。 */
	readonly repo: string;
}

/**
 * 从远端 URL 取托管站名称。
 *
 * @param host - 主机名。
 * @returns 已知站点的名称；其余取去掉顶级域名后的主机部分。
 */
function nameOfHost(host: string): string {
	const known = host.toLowerCase();
	if (known in KNOWN_NAMES) return KNOWN_NAMES[known];
	const dot = known.lastIndexOf('.');
	return dot <= 0 ? known : known.slice(0, dot);
}

/**
 * 解析一个远端 URL 对应的托管站与仓库路径。
 *
 * @param url - 远端 URL。
 * @returns 托管站主机、名称与 `owner/repo` 路径；不匹配时返回 null。
 */
export function forgeOf(url: string): ForgeTarget | null {
	const address = parseRemoteAddress(url);
	const host = address?.host.toLowerCase() ?? '';
	if (host === '' || !host.includes('.')) return null;
	const path = (address?.path ?? '').replace(/\/+$/, '').replace(/\.git$/i, '');
	const parts = path.split('/').filter((part) => part !== '');
	if (parts.length < 2) return null;
	const repo = parts.join('/');
	// 网页地址沿用 HTTP(S) 的显式端口；SSH 与 git:// 的端口只是传输端口。
	const port = address !== null && (address.protocol === 'http' || address.protocol === 'https') ? address.port : null;
	return { host, port, name: nameOfHost(host), repo };
}

/**
 * 从远端列表取首个匹配托管站的提交页信息，优先 `origin`。
 *
 * @param remotes - 远端列表。
 * @param hash - 提交哈希。
 * @returns 托管站名称与提交页地址；没有匹配远端时返回 null。
 */
export function forgeCommitOf(remotes: readonly ForgeRemote[], hash: string): ForgeCommit | null {
	const ordered = [...remotes].sort((left, right) => (right.name === 'origin' ? 1 : 0) - (left.name === 'origin' ? 1 : 0));
	for (const remote of ordered) {
		const found = forgeOf(typeof remote.url === 'string' ? remote.url : '');
		if (found === null) continue;
		const port = found.port === null ? '' : `:${found.port}`;
		const segment = KNOWN_COMMIT_PATHS[found.host] ?? 'commit';
		return {
			name: found.name,
			url: `https://${found.host}${port}/${found.repo}/${segment}/${hash}`,
		};
	}
	return null;
}

/**
 * 远端列表里指向托管站的远程名。
 *
 * @param remotes - 远端列表。
 * @returns 远程名集合。
 */
export function forgeRemoteNames(remotes: readonly ForgeRemote[]): ReadonlySet<string> {
	const names = new Set<string>();
	for (const remote of remotes) {
		if (forgeOf(typeof remote.url === 'string' ? remote.url : '') !== null) names.add(remote.name);
	}
	return names;
}
