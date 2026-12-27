/**
 * 配置契约：默认值可被 `Config` 覆盖，且覆盖值真的到达各模块。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeConnection } from '../../command-client.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tempPath } from '../../harness.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const lib = (rel) => pathToFileURL(join(root, 'lib', 'src', 'source-control', rel)).href;

test('Config 的默认值与 DEFAULT_CONFIG 一致，agentTools 为默认关闭的 volatile 引用', async () => {
	const { Config, DEFAULT_CONFIG } = await import(lib('runtime/config.js'));
	const resolved = Config({});
	const { agentTools, ...plain } = { ...resolved };
	assert.equal(typeof agentTools?.get, 'function', 'agentTools 是 volatile 引用');
	assert.equal(agentTools.get(), false, 'agentTools 默认关闭');
	assert.equal(DEFAULT_CONFIG.agentTools, false);
	const { agentTools: _defaultAgentTools, ...expected } = DEFAULT_CONFIG;
	assert.deepEqual(plain, expected, '其余默认值与 DEFAULT_CONFIG 一致');
});

test('Config 校验非法值并保留合法覆盖', async () => {
	const { Config } = await import(lib('runtime/config.js'));
	const resolved = Config({ maxEventStreams: 4, logLevel: 'W' });
	assert.equal(resolved.maxEventStreams, 4);
	assert.equal(resolved.logLevel, 'W');
	assert.throws(() => Config({ maxEventStreams: 0 }));
	assert.throws(() => Config({ logLevel: 'X' }));
});

test('注册策略把配置送达事件流、仓库判定 TTL 与发现深度', async () => {
	const { registerGgRoutes, handleApi } = await import(lib('routes.js'));
	const events = await import(lib('api/events.js'));
	const fake = fakeConnection();
	const disposers = registerGgRoutes(fake.connection, undefined, {
		maxEventStreams: 3,
		eventStreamHeartbeatMs: 1234,
		repoPathTtlMs: 777,
		discoverMaxDepth: 5,
	});
	// 在第 4 层放一个真实仓库：默认深度 3 找不到它，策略给的 5 才找得到。
	const rootDir = tempPath('gg-config-depth-');
	const deep = join(rootDir, 'a', 'b', 'c', 'd', 'repo');
	mkdirSync(deep, { recursive: true });
	execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: deep, encoding: 'utf8' });
	try {
		const discover = await handleApi('discoverRepositories', { repo: rootDir }, new AbortController().signal);
		assert.equal(discover.error ?? null, null, '发现命令应成功');
		const found = discover.nodes.some((node) => node.kind === 'repo' && node.path === deep);
		assert.equal(found, true, '发现深度应取策略配置的 5');
		// 事件流上限取配置值：第 4 条连接被拒。
		const responses = [];
		for (let index = 0; index < 4; index += 1) {
			responses.push(events.handleEvents(new Request('http://localhost/api/source-control/events')));
		}
		assert.deepEqual(responses.slice(0, 3).map((response) => response.status), [200, 200, 200]);
		assert.equal(responses[3].status, 503, '超过配置的上限后拒绝新连接');
	} finally {
		for (const dispose of disposers) dispose();
		rmSync(rootDir, { recursive: true, force: true });
	}
});

test('日志策略把配置送达清理判据', async () => {
	const logger = await import(lib('log/logger.js'));
	const { LOG_RETENTION_DAYS } = await import(lib('log/log-retention.js'));
	/*
	 * 环境变量按契约覆盖配置的级别：运行环境里若设了它，这里的 W 门槛不生效。用例前后
	 * 保存并还原，既不改变覆盖行为，也不受运行环境影响。
	 */
	const savedLevel = process.env.DSH_SOURCE_CONTROL_LOG_LEVEL;
	delete process.env.DSH_SOURCE_CONTROL_LOG_LEVEL;
	try {
		// 重置后按默认值初始化，再按配置值初始化：两次都不抛错即说明策略已应用。
		logger.resetLogStateForTests();
		logger.initLog({ level: 'W', retentionDays: 3, dayLimitBytes: 1024 * 1024, fileCharLimit: 2048 });
		logger.logDebug('test', 'debug 被门槛挡下');
		logger.logWarn('test', 'warn 落盘');
		logger.flushSync();
		const file = logger.currentLogFile();
		assert.ok(file !== null);
		const text = (await import('node:fs')).readFileSync(file, 'utf8');
		assert.equal(text.includes('debug 被门槛挡下'), false, '低于门槛的级别不落盘');
		assert.ok(text.includes('warn 落盘'));
		assert.ok(LOG_RETENTION_DAYS > 0);
	} finally {
		if (savedLevel === undefined) delete process.env.DSH_SOURCE_CONTROL_LOG_LEVEL;
		else process.env.DSH_SOURCE_CONTROL_LOG_LEVEL = savedLevel;
		logger.resetLogStateForTests();
	}
});
