/**
 * 隔离仓库夹具：建仓库、固定身份与可选的初始内容。
 *
 * 身份与建仓参数由调用方给出，因此各测试文件共用同一份建仓步骤而保留自己的初始状态。
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../harness.mjs';

/**
 * 建一个已配置身份的隔离仓库。
 *
 * @param options - 前缀、提交身份与可选的初始内容回调。
 * @returns 仓库路径与 git / 写文件辅助函数。
 */
export function makeRepo({ prefix = 'gg-repo-', email = 'test@example.com', name = 'Test', setup } = {}) {
	const repo = tempPath(prefix);
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const write = (file, content) => { writeFileSync(join(repo, file), content); };
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', email);
	git('config', 'user.name', name);
	if (setup !== undefined) setup({ repo, git, write });
	return { repo, git, write };
}

/**
 * 建一个模板仓库，供各用例复制出独立副本，省去重复的建仓子进程。
 *
 * @param options - 见 {@link makeRepo}。
 * @returns 模板仓库路径与删除它的清理函数。
 */
export function makeRepoTemplate(options) {
	const handle = makeRepo(options);
	return handle;
}