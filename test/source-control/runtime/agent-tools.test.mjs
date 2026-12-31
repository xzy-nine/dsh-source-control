/**
 * Agent 工具：默认不注册；开启后注册、关闭后注销；暂存/取消暂存指定文件与文件夹；生成并提交（成功、生成失败不提交）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { importHostModule } from '../../lib-import.mjs';
import { cloneTemplate, makeRepoTemplate } from '../../helpers/repo-maker.mjs';

const toolsModule = await importHostModule('source-control/agent-tools.js');
const { Config } = await importHostModule('source-control/runtime/config.js');

/** 一个最少形状的工具定义器：原样返回选项。 */
const defineTool = (options) => options;

/** 带少量改动与子目录的模板仓库；各用例复制出独立副本。 */
const workTemplate = makeRepoTemplate({
	prefix: 'gg-agent-tools-', email: 'agent@example.com', name: 'Agent',
	setup({ git, write }) {
		mkdirSync(join(git('rev-parse', '--show-toplevel').trim(), 'dir'), { recursive: true });
		write('base.txt', 'base\n');
		write('dir/a.txt', 'a\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'first');
		write('base.txt', 'base changed\n');
		write('dir/a.txt', 'a changed\n');
		write('dir/b.txt', 'b\n');
	},
});
test.after(() => rmSync(workTemplate.repo, { recursive: true, force: true }));

/** 建一个带少量改动与子目录的仓库。 */
function makeWorkRepo() {
	return cloneTemplate(workTemplate.repo, { prefix: 'gg-agent-tools-copy-' });
}

/** 收集 git 命令输出。 */
const gitLines = (git, ...args) => git(...args).split(/\r?\n/).filter(Boolean);

/** 造一个注册表替身，记录注册与注销。 */
function fakeTools() {
	const registered = new Map();
	const tools = {
		registered,
		register(def) {
			registered.set(def.name, def);
			return () => { registered.delete(def.name); };
		},
	};
	return tools;
}

/** 执行上下文：带调用会话 header 的 cwd。 */
const execOf = (cwd) => ({ signal: new AbortController().signal, agent: { session: { header: { cwd } } } });

/** 造一个监听 volatile 更新的上下文。 */
function fakeHost() {
	const listeners = new Map();
	const ctx = {
		tools: fakeTools(),
		get(name) { return name === 'tools' ? ctx.tools : name === 'workingDirectory' ? ctx.workingDirectory : undefined; },
		on(event, fn) { listeners.set(event, fn); return () => { listeners.delete(event); }; },
		emitVolatile(paths) { listeners.get('loader/volatile-update')?.(paths); },
		workingDirectory: undefined,
	};
	return ctx;
}

/** 一个可控的 Config：业务代码读 `.get()`。 */
function configOf(value) {
	return { agentTools: { get: () => value } };
}

test('Config.agentTools 默认关闭且为 volatile 字段', () => {
	const resolved = Config({});
	assert.equal(typeof resolved.agentTools?.get, 'function', 'agentTools 是 volatile 引用');
	assert.equal(resolved.agentTools.get(), false, '默认关闭');
});

test('默认关闭：不调用 ctx.tools.register，模型看不到任何工具 schema', () => {
	const ctx = fakeHost();
	const dispose = toolsModule.installAgentTools(ctx, configOf(false), {}, { defineTool });
	assert.equal(ctx.tools.registered.size, 0, '关闭时零注册');
	ctx.emitVolatile([['agentTools']]);
	assert.equal(ctx.tools.registered.size, 0, 'volatile 通知后仍不注册');
	dispose();
});

test('开启即注册三工具，关闭即注销，卸载一并释放', () => {
	const ctx = fakeHost();
	const cfg = configOf(false);
	const dispose = toolsModule.installAgentTools(ctx, cfg, {}, { defineTool });
	assert.equal(ctx.tools.registered.size, 0);
	cfg.agentTools.get = () => true;
	ctx.emitVolatile([['agentTools']]);
	assert.deepEqual([...ctx.tools.registered.keys()].sort(), [...toolsModule.AGENT_TOOL_NAMES].sort());
	assert.equal(ctx.tools.registered.get('source_control_stage').name, 'source_control_stage');
	// 重复通知幂等：不重复注册、不重复释放。
	ctx.emitVolatile([['agentTools']]);
	assert.equal(ctx.tools.registered.size, 3);
	cfg.agentTools.get = () => false;
	ctx.emitVolatile([['agentTools']]);
	assert.equal(ctx.tools.registered.size, 0, '关闭即注销');
	cfg.agentTools.get = () => true;
	ctx.emitVolatile([['agentTools']]);
	assert.equal(ctx.tools.registered.size, 3, '再次开启重新注册');
	dispose();
	assert.equal(ctx.tools.registered.size, 0, '插件卸载一并释放');
	cfg.agentTools.get = () => true;
	ctx.emitVolatile([['agentTools']]);
	assert.equal(ctx.tools.registered.size, 0, '卸载后不再响应通知');
});

test('开启初始值：安装即注册，不等待首次 volatile 通知', () => {
	const ctx = fakeHost();
	const dispose = toolsModule.installAgentTools(ctx, configOf(true), {}, { defineTool });
	assert.equal(ctx.tools.registered.size, 3);
	dispose();
});

test('暂存与取消暂存：指定文件、文件夹与空数组全部', async () => {
	const { repo, git } = makeWorkRepo();
	const ctx = fakeHost();
	const dispose = toolsModule.installAgentTools(ctx, configOf(true), {}, { defineTool });
	try {
		const stage = ctx.tools.registered.get('source_control_stage');
		const unstage = ctx.tools.registered.get('source_control_unstage');
		await stage.execute({ paths: ['base.txt'] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only'), ['base.txt'], '指定文件暂存');

		await stage.execute({ paths: ['dir'] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only').sort(), ['base.txt', 'dir/a.txt', 'dir/b.txt'], '暂存文件夹收进目录下全部改动');

		await unstage.execute({ paths: ['dir'] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only'), ['base.txt'], '取消暂存文件夹');

		await unstage.execute({ paths: ['base.txt'] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only'), [], '取消暂存指定文件');

		await stage.execute({ paths: [] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only').sort(), ['base.txt', 'dir/a.txt', 'dir/b.txt'], '空数组暂存全部');

		await unstage.execute({ paths: [] }, execOf(repo));
		assert.deepEqual(gitLines(git, 'diff', '--cached', '--name-only'), [], '空数组取消全部');

		await stage.execute({ paths: ['dir'], repo }, execOf(undefined));
		assert.ok(gitLines(git, 'diff', '--cached', '--name-only').includes('dir/a.txt'), '显式 repo 优先于会话工作目录');
	} finally {
		dispose();
		rmSync(repo, { recursive: true, force: true });
	}
});

test('生成并提交：默认走辅助模型，成功返回 hash、message 与模型', async () => {
	const { repo, git } = makeWorkRepo();
	const ctx = fakeHost();
	const calls = [];
	const llm = {
		calls,
		async *stream(opts) { calls.push(opts); yield { type: 'text-delta', text: 'feat: 测试提交' }; yield { type: 'finish', reason: { kind: 'stop' } }; },
		async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'off' }] } }; },
		async prepareCall(config, signal, configure) {
			const controls = typeof configure === 'function' ? configure({}, { reasoning: { efforts: [{ id: 'off' }] } }) : {};
			return { config: { ...config, ...controls }, async *stream() { yield { type: 'text-delta', text: 'feat: 测试提交' }; yield { type: 'finish', reason: { kind: 'stop' } }; } };
		},
	};
	const aiDeps = {
		getLlm: () => llm,
		getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
		getAuxiliaryModel: () => ({ async resolve() { return { route: { provider: 'aux', model: 'fast' }, configure: (c) => c }; } }),
	};
	const dispose = toolsModule.installAgentTools(ctx, configOf(true), aiDeps, { defineTool });
	try {
		git('add', '-A');
		const commit = ctx.tools.registered.get('source_control_commit');
		const result = await commit.execute({}, execOf(repo));
		assert.match(result.hash, /^[0-9a-f]{40}$/);
		assert.equal(result.message, 'feat: 测试提交');
		assert.equal(result.model, 'aux/fast');
		assert.equal(git('rev-parse', 'HEAD').trim(), result.hash);
		assert.equal(git('log', '-1', '--format=%s').trim(), 'feat: 测试提交');
		assert.equal(calls.length, 0, '默认走 prepareCall 而非 stream');
	} finally {
		dispose();
		rmSync(repo, { recursive: true, force: true });
	}
});

test('生成失败不提交：错误帧作为工具错误返回，HEAD 不变', async () => {
	const { repo, git } = makeWorkRepo();
	const ctx = fakeHost();
	const aiDeps = {
		getLlm: () => ({ async *stream() { yield { type: 'finish', reason: { kind: 'stop' } }; }, async prepareCall() { return { config: {}, async *stream() { yield { type: 'finish', reason: { kind: 'stop' } }; } }; }, async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'off' }] } }; } }),
		getAgentDefaultModel: () => ({ currentSelection: () => null }),
		getAuxiliaryModel: () => ({ async resolve() { const error = new Error('auxiliary model unavailable'); error.code = 'AUXILIARY_MODEL_UNAVAILABLE'; throw error; } }),
	};
	const dispose = toolsModule.installAgentTools(ctx, configOf(true), aiDeps, { defineTool });
	try {
		git('add', '-A');
		const before = git('rev-parse', 'HEAD').trim();
		const commit = ctx.tools.registered.get('source_control_commit');
		await assert.rejects(() => commit.execute({}, execOf(repo)), /生成提交信息失败，未提交/);
		assert.equal(git('rev-parse', 'HEAD').trim(), before, '生成失败时 HEAD 不变');
	} finally {
		dispose();
		rmSync(repo, { recursive: true, force: true });
	}
});

test('生成的提交信息为空时不提交', async () => {
	const { repo, git } = makeWorkRepo();
	const ctx = fakeHost();
	const aiDeps = {
		getLlm: () => ({ async *stream() { yield { type: 'text-delta', text: '   ' }; yield { type: 'finish', reason: { kind: 'stop' } }; }, async prepareCall() { return { config: {}, async *stream() { yield { type: 'text-delta', text: '' }; yield { type: 'finish', reason: { kind: 'stop' } }; } }; }, async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'off' }] } }; } }),
		getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
		getAuxiliaryModel: () => ({ async resolve() { return { route: { provider: 'aux', model: 'fast' }, configure: (c) => c }; } }),
	};
	const dispose = toolsModule.installAgentTools(ctx, configOf(true), aiDeps, { defineTool });
	try {
		git('add', '-A');
		const before = git('rev-parse', 'HEAD').trim();
		const commit = ctx.tools.registered.get('source_control_commit');
		await assert.rejects(() => commit.execute({}, execOf(repo)), /生成的提交信息为空，未提交/);
		assert.equal(git('rev-parse', 'HEAD').trim(), before, '空信息时 HEAD 不变');
		assert.equal(existsSync(join(repo, 'base.txt')), true);
	} finally {
		dispose();
		rmSync(repo, { recursive: true, force: true });
	}
});
