/**
 * 工作区快照的公共字段：分支、上游与停下的操作。
 *
 * 宿主给出快照、客户端读快照，两端各自声明条目类型，字段与含义只有这一份。运行时无平台依赖。
 */
import type { RepoOperation } from './repo-operation.js';

/** 一次工作区快照里与变更条目无关的部分。 */
export interface WorkingTreeStateFields {
	/** 读快照时的 HEAD 提交哈希；尚无提交时为 null。 */
	readonly head: string | null;
	/** 当前分支短名；分离头指针时为 null。 */
	readonly branch: string | null;
	/** 上游短名；无上游或上游引用不存在时为 null。 */
	readonly upstream: string | null;
	/** 相对上游的领先提交数。 */
	readonly ahead: number;
	/** 相对上游的落后提交数。 */
	readonly behind: number;
	/** 停在工作区里等待收尾的操作；没有时为 null。合并即 `operation === 'merge'`。 */
	readonly operation: RepoOperation | null;
	/** 是否因条目上限而截断：为 true 时 entries 只是前一部分。 */
	readonly truncated: boolean;
}
