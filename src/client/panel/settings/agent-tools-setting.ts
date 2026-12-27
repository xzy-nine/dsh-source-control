/**
 * Agent 工具开关：读写宿主插件配置 `source-control` 的 `agentTools` 字段。
 *
 * 宿主侧 `Config.agentTools` 为 volatile 布尔值：客户端经 `configForms` 共享表单写入，
 * 宿主在 `loader/volatile-update` 时注册或注销三个工具。`configForms` 服务缺席或配置
 * 命名空间不可用时，开关区显示说明文字。
 */
import React from 'react';
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client';
import css from '../../css/settings.module.css';
import { t } from '../../i18n.ts';

/** 配置表单快照：只取本区用到的字段。 */
interface AgentToolsFormSnapshot {
	readonly status?: string;
	readonly value?: { readonly agentTools?: unknown } | undefined;
	readonly writable?: boolean;
}

/** 配置表单的最小面。 */
interface AgentToolsForm {
	getSnapshot(): AgentToolsFormSnapshot;
	subscribe(listener: () => void): () => void;
	set(field: string, value: unknown): Promise<boolean>;
}

/** 读取 `configForms` 服务的入口；由客户端入口在 apply 时登记。 */
let configFormsSource: (() => unknown) | undefined;

/**
 * 登记取 `configForms` 服务的函数。
 *
 * @param source - 返回 `configForms` 服务的函数；undefined 归零。
 */
export function installConfigFormsSource(source: (() => unknown) | undefined): void {
	configFormsSource = source;
}

/**
 * 读取当前插件配置表单；服务或命名空间不可用时为 undefined。
 *
 * @returns 配置表单。
 */
function agentToolsForm(): AgentToolsForm | undefined {
	try {
		const service = configFormsSource?.() as { get?: (id: string) => unknown } | undefined;
		if (service === undefined || typeof service.get !== 'function') return undefined;
		return service.get('source-control') as AgentToolsForm;
	} catch {
		return undefined;
	}
}

/**
 * 订阅并读写宿主配置里的 `agentTools`。
 *
 * @returns 可用标志、当前值与写入函数。
 */
export function useAgentToolsSetting(): {
	readonly available: boolean;
	readonly enabled: boolean;
	readonly busy: boolean;
	readonly failed: boolean;
	readonly setEnabled: (next: boolean) => void;
} {
	const form = React.useMemo(() => agentToolsForm(), []);
	const [snapshot, setSnapshot] = React.useState<AgentToolsFormSnapshot | undefined>(() => form?.getSnapshot());
	const [busy, setBusy] = React.useState(false);
	const [failed, setFailed] = React.useState(false);
	React.useEffect(() => {
		if (form === undefined) return undefined;
		setSnapshot(form.getSnapshot());
		return form.subscribe(() => { setSnapshot(form.getSnapshot()); });
	}, [form]);
	const enabled = snapshot?.value?.agentTools === true;
	const available = form !== undefined && snapshot !== undefined && snapshot.status === 'ready' && snapshot.writable !== false;
	const setEnabled = React.useCallback((next: boolean): void => {
		if (form === undefined || busy) return;
		setBusy(true);
		setFailed(false);
		void form.set('agentTools', next).then((accepted) => {
			if (!accepted) setFailed(true);
		}).catch(() => { setFailed(true); }).finally(() => { setBusy(false); });
	}, [form, busy]);
	return { available, enabled, busy, failed, setEnabled };
}

/**
 * 「Agent 工具」设置区：一个开关加说明文字。
 *
 * @returns 设置区元素。
 */
export function AgentToolsSection(): React.ReactElement {
	const { available, enabled, busy, failed, setEnabled } = useAgentToolsSetting();
	if (!available) {
		return React.createElement('div', { className: css.setNote }, t("宿主配置不可用，无法读取 Agent 工具开关。"));
	}
	return React.createElement('div', { className: css.setForm },
		React.createElement('div', { className: css.setRow },
			React.createElement(Switch, {
				label: t("开启 Agent 工具（暂存、取消暂存、生成提交信息并提交）"),
				checked: enabled,
				disabled: busy,
				onChange: (next: boolean) => { if (!busy) setEnabled(next); },
			}),
			React.createElement('span', { className: css.setLabel, style: { width: 'auto' } }, t("开启 Agent 工具（暂存、取消暂存、生成提交信息并提交）")),
		),
		React.createElement('div', { className: css.setNote }, t("默认关闭。开启后 Agent 可使用源代码管理的三个工具，保存后立即生效。")),
		failed ? React.createElement('div', { className: css.setNote }, t("保存失败，请重试。")) : null,
	);
}
