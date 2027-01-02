/**
 * 路径键的归一化：仓库节点 id 与按仓库持久化的键共用同一形态。
 *
 * 实现放在 `src/shared/path-key.ts`，宿主与客户端共用同一份。
 */
export { normalizePath, slashPath, folderNameOf } from '../../shared/path-key.ts';
