/**
 * 有界映射表，宿主与客户端共用容量与淘汰顺序实现。
 *
 * 运行时无平台依赖，两边各自打包；LRU 次序与存取委托给 `lru-cache`，
 * 这里只保留批量淘汰到目标比例、值包装与旧到新遍历的适配。
 */
import { LRUCache } from 'lru-cache';

/**
 * 缓存超限后一次淘汰一批的目标比例，避免每次写入都在容量边界淘汰。
 */
export const TRIM_RATIO = 0.75;

/** 缓存容量配置。 */
export interface CacheLimit {
	/** 允许保留的最大条目数。 */
	readonly limit: number;
	/** 超限时淘汰到的比例：淘汰后条目数为 `ceil(limit * ratio)`。默认为 0.8。 */
	readonly ratio?: number;
}

/** `lru-cache` 不存 undefined，所有值以这个包装存入。 */
interface Stored<V> {
	readonly value: V;
}

/**
 * 按最近使用顺序淘汰的映射表。
 *
 * `get` 命中即把该键移到最新，淘汰从最旧一端开始；`peek` 与 `has` 不改变次序。容量只由构造参数决定。
 * 删除与清空保留其余键的次序。`V` 为 undefined 的值仍按存在处理。
 */
export class LruMap<K, V> {
	private readonly cache: LRUCache<K & {}, Stored<V>>;
	private readonly maxSize: number;
	private readonly ratio: number;

	/**
	 * @param options - 容量与淘汰比例。
	 */
	constructor(options: CacheLimit) {
		this.maxSize = Math.max(1, Math.trunc(options.limit));
		const ratio = options.ratio ?? 0.8;
		this.ratio = ratio > 0 && ratio <= 1 ? ratio : 0.8;
		// 多留一个空位：写入后由 trim 统一淘汰到目标比例，避免 lru-cache 逐项自动淘汰。
		this.cache = new LRUCache<K & {}, Stored<V>>({ max: this.maxSize + 1 });
	}

	/** 当前条目数。 */
	get size(): number {
		return this.cache.size;
	}

	/** 允许保留的最大条目数。 */
	get limit(): number {
		return this.maxSize;
	}

	/**
	 * 取值；命中后把该键移到最新。
	 *
	 * @param key - 键。
	 * @returns 已缓存的值；未缓存时为 undefined。
	 */
	get(key: K): V | undefined {
		return this.cache.get(key as K & {})?.value;
	}

	/**
	 * 取值但不改变次序。
	 *
	 * @param key - 键。
	 * @returns 已缓存的值；未缓存时为 undefined。
	 */
	peek(key: K): V | undefined {
		return this.cache.peek(key as K & {})?.value;
	}

	/**
	 * @param key - 键。
	 * @returns 是否已缓存该键（不改变次序）。
	 */
	has(key: K): boolean {
		return this.cache.has(key as K & {});
	}

	/**
	 * 写值；写入后超容时按插入序淘汰最旧的若干个。
	 *
	 * @param key - 键。
	 * @param value - 值。
	 * @returns 本对象，便于连续写入。
	 */
	set(key: K, value: V): this {
		this.cache.set(key as K & {}, { value });
		if (this.cache.size > this.maxSize) this.trim();
		return this;
	}

	/**
	 * 删键。
	 *
	 * @param key - 键。
	 * @returns 原先是否存在该键。
	 */
	delete(key: K): boolean {
		return this.cache.delete(key as K & {});
	}

	/** 清空。 */
	clear(): void {
		this.cache.clear();
	}

	/**
	 * 按键的新旧顺序（旧到新）遍历键。
	 *
	 * @returns 键的迭代器。
	 */
	keys(): IterableIterator<K> {
		return this.cache.rkeys() as IterableIterator<K>;
	}

	/**
	 * 按键的新旧顺序（旧到新）遍历条目。
	 *
	 * 供按值预算做淘汰的调用方使用：`keys()` 只能拿到键，淘汰时还要按值算总量。
	 *
	 * @returns 条目的迭代器。
	 */
	*entriesForBudget(): IterableIterator<[K, V]> {
		for (const [key, stored] of this.cache.rentries()) {
			yield [key as K, (stored as Stored<V>).value];
		}
	}

	/**
	 * 淘汰到给定条目数。
	 *
	 * 目标条目数在进入循环前取定，删够即停：与逐项重算等价，但只走一遍迭代器。
	 *
	 * @param target - 目标条目数；不小于当前条目数时不做任何事。
	 * @returns 无。
	 */
	trim(target: number = Math.max(1, Math.ceil(this.maxSize * this.ratio))): void {
		if (this.cache.size <= target) return;
		for (const key of [...this.cache.rkeys()]) {
			if (this.cache.size <= target) return;
			this.cache.delete(key);
		}
	}
}
