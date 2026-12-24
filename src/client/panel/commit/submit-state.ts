/**
 * 提交框主按钮与提交可用性的判据。
 *
 * 主按钮在「提交 / 同步 / 发布」三者间切换：停在工作区里的操作与修补上一次提交都要求提交，
 * 没有暂存改动时同步与发布才有意义。判据写成无 React 依赖的纯函数，便于直接单测。
 */

/** 提交框主按钮的动作。 */
export type PrimaryAction = 'commit' | 'sync' | 'publish';

/** 主按钮判据的输入。 */
export interface PrimaryActionInput {
	/** 工作区没有变更条目。 */
	readonly workAreaEmpty: boolean;
	/** 相对上游有领先或落后。 */
	readonly hasRemoteDiff: boolean;
	/** 当前分支是纯本地分支：有分支、无上游。 */
	readonly isUnpublishedBranch: boolean;
	/** 勾选了修补上一次提交。 */
	readonly amend: boolean;
	/**
	 * 停在未完成的合并上。
	 *
	 * 只有合并能靠提交结束；拣选、还原与变基停下时提交只应用当前这一步，主按钮不因它们让位。
	 */
	readonly merging: boolean;
}

/**
 * 取主按钮的动作。
 *
 * 合并中与修补期间优先提交：两者的唯一可做动作都是提交，让位给同步或发布会让它不可达。
 *
 * @param input - 见 {@link PrimaryActionInput}。
 * @returns 主按钮的动作。
 */
export function primaryActionOf(input: PrimaryActionInput): PrimaryAction {
	if (input.merging || input.amend) return 'commit';
	if (input.workAreaEmpty && input.hasRemoteDiff) return 'sync';
	if (input.isUnpublishedBranch && input.workAreaEmpty) return 'publish';
	return 'commit';
}

/** 双向分叉判据的输入。 */
export interface DivergenceInput {
	/** 本地领先上游的提交数。 */
	readonly ahead: number;
	/** 本地落后上游的提交数。 */
	readonly behind: number;
}

/**
 * 本地与上游是否双向分叉：双方各有对方没有的提交。
 *
 * 双向分叉时普通同步只能「合并」两侧，若用户要的是让某一侧整体覆盖另一侧，需要单独的覆盖入口。
 *
 * @param input - 见 {@link DivergenceInput}。
 * @returns 双向分叉时为 true。
 */
export function divergedOf(input: DivergenceInput): boolean {
	return input.ahead > 0 && input.behind > 0;
}

/** 提交可用性判据的输入。 */
export interface SubmitAvailabilityInput {
	/** 已暂存的路径数。 */
	readonly stagedCount: number;
	/** 勾选了修补上一次提交。 */
	readonly amend: boolean;
	/** 处于未完成的合并。 */
	readonly merging: boolean;
	/** 未解决的冲突条目数：大于零时不能提交。 */
	readonly unresolvedConflicts: number;
}

/**
 * 提交是否可用。
 *
 * 有暂存改动、勾选修补、或处于未完成的合并即可提交。待合并状态下索引可能与 HEAD 无差异
 * （冲突已按目标内容解决、或无冲突合并），该提交仍必须成立：它是结束合并的唯一动作。
 * 但只要还有未解决的冲突就不能提交：git 会以 unmerged files 拒绝，提前禁用比让它失败更清楚。
 *
 * @param input - 见 {@link SubmitAvailabilityInput}。
 * @returns 可提交时为 true。
 */
export function canSubmitOf(input: SubmitAvailabilityInput): boolean {
	if (input.unresolvedConflicts > 0) return false;
	return input.stagedCount > 0 || input.amend || input.merging;
}

/** 提交按钮禁用判据的输入。 */
export interface CommitButtonDisabledInput {
	/** 该仓库有进行中的提交类操作。 */
	readonly busy: boolean;
	/** 提交可用性，见 {@link canSubmitOf}。 */
	readonly canSubmit: boolean;
	/** 提交信息为空。 */
	readonly messageEmpty: boolean;
	/** 处于未完成的合并。 */
	readonly merging: boolean;
}

/**
 * 提交按钮是否禁用。
 *
 * 合并中不因提交信息为空而禁用：此时空信息表示沿用 git 生成的合并信息（`--no-edit`）。
 *
 * @param input - 见 {@link CommitButtonDisabledInput}。
 * @returns 禁用时为 true。
 */
export function commitButtonDisabledOf(input: CommitButtonDisabledInput): boolean {
	if (input.busy || !input.canSubmit) return true;
	return input.messageEmpty && !input.merging;
}
