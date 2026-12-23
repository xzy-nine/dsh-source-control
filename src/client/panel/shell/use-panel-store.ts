/**
 * 面板的持久化状态：设置、布局、存储预取与上屏时钟。
 */
import React from 'react';
import { loadSettings } from '../settings/settings.ts';
import { useAiModelCatalog, type AiModelCatalogRead } from '../settings/settings-ai.ts';
import { migrateLegacyDrafts, primeStorage, storageReady as storagePrimed } from '../../store/storage.ts';
import { migrateLegacyState } from '../../api/index.ts';
import { usePanelLayout, useRefreshClock } from '../use-panel-layout.ts';
import type { Settings } from '../../shared/types.ts';

/** 面板持久化状态与设置面板的开关状态。 */
export interface PanelStore {
	readonly settings: Settings;
	readonly setSettings: React.Dispatch<React.SetStateAction<Settings>>;
	readonly aiModelRead: AiModelCatalogRead | null;
	readonly settingsOpen: boolean;
	readonly setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
	readonly settingsTab: 'repo' | 'global' | 'feedback';
	readonly setSettingsTab: React.Dispatch<React.SetStateAction<'repo' | 'global' | 'feedback'>>;
	readonly settingsAnchor: { id: string; serial: number } | null;
	readonly setSettingsAnchor: React.Dispatch<React.SetStateAction<{ id: string; serial: number } | null>>;
	readonly rescanPending: React.RefObject<boolean>;
	readonly layout: ReturnType<typeof usePanelLayout>;
	readonly refreshClock: number;
	readonly graphScrollRef: React.RefObject<HTMLDivElement | null>;
	readonly storageReady: boolean;
}

/**
 * 持有设置、布局与存储预取状态。
 *
 * @param cwd - 当前工作区根；没有工作区时不预取。
 * @returns 面板的持久化状态。
 */
export function usePanelStore(cwd: string | undefined): PanelStore {
	const [settings, setSettings] = React.useState<Settings>(() => loadSettings());
	const aiModelRead = useAiModelCatalog();
	const [settingsOpen, setSettingsOpen] = React.useState(false);
	/** 打开设置时直接落位的页签；仓库区标题行与反馈入口各自指定。 */
	const [settingsTab, setSettingsTab] = React.useState<'repo' | 'global' | 'feedback'>('repo');
	/** 设置面板打开后要滚动到的分区锚点；重复请求时用序号触发再次滚动。 */
	const [settingsAnchor, setSettingsAnchor] = React.useState<{ id: string; serial: number } | null>(null);
	/**
	 * 待重扫标志：命令写进终端后置位，窗口重新获得焦点时重扫一次。
	 *
	 * 克隆在终端里何时结束无法观测，因此不在面板里定时重扫——定时重扫会在克隆期间
	 * 反复做整棵仓库树的发现与领先/落后拉取，与服务端争抢资源。
	 */
	const rescanPending = React.useRef(false);
	/** 宿主持久化是否已预取完成：筛选在完成之后再读，否则读到的是回退值。 */
	const [storageReady, setStorageReady] = React.useState(() => storagePrimed());
	const layout = usePanelLayout();
	const refreshClock = useRefreshClock();
	const graphScrollRef = React.useRef<HTMLDivElement | null>(null);
	/*
	 * 宿主状态预取。
	 *
	 * 预取是异步的，而上面这些 useState 的初始值在挂载时同步取过；那时缓存还空着，拿到的是回退值，
	 * 且 useState 的初始值不会随预取完成自动重算 —— 不显式回填，每次进入都会显示默认值（表现为
	 * 「设置每次都被重置」）。预取完成后因此把这几项按真实值重新写入。
	 *
	 * 状态迁移与预取串行，且预取完成才回填：设置面板、布局高度都只在用户打开时可见，与首屏三区
	 * 无关，因此不占用首屏关键路径。仓库位置由宿主在发现命令里自行读取，这里不预取。
	 */
	React.useEffect(() => {
		if (cwd === undefined) return undefined;
		let disposed = false;
		const prepare = async (): Promise<void> => {
			// 先迁移浏览器里的旧数据，再预取：顺序反了会把旧值当成已迁移。
			await migrateLegacyDrafts(cwd);
			await migrateLegacyState(cwd);
			await primeStorage(cwd);
			if (disposed) return;
			setSettings(loadSettings());
			layout.reload();
			// 引用筛选也按仓库回填；标记就绪让载入 effect 重跑一次。
			setStorageReady(true);
		};
		void prepare();
		return () => { disposed = true; };
	}, [cwd]);
	return {
		settings, setSettings, aiModelRead, settingsOpen, setSettingsOpen, settingsTab, setSettingsTab, settingsAnchor, setSettingsAnchor,
		rescanPending, layout, refreshClock, graphScrollRef, storageReady,
	};
}
