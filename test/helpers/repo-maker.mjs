/**
 * 隔离仓库夹具：建仓库、固定身份、初始内容与文件写入辅助。
 *
 * 身份、提交身份与初始内容由调用方给出，建仓步骤只在同一处。
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempPath } from '../harness.mjs';

/**
 * 建一个已配置身份的隔离仓库。
 *
 * @param options - 前缀、提交身份、git 最大输出量与可选的初始内容回调。
 * @returns 仓库路径与 git / 写文件辅助函数。
 */
export function makeRepo({ prefix = 'gg-repo-', email = 'test@example.com', name = 'Test', maxBuffer = 64 * 1024 * 1024, setup } = {}) {
	const repo = tempPath(prefix);
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer });
	const write = (file, content) => { writeFileSync(join(repo, file), content); };
	const writeBytes = (file, bytes) => { writeFileSync(join(repo, file), Buffer.from(bytes)); };
	git('init', '-q', '-b', 'main');
	git('config', 'user.email', email);
	git('config', 'user.name', name);
	if (setup !== undefined) setup({ repo, git, write, writeBytes });
	return { repo, git, write, writeBytes };
}

/**
 * 建一个模板仓库，供各用例复制出独立副本，省去重复的建仓子进程。
 *
 * @param options - 见 {@link makeRepo}。
 * @returns 模板仓库路径与建仓辅助函数。
 */
export function makeRepoTemplate(options) {
	return makeRepo(options);
}
