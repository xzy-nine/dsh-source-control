/**
 * 测试用 Client Remote 替身：把旧 connection.rpc.call 形状适配到 sourceControl.invoke。
 */
import { artifactOf } from './helpers/test-artifacts.mjs';

const { installClientRemote } = await artifactOf('src/client/api/remote');

/** 当前安装的替身清理函数。 */
let restoreCurrent;

/**
 * 安装旧形状的命令桩。
 *
 * @param connection - 含 rpc.call 的旧接入面替身；undefined 表示卸载。
 */
export function installLegacyClientConnection(connection) {
	restoreCurrent?.();
	restoreCurrent = undefined;
	if (connection === undefined) return;
	const base = {
		async models() { return { ok: true, value: { providers: [], modelsByProvider: {}, fallback: null } }; },
		commit() { throw new Error('测试替身不提供 AI 流'); },
	};
	const namespace = new Proxy(base, {
		get(target, prop, receiver) {
			if (prop === 'then') return undefined;
			if (typeof prop !== 'string' || prop in target) return Reflect.get(target, prop, receiver);
			return async (request, signal) => {
				const reply = await connection.rpc.call('/source-control', prop, request, signal);
				if (reply !== null && typeof reply === 'object' && reply.ok === false) return reply;
				if (reply !== null && typeof reply === 'object' && reply.ok === true) return { ok: true, value: reply.value };
				return { ok: true, value: reply };
			};
		},
	});
	restoreCurrent = installClientRemote({ $mount: async () => () => {} }, () => namespace);
}
