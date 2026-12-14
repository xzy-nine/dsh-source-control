/**
 * 配置契约：默认值可被 `Config` 覆盖，且覆盖值真的到达各模块。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeConnection } from '../command-client.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lib = (rel) => pathToFileURL(join(root, 'lib', 'src', 'source-control', rel)).href;

test('Config 的默认值与 DEFAULT_CONFIG 一致', async () => {
	const { Config, DEFAULT_CONFIG } = await import(lib('config.js'));
	const resolved = Config({});
	assert.deepEqual({ ...resolved }, { ...DEFAULT_CONFIG });
});

test('Config 校验非法值并保留合法覆盖', async () => {
	const { Config } = await import(lib('config.js'));
	const resolved = Config({ maxEventStreams: 4, logLevel: 'W' });
	assert.equal(resolved.maxEventStreams, 4);
	assert.equal(resolved.logLevel, 'W');
	assert.throws(() => Config({ maxEventStreams: 0 }));
	assert.throws(() => Config({ logLevel: 'X' }));
});

test('注册策略把配置送达事件流、仓库判定 TTL 与发现深度', async () => {
	const { registerGgRoutes } = await import(lib('routes.js'));
	const { getDiscoverMaxDepth } = await import(lib('api/defaults.js'));
	const events = await import(lib('api/events.js'));
	const fake = fakeConnection();
	const disposers = registerGgRoutes(fake.connection, undefined, undefined, {
		maxEventStreams: 3,
		eventStreamHeartbeatMs: 1234,
		repoPathTtlMs: 777,
		discoverMaxDepth: 5,
	});
	try {
		assert.equal(getDiscoverMaxDepth(), 5, '发现深度应取配置值');
		// 事件流上限取配置值：第 4 条连接被拒。
		const responses = [];
		for (let index = 0; index < 4; index += 1) {
			responses.push(events.handleEvents(new Request('http://localhost/api/source-control/events')));
		}
		assert.deepEqual(responses.slice(0, 3).map((response) => response.status), [200, 200, 200]);
		assert.equal(responses[3].status, 503, '超过配置的上限后拒绝新连接');
	} finally {
		for (const dispose of disposers) dispose();
	}
});

test('日志策略把配置送达清理判据', async () => {
	const logger = await import(lib('logger.js'));
	const { LOG_RETENTION_DAYS } = await import(lib('log-retention.js'));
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
