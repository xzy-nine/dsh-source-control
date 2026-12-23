/**
 * 日志落盘实机契约：日志写进按日命名的文件夹，文件名按启动先后排列，
 * 每次启动新起一个文件；内容为 logcat 格式且每行带时间戳。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempPath } from '../../harness.mjs';

/* 本文件的用例必须串行执行：用例逐个改动 process.env 并真实落盘 */

/** 本进程启动时 setup.mjs 注入的隔离根；文件结束时还原回它。 */
const ISOLATED_HOME = process.env.DSH_SOURCE_CONTROL_HOME;

/** 本文件创建的隔离 home；文件级 after 统一删除。 */
const homes = [];
test.after(async () => {
	/*
	 * 删目录前先重置日志状态：日志模块在进程退出时会 flush，而 flush 会按记录的文件路径
	 * 重建目录——顺序反过来会把刚删掉的目录又建出来。
	 */
	const module = await import('../../../lib/src/source-control/log/logger.js');
	module.resetLogStateForTests();
	for (const home of homes) rmSync(home, { recursive: true, force: true });
	if (ISOLATED_HOME === undefined) delete process.env.DSH_SOURCE_CONTROL_HOME;
	else process.env.DSH_SOURCE_CONTROL_HOME = ISOLATED_HOME;
});

/** logcat threadtime 的一行。 */
const LOGCAT_LINE = /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}\s+\d+\s+\d+ [VDIWE] [^:]+: .*$/;

/**
 * 每个用例用独立 home，避免互相看见对方的日志。
 *
 * `initLog` 只打开文件并清理，不写任何内容：文件由第一条真实日志创建。
 */
async function freshLogger() {
	const home = tempPath('dsh-log-');
	homes.push(home);
	process.env.DSH_SOURCE_CONTROL_HOME = home;
	const module = await import('../../../lib/src/source-control/log/logger.js');
	module.resetLogStateForTests();
	module.initLog();
	return { home, module };
}

test('日志写入按日命名的文件夹，文件名为启动时刻', async () => {
	const { home, module } = await freshLogger();
	module.logInfo('test', 'first line');
	module.flushSync();
	const file = module.currentLogFile();
	assert.ok(file !== null && existsSync(file), '日志文件应已创建');
	// 目录：<home>/logs/<YYYY-MM-DD>/
	const day = file.slice(join(home, 'logs').length + 1).split(/[\\/]/)[0];
	assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
	const name = file.slice(file.lastIndexOf(file.includes('\\') ? '\\' : '/') + 1);
	// `YYYYMMDD-HHmmss.log`：按名称字典序即启动先后。
	assert.match(name, /^\d{8}-\d{6}\.log$/);
	const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
	assert.ok(lines.length >= 1, '应有本次写入');
	for (const line of lines) assert.match(line, LOGCAT_LINE);
	assert.ok(lines.some((line) => line.includes('first line')));
});

test('文件名按启动时刻命名，同一文件内的记录按写入顺序追加', async () => {
	const { home, module } = await freshLogger();
	module.logInfo('test', 'a');
	module.flushSync();
	const dir = dirname(module.currentLogFile());
	assert.equal(dirname(dir), join(home, 'logs'));
	assert.ok(existsSync(dir));
	const first = module.currentLogFile();
	// 重新初始化只重算文件名：同一秒内命中同一个文件，写入是追加而不是覆盖。
	module.resetLogStateForTests();
	const second = module.initLog();
	module.logInfo('test', 'b');
	module.flushSync();
	assert.notEqual(second, '');
	const files = readdirSync(dir).filter((name) => name.endsWith('.log'));
	assert.equal(files.length, 1, '同一秒内的启动共用一份文件');
	assert.equal(second, first);
	const text = readFileSync(second, 'utf8');
	assert.ok(text.includes('a') && text.includes('b'), '两次写入都保留');
	assert.ok(text.indexOf('a') < text.indexOf('b'), '按写入顺序追加');
});

test('清理会删除超出保留期的日文件夹', async () => {
	const { home, module } = await freshLogger();
	const stale = new Date();
	stale.setDate(stale.getDate() - 60);
	const day = `${String(stale.getFullYear())}-${String(stale.getMonth() + 1).padStart(2, '0')}-${String(stale.getDate()).padStart(2, '0')}`;
	const staleDir = join(home, 'logs', day);
	mkdirSync(staleDir, { recursive: true });
	writeFileSync(join(staleDir, '20200101-000000.log'), 'x', 'utf8');
	module.cleanLogs(new Date());
	assert.equal(existsSync(staleDir), false, '过期日文件夹应被删除');
});

test('写满字符上限时另起一份文件，记录一条不丢', async () => {
	const { module } = await freshLogger();
	const { LOG_FILE_CHAR_LIMIT } = await import('../../../lib/src/source-control/log/log-retention.js');
	const first = module.currentLogFile();
	// 每行 100 字符，写到越限为止：分片后 currentLogFile 必须换人。
	const payload = 'y'.repeat(90);
	let written = 0;
	while (module.currentLogFile() === first && written < 2000) {
		module.logInfo('split', payload);
		written += 1;
	}
	module.flushSync();
	const second = module.currentLogFile();
	assert.notEqual(second, first, '达到上限后应另起一份文件');
	const firstText = readFileSync(first, 'utf8');
	const secondText = readFileSync(second, 'utf8');
	assert.ok(firstText.length <= LOG_FILE_CHAR_LIMIT + 400, '旧文件不应明显越过上限');
	// 分片只切换文件，记录不丢：两侧的行数合计覆盖全部写入。
	const lines = firstText.trimEnd().split('\n').length + secondText.trimEnd().split('\n').length;
	assert.ok(lines >= written, `记录应全部保留（写入 ${String(written)} 次，落盘 ${String(lines)} 行）`);
});

test('单条记录超过上限时按段写入：每份文件不越限，正文一条不丢', async () => {
	const { module } = await freshLogger();
	// 上限调到合法区间下界：一条普通长度的记录就能越限。
	module.initLog({ level: 'I', retentionDays: 3, dayLimitBytes: 1024 * 1024, fileCharLimit: 1024 });
	const message = 'q'.repeat(5000);
	module.logInfo('big', message);
	module.flushSync();
	const dir = dirname(module.currentLogFile());
	const texts = readdirSync(dir).filter((name) => name.endsWith('.log'))
		.map((name) => [name, readFileSync(join(dir, name), 'utf8')]);
	assert.ok(texts.length > 1, '越限的记录应分成多份文件');
	for (const [name, text] of texts) {
		assert.ok(text.length <= 1024, `${name} 不应越过配置上限（${String(text.length)} 字符）`);
	}
	const total = texts.map(([, text]) => text).join('').split('').filter((char) => char === 'q').length;
	assert.equal(total, message.length, '正文按原样保留，未被截断或丢弃');
});

test('多行消息保留空行与末尾换行，长标签截断后仍落在上限内', async () => {
	const { module } = await freshLogger();
	module.initLog({ level: 'I', retentionDays: 3, dayLimitBytes: 1024 * 1024, fileCharLimit: 1024 });
	module.logInfo('t', 'a\n\nb\n');
	module.flushSync();
	const raw = readFileSync(module.currentLogFile(), 'utf8');
	assert.ok(raw.endsWith('\n'));
	const multi = raw.slice(0, -1).split('\n');
	assert.equal(multi.length, 4, '空行与末尾换行各生成一条记录');
	assert.equal(multi.filter((line) => line.endsWith(' I t: ')).length, 2, '两条空记录带记录头');
	module.initLog({ level: 'I', retentionDays: 3, dayLimitBytes: 1024 * 1024, fileCharLimit: 1024 });
	module.logInfo('big', 'x'.repeat(8000));
	module.logInfo('T'.repeat(60_000), 'body');
	module.flushSync();
	const dir = dirname(module.currentLogFile());
	for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.log'))) {
		const text = readFileSync(join(dir, name), 'utf8');
		assert.ok(text.length <= 1024, `${name} 不应越过配置上限（${String(text.length)} 字符）`);
	}
	const all = readdirSync(dir).filter((entry) => entry.endsWith('.log')).map((entry) => readFileSync(join(dir, entry), 'utf8')).join('');
	assert.ok(all.includes('…'), '超长标签截断后带省略号');
	assert.equal(all.split('T'.repeat(64)).length - 1, 0, '文件里不出现超长标签');
});

test('无效时间戳回退当前时间，长消息分片仍然结束', async () => {
	const { module } = await freshLogger();
	module.initLog({ level: 'I', retentionDays: 3, dayLimitBytes: 1024 * 1024, fileCharLimit: 1024 });
	module.log('I', 'client', 'x'.repeat(5000), new Date(1e20));
	module.writeRecord('I', 'client', 'y'.repeat(1000), new Date(1e20));
	module.flushSync();
	const dir = dirname(module.currentLogFile());
	const files = readdirSync(dir).filter((name) => name.endsWith('.log'));
	for (const name of files) {
		assert.match(name, /^\d{8}-\d{6}\.log$/, '文件名使用有效日期');
		const text = readFileSync(join(dir, name), 'utf8');
		assert.ok(text.length <= 1024, `${name} 不应越过配置上限（${String(text.length)} 字符）`);
	}
	const all = files.map((name) => readFileSync(join(dir, name), 'utf8')).join('');
	assert.equal(all.split('').filter((char) => char === 'x').length, 5000);
	assert.equal(all.split('').filter((char) => char === 'y').length, 1000);
});

test('复用已有文件时读取字符数，分片跳过已占用文件名', async () => {
	const { home, module } = await freshLogger();
	const { dayFolderName, logFileName } = await import('../../../lib/src/source-control/log/log-retention.js');
	const when = new Date(2026, 11, 14, 12, 0, 0);
	const dir = join(home, 'logs', dayFolderName(when));
	mkdirSync(dir, { recursive: true });
	const existing = join(dir, logFileName(when));
	writeFileSync(existing, 'z'.repeat(59_000), 'utf8');
	const occupied = join(dir, logFileName(new Date(when.getTime() + 1000)));
	writeFileSync(occupied, 'keep', 'utf8');
	module.resetLogStateForTests();
	module.writeRecord('I', 'test', 'x'.repeat(5000), when);
	module.flushSync();
	const names = readdirSync(dir).filter((name) => name.endsWith('.log')).sort();
	for (const name of names) {
		const text = readFileSync(join(dir, name), 'utf8');
		assert.ok(text.length <= 60000, `${name} 不应越过上限（${String(text.length)} 字符）`);
	}
	assert.equal(readFileSync(occupied, 'utf8'), 'keep', '已占用文件不被分片目标覆盖或追加');
	const all = names.map((name) => readFileSync(join(dir, name), 'utf8')).join('');
	assert.equal(all.split('').filter((char) => char === 'x').length, 5000);
});

test('同秒已有文件余量不足时另选未占用文件名', async () => {
	const { home, module } = await freshLogger();
	const { dayFolderName, logFileName } = await import('../../../lib/src/source-control/log/log-retention.js');
	const when = new Date(2026, 11, 15, 8, 0, 0);
	const dir = join(home, 'logs', dayFolderName(when));
	mkdirSync(dir, { recursive: true });
	const full = join(dir, logFileName(when));
	writeFileSync(full, 'z'.repeat(59_950), 'utf8');
	const occupied = join(dir, logFileName(new Date(when.getTime() + 1000)));
	writeFileSync(occupied, 'keep', 'utf8');
	module.resetLogStateForTests();
	module.writeRecord('I', 'test', 'x'.repeat(100), when);
	module.flushSync();
	assert.equal(readFileSync(full, 'utf8'), 'z'.repeat(59_950), '余量不足的已有文件不被追加');
	assert.equal(readFileSync(occupied, 'utf8'), 'keep', '已占用文件名不被使用');
	const current = module.currentLogFile();
	assert.notEqual(current, full);
	assert.notEqual(current, occupied);
	const text = readFileSync(current, 'utf8');
	assert.ok(text.length <= 60000);
	assert.ok(text.includes('x'.repeat(100)));
});

test('启动清理清空反馈暂存目录', async () => {
	const { home, module } = await freshLogger();
	const outbox = join(home, 'logs', 'outbox');
	// 上次会话提交中途失败留下的载体文件。
	mkdirSync(outbox, { recursive: true });
	writeFileSync(join(outbox, 'issue-body-1762300000000.md'), '# body', 'utf8');
	writeFileSync(join(outbox, 'comment-1762300000001-0.md'), '# log', 'utf8');
	module.cleanLogs(new Date());
	assert.deepEqual(readdirSync(outbox), [], '暂存目录应被清空');
});

test('远未到上限时不分片', async () => {
	const { module } = await freshLogger();
	const before = module.currentLogFile();
	for (let i = 0; i < 50; i += 1) module.logInfo('grow', 'z'.repeat(40));
	module.flushSync();
	assert.equal(module.currentLogFile(), before, '未到上限时不应分片');
});

test('日文件夹超限时清理最旧的文件', async () => {
	const { home, module } = await freshLogger();
	module.logInfo('test', 'current');
	module.flushSync();
	const dir = dirname(module.currentLogFile());
	const latest = module.currentLogFile().slice(module.currentLogFile().lastIndexOf(module.currentLogFile().includes('\\') ? '\\' : '/') + 1);
	// 造两份更旧的、共 16MB 的文件，超上限后最旧的先被删。
	writeFileSync(join(dir, '20000101-000000.log'), Buffer.alloc(9 * 1024 * 1024));
	writeFileSync(join(dir, '20000101-010000.log'), Buffer.alloc(9 * 1024 * 1024));
	module.cleanLogs(new Date());
	assert.equal(existsSync(join(dir, '20000101-000000.log')), false, '最旧的一份应被淘汰');
	assert.equal(existsSync(join(dir, '20000101-010000.log')), true, '较新的一份保留');
	assert.equal(existsSync(join(dir, latest)), true, '正在写入的文件不受影响');
	assert.ok(existsSync(join(home, 'logs')));
});
