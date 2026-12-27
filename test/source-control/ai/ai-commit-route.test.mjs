/**
 * AI 提交信息生成：默认走辅助模型路由、手动模型不变、自动回退会话模型、prepareCall 的 configure 与 off 覆盖。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { parallel } from '../../harness.mjs';
import { importHostModule } from '../../lib-import.mjs';
import { makeRepo } from '../../helpers/repo-maker.mjs';

const { generateAiCommit, collectAiModels } = await importHostModule('source-control/routes/ai.js');

/** 建一个带未暂存改动的隔离仓库。 */
function makeAiRepo() {
	const handle = makeRepo({
		prefix: 'gg-ai-route-', email: 'ai@example.com', name: 'AiRoute',
		setup({ git, write }) {
			write('a.txt', 'one\n');
			git('add', '-A');
			git('commit', '-q', '-m', 'first');
			write('a.txt', 'one\ntwo\n');
		},
	});
	return handle;
}

/** 收集帧。 */
async function run(generator) {
	const frames = [];
	for await (const frame of generator) frames.push(frame);
	return frames;
}

/** 可编程的 llm 替身：记录调用并返回一段文本增量。 */
function fakeLlm(overrides = {}) {
	const calls = { stream: [], prepareCall: [] };
	const llm = {
		calls,
		async *stream(opts) {
			calls.stream.push(opts);
			yield { type: 'text-delta', text: 'feat: 生成' };
			yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } };
			yield { type: 'finish', reason: { kind: 'stop' } };
		},
		async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'off' }] } }; },
		async prepareCall(config, signal, configure) {
			calls.prepareCall.push({ config, configure });
			const model = { reasoning: { efforts: [{ id: 'off' }] } };
			const controls = typeof configure === 'function' ? configure({}, model) : {};
			return {
				config: { ...config, ...controls },
				async *stream() {
					yield { type: 'text-delta', text: 'feat: 生成' };
					yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } };
					yield { type: 'finish', reason: { kind: 'stop' } };
				},
			};
		},
		...overrides,
	};
	return llm;
}

const request = (overrides = {}) => ({ repo: '', provider: 'manual-provider', model: 'manual-model', amend: false, rules: '', language: 'zh-CN', ...overrides });

parallel('AI 提交信息默认走辅助模型', (t) => {
	t.test('默认模式：resolve 返回辅助模型路由时经 prepareCall 发请求', async () => {
		const { repo } = makeAiRepo();
		try {
			const llm = fakeLlm();
			const resolved = [];
			const auxiliary = { async resolve(primary, signal) { resolved.push(typeof primary); return { route: { provider: 'aux', model: 'fast' }, configure: (c) => ({ ...c, reasoningEffort: 'low' }) }; } };
			const frames = await run(generateAiCommit(request({ repo, provider: '', model: '' }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'primary-p', model: 'primary-m' }) }),
				getAuxiliaryModel: () => auxiliary,
			}, new AbortController().signal));
			assert.equal(llm.calls.stream.length, 0, '默认路径不调用 stream');
			assert.equal(llm.calls.prepareCall.length, 1, '默认路径走 prepareCall');
			const { config, configure } = llm.calls.prepareCall[0];
			assert.equal(config.provider, 'aux');
			assert.equal(config.model, 'fast');
			assert.equal(typeof configure, 'function');
			assert.equal(llm.calls.prepareCall[0].config.model, 'fast');
			const warning = frames.find((f) => f.type === 'warning');
			assert.equal(warning?.message, '未配置专用模型，使用辅助模型');
			assert.ok(frames.some((f) => f.type === 'chunk' && f.text === 'feat: 生成'));
			assert.ok(frames.some((f) => f.type === 'done'));
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('prepareCall 的 configure 保留辅助模型档位，模型声明 off 时覆盖为 off', async () => {
		const { repo } = makeAiRepo();
		try {
			const seen = [];
			const llm = fakeLlm({
				async prepareCall(config, signal, configure) {
					const model = { reasoning: { efforts: [{ id: 'low' }, { id: 'off' }] } };
					seen.push({ model, configure });
					const controls = typeof configure === 'function' ? configure({}, model) : {};
					return {
						config: { ...config, ...controls },
						async *stream() {
							yield { type: 'text-delta', text: 'feat: 生成' };
							yield { type: 'finish', reason: { kind: 'stop' } };
						},
					};
				},
			});
			const auxiliary = {
				async resolve() {
					return { route: { provider: 'aux', model: 'fast' }, configure: (controls, model) => ({ ...controls, temperature: 0.2, reasoningEffort: model.reasoning.efforts[0].id }) };
				},
			};
			const frames = await run(generateAiCommit(request({ repo, provider: '', model: '' }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
				getAuxiliaryModel: () => auxiliary,
			}, new AbortController().signal));
			assert.ok(frames.some((f) => f.type === 'done'));
			const stats = frames.find((f) => f.type === 'stats');
			assert.equal(stats?.stats.model, 'aux/fast');
			const { configure, model } = seen[0];
			const withOff = configure({ reasoningEffort: 'low', temperature: 0.2 }, model);
			assert.equal(withOff.temperature, 0.2, '保留 configure 给出的其它控制项');
			assert.equal(withOff.reasoningEffort, 'off', '模型声明 off 档位时覆盖为 off');
			const withoutOff = configure({ reasoningEffort: 'low' }, { reasoning: { efforts: [{ id: 'low' }] } });
			assert.equal(withoutOff.reasoningEffort, 'low', '未声明 off 时沿用 configure 给出的最低档');
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('手动模型保持 llm.stream 路径', async () => {
		const { repo } = makeAiRepo();
		try {
			const llm = fakeLlm();
			let resolveCalled = false;
			const auxiliary = { async resolve() { resolveCalled = true; return { route: { provider: 'aux', model: 'fast' } }; } };
			const frames = await run(generateAiCommit(request({ repo }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
				getAuxiliaryModel: () => auxiliary,
			}, new AbortController().signal));
			assert.equal(resolveCalled, false, '手动路径不调用 resolve');
			assert.equal(llm.calls.prepareCall.length, 0, '手动路径不调用 prepareCall');
			assert.equal(llm.calls.stream.length, 1, '手动路径调用 stream');
			assert.equal(llm.calls.stream[0].provider, 'manual-provider');
			assert.equal(llm.calls.stream[0].model, 'manual-model');
			assert.equal(frames.some((f) => f.type === 'warning' && f.message.includes('未配置专用模型')), false, '手动路径无默认告警');
			assert.ok(frames.some((f) => f.type === 'done'));
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('自动模式全部未命中：回退会话默认模型，不声明 off 时保留 prepareCall 给出的最低档', async () => {
		const { repo } = makeAiRepo();
		try {
			const llm = fakeLlm({
				async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'low' }] } }; },
			});
			let routedToPrimary = false;
			const auxiliary = {
				async resolve(primary) {
					const p = await primary();
					routedToPrimary = p.provider === 'primary-p' && p.model === 'primary-m';
					return { route: p };
				},
			};
			const frames = await run(generateAiCommit(request({ repo, provider: '', model: '' }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'primary-p', model: 'primary-m' }) }),
				getAuxiliaryModel: () => auxiliary,
			}, new AbortController().signal));
			assert.equal(routedToPrimary, true, '会话默认模型作为 primary 懒读取交给 resolve');
			assert.equal(llm.calls.prepareCall.length, 1);
			assert.equal(llm.calls.prepareCall[0].config.provider, 'primary-p');
			assert.equal(llm.calls.prepareCall[0].config.model, 'primary-m');
			assert.equal(llm.calls.prepareCall[0].configure({ reasoningEffort: 'low' }, { reasoning: { efforts: [{ id: 'low' }] } }).reasoningEffort, 'low');
			const warning = frames.find((f) => f.type === 'warning');
			assert.equal(warning?.message, '未配置专用模型，使用当前会话模型', '回退会话模型保留原文案');
			assert.ok(frames.some((f) => f.type === 'done'));
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('辅助模型服务缺席时回退会话默认模型并走 stream', async () => {
		const { repo } = makeAiRepo();
		try {
			const llm = fakeLlm({ async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'low' }] } }; } });
			const frames = await run(generateAiCommit(request({ repo, provider: '', model: '' }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'primary-p', model: 'primary-m' }) }),
			}, new AbortController().signal));
			assert.equal(llm.calls.prepareCall.length, 0);
			assert.equal(llm.calls.stream.length, 1, '回退会话模型走 stream');
			assert.equal(llm.calls.stream[0].provider, 'primary-p');
			assert.equal(llm.calls.stream[0].model, 'primary-m');
			assert.equal(llm.calls.stream[0].reasoningEffort, undefined, '未声明 off 时不发送 reasoningEffort');
			const warning = frames.find((f) => f.type === 'warning');
			assert.equal(warning?.message, '未配置专用模型，使用当前会话模型');
			assert.ok(frames.some((f) => f.type === 'done'));
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('辅助模型 resolve 抛 AUXILIARY_MODEL_UNAVAILABLE 时作为错误帧返回', async () => {
		const { repo } = makeAiRepo();
		try {
			const llm = fakeLlm();
			const auxiliary = { async resolve() { const error = new Error('auxiliary model unavailable'); error.code = 'AUXILIARY_MODEL_UNAVAILABLE'; throw error; } };
			const frames = await run(generateAiCommit(request({ repo, provider: '', model: '' }), {
				getLlm: () => llm,
				getAgentDefaultModel: () => ({ currentSelection: () => null }),
				getAuxiliaryModel: () => auxiliary,
			}, new AbortController().signal));
			assert.equal(llm.calls.stream.length, 0);
			assert.equal(llm.calls.prepareCall.length, 0);
			const error = frames.find((f) => f.type === 'error');
			assert.ok(error !== undefined);
			assert.match(error.message, /unavailable/);
			assert.equal(frames.some((f) => f.type === 'done'), false);
		} finally { rmSync(repo, { recursive: true, force: true }); }
	});

	t.test('目录返回默认模式信息：previewAutomatic 命中的辅助模型路由', async () => {
		const model = { previewAutomatic: () => ({ provider: 'aux', model: 'fast' }) };
		const result = await collectAiModels({
			getLlm: () => ({ listProviders: () => [{ id: 'aux', name: 'Aux' }], listModels: async () => [{ id: 'fast' }] }),
			getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
			getAuxiliaryModel: () => model,
		});
		assert.deepEqual(result.defaultMode, { provider: 'aux', model: 'fast' });
	});

	t.test('目录返回默认模式信息：未命中时为 null', async () => {
		const model = { previewAutomatic: () => 'primary' };
		const result = await collectAiModels({
			getLlm: () => ({ listProviders: () => [{ id: 'p', name: 'P' }], listModels: async () => [{ id: 'm' }] }),
			getAgentDefaultModel: () => ({ currentSelection: () => ({ provider: 'p', model: 'm' }) }),
			getAuxiliaryModel: () => model,
		});
		assert.equal(result.defaultMode, null);
	});
});
