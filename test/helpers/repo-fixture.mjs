/**
 * 仓库发现测试共用的隔离仓库夹具。
 *
 * 7 个 repo-discovery 系列文件共用本模块提供的 helper：各文件只需传入自己的隔离目录登记表
 * 与状态文档路径，清理与隔离归属仍在调用方。
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 状态文档产物的绝对路径：夹具自己算，调用方不必再传。 */
const STATE_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'src', 'source-control', 'state-store.js');

/**
 * 建立一组仓库发现夹具。
 *
 * 状态文档只经 storage domain 读写，因此这里装一个内存域：生产代码没有回退文件，测试也不该有。
 *
 * @param temps - 调用方的隔离目录登记表；makeTemp 建出的目录登记其中，由调用方的 after 统一删除。
 * @returns 夹具函数集合。
 */
export function createRepoFixture(temps) {
	/** 建一个隔离目录并登记清理。 */
	function makeTemp(prefix) {
		const dir = mkdtempSync(join(tmpdir(), prefix));
		temps.push(dir);
		return dir;
	}

	/** 在指定目录执行一次 git；身份与环境由本夹具固定，不依赖用户机器配置。 */
	function gitIn(cwd, ...args) {
		// 临时仓库的 commit 不依赖机器全局身份：统一注入局部身份。
		const identity = args.includes('commit') && !args.some((arg) => typeof arg === 'string' && arg.startsWith('user.email='))
			? ['-c', 'user.email=fixture@example.com', '-c', 'user.name=Fixture'] : [];
		return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
	}

	/** 直接写仓库的局部 user 配置：一次文件写替代两条 git config 子进程。 */
	function setLocalIdentity(repo, email, name) {
		appendFileSync(join(repo, '.git', 'config'), `\n[user]\n\temail = ${email}\n\tname = ${name}\n`);
	}

	/** 在一个目录下建一个已提交的仓库。 */
	function makeRepoAt(parent, name) {
		const repo = join(parent, name);
		mkdirSync(repo, { recursive: true });
		gitIn(repo, 'init', '-q', '-b', 'main');
		setLocalIdentity(repo, 'disc@example.com', 'Disc');
		writeFileSync(join(repo, 'a.txt'), 'one\n');
		gitIn(repo, 'add', '-A');
		gitIn(repo, 'commit', '-q', '-m', 'base');
		return repo;
	}

	/** 造一个仓库目录（未提交），供已知路径快路径的节点数断言使用。 */
	function makeBareRepoAt(parent, name) {
		const repo = join(parent, name);
		mkdirSync(repo, { recursive: true });
		gitIn(repo, 'init', '-q', '-b', 'main');
		return repo;
	}

	/**
	 * 造一棵发现用目录树：两个顶层仓库（第二个在第 2 层）、一个链接工作树、一个子模块。
	 *
	 * 目录布局（root 为工作区根）：
	 *   top-repo/            顶层仓库，挂 1 个链接工作树
	 *   nested/mid-repo/     第 2 层仓库，挂 1 个子模块
	 *   nested/plain/        非仓库目录
	 *
	 * @returns 根目录、两个仓库路径与链接工作树路径。
	 */
	function makeTree() {
		const rootDir = makeTemp('gg-disc-');
		const top = makeRepoAt(rootDir, 'top-repo');

		const linked = join(rootDir, 'linked-wt');
		gitIn(top, 'worktree', 'add', '-q', linked, '-b', 'linked');

		const nested = join(rootDir, 'nested');
		mkdirSync(join(nested, 'plain'), { recursive: true });
		const mid = makeRepoAt(nested, 'mid-repo');

		const subSource = makeTemp('gg-disc-subsrc-');
		gitIn(subSource, 'init', '-q', '-b', 'main');
		setLocalIdentity(subSource, 'sub@example.com', 'Sub');
		writeFileSync(join(subSource, 's.txt'), 's\n');
		gitIn(subSource, 'add', '-A');
		gitIn(subSource, 'commit', '-q', '-m', 'sub');
		const subBare = makeTemp('gg-disc-subbare-');
		gitIn(tmpdir(), 'clone', '-q', '--bare', subSource, subBare);
		gitIn(mid, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subBare, 'sub');
		gitIn(mid, 'commit', '-q', '-m', 'add submodule');

		return { root: rootDir, top, mid, linked };
	}

	/** 把路径统一成 `/` 分隔，供跨平台比较。 */
	function normalizePath(path) {
		return path.replace(/\\/g, '/');
	}

	/** 取出仓库节点上的子模块节点。 */
	function submodulesOf(node) {
		return node.children.filter((child) => child.kind === 'submodule');
	}

	/** 取出仓库节点上的工作树节点。 */
	function worktreesOf(node) {
		return node.children.filter((child) => child.kind === 'worktree');
	}

	/**
	 * 节点的比较用形状：去掉对象身份，只留可跨实现比较的字段。
	 */
	function shapeOf(node) {
		return {
			id: node.id, path: node.path, name: node.name, kind: node.kind,
			branch: node.branch, head: node.head, available: node.available,
			children: (node.children ?? []).map((child) => shapeOf(child)),
		};
	}

	/** 本夹具共用的内存 storage domain；内容跨 resetState 保留，等价于「同一个 profile」。 */
	let sharedDomain = null;
	/** 共用域里的文档。 */
	let storedDoc = { writtenAt: 0, settings: null, layout: null, refFilters: {}, workspaces: {}, drafts: null };

	/**
	 * 取共用的内存 storage domain，第一次调用时建立。
	 *
	 * @returns 域。
	 */
	function memoryDomain() {
		sharedDomain ??= {
			open: async () => ({
				global: {
					get: () => storedDoc,
					set: async (value) => { storedDoc = value; },
				},
			}),
		};
		return sharedDomain;
	}

	/**
	 * 清掉状态文档的内存镜像并重新接上共用域。
	 *
	 * 域里的内容保留：与「同一 profile 重新装载插件」一致。
	 */
	async function resetState() {
		const { openStateStore, resetStateCache } = await import(pathToFileURL(STATE_PATH).href);
		resetStateCache();
		await openStateStore(memoryDomain());
	}

	/**
	 * 造一棵含三类仓库的发现用目录树，三类仓库都在工作区根下第 1 层：
	 *   plain-repo/   无链接工作树、无子模块
	 *   sub-repo/     挂 1 个子模块
	 *   wt-repo/      挂 1 个链接工作树
	 *
	 * @returns 根目录与三类仓库路径。
	 */
	function makeMixedTree() {
		const rootDir = makeTemp('gg-disc-mixed-');
		const plain = makeRepoAt(rootDir, 'plain-repo');
		const sub = makeRepoAt(rootDir, 'sub-repo');
		const wt = makeRepoAt(rootDir, 'wt-repo');

		gitIn(wt, 'worktree', 'add', '-q', join(rootDir, 'wt-linked'), '-b', 'linked');

		const subSource = makeTemp('gg-disc-mixed-subsrc-');
		gitIn(subSource, 'init', '-q', '-b', 'main');
		setLocalIdentity(subSource, 'sub@example.com', 'Sub');
		writeFileSync(join(subSource, 's.txt'), 's\n');
		gitIn(subSource, 'add', '-A');
		gitIn(subSource, 'commit', '-q', '-m', 'sub');
		const subBare = makeTemp('gg-disc-mixed-subbare-');
		gitIn(tmpdir(), 'clone', '-q', '--bare', subSource, subBare);
		gitIn(sub, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subBare, 'sub');
		gitIn(sub, 'commit', '-q', '-m', 'add submodule');

		return { root: rootDir, plain, sub, wt };
	}

	return { makeTemp, gitIn, makeRepoAt, makeBareRepoAt, makeTree, normalizePath, submodulesOf, worktreesOf, shapeOf, resetState, makeMixedTree };
}
