/**
 * 差异页取数身份的判定：过期结果不能装进页面，失败与过期也要分开处理。
 *
 * 纯函数层，无进程级共享状态，用例并发执行；并发前提见 test/harness.mjs。
 */
import { artifactOf, loadArtifact } from '../../helpers/test-artifacts.mjs';
import assert from 'node:assert/strict';
import { parallel } from '../../harness.mjs';

const { isCurrentDiffRequest, nextDiffRequest } = await loadArtifact("src/client/diff/request-identity");

parallel('差异页取数身份', (t) => {
	t.test('序号递增，文件与作用域取自发起时的页面', () => {
		const first = nextDiffRequest(null, { path: 'a.ts', scope: 's1' }, false);
		assert.deepEqual(first, { seq: 1, path: 'a.ts', scope: 's1', staged: false });
		const second = nextDiffRequest(first, { path: 'b.ts', scope: 's1' }, true);
		assert.deepEqual(second, { seq: 2, path: 'b.ts', scope: 's1', staged: true });
	});

	t.test('仍是最后发出且页面未变时结果有效', () => {
		const page = { path: 'a.ts', scope: 's1' };
		const request = nextDiffRequest(null, page, false);
		assert.equal(isCurrentDiffRequest(request, request, page), true);
	});

	t.test('动作收尾发出的重取在新文件上过期：序号是新的一条，文件不是', () => {
		const oldPage = { path: 'a.ts', scope: 's1' };
		const first = nextDiffRequest(null, oldPage, false);
		// 用户切到 b.ts，页面重发一条；随后 a.ts 上动作收尾那条才回来。
		const currentPage = { path: 'b.ts', scope: 's1' };
		const second = nextDiffRequest(first, currentPage, false);
		assert.equal(isCurrentDiffRequest(second, first, currentPage), false, '旧文件的取数不能写进新文件的页面');
	});

	t.test('同文件换作用域后旧结果过期', () => {
		const request = nextDiffRequest(null, { path: 'a.ts', scope: 's1' }, false);
		const movedPage = { path: 'a.ts', scope: 's2' };
		assert.equal(isCurrentDiffRequest(request, request, movedPage), false, '作用域不同就不是同一页内容');
	});

	t.test('后到的旧请求被新请求取代', () => {
		const page = { path: 'a.ts', scope: 's1' };
		const first = nextDiffRequest(null, page, false);
		const second = nextDiffRequest(first, page, false);
		assert.equal(isCurrentDiffRequest(second, first, page), false, '被取代的那条已过期');
	});
});