/**
 * 变更文件树的测试。
 *
 * 规则：从最早分叉的公共目录开始显示。根到该目录之间每级都只有一个子目录，逐级展开
 * 只会得到一串没有信息量的层级，因此合并成一行。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
const { absolutePathOf, changeRowsOf, mentionPathOf, nestedRowsOf, stickyPathOf } = await artifactOf("src/client/panel/changes/change-tree");
import { parallel } from '../../harness.mjs';

/** 造一个条目。 */
const entry = (path) => ({ path });

/** 取行的展示路径序列：文件夹用其完整 path 加 `▸` 前缀。 */
const shape = (rows) => rows.map((row) => (row.kind === 'folder' ? `▸${row.path}` : row.entry.path));


/** 本文件的用例之间无共享进程级状态，因此并发执行；并发前提见 test/harness.mjs。 */
parallel('变更树', (t) => {
	t.test('单链合并为一行，不再逐级展开', () => {
		// 单链合并为一行，不会输出 ▸src ▸src/client ▸src/client/panel 三行后才是文件。
		const rows = changeRowsOf([entry('src/client/panel/a.ts'), entry('src/client/panel/b.ts')], new Set());
		assert.deepEqual(shape(rows), ['▸src/client/panel', 'src/client/panel/a.ts', 'src/client/panel/b.ts']);
		assert.equal(rows[0].name, 'src/client/panel', '合并行显示整条链');
		assert.equal(rows[0].depth, 1, '合并行在最外层');
		assert.equal(rows[0].count, 2, '合并行应统计全部后代文件');
		assert.equal(rows[1].depth, 2, '文件在合并行下一层');
	});

	t.test('分叉处停下：公共目录保留，其下不再合并', () => {
		// src 下有两个子目录，已分叉，因此 src 自成一行。
		const rows = changeRowsOf([entry('src/client/a.ts'), entry('src/server/b.ts')], new Set());
		assert.deepEqual(shape(rows), ['▸src', '▸src/client', 'src/client/a.ts', '▸src/server', 'src/server/b.ts']);
		assert.equal(rows[0].name, 'src');
		assert.equal(rows[1].name, 'client', '分叉层显示单段名');
	});

	t.test('跨顶层目录时每条链各自合并', () => {
		// 公共目录是根，但仍不应逐级展开 src 这条空链。
		const rows = changeRowsOf([entry('src/client/panel/a.ts'), entry('test/b.mjs')], new Set());
		assert.deepEqual(shape(rows), ['▸src/client/panel', 'src/client/panel/a.ts', '▸test', 'test/b.mjs']);
	});

	t.test('目录自身还有文件时不合并，避免藏起同层文件', () => {
		// 文件排在其层级的子目录之后（既有排序：先目录后文件）。
		const rows = changeRowsOf([entry('src/a.ts'), entry('src/client/b.ts')], new Set());
		assert.deepEqual(shape(rows), ['▸src', '▸src/client', 'src/client/b.ts', 'src/a.ts']);
		assert.equal(rows[0].name, 'src', 'src 自身有文件，不应被并入子目录');
	});

	t.test('根目录下的文件直接成行', () => {
		const rows = changeRowsOf([entry('a.ts'), entry('b.ts')], new Set());
		assert.deepEqual(shape(rows), ['a.ts', 'b.ts']);
		assert.equal(rows[0].depth, 1);
	});

	t.test('单个深层文件只保留一条合并行', () => {
		const rows = changeRowsOf([entry('src/client/panel/a.ts')], new Set());
		assert.deepEqual(shape(rows), ['▸src/client/panel', 'src/client/panel/a.ts']);
	});

	t.test('折叠合并行时只留该行', () => {
		const paths = [entry('src/client/panel/a.ts'), entry('src/client/panel/b.ts')];
		const rows = changeRowsOf(paths, new Set(['src/client/panel']));
		assert.deepEqual(shape(rows), ['▸src/client/panel']);
		assert.equal(rows[0].open, false);
	});

	t.test('同级目录按名称排序，文件排在目录之后', () => {
		const rows = changeRowsOf([entry('b/x.ts'), entry('a/y.ts')], new Set());
		assert.deepEqual(shape(rows), ['▸a', 'a/y.ts', '▸b', 'b/x.ts']);
	});

	t.test('条目为空时不产生任何行', () => {
		assert.deepEqual(changeRowsOf([], new Set()), []);
	});

	t.test('复制路径给出绝对路径', () => {
		// 菜单里的路径相对仓库根；复制时拼上仓库根，便于直接粘进终端或编辑器。
		assert.equal(absolutePathOf('E:\\repo', 'src/a.ts'), 'E:\\repo\\src\\a.ts', 'Windows 用原生分隔符');
		assert.equal(absolutePathOf('E:/repo', 'src/a.ts'), 'E:/repo/src/a.ts', '仓库根用斜杠时沿用');
		assert.equal(absolutePathOf('E:/repo/', 'src/a.ts'), 'E:/repo/src/a.ts', '尾斜杠不重复');
		assert.equal(absolutePathOf('/home/me/repo', 'src/a.ts'), '/home/me/repo/src/a.ts', 'POSIX');
		// 目录行的路径同样按仓库根拼接。
		assert.equal(absolutePathOf('E:\\repo', 'src/client'), 'E:\\repo\\src\\client');
		// 反斜杠形态的相对路径也归一为仓库根的分隔符。
		assert.equal(absolutePathOf('E:\\repo', 'src\\a.ts'), 'E:\\repo\\src\\a.ts');
	});

	t.test('已是绝对路径的目标原样复制', () => {
		// 本地排除文件在 .git 目录内，客户端持有的就是绝对路径。
		assert.equal(absolutePathOf('E:\\repo', 'E:\\repo\\.git\\info\\exclude'), 'E:\\repo\\.git\\info\\exclude');
		assert.equal(absolutePathOf('E:/repo', 'D:/other/a.ts'), 'D:/other/a.ts', '跨盘符原样');
		assert.equal(absolutePathOf('/home/me/repo', '/etc/hosts'), '/etc/hosts');
		// UNC 路径（双反斜杠开头）原样返回，不会拼上仓库根。
		assert.equal(absolutePathOf('E:\\repo', '\\\\server\\share\\a.ts'), '\\\\server\\share\\a.ts');
		assert.equal(absolutePathOf('/home/me/repo', '\\\\server\\share'), '\\\\server\\share');
		// 仓库根未知时无从拼接，原样给出。
		assert.equal(absolutePathOf('', 'src/a.ts'), 'src/a.ts');
	});

	t.test('文件夹计数含全部后代文件', () => {
		const rows = changeRowsOf([
			entry('src/a.ts'), entry('src/client/b.ts'), entry('src/client/panel/c.ts'),
		], new Set());
		// src 自身有文件、其下分叉，因此不合并；计数为该子树下的文件总数。
		assert.deepEqual(shape(rows), ['▸src', '▸src/client', '▸src/client/panel', 'src/client/panel/c.ts', 'src/client/b.ts', 'src/a.ts']);
		assert.equal(rows[0].count, 3, '顶层目录计全部后代');
		assert.equal(rows[1].count, 2, '中间目录计自身与其后代');
		assert.equal(rows[2].count, 1, '最内层目录计自身文件');
	});

	t.test('目录计数在折叠时不变', () => {
		const paths = [entry('src/client/panel/a.ts'), entry('src/client/panel/b.ts')];
		const open = changeRowsOf(paths, new Set());
		const folded = changeRowsOf(paths, new Set(['src/client/panel']));
		assert.equal(folded.length, 1);
		assert.equal(folded[0].count, open[0].count, '折叠不改变计数');
	});

	t.test('只有文件时不产生目录行', () => {
		const rows = changeRowsOf([entry('a.ts')], new Set());
		assert.deepEqual(rows.map((row) => row.kind), ['file']);
	});

	t.test('拍平的行按层级嵌成子树', () => {
		const rows = changeRowsOf([
			entry('src/a.ts'), entry('src/client/b.ts'), entry('src/client/panel/c.ts'), entry('test/d.mjs'),
		], new Set());
		const tree = nestedRowsOf(rows);
		// 顶层是 src 与 test 两个文件夹，src 下是 client 子树与自己的文件。
		assert.deepEqual(tree.map((node) => node.kind), ['folder', 'folder']);
		const src = tree[0];
		assert.equal(src.kind, 'folder');
		assert.equal(src.row.path, 'src');
		assert.deepEqual(src.children.map((node) => node.kind), ['folder', 'file']);
		const client = src.children[0];
		assert.equal(client.row.path, 'src/client');
		assert.equal(client.children.length, 2, 'client 下是 panel 子树与 b.ts');
		// 节点总数等于拍平的行数：嵌套不增不减。
		const count = (nodes) => nodes.reduce((total, node) => total + 1 + (node.kind === 'folder' ? count(node.children) : 0), 0);
		assert.equal(count(tree), rows.length);
	});

	t.test('折叠的文件夹在子树里没有子节点', () => {
		const rows = changeRowsOf([entry('src/client/a.ts')], new Set(['src/client']));
		const tree = nestedRowsOf(rows);
		assert.equal(tree[0].kind, 'folder');
		assert.deepEqual(tree[0].children, []);
	});

	t.test('扁平目录只产生一层子树', () => {
		const tree = nestedRowsOf(changeRowsOf([entry('a.ts'), entry('b.ts')], new Set()));
		assert.deepEqual(tree.map((node) => node.kind), ['file', 'file']);
	});

	t.test('文件夹提及保留尾斜杠、工作区内取相对路径', () => {
		// 相对基准是会话工作区根：仓库在工作区里，路径因此带上仓库目录名。
		assert.equal(mentionPathOf('E:/work', 'E:/work/repo', 'src/client', true), '@repo/src/client/');
		assert.equal(mentionPathOf('E:/work/repo', 'E:/work/repo', 'src/a.ts'), '@src/a.ts', '仓库就是工作区根时直接从仓库根起算');
		// 含空白的路径按官方写法加引号。
		assert.equal(mentionPathOf('E:/work', 'E:/work/repo', 'docs/a b.md'), '@"repo/docs/a b.md"');
	});

	t.test('工作区外的目标取绝对路径', () => {
		const outside = mentionPathOf('E:/work', 'D:/other/repo', 'src/a.ts');
		assert.equal(outside, '@D:/other/repo/src/a.ts', '与工作区不同盘符时给绝对路径');
		// 仓库根本身就是工作区根时仍是相对路径。
		assert.equal(mentionPathOf('E:/work/repo', 'E:/work/repo', 'src/a.ts'), '@src/a.ts');
		// 根未知时没有相对基准，退回绝对路径。
		assert.equal(mentionPathOf('', 'E:/work/repo', 'src/a.ts'), '@E:/work/repo/src/a.ts');
	});

	t.test('吸顶路径是从仓库根起的完整路径', () => {
		// 吸顶时上游各级已被压到该行上方，只有完整路径才读得出它在哪里。
		const tree = nestedRowsOf(changeRowsOf([
			entry('src/client/translate/a.ts'), entry('src/server/b.ts'),
		], new Set()));
		const src = tree[0];
		assert.equal(src.kind, 'folder');
		assert.equal(stickyPathOf(src.row), 'src/', '分叉层的吸顶路径只到该层');
		const client = src.children[0];
		assert.equal(client.kind, 'folder');
		assert.equal(stickyPathOf(client.row), 'src/client/translate/', '单链已在建树时合并，路径是完整的那一段');
	});

	t.test('吸顶路径带尾斜杠以区分同名文件', () => {
		const tree = nestedRowsOf(changeRowsOf([entry('a/b.ts')], new Set()));
		assert.equal(stickyPathOf(tree[0].row), 'a/');
	});

	t.test('倒序时同层文件夹与文件都按路径倒排', () => {
		// 日志树用倒序：最新的启动排在最前，文件夹同样从新到旧。
		const rows = changeRowsOf([
			entry('2026-10-30/logcat-a.log'), entry('2026-10-31/logcat-b.log'),
		], new Set(), true);
		assert.deepEqual(shape(rows), ['▸2026-10-31', '2026-10-31/logcat-b.log', '▸2026-10-30', '2026-10-30/logcat-a.log']);
		const files = changeRowsOf([entry('d/b.log'), entry('d/a.log')], new Set(), true);
		assert.deepEqual(shape(files), ['▸d', 'd/b.log', 'd/a.log']);
		// 默认仍是升序，更改区不受影响。
		assert.deepEqual(shape(changeRowsOf([entry('d/b.log'), entry('d/a.log')], new Set())), ['▸d', 'd/a.log', 'd/b.log']);
	});
});
