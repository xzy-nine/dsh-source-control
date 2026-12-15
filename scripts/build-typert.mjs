/**
 * 生成 Typert Host 反射与 Host-for-Client Remote 贡献。
 *
 * 生成器按 DSH 主仓库的工作区布局发现包（根 tsconfig.host.json 引用 packages/<包>）。
 * 本插件把待分析源码复制到临时工作区执行官方生成器，再把四个产物写回 lib/。
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceTypertGenerator, writeWorkspaceArtifacts } from '@deepseek-ai/dsh-typert-generator';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = join(root, '.typert-workspace');
const packageName = 'dsh-source-control';
const packageDir = join(workspace, 'packages', packageName);
const protocolDir = join(workspace, 'packages', 'dsh-typert-protocol');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tsconfig = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8'));
// 生成器把 lib/<路径> 映射到 src/<路径>；宿主 tsc 的产物位于 lib/src/，
// 这里仅在临时工作区把入口改写成映射后的形状，不改变发布包的真实导出。
manifest.exports['.'] = { types: './lib/index.d.ts', default: './lib/index.js' };
manifest.exports['./types'] = { types: './lib/remote-types.d.ts', default: './lib/remote-types.js' };

rmSync(workspace, { recursive: true, force: true });
mkdirSync(packageDir, { recursive: true });
cpSync(join(root, 'src'), join(packageDir, 'src'), { recursive: true });
writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest, null, 2));
// 生成器按工作区包名识别 @Remote 等协议符号；把协议包源码一并放入临时工作区。
const protocolRoot = join(root, 'node_modules', '@deepseek-ai', 'dsh-typert-protocol');
cpSync(join(protocolRoot, 'src'), join(protocolDir, 'src'), { recursive: true });
cpSync(join(protocolRoot, 'package.json'), join(protocolDir, 'package.json'));
writeFileSync(join(protocolDir, 'tsconfig.json'), JSON.stringify({
  compilerOptions: tsconfig.compilerOptions,
  include: ['src/**/*.ts'],
}, null, 2));
writeFileSync(join(packageDir, 'tsconfig.json'), JSON.stringify({
  compilerOptions: tsconfig.compilerOptions,
  include: ['src/**/*.ts'],
  exclude: ['node_modules', 'src/client'],
}, null, 2));
writeFileSync(join(workspace, 'tsconfig.host.json'), JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    skipLibCheck: true,
    esModuleInterop: true,
    resolveJsonModule: true,
    types: ['node'],
    lib: ['ES2022', 'DOM'],
    noEmit: true,
    paths: {
      '@deepseek-ai/dsh-typert-protocol': ['./packages/dsh-typert-protocol/src/index.ts'],
      '@deepseek-ai/dsh-typert-protocol/*': ['./packages/dsh-typert-protocol/src/*'],
    },
  },
  files: [],
  references: [{ path: `./packages/${packageName}` }, { path: './packages/dsh-typert-protocol' }],
}, null, 2));

try {
  const generator = new WorkspaceTypertGenerator(workspace, { checkDiagnostics: false });
  if (process.env.DEBUG_TYPERT) {
    console.log('discover', JSON.stringify(generator.discover(['host'])));
    console.log('manifest keys', Object.keys(manifest.exports));
  }
  const artifacts = generator.generateContributors(['host']);
  if (artifacts.length === 0) throw new Error('Typert 生成器没有发现贡献包');
  writeWorkspaceArtifacts(workspace, artifacts);
  const lib = join(root, 'lib');
  mkdirSync(lib, { recursive: true });
  const files = ['typert.host.js', 'typert.host.d.ts', 'typert.remote-client.js', 'typert.remote-client.d.ts', 'typert.remote-client.d.ts.map'];
  for (const file of files) {
    const from = join(packageDir, 'lib', file);
    if (!existsSync(from)) { console.warn(`[typert] 产物缺失：${file}`); continue; }
    cpSync(from, join(lib, file));
  }
  console.log(`[typert] ${files.length} 个产物已写入 lib/`);
} finally {
  if (!process.env.KEEP_TYPERT_STAGING) rmSync(workspace, { recursive: true, force: true });
}
