/**
 * 进行中的仓库操作：合并、拣选、还原与变基。
 *
 * 判定写在宿主（读 git 目录里的状态文件），展示文案与中止命令在两端各取所需；宿主与客户端
 * 各自打包，因此像 `conflict-kind.ts` 一样放进两端都有的 `src/shared/`。
 *
 * 运行时无平台依赖。
 */

/** 停在工作区里等待收尾的操作。 */
export type RepoOperation = 'merge' | 'cherry-pick' | 'revert' | 'rebase';

/** 操作名：接口文案与中止动作共用这一份。 */
export const REPO_OPERATION_TEXT: Readonly<Record<RepoOperation, string>> = {
	merge: '合并',
	'cherry-pick': '拣选',
	revert: '还原',
	rebase: '变基',
};

/**
 * 判定一个取值是否为已知操作。
 *
 * 参数与响应载荷都可能缺省或不是已知操作，返回值为 null 时由调用方按默认处理。
 *
 * @param value - 待判定的取值。
 * @returns 已知操作时为该操作，其余为 null。
 */
export function repoOperationOf(value: unknown): RepoOperation | null {
	return value === 'merge' || value === 'cherry-pick' || value === 'revert' || value === 'rebase' ? value : null;
}
