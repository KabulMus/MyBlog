/**
 * 从 Icons 字体里把音乐平台图标的连字字形抽成 SVG 路径（生成 src/generated/music-icons.json）。
 *
 * 为什么不让页面直接写 <icons>qqmusic</icons>：
 *   字体里的连字依赖 GSUB，图标大小会跟着字号/基线飘，某些环境（打印、邮件）字体还可能不加载。
 *   抽成 path 后就是纯 SVG，跟随 currentColor，尺寸完全可控。
 *
 * 用法：node scripts/build-music-icons.mjs
 * ⚠️ 字体更新后要重跑一次；生成的文件进 git（构建时不依赖 fontkit）。
 */
import * as fontkitNs from 'fontkit';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FONT = resolve(ROOT, 'scripts/fonts/Icons-Regular.woff2');
const OUT = resolve(ROOT, 'src/generated/music-icons.json');

// 连字名大小写敏感，按字体里实际的名字写
const NAMES = ['qqmusic', 'wyy', 'spotify', 'AppleMusic'];

const fontkit = fontkitNs.default || fontkitNs;
const font = fontkit.openSync(FONT);
const out = {};
for (const name of NAMES) {
  const run = font.layout(name);
  if (run.glyphs.length !== 1) {
    console.warn(`[music-icons] "${name}" 解析出 ${run.glyphs.length} 个字形，跳过`);
    continue;
  }
  const g = run.glyphs[0];
  const { minX, minY, maxX, maxY } = g.bbox;
  const w = maxX - minX;
  const h = maxY - minY;
  if (!(w > 0 && h > 0)) {
    console.warn(`[music-icons] "${name}" 的 bbox 无效，跳过`);
    continue;
  }
  out[name] = {
    // 把字形外框归一化到原点：y 轴翻转（字体坐标向上，SVG 向下）
    viewBox: `0 0 ${Math.round(w)} ${Math.round(h)}`,
    transform: `translate(${-minX} ${maxY}) scale(1 -1)`,
    d: g.path.toSVG(),
  };
  console.log(`[music-icons] ${name} → ${out[name].viewBox}`);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(out, null, '\t') + '\n', 'utf8');
console.log(`[music-icons] 写入 ${OUT}（${Object.keys(out).length} 个图标）`);
