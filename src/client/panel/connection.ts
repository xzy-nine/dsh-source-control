/**
 * 后端连接状态：面板断链模式的判据与重连入口。
 *
 * DSH 的 connection 服务给出连接生命周期；面板据此把当前空态切成断链模式。
 * 服务缺席或首次连接尚未出结果时读作未断链，断链模式不出现。
 */
import React from 'react';

/** DSH 连接状态。 */
export type ConnectionStateValue = 'connected' | 'disconnected' | 'connecting';

/** 连接状态的订阅面。 */
export interface ConnectionStateSourceLike {
	getSnapshot(): ConnectionStateValue | undefined;
	subscribe(listener: () => void): () => void;
}

/** 连接服务中面板用到的部分。 */
export interface ConnectionHandleLike {
	readonly state: ConnectionStateSourceLike;
	reconnect(): void;
}

/** 断链模式下的连接状态。 */
export interface ConnectionLost {
	readonly state: 'disconnected' | 'connecting';
}

/**
 * 订阅后端连接状态，进入断链后保持到连接恢复。
 *
 * 首次连接中的状态不触发断链模式；已显示断链后转为重连中仍保留该模式，
 * 使面板在重连期间继续说明原因并提供重连入口。
 *
 * @param connection - 连接服务；缺席时为 undefined。
 * @returns 断链模式；连接正常或服务缺席时为 null。
 */
export function useConnectionLost(connection: ConnectionHandleLike | undefined): ConnectionLost | null {
	const subscribe = React.useCallback(
		(listener: () => void) => connection?.state.subscribe(listener) ?? (() => {}),
		[connection],
	);
	const getSnapshot = React.useCallback(() => connection?.state.getSnapshot(), [connection]);
	const state = React.useSyncExternalStore(subscribe, getSnapshot);
	const [lost, setLost] = React.useState<ConnectionLost | null>(null);
	React.useEffect(() => {
		if (state === 'disconnected') { setLost({ state: 'disconnected' }); return; }
		if (state === 'connecting') { setLost((previous) => (previous === null ? null : { state: 'connecting' })); return; }
		if (state === 'connected') setLost(null);
	}, [state]);
	return lost;
}
