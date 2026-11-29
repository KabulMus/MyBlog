// CI 里补装 Playwright 的 Chromium（Cloudflare Pages 这类构建机默认没有浏览器）。
// 只在 CI 环境跑（CF_PAGES / CI 有值），本机构建原样跳过。
// ⚠️ 装不上也不许中断构建：inline-scores.mjs 自己会在 launch 失败时跳过静态化。

import { spawnSync } from 'node:child_process';

const isCi = Boolean(process.env.CF_PAGES || process.env.CI);
if (!isCi) process.exit(0);

console.log('[ensure-browser] CI 环境，安装 Chromium…');
// Windows 上 npx 是 .cmd，必须经 cmd.exe 才能不靠 shell 跑（CI 走的是 Linux 那条分支）
const cmd = process.platform === 'win32' ? 'cmd.exe' : 'npx';
const args = process.platform === 'win32' ? ['/c', 'npx', 'playwright', 'install', 'chromium'] : ['playwright', 'install', 'chromium'];
const result = spawnSync(cmd, args, {
  stdio: 'inherit',
  env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
});

if (result.status !== 0) {
  console.warn('[ensure-browser] Chromium 安装失败，谱面将退回客户端渲染（构建继续）');
}
