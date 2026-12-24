/**
 * git 输出的纯解析层：输入 git 的原始输出字符串，输出数据结构，不做任何 git 调用。
 *
 * 全部函数不依赖 node 内置模块之外的任何模块，可被测试直接导入。
 * 分隔约定：多记录命令用 `-z` 让 git 以 NUL 终止每条记录，记录内的字段另用 `%x00` 分隔，
 * 字段数因而固定，按固定字段数切分即可；路径与提交信息里的换行不需要转义。
 */
import type {
	CommitGraph, CommitNode, CommitSignatureFields, CommitStash, FileChange, FileStatus, Signature, SignatureStatus, StashEntry,
} from './git-types.js';

/** 日志类命令的字段分隔符（即 `--format` 中的 `%x00`）。 */
const FIELD = '\0';

/** `git log` 每条的字段数：hash、parents、author、email、date、subject、装饰。 */
export const LOG_FIELD_COUNT = 7;
/**
 * `git log` 的格式串。
 *
 * 末位 `%D` 是引用装饰：配合 `--decorate=full` 时给出完整的引用名，提交图的引用标记因此不必
 * 另起一次 `for-each-ref`。
 */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s', '%D'].join('%x00');

/** `git reflog refs/stash` 每条的字段数：hash、parents、selector、author、email、date、subject。 */
export const STASH_FIELD_COUNT = 7;
/** 贮藏 reflog 的格式串。 */
export const STASH_FORMAT = ['%H', '%P', '%gD', '%an', '%ae', '%at', '%s'].join('%x00');

/** 提交详情的字段数：hash、parents、作者三项、提交者三项、签名三项、正文。 */
export const DETAILS_FIELD_COUNT = 12;
/** 提交详情的格式串。 */
export const DETAILS_FORMAT = [
	'%H', '%P',
	'%an', '%ae', '%at',
	'%cn', '%ce', '%ct',
	'%G?', '%GS', '%GK',
	'%B',
].join('%x00');

/** 引用列表的字段数：全名、对象名、解引用对象名、对象类型。 */
export const REF_FIELD_COUNT = 4;
/** 引用列表的格式串。 */
export const REF_FORMAT = ['%(refname)', '%(objectname)', '%(*objectname)', '%(objecttype)'].join('%00');

/**
 * 分支同步的格式串；`%(HEAD)` 标出当前分支。
 *
 * 本地分支名按固定层数剥掉引用命名空间（`refs/heads/`），不用 `%(refname:short)`：
 * 存在同名远程跟踪引用时，短名会带上 `heads/` 或 `remotes/` 前缀来消歧，分支名因此出错。
 */
export const BRANCH_SYNC_FORMAT = [
	'%(HEAD)', '%(refname:lstrip=2)', '%(upstream:short)', '%(upstream:track,nobracket)',
	// 上游的完整引用与远程名由 git 给出：短名在同名分支下会带消歧前缀，远程名也无法从短名可靠还原。
	'%(upstream)', '%(upstream:remotename)',
].join('%00');

/**
 * 把 git 报出的上游名收敛成远程分支短名。
 *
 * 上游跟踪分支与本地分支同名时（本地分支名形如 `远程名/分支名`），`%(upstream:short)` 与
 * `git status` 的 `branch.upstream` 给出多一层 `remotes/` 前缀的写法，以使短名无歧义；
 * 这里统一还原成 `远程名/分支名`。
 *
 * @param upstream - git 报出的上游名。
 * @returns 远程分支短名；不含该前缀时原样返回。
 */
export function upstreamShortName(upstream: string): string {
	for (const prefix of ['refs/remotes/', 'remotes/']) {
		if (upstream.startsWith(prefix)) return upstream.slice(prefix.length);
	}
	return upstream;
}

/**
 * 引用与分支合并读取的字段数：HEAD 标记、全名、短名、对象名、解引用对象名、对象类型、符号引用目标。
 */
export const REF_BRANCH_FIELD_COUNT = 7;

/**
 * 引用与分支合并读取的格式串。
 *
 * 引用集合与分支列表读的是同一批引用，只是取值不同；一次枚举即可同时得到两者，避免同一次
 * 首屏为此起两个子进程。
 */
export const REF_BRANCH_FORMAT = [
	'%(HEAD)', '%(refname)', '%(refname:short)', '%(objectname)', '%(*objectname)', '%(objecttype)', '%(symref)',
].join('%00');

/** 一次引用枚举同时得到的引用集合与分支列表。 */
export interface RefsAndBranches {
	/** 引用集合；`head` 由调用方按 `HEAD` 文件补入。 */
	readonly refs: RefData;
	/** 分支名列表，当前分支在首位。 */
	readonly branches: string[];
	/** 当前分支名；分离头指针为 null。 */
	readonly branch: string | null;
}

/** 一个仓库的分支同步状态。 */
export interface BranchSync {
	readonly branch: string | null;
	/** 上游短名，供显示；无上游时为 null。 */
	readonly upstream: string | null;
	/** 上游的完整引用，如 `refs/remotes/origin/main`；无上游时为 null。 */
	readonly upstreamRef: string | null;
	/** 上游所属远程名；无上游时为 null（本地上游时 git 给出 `.`）。 */
	readonly upstreamRemote: string | null;
	readonly ahead: number;
	readonly behind: number;
}

/** 未提交伪提交的哈希。 */
export const UNCOMMITTED = '*';

/** 一条提交上的引用装饰。 */
export interface Decorations {
	/** 指向该提交的本地分支名。 */
	readonly heads: string[];
	/** 指向该提交的标签名。 */
	readonly tags: string[];
	/** 指向该提交的远程分支短名，形如 `<远程>/<分支>`。 */
	readonly remotes: string[];
}

/** `git log` 的一条原始记录。 */
export interface LogRecord extends CommitSignatureFields {
	readonly hash: string;
	readonly parents: string[];
	/** 指向该提交的引用。 */
	readonly decorations: Decorations;
}

/** 一条引用。 */
export interface RefEntry {
	readonly hash: string;
	readonly name: string;
}

/** 一条标签引用。 */
export interface RefTag extends RefEntry {
	readonly annotated: boolean;
}

/** 引用集合。 */
export interface RefData {
	readonly head: string | null;
	readonly heads: RefEntry[];
	readonly tags: RefTag[];
	readonly remotes: RefEntry[];
}

/** `--name-status` 的一条记录。 */
export interface DiffNameStatusRecord {
	readonly type: FileStatus;
	readonly oldFilePath: string;
	readonly newFilePath: string;
}

/** `--numstat` 的一条记录。 */
export interface DiffNumStatRecord {
	readonly filePath: string;
	readonly additions: number | null;
	readonly deletions: number | null;
}

/** 工作区中未提交且未跟踪的路径。 */
export interface StatusFiles {
	readonly deleted: string[];
	readonly untracked: string[];
}

/** 索引条目：`git ls-files -s` 的一条记录。 */
export interface IndexEntry {
	/** 文件模式；子模块为 `160000`。 */
	readonly mode: string;
	/** 索引记录的提交或 blob 哈希。 */
	readonly sha: string;
	/** 冲突阶段；正常条目为 0。 */
	readonly stage: number;
	/** 路径，相对仓库根，`/` 分隔。 */
	readonly path: string;
}

/** 子模块在索引里的文件模式。 */
export const GITLINK_MODE = '160000';

/**
 * 解析 `git ls-files -s -z` 的输出。
 *
 * 每条记录形如 `<mode> <sha> <stage>\t<path>`：路径在第一个制表符之后，因此路径本身可以含
 * 空格与制表符。字段不足或阶段非数字的记录丢弃。
 *
 * @param stdout - git 的标准输出。
 * @returns 索引条目，保持输出顺序。
 */
export function parseIndexEntries(stdout: string): IndexEntry[] {
	const entries: IndexEntry[] = [];
	for (const record of nonEmptyRecords(stdout)) {
		const tab = record.indexOf('\t');
		if (tab === -1) continue;
		const header = record.slice(0, tab).split(' ');
		const path = record.slice(tab + 1);
		const stage = Number.parseInt(header[2], 10);
		if (path === '' || header.length < 3 || !Number.isFinite(stage)) continue;
		entries.push({ mode: header[0], sha: header[1], stage, path });
	}
	return entries;
}

/**
 * 取出一份按行输出的 NUL 分隔记录。
 *
 * @param stdout - git 的标准输出。
 * @param minFields - 每行至少需要的字段数；不足的行丢弃。
 * @returns 各行的字段数组。
 */
function nonEmptyFieldRows(stdout: string, minFields: number): string[][] {
	const rows: string[][] = [];
	for (const line of stdout.split('\n')) {
		if (line === '') continue;
		const fields = line.split(FIELD);
		if (fields.length < minFields) continue;
		rows.push(fields);
	}
	return rows;
}

/**
 * 取出 `-z` 输出里的非空记录。
 *
 * `-z` 在每条记录后补一个 NUL，split 后末尾会多一个空串；记录本身不会是空串。
 *
 * @param stdout - git 的标准输出。
 * @returns 非空记录。
 */
function nonEmptyRecords(stdout: string): string[] {
	return stdout.split(FIELD).filter((record) => record !== '');
}

/**
 * 按固定字段数把 `-z` 输出切成记录。
 *
 * `-z` 会在每条记录后补一个 NUL，切分前去掉末尾空串，再按字段数分组；
 * 字段数不整除的尾部残片丢弃。
 *
 * @param stdout - git 的标准输出。
 * @param fieldCount - 每条记录的字段数。
 * @returns 每条记录的字段数组。
 */
export function splitRecords(stdout: string, fieldCount: number): string[][] {
	if (stdout === '') return [];
	const parts = stdout.split(FIELD);
	if (parts[parts.length - 1] === '') parts.pop();
	const records: string[][] = [];
	for (let i = 0; i + fieldCount <= parts.length; i += fieldCount) {
		records.push(parts.slice(i, i + fieldCount));
	}
	return records;
}

/**
 * 去掉数组末尾的空行。
 *
 * git 的 `-z` 输出会在末尾留下空串，读正文行之前统一剔掉。它与合并视图的
 * `linesOf` 不同：合并结果要按原样写回文件，那里只弹掉末尾换行带来的那一个空串。
 *
 * @param lines - 行数组。
 * @returns 同一个数组。
 */
export function removeTrailingBlankLines(lines: string[]): string[] {
	while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
	return lines;
}

/**
 * 取字符串数组去重后的结果。
 *
 * @param items - 可能有重复的字符串。
 * @returns 去重后的数组，保持首次出现顺序。
 */
export function unique(items: readonly string[]): string[] {
	return [...new Set(items)];
}

/**
 * 建立提交哈希到数组下标的查表。
 *
 * 传入 `target` 时原位重写它：插入贮藏行后下标整体右移，同一份查表要重建。
 *
 * @param nodes - 提交节点列表。
 * @param target - 待重写的查表；省略时新建。
 * @returns 哈希到下标的映射。
 */
function indexByHash(nodes: readonly CommitNode[], target: Map<string, number> = new Map()): Map<string, number> {
	target.clear();
	for (const [index, node] of nodes.entries()) target.set(node.hash, index);
	return target;
}

/**
 * 解析 `%P` 的父提交字段。
 *
 * @param field - 空格分隔的父提交哈希；根提交为空串。
 * @returns 父提交哈希数组。
 */
function parseParents(field: string): string[] {
	return field === '' ? [] : field.split(' ');
}

/** 一条提交记录共同的头部字段。 */
interface CommitIdentity {
	/** 提交哈希。 */
	readonly hash: string;
	/** 父提交哈希。 */
	readonly parents: string[];
	/** 作者名。 */
	readonly author: string;
	/** 作者邮箱。 */
	readonly email: string;
	/** 作者时间，Unix 秒。 */
	readonly date: number;
}

/**
 * 解析提交记录的头部字段。
 *
 * 哈希、父提交、作者、邮箱与作者时间是提交日志、提交详情与贮藏列表共用的开头五项。
 *
 * @param fields - 一条提交记录的字段。
 * @returns 头部字段。
 */
function parseCommitIdentity(fields: readonly string[]): CommitIdentity {
	return {
		hash: fields[0],
		parents: parseParents(fields[1]),
		author: fields[2],
		email: fields[3],
		date: Number.parseInt(fields[4], 10),
	};
}

/**
 * 解析 `git log -z --format=<LOG_FORMAT>` 的输出。
 *
 * @param stdout - git 的标准输出。
 * @returns 提交记录。
 */
export function parseLog(stdout: string): LogRecord[] {
	return splitRecords(stdout, LOG_FIELD_COUNT).map((fields) => ({
		...parseCommitIdentity(fields),
		message: fields[5],
		decorations: parseDecorations(fields[6]),
	}));
}

/**
 * 解析一条提交的引用装饰（`--decorate=full` 下的 `%D`）。
 *
 * 取值形如 `HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1`：按「逗号 + 空格」
 * 切分（引用名不含空格），`HEAD -> ` 前缀剥掉后按本地分支处理，裸 `HEAD` 忽略。非 `heads`、`tags`、
 * `remotes` 的引用（如 `refs/stash`）不参与提交图的标记。
 *
 * 装饰无法区分附注标签，`refsFromDecorations` 因此把所有标签按轻量标签给出。
 *
 * @param text - `%D` 的取值。
 * @returns 该提交上的引用。
 */
export function parseDecorations(text: string): Decorations {
	const decorations: Decorations = { heads: [], tags: [], remotes: [] };
	for (const raw of text.split(', ')) {
		const token = stripHeadMarker(raw.trim());
		if (token === '') continue;
		if (token.startsWith('tag: ')) {
			const name = token.slice('tag: '.length).trim();
			if (name.startsWith('refs/tags/')) decorations.tags.push(name.slice('refs/tags/'.length));
			continue;
		}
		if (token.startsWith('refs/heads/')) {
			decorations.heads.push(token.slice('refs/heads/'.length));
			continue;
		}
		if (!token.startsWith('refs/remotes/')) continue;
		const name = token.slice('refs/remotes/'.length);
		if (!name.endsWith('/HEAD')) decorations.remotes.push(name);
	}
	/*
	 * 装饰的顺序由 git 决定（同一类引用是倒序），这里按引用名升序，与 `for-each-ref` 的顺序一致：
	 * 提交上的标记录取该顺序，同一提交上的同类引用因此仍按名字排列。
	 */
	decorations.heads.sort();
	decorations.tags.sort();
	decorations.remotes.sort();
	return decorations;
}

/**
 * 剥掉 `HEAD -> ` 前缀；裸 `HEAD` 视为空。
 *
 * @param token - 一个装饰项。
 * @returns 引用名；该装饰项不指向具体引用时为空串。
 */
function stripHeadMarker(token: string): string {
	if (token === 'HEAD') return '';
	if (token.startsWith('HEAD -> ')) return token.slice('HEAD -> '.length).trim();
	return token;
}

/**
 * 由提交记录上的装饰得到引用集合。
 *
 * 只覆盖窗口内的提交：窗口之外的引用本就不标注，与 `assembleCommits` 只在窗口内查表一致。
 * 标签一律按轻量标签给出 —— 装饰不携带附注标记。
 *
 * @param records - 提交记录。
 * @param hideRemotes - 要隐藏的远程名。
 * @param showRemoteBranches - 是否给出远程分支；false 时装饰里的远程引用一并丢弃。
 * @returns 引用集合；`head` 由调用方按 `HEAD` 补入。
 */
export function refsFromDecorations(
	records: readonly LogRecord[], hideRemotes: readonly string[] = [], showRemoteBranches = true,
): RefData {
	const heads: RefEntry[] = [];
	const tags: RefTag[] = [];
	const remotes: RefEntry[] = [];
	for (const record of records) {
		for (const name of record.decorations.heads) heads.push({ hash: record.hash, name });
		for (const name of record.decorations.tags) tags.push({ hash: record.hash, name, annotated: false });
		if (!showRemoteBranches) continue;
		for (const name of record.decorations.remotes) {
			if (hideRemotes.some((remote) => name.startsWith(`${remote}/`))) continue;
			remotes.push({ hash: record.hash, name });
		}
	}
	return { head: null, heads, tags, remotes };
}

/**
 * 解析 `git reflog -z --format=<STASH_FORMAT> refs/stash --` 的输出。
 *
 * 缺父提交或父提交只有一个（无未跟踪文件提交）的记录按贮藏处理：
 * 第二个父提交存在时即未跟踪文件所在的提交。
 *
 * @param stdout - git 的标准输出。
 * @returns 贮藏条目。
 */
export function parseStashReflog(stdout: string): StashEntry[] {
	const stashes: StashEntry[] = [];
	for (const fields of splitRecords(stdout, STASH_FIELD_COUNT)) {
		const parents = parseParents(fields[1]);
		if (parents.length === 0) continue;
		stashes.push({
			hash: fields[0],
			baseHash: parents[0],
			untrackedFilesHash: parents.length === 3 ? parents[2] : null,
			selector: fields[2],
			author: fields[3],
			email: fields[4],
			date: Number.parseInt(fields[5], 10),
			message: fields[6],
		});
	}
	return stashes;
}

/**
 * 由引用的对象名与解引用对象名构造一条标签记录。
 *
 * 附注标签的 `%(objectname)` 是标签对象本身，其解引用对象才是被标注的提交，因此附注标签以解
 * 引用哈希标注到提交上。
 *
 * @param refname - 引用的全名。
 * @param objectname - `%(objectname)`。
 * @param peeled - `%(*objectname)`；空串表示轻量标签。
 * @returns 标签记录。
 */
function tagOf(refname: string, objectname: string, peeled: string): RefTag {
	const annotated = peeled !== '';
	return {
		hash: annotated ? peeled : objectname,
		name: refname.slice('refs/tags/'.length),
		annotated,
	};
}

/**
 * 一次引用枚举要填充的三组引用，以及远程引用的隐藏前缀。
 *
 * 两个引用解析器逐条分流到这三组里。
 *
 * @param hideRemotes - 要隐藏的远程名。
 * @returns 三组空引用与隐藏前缀。
 */
function emptyRefBuckets(hideRemotes: readonly string[]): RefBuckets {
	return {
		heads: [],
		tags: [],
		remotes: [],
		hidePrefixes: hideRemotes.map((remote) => `refs/remotes/${remote}/`),
	};
}

/** 一次引用枚举要填充的引用集合，以及远程引用的隐藏前缀。 */
interface RefBuckets {
	/** 本地分支。 */
	readonly heads: RefEntry[];
	/** 标签。 */
	readonly tags: RefTag[];
	/** 远程分支。 */
	readonly remotes: RefEntry[];
	/** 被隐藏远程的引用前缀。 */
	readonly hidePrefixes: readonly string[];
}

/** 一条引用记录归入的类别。 */
type RefClass = 'head' | 'tag' | 'remote' | 'skipped' | 'other';

/**
 * 按引用全名判定引用类别。
 *
 * @param refname - 引用的全名。
 * @returns 类别；不属于 heads、tags、remotes 三个命名空间时为 'other'。
 */
function refClassOf(refname: string): RefClass {
	if (refname.startsWith('refs/heads/')) return 'head';
	if (refname.startsWith('refs/tags/')) return 'tag';
	if (refname.startsWith('refs/remotes/')) return 'remote';
	return 'other';
}

/**
 * 把一条引用记录放进对应的引用集合。
 *
 * 远程 HEAD 是指向分支的符号引用，不是可操作的分支：是否接受由调用方按名字后缀或
 * `%(symref)` 判定。
 *
 * @param buckets - 引用集合与远程隐藏前缀。
 * @param refname - 引用的全名。
 * @param objectname - `%(objectname)`。
 * @param peeled - `%(*objectname)`；空串表示轻量标签。
 * @param acceptRemote - 该远程引用是否可操作。
 * @returns 记录归入的类别；远程引用被跳过时为 'skipped'。
 */
function addRefRecord(
	buckets: RefBuckets,
	refname: string,
	objectname: string,
	peeled: string,
	acceptRemote: boolean,
): RefClass {
	const kind = refClassOf(refname);
	if (kind === 'head') {
		buckets.heads.push({ hash: objectname, name: refname.slice('refs/heads/'.length) });
		return kind;
	}
	if (kind === 'tag') {
		buckets.tags.push(tagOf(refname, objectname, peeled));
		return kind;
	}
	if (kind !== 'remote') return kind;
	if (!acceptRemote || isHiddenRemote(refname, buckets.hidePrefixes)) return 'skipped';
	buckets.remotes.push({ hash: objectname, name: refname.slice('refs/remotes/'.length) });
	return kind;
}

/**
 * 解析 `git for-each-ref --format=<REF_FORMAT>` 的输出。
 *
 * 记录以换行分隔、字段以 NUL 分隔。附注标签的 `%(objectname)` 是标签对象本身，
 * 其解引用对象才是被标注的提交，因此附注标签以解引用哈希标注到提交上。
 *
 * @param stdout - git 的标准输出。
 * @param hideRemotes - 要隐藏的远程名。
 * @param showRemoteHeads - 是否显示远程 HEAD 符号引用。
 * @returns 引用集合。
 */
export function parseRefs(stdout: string, hideRemotes: readonly string[] = [], showRemoteHeads = false): RefData {
	const buckets = emptyRefBuckets(hideRemotes);

	for (const fields of nonEmptyFieldRows(stdout, REF_FIELD_COUNT)) {
		const refname = fields[0];
		// 远程 HEAD 是指向分支的符号引用，不是可操作的分支。
		addRefRecord(buckets, refname, fields[1], fields[2], showRemoteHeads || !refname.endsWith('/HEAD'));
	}
	return { head: null, heads: buckets.heads, tags: buckets.tags, remotes: buckets.remotes };
}

/**
 * 该远程引用是否属于被隐藏的远程。
 *
 * 两个引用解析入口都要做这一判定：隐藏按完整引用名的前缀匹配。
 *
 * @param refname - 完整引用名。
 * @param hidePrefixes - 被隐藏远程的引用前缀。
 * @returns 应跳过时为 true。
 */
function isHiddenRemote(refname: string, hidePrefixes: readonly string[]): boolean {
	return hidePrefixes.some((prefix) => refname.startsWith(prefix));
}

/**
 * 一次枚举同时解析引用集合与分支列表。
 *
 * 与 {@link parseRefs} 同一套记录解析，另按 `%(HEAD)` 标出当前分支、按 `%(refname:short)` 给出
 * 分支名。远程 HEAD 是指向分支的符号引用，不作为可操作的分支。
 *
 * @param stdout - `git for-each-ref --format=<REF_BRANCH_FORMAT>` 的输出。
 * @param hideRemotes - 要隐藏的远程名。
 * @returns 引用集合、分支名列表与当前分支名。
 */
export function parseRefsAndBranches(stdout: string, hideRemotes: readonly string[] = []): RefsAndBranches {
	const buckets = emptyRefBuckets(hideRemotes);
	const branches: string[] = [];
	let branch: string | null = null;

	for (const fields of nonEmptyFieldRows(stdout, REF_BRANCH_FIELD_COUNT)) {
		const refname = fields[1];
		const short = fields[2];
		// 远程 HEAD 的 `%(symref)` 非空，不是可操作的分支。
		const kind = addRefRecord(buckets, refname, fields[3], fields[4], fields[6] === '');
		if (kind === 'head') {
			const name = refname.slice('refs/heads/'.length);
			if (fields[0].trim() === '*') {
				branch = name;
				branches.unshift(name);
			} else {
				branches.push(name);
			}
		} else if (kind === 'remote' && showRemoteBranch(short)) {
			branches.push(short);
		}
	}

	return { refs: { head: null, heads: buckets.heads, tags: buckets.tags, remotes: buckets.remotes }, branches, branch };
}

/**
 * 远程分支是否计入分支列表。
 *
 * 远程 HEAD（`<远程>/HEAD`）是符号引用，不出现在列表里。
 *
 * @param short - 引用的短名。
 * @returns 计入时为 true。
 */
function showRemoteBranch(short: string): boolean {
	return short !== '' && !short.endsWith('/HEAD');
}

/**
 * 解析 `git config --list -z --includes` 的输出。
 *
 * 每条记录以 NUL 终止，键与值之间用换行分隔；键重复时后者覆盖前者。
 *
 * @param stdout - git 的标准输出。
 * @returns 键值对。
 */
export function parseConfigList(stdout: string): Record<string, string> {
	const configs: Record<string, string> = {};
	for (const record of nonEmptyRecords(stdout)) {
		const newline = record.indexOf('\n');
		if (newline === -1) configs[record] = '';
		else configs[record.slice(0, newline)] = record.slice(newline + 1);
	}
	return configs;
}

/** 按配置来源拆开的键值对。 */
export interface ScopedConfigs {
	/** 合并后的配置：同名键以作用域更近的取值为准。 */
	readonly merged: Record<string, string>;
	/** 本地（含 worktree）作用域给出的键值对。 */
	readonly local: Record<string, string>;
	/** 全局作用域给出的键值对。 */
	readonly global: Record<string, string>;
}

/**
 * 解析 `git config --list -z --show-scope` 的输出。
 *
 * 输出按 `-z` 切成 NUL 字段：作用域自成一个字段（system / global / local / worktree /
 * command），紧随其后的字段是 `<键>\n<值>`，两者交替出现。git 按优先级从低到高输出，
 * 因此合并表顺序覆盖即以作用域更近的一侧为准；全局表只收 global，本地表只收 local。
 *
 * 本地表是「可编辑的仓库级取值」：启用 `extensions.worktreeConfig` 时 worktree 作用域的值同样
 * 覆盖仓库级值，但写入与清除走的是另一个作用域，把它并进本地表会让界面显示一个清不掉的覆盖。
 *
 * @param stdout - git 的标准输出。
 * @returns 合并表、本地表与全局表。
 */
export function parseScopedConfigList(stdout: string): ScopedConfigs {
	const merged: Record<string, string> = {};
	const local: Record<string, string> = {};
	const global: Record<string, string> = {};
	const fields = stdout.split(FIELD);
	for (let at = 0; at + 1 < fields.length; at += 2) {
		const scope = fields[at];
		const record = fields[at + 1];
		if (scope === '' || record === '') continue;
		const valueStart = record.indexOf('\n');
		const key = valueStart === -1 ? record : record.slice(0, valueStart);
		const value = valueStart === -1 ? '' : record.slice(valueStart + 1);
		if (key === '') continue;
		merged[key] = value;
		if (scope === 'local') local[key] = value;
		else if (scope === 'global') global[key] = value;
	}
	return { merged, local, global };
}

/**
 * 把 `-z` 的差异输出切成字段：去掉末尾空字段，按需跳过首条记录的对象名。
 *
 * `git diff-tree` 的 `-z` 输出以被查询的提交对象名开头，`git diff` 两个修订的形式没有；
 * 跳过与否由调用方的 `options` 决定。
 *
 * @param stdout - git 的标准输出。
 * @param options - 见 {@link DiffParseOptions}。
 * @returns 字段数组。
 */
function diffFieldsOf(stdout: string, options: DiffParseOptions): string[] {
	const parts = stdout.split(FIELD);
	if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
	if (options.skipLeadingObjectName === true) parts.shift();
	return parts;
}

/** `--name-status` / `--numstat` 的解析选项。 */
export interface DiffParseOptions {
	/**
	 * 是否跳过首个字段的对象名。
	 *
	 * `git diff-tree` 的 `-z` 输出以被查询的提交对象名开头，`git diff` 两个修订的形式没有；
	 * 前者须置为 true。
	 */
	readonly skipLeadingObjectName?: boolean;
}

/**
 * 逐条读 `-z` 差异输出：字段数组由回调按条消费。
 *
 * @param parts - {@link diffFieldsOf} 给出的字段数组。
 * @param read - 读下标处的记录并返回它占用的字段数；返回 0 结束遍历。
 * @returns 无。
 */
function walkDiffFields(parts: readonly string[], read: (at: number) => number): void {
	for (let at = 0; at < parts.length;) {
		const step = read(at);
		if (step === 0) return;
		at += step;
	}
}

/**
 * 解析 `git diff --name-status -z` 的输出。
 *
 * 记录首字段是状态字符：新增/修改/删除各带一个路径，重命名/复制各带新旧两个路径。
 *
 * @param stdout - git 的标准输出。
 * @param options - 见 {@link DiffParseOptions}。
 * @returns 改动记录。
 */
export function parseNameStatus(stdout: string, options: DiffParseOptions = {}): DiffNameStatusRecord[] {
	const parts = diffFieldsOf(stdout, options);
	const records: DiffNameStatusRecord[] = [];
	walkDiffFields(parts, (at) => {
		const status = parts[at];
		if (status === '') return 0;
		// 复制（C）在改动列表里按重命名处理，因此这里按字符判断而不收窄成 FileStatus。
		const code = status.slice(0, 1);
		if (code === 'R' || code === 'C') {
			if (at + 2 >= parts.length) return 0;
			records.push({ type: 'R', oldFilePath: parts[at + 1], newFilePath: parts[at + 2] });
			return 3;
		}
		if (code === 'A' || code === 'M' || code === 'D') {
			if (at + 1 >= parts.length) return 0;
			records.push({ type: code, oldFilePath: parts[at + 1], newFilePath: parts[at + 1] });
			return 2;
		}
		// 过滤集之外的记录（类型变更等）不参与改动列表。
		return 1;
	});
	return records;
}

/**
 * 解析 `git diff --numstat -z` 的输出。
 *
 * 每条的第三个制表符字段为空表示重命名/复制，紧随其后是新旧两个路径。
 * 二进制文件的增删数为 `-`，解析为 null。
 *
 * @param stdout - git 的标准输出。
 * @param options - 见 {@link DiffParseOptions}。
 * @returns 增删统计。
 */
export function parseNumStat(stdout: string, options: DiffParseOptions = {}): DiffNumStatRecord[] {
	const parts = diffFieldsOf(stdout, options);
	const records: DiffNumStatRecord[] = [];
	walkDiffFields(parts, (at) => {
		const fields = parts[at].split('\t');
		if (fields.length !== 3) return 0;
		const additions = parseCount(fields[0]);
		const deletions = parseCount(fields[1]);
		if (fields[2] !== '') {
			records.push({ filePath: fields[2], additions, deletions });
			return 1;
		}
		if (at + 2 >= parts.length) return 0;
		records.push({ filePath: parts[at + 2], additions, deletions });
		return 3;
	});
	return records;
}

/**
 * 把 `--numstat` 的计数解析为数字；二进制文件的 `-` 解析为 null。
 *
 * @param text - 计数字段。
 * @returns 计数；无法解析时为 null。
 */
function parseCount(text: string): number | null {
	const value = Number.parseInt(text, 10);
	return Number.isFinite(value) ? value : null;
}

/**
 * 由差异记录与工作区状态生成改动列表。
 *
 * 状态信息补上未跟踪与已删除的文件，并覆盖同名记录的删除标记；增删数按路径回填。
 *
 * @param nameStatusRecords - `--name-status` 记录。
 * @param numStatRecords - `--numstat` 记录。
 * @param status - 工作区中未提交且未跟踪的路径；不需要时为 null。
 * @returns 改动列表。
 */
export function generateFileChanges(
	nameStatusRecords: readonly DiffNameStatusRecord[],
	numStatRecords: readonly DiffNumStatRecord[],
	status: StatusFiles | null,
): FileChange[] {
	const fileChanges: FileChange[] = [];
	const fileLookup = new Map<string, number>();

	for (const record of nameStatusRecords) {
		fileLookup.set(record.newFilePath, fileChanges.length);
		fileChanges.push({
			oldFilePath: record.oldFilePath, newFilePath: record.newFilePath, type: record.type,
			additions: null, deletions: null,
		});
	}

	if (status !== null) {
		for (const filePath of status.deleted) {
			const at = fileLookup.get(filePath);
			if (at === undefined) {
				fileChanges.push({ oldFilePath: filePath, newFilePath: filePath, type: 'D', additions: null, deletions: null });
			} else {
				fileChanges[at] = { ...fileChanges[at], type: 'D' };
			}
		}
		for (const filePath of status.untracked) {
			fileChanges.push({ oldFilePath: filePath, newFilePath: filePath, type: 'U', additions: null, deletions: null });
		}
	}

	for (const record of numStatRecords) {
		const at = fileLookup.get(record.filePath);
		if (at !== undefined) {
			fileChanges[at] = { ...fileChanges[at], additions: record.additions, deletions: record.deletions };
		}
	}
	return fileChanges;
}

/**
 * 解析提交详情的公共字段。
 *
 * 正文取最后一个字段并去掉末尾空行；签名状态码不在已知集合内时 `signature` 为 null。
 *
 * @param stdout - `git show --quiet --format=<DETAILS_FORMAT>` 的输出。
 * @returns 详情字段；字段数不足时为 null。
 */
export function parseCommitDetails(stdout: string): {
	hash: string; parents: string[]; author: string; authorEmail: string; authorDate: number;
	committer: string; committerEmail: string; committerDate: number; signature: Signature | null; body: string;
} | null {
	const fields = stdout.split(FIELD);
	// 带 `-z` 时末尾会多一个空字段（记录终止符），正文只取到正文为止。
	while (fields.length > DETAILS_FIELD_COUNT && fields[fields.length - 1] === '') fields.pop();
	if (fields.length < DETAILS_FIELD_COUNT) return null;
	// 正文是最后一个字段，本身可能含 NUL 以外的任意字符与换行。
	const body = removeTrailingBlankLines(fields.slice(DETAILS_FIELD_COUNT - 1).join(FIELD).split(/\r\n|\r|\n/)).join('\n');
	const status = parseSignatureStatus(fields[8]);
	const identity = parseCommitIdentity(fields);
	return {
		hash: identity.hash,
		parents: identity.parents,
		author: identity.author,
		authorEmail: identity.email,
		authorDate: identity.date,
		committer: fields[5],
		committerEmail: fields[6],
		committerDate: Number.parseInt(fields[7], 10),
		signature: status === null ? null : { status, signer: fields[9].trim(), key: fields[10].trim() },
		body,
	};
}

/** 一次提交详情的全部字段与改动记录。 */
export interface LogWithChanges {
	/** 提交详情中除改动列表以外的字段。 */
	readonly base: ReturnType<typeof parseCommitDetails> & object;
	/** `--raw` 记录给出的状态与新旧路径。 */
	readonly nameStatus: DiffNameStatusRecord[];
	/** `--numstat` 记录给出的增删数。 */
	readonly numStat: DiffNumStatRecord[];
}

/**
 * 解析 `git log -1 --raw --numstat -z --format=<DETAILS_FORMAT>` 的组合输出。
 *
 * 详情字段占据前 {@link DETAILS_FIELD_COUNT} 个 NUL 字段，正文是其中最后一个；正文之后是
 * `--raw` 与 `--numstat` 交错的记录：raw 记录以 `:` 起头，字段内以空格分隔、末位是状态字符，
 * 其后紧跟路径（重命名与复制为旧路径、新路径两条）；numstat 记录形如 `增\t删\t路径`，重命名
 * 与复制时路径字段为空、新路径紧随其后。两类记录按各自的形态消费，互不干扰。
 *
 * @param stdout - git 的标准输出。
 * @returns 详情字段与改动记录；字段数不足时为 null。
 */
export function parseLogWithChanges(stdout: string): LogWithChanges | null {
	const fields = stdout.split(FIELD);
	// 带 `-z` 时末尾会多一个空字段（记录终止符）。
	while (fields.length > DETAILS_FIELD_COUNT && fields[fields.length - 1] === '') fields.pop();
	if (fields.length < DETAILS_FIELD_COUNT) return null;
	const base = parseCommitDetails(fields.slice(0, DETAILS_FIELD_COUNT).join(FIELD));
	if (base === null) return null;
	const nameStatus: DiffNameStatusRecord[] = [];
	const numStat: DiffNumStatRecord[] = [];
	let at = DETAILS_FIELD_COUNT;
	while (at < fields.length) {
		// raw 记录在正文之后以换行起头，先剥掉它。
		const raw = fields[at].replace(/^\r?\n/, '');
		if (raw === '') { at += 1; continue; }
		if (raw.startsWith(':')) {
			const status = raw.slice(raw.lastIndexOf(' ') + 1);
			const code = status.slice(0, 1);
			if (code === 'R' || code === 'C') {
				if (at + 2 >= fields.length) break;
				nameStatus.push({ type: 'R', oldFilePath: fields[at + 1], newFilePath: fields[at + 2] });
				at += 3;
				continue;
			}
			if (at + 1 >= fields.length) break;
			if (code === 'A' || code === 'M' || code === 'D') {
				nameStatus.push({ type: code, oldFilePath: fields[at + 1], newFilePath: fields[at + 1] });
			}
			at += 2;
			continue;
		}
		const counts = raw.split('\t');
		if (counts.length !== 3) { at += 1; continue; }
		const additions = parseCount(counts[0]);
		const deletions = parseCount(counts[1]);
		if (counts[2] !== '') {
			numStat.push({ filePath: counts[2], additions, deletions });
			at += 1;
			continue;
		}
		if (at + 2 >= fields.length) break;
		numStat.push({ filePath: fields[at + 2], additions, deletions });
		at += 3;
	}
	return { base, nameStatus, numStat };
}

/**
 * 解析 `git cat-file --batch` 的输出。
 *
 * 每条回答形如 `<对象名> <类型> <字节数>\n<内容>\n`，对象不存在时整条是 `<查询> missing`。
 * 字节数按 UTF-8 字节计，因此这里先把整份输出还原成字节再按偏移切片，多字节字符才不会错位。
 *
 * @param stdout - git 的标准输出。
 * @param count - 期望的回答条数；不足的部分补 null。
 * @returns 各条查询的内容；对象不存在或输出提前结束时为 null。
 */
export function parseBatchContents(stdout: string, count: number): Array<string | null> {
	const bytes = Buffer.from(stdout, 'utf8');
	const contents: Array<string | null> = [];
	let at = 0;
	while (contents.length < count && at < bytes.length) {
		const headerEnd = bytes.indexOf(0x0a, at);
		if (headerEnd === -1) break;
		const header = bytes.toString('utf8', at, headerEnd);
		at = headerEnd + 1;
		const match = /^[0-9a-f]+ \S+ (\d+)$/.exec(header);
		if (match === null) {
			contents.push(null);
			continue;
		}
		const size = Number.parseInt(match[1], 10);
		contents.push(bytes.toString('utf8', at, at + size));
		// 内容之后固定跟一个换行。
		at += size + 1;
	}
	while (contents.length < count) contents.push(null);
	return contents;
}

/** 包含某个提交的引用，按本地与远程分列。 */
export interface ContainingRefs {
	/** 本地分支短名。 */
	readonly local: string[];
	/** 远程分支短名；远程 HEAD 这类符号引用不计入。 */
	readonly remote: string[];
}

/** `for-each-ref --contains` 的格式串：全名、短名、符号引用目标。 */
export const CONTAINS_REF_FORMAT = ['%(refname)', '%(refname:short)', '%(symref)'].join('%00');

/**
 * 解析 `git for-each-ref --contains <提交> --format=<CONTAINS_REF_FORMAT>` 的输出。
 *
 * 记录以换行分隔、字段以 NUL 分隔：本地分支取 `refs/heads/` 前缀，远程分支取
 * `refs/remotes/` 且符号引用为空（远程 HEAD 指向分支，不是可操作的分支）。标签不参与：
 * 提交所属分支只关心分支。
 *
 * @param stdout - git 的标准输出。
 * @returns 本地与远程分支短名，按 git 的输出顺序。
 */
export function parseContainingRefs(stdout: string): ContainingRefs {
	const local: string[] = [];
	const remote: string[] = [];
	for (const line of stdout.split('\n')) {
		if (line === '') continue;
		const [refname, short, symref] = line.split(FIELD);
		if (refname.startsWith('refs/heads/')) local.push(short);
		else if (refname.startsWith('refs/remotes/') && symref === '') remote.push(short);
	}
	return { local, remote };
}

/**
 * 判断 `%G?` 的状态码是否表示存在签名。
 *
 * @param code - `%G?` 的取值；`N` 表示无签名。
 * @returns 状态码；无签名时为 null。
 */
export function parseSignatureStatus(code: string): SignatureStatus | null {
	return ['G', 'U', 'X', 'Y', 'R', 'E', 'B'].includes(code) ? code as SignatureStatus : null;
}

/**
 * 解析 `git for-each-ref --format=BRANCH_SYNC_FORMAT refs/heads` 的输出。
 *
 * 每行一条记录，字段以 NUL 分隔；第一字段为 `*` 的记录是当前分支。当前分支没有上游、
 * 上游引用已被删除（track 为 `gone`）或计数缺失时，上游为 null、领先与落后为 0。
 *
 * @param stdout - git 的标准输出。
 * @returns 当前分支的同步状态；无当前分支记录时分支与上游为 null、计数为 0。
 */
export function parseBranchSync(stdout: string): BranchSync {
	const empty: BranchSync = { branch: null, upstream: null, upstreamRef: null, upstreamRemote: null, ahead: 0, behind: 0 };
	for (const fields of nonEmptyFieldRows(stdout, 1)) {
		if (fields[0] !== '*') continue;
		const branch = fields[1] ?? '';
		if (branch === '') return empty;
		const upstreamName = fields[2] ?? '';
		const track = fields[3] ?? '';
		const upstreamRef = fields[4] ?? '';
		const upstreamRemote = fields[5] ?? '';
		if (upstreamName === '' || track === 'gone') {
			return { branch, upstream: null, upstreamRef: null, upstreamRemote: null, ahead: 0, behind: 0 };
		}
		const ahead = /ahead (\d+)/.exec(track);
		const behind = /behind (\d+)/.exec(track);
		return {
			branch,
			upstream: upstreamShortName(upstreamName),
			upstreamRef: upstreamRef === '' ? null : upstreamRef,
			// 空串表示没有上游；本地分支上游时 git 给出 '.'，原样保留。
			upstreamRemote: upstreamRemote === '' ? null : upstreamRemote,
			ahead: ahead === null ? 0 : Number.parseInt(ahead[1], 10),
			behind: behind === null ? 0 : Number.parseInt(behind[1], 10),
		};
	}
	return empty;
}

/**
 * 把原始提交记录、引用与贮藏组装成提交图。
 *
 * 顺序与边界行为：先按 `maxCommits + 1` 判定是否还有更多并丢掉多取的一条；随后插入不在
 * 列表中的贮藏；最后把分支、标签与远程分支标注到对应提交上。
 *
 * 哈希为 `*` 的未提交伪提交不在这里插入：它需要工作区条目数，而读取工作区要起一次
 * `git status`，提交图的返回时刻会因此取决于工作区读取。该行由客户端按同一轮的工作区
 * 快照补出，见 `client/panel/graph/commit-diff.ts` 的 `withUncommittedCount`。
 *
 * @param records - `git log` 的原始记录，已按 `maxCommits + 1` 取回。
 * @param refs - 引用集合。
 * @param stashes - 仓库中的贮藏。
 * @param remotes - 已知远程名，用于给远程分支标注所属远程。
 * @param showTags - 是否标注标签。
 * @param maxCommits - 请求的提交数上限。
 * @param skip - 本窗口在 `git log` 中的起始偏移。
 * @returns 提交图。
 */
export function assembleCommits(
	records: readonly LogRecord[],
	refs: RefData,
	stashes: readonly StashEntry[],
	remotes: readonly string[],
	showTags: boolean,
	maxCommits: number,
	skip = 0,
): CommitGraph {
	const commits: LogRecord[] = [...records];
	const moreCommitsAvailable = commits.length === maxCommits + 1;
	if (moreCommitsAvailable) commits.pop();
	/*
	 * 下一窗口的偏移按本页实际消费的日志记录数累加。
	 *
	 * 不能用本页 `commits` 长度：下面会插入贮藏行，它们是引用而不是 `git log` 记录，
	 * 计入偏移会让下一页跳过真实提交。
	 */
	const nextSkip = skip + commits.length;

	const nodes: CommitNode[] = commits.map((commit) => ({
		...commit, heads: [], tags: [], remotes: [], stash: null,
	}));
	const lookup = indexByHash(nodes);

	/* 插入贮藏：已在列表中的直接标记；只在基提交上出现的插入到基提交之前。 */
	const toAdd: Array<{ index: number; data: StashEntry }> = [];
	for (const stash of stashes) {
		const own = lookup.get(stash.hash);
		if (own !== undefined) {
			nodes[own] = { ...nodes[own], stash: stashMark(stash) };
			continue;
		}
		const base = lookup.get(stash.baseHash);
		if (base !== undefined) toAdd.push({ index: base, data: stash });
	}
	toAdd.sort((left, right) => (left.index !== right.index ? left.index - right.index : right.data.date - left.data.date));
	for (let i = toAdd.length - 1; i >= 0; i--) {
		const stash = toAdd[i].data;
		nodes.splice(toAdd[i].index, 0, {
			hash: stash.hash, parents: [stash.baseHash], author: stash.author, email: stash.email,
			date: stash.date, message: stash.message, heads: [], tags: [], remotes: [],
			stash: stashMark(stash),
		});
	}
	// 插入后下标整体右移，重建查表。
	indexByHash(nodes, lookup);

	for (const head of refs.heads) {
		const at = lookup.get(head.hash);
		if (at !== undefined) nodes[at] = { ...nodes[at], heads: [...nodes[at].heads, head.name] };
	}
	if (showTags) {
		for (const tag of refs.tags) {
			const at = lookup.get(tag.hash);
			if (at !== undefined) nodes[at] = { ...nodes[at], tags: [...nodes[at].tags, { name: tag.name, annotated: tag.annotated }] };
		}
	}
	for (const remote of refs.remotes) {
		const at = lookup.get(remote.hash);
		if (at === undefined) continue;
		const owner = remotes.find((name) => remote.name.startsWith(`${name}/`)) ?? null;
		nodes[at] = { ...nodes[at], remotes: [...nodes[at].remotes, { name: remote.name, remote: owner }] };
	}

	return {
		commits: nodes,
		head: refs.head,
		tags: unique(refs.tags.map((tag) => tag.name)),
		moreCommitsAvailable,
		nextSkip,
	};
}

/**
 * 取贮藏的标记形状。
 *
 * @param stash - 贮藏条目。
 * @returns 提交上的贮藏标记。
 */
function stashMark(stash: StashEntry): CommitStash {
	return { selector: stash.selector, baseHash: stash.baseHash, untrackedFilesHash: stash.untrackedFilesHash };
}
