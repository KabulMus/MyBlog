/**
 * 把 MyStatic 的站点公共样式和脚本同步到站点静态目录。
 *
 * 公共样式的唯一真源（../MyStatic）。若兄弟目录可用，构建前会自动同步；
 * 独立 CI 构建可使用仓库中已提交的同步产物。
 * 用法：
 *   node scripts/sync-static.mjs          写入
 *   node scripts/sync-static.mjs --check  只校验（CI 用），不一致则退出码 1
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIR = process.env.STATIC_DIR ?? resolve(ROOT, '..', 'MyStatic');
const TARGET = join(ROOT, 'src', 'vendor', 'site.css');
const SCRIPT_TARGET = join(ROOT, 'public', 'js', 'site.js');
const THEME_INIT_TARGET = join(ROOT, 'src', 'vendor', 'theme-init.js');
const check = process.argv.includes('--check');

const dist = join(STATIC_DIR, 'dist');
const manifestPath = join(dist, 'manifest.json');
if (!existsSync(manifestPath) && process.argv.includes('--if-available')) {
	if (process.env.STATIC_DIR) {
		throw new Error(`STATIC_DIR 未包含 dist/manifest.json：${STATIC_DIR}`);
	}
	const targets = [TARGET, SCRIPT_TARGET, THEME_INIT_TARGET];
	const missingTargets = targets.filter((target) => !existsSync(target));
	if (missingTargets.length > 0) {
		throw new Error(`MyStatic/dist 不存在，且缺少已提交的同步产物：${missingTargets.join(', ')}`);
	}
	console.log('MyStatic/dist 不存在；构建将使用仓库中已提交的公共资源');
	process.exit(0);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const source = join(dist, manifest.cssPath.replace(/^\/+/, ''));
const css = readFileSync(source);
const hash = createHash('sha256').update(css).digest('hex').slice(0, 12);
const scriptSource = join(dist, manifest.jsPath.replace(/^\/+/, ''));
const script = readFileSync(scriptSource);
const scriptHash = createHash('sha256').update(script).digest('hex').slice(0, 12);
const themeInitSource = join(dist, manifest.themeInitPath.replace(/^\/+/, ''));
const themeInit = readFileSync(themeInitSource);
const themeInitHash = createHash('sha256').update(themeInit).digest('hex').slice(0, 12);

if (hash !== manifest.cssHash) {
	throw new Error(`manifest 哈希不匹配：${manifest.cssHash} != ${hash}`);
}
if (scriptHash !== manifest.jsHash) {
	throw new Error(`脚本 manifest 哈希不匹配：${manifest.jsHash} != ${scriptHash}`);
}
if (themeInitHash !== manifest.themeInitHash) {
	throw new Error(`主题初始化脚本哈希不匹配：${manifest.themeInitHash} != ${themeInitHash}`);
}

if (check) {
	let current = '';
	let currentScript;
	let currentThemeInit;
	try {
		current = readFileSync(TARGET, 'utf8');
		currentScript = readFileSync(SCRIPT_TARGET);
		currentThemeInit = readFileSync(THEME_INIT_TARGET);
	} catch {
		console.error(`✗ 缺少公共样式或脚本，先运行 npm run sync:static`);
		process.exit(1);
	}
	const currentHash = createHash('sha256').update(current).digest('hex').slice(0, 12);
	if (currentHash !== manifest.cssHash) {
		console.error(`✗ vendor/site.css 已过期（${currentHash} != ${manifest.cssHash}），运行 npm run sync:static`);
		process.exit(1);
	}
	const currentScriptHash = createHash('sha256').update(currentScript).digest('hex').slice(0, 12);
	if (currentScriptHash !== manifest.jsHash) {
		console.error(`✗ public/js/site.js 已过期（${currentScriptHash} != ${manifest.jsHash}），运行 npm run sync:static`);
		process.exit(1);
	}
	const currentThemeInitHash = createHash('sha256').update(currentThemeInit).digest('hex').slice(0, 12);
	if (currentThemeInitHash !== manifest.themeInitHash) {
		console.error(`✗ vendor/theme-init.js 已过期（${currentThemeInitHash} != ${manifest.themeInitHash}），运行 npm run sync:static`);
		process.exit(1);
	}
	console.log(`✓ 公共样式、脚本与主题初始化代码和 ethan-static v${manifest.version} 一致`);
	process.exit(0);
}

mkdirSync(dirname(TARGET), { recursive: true });
writeFileSync(TARGET, css);
mkdirSync(dirname(SCRIPT_TARGET), { recursive: true });
writeFileSync(SCRIPT_TARGET, script);
mkdirSync(dirname(THEME_INIT_TARGET), { recursive: true });
writeFileSync(THEME_INIT_TARGET, themeInit);
console.log(`synced ethan-static v${manifest.version} -> src/vendor/site.css, public/js/site.js, src/vendor/theme-init.js`);
