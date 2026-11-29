/**
 * 构建后处理：把五线谱 / 简谱在无头浏览器里渲染成内联 SVG，写回 dist 里的 HTML。
 *
 * 为什么放在 build 之后而不是 markdown 插件里：
 *   现有渲染逻辑（Layout.astro 里的 initAbcScores / 简谱那段）严重依赖真实布局测量
 *   （getBBox / getBoundingClientRect），纯 Node 跑不了。这里直接打开构建产物、让同一份脚本
 *   在 Chromium 里跑完，抓它的 SVG —— 视觉与线上完全一致，零重写。
 *
 * 每块谱面抓两版：
 *   宽版：视口 ≥ 1000 → 正文容器 736px
 *   窄版：视口 564   → 正文容器 500px（五线谱冻结在 500，简谱冻结在 550）
 * 两版都写进 HTML，靠 main.css 里的容器查询在 500 / 550 断点切换。
 *
 * 用法：node scripts/inline-scores.mjs [distDir]
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const DIST = resolve(process.argv[2] || 'dist');
const CACHE = resolve('.cache/score-svg');
const WIDE_VIEWPORT = { width: 1000, height: 900 };
const NARROW_VIEWPORT = { width: 564, height: 900 };
const WIDE = 736;
const NARROW = { abc: 500, jianpu: 550 };
const SETTLE_MS = 450; // 等 resize 后的同步重排 + 字体子集绘制

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
};

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) await walk(p, out);
    else out.push(p);
  }
  return out;
}

/** 起一个只读的静态服务器（只服务 dist，防止路径穿越） */
function startServer(root) {
  return new Promise((resolvePromise) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        let file = resolve(root, '.' + decodeURIComponent(url.pathname));
        if (!file.startsWith(root)) {
          res.statusCode = 403;
          return res.end('forbidden');
        }
        if (!existsSync(file) || (await stat(file)).isDirectory()) {
          const index = join(file, 'index.html');
          if (existsSync(index)) file = index;
          else {
            res.statusCode = 404;
            return res.end('not found');
          }
        }
        res.setHeader('content-type', MIME[extname(file).toLowerCase()] || 'application/octet-stream');
        res.end(await readFile(file));
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err && err.message));
      }
    });
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, port: server.address().port }));
  });
}

/**
 * 在页面里按目标宽度抓一轮：
 *  可见的块由现成的 resize 逻辑重排（视口已提前设好）；
 *  被 hidden 的块（切换组件里没显示的那块）量不到宽度 ⇒ 临时挪到屏幕外、定死宽度，
 *  再用页面自己暴露的 window.__scoreRender.{abc,jianpu} 强制渲染一次，抓完恢复原样。
 * ⚠️ 抓的是「容器里最大的、且不在按钮/工具栏里的 svg」—— 容器里还有复制/转换按钮的图标。
 */
async function collectAtWidth(widths) {
  const pickSvg = (h) => {
    const list = Array.from(h.querySelectorAll('svg')).filter((s) => !s.closest('button, .code-toolbar, .score-toolbar'));
    if (!list.length) return null;
    list.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    // ⚠️ abcjs 的 responsive 会给 svg 写 `transform: scale(...)` 或固定 width/height 来适配容器，
    //    内联进静态页面后会和我们的 width:100% 打架（量出来比容器宽一截）⇒ 清掉，交给 CSS + viewBox。
    const clone = list[0].cloneNode(true);
    clone.removeAttribute('style');
    clone.removeAttribute('width');
    clone.removeAttribute('height');
    // ⚠️ 简谱的 SVG 里内嵌一份 ~400KB 的 Bravura @font-face（base64），两版各一份会把页面摧到 MB 级。
    //    这里把 <style> 抽出来单独收一份（整页只留一份，放进 head），SVG 本体不带宽。
    clone.querySelectorAll('style').forEach((s) => {
      const css = s.textContent || '';
      if (css && !window.__scoreFontFaces.includes(css)) window.__scoreFontFaces.push(css);
      s.remove();
    });
    // ⚠️ abcjs 把「当前主题色」（构建时是亮色 #1D1D1F）烤成了 rgb(29, 29, 31)。
    //    换成 currentColor，暗色下才能跟着 --text-main 变浅（简谱那边是 fill="black"，已被 CSS 接管）。
    return clone
      .outerHTML
      .replace(/fill="(?:#1d1d1f|rgb\(29,\s*29,\s*31\))"/gi, 'fill="currentColor"')
      .replace(/stroke="(?:#1d1d1f|rgb\(29,\s*29,\s*31\))"/gi, 'stroke="currentColor"');
  };

  window.__scoreFontFaces = window.__scoreFontFaces || [];

  const hosts = Array.from(document.querySelectorAll('.abc-score:not([data-static]), .jianpu-score:not([data-static])'));
  const out = [];
  for (const h of hosts) {
    const isAbc = h.classList.contains('abc-score');
    const width = isAbc ? widths.abc : widths.jianpu;
    const hidden = !h.offsetParent;
    const boxW = h.getBoundingClientRect().width;
    // 卡片里（ramblings）容器恒窄于 500 ⇒ 宽版永远用不上，不抓、不存（体积直接减半）
    if (widths.phase === 'wide' && !hidden && boxW > 0 && boxW < 500) {
      out.push(null);
      continue;
    }
    const restoreHidden = hidden ? h.hasAttribute('hidden') : false;
    const restoreStyle = hidden ? h.getAttribute('style') : null;
    if (hidden) {
      h.removeAttribute('hidden');
      h.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;display:block;`;
      const api = window.__scoreRender || {};
      const fn = isAbc ? api.abc : api.jianpu;
      if (fn) {
        try {
          await fn(h);
        } catch (err) {
          console.error('[inline-scores] 隐藏块渲染失败', err);
        }
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    out.push(pickSvg(h));
    if (hidden) {
      if (restoreHidden) h.setAttribute('hidden', '');
      else h.removeAttribute('hidden');
      if (restoreStyle === null) h.removeAttribute('style');
      else h.setAttribute('style', restoreStyle);
    }
  }
  return out;
}

/** 把宽/窄两版写进容器，并把抽出来的字体样式（只一份）放进 head */
function applyInPage(payload) {
  const pairs = payload.pairs || [];
  window.__scoreFontFaces = payload.faces || [];
  const hosts = Array.from(document.querySelectorAll('.abc-score:not([data-static]), .jianpu-score:not([data-static])'));
  hosts.forEach((h, i) => {
    const pair = pairs[i];
    if (!pair || (!pair.wide && !pair.narrow)) return;
    const wideHtml = pair.wide || pair.narrow;
    const narrowHtml = pair.narrow || pair.wide;
    const wrap = (cls, html) => `<div class="${cls}">${html}</div>`;
    h.innerHTML = wrap('score-static-wide', wideHtml) + wrap('score-static-narrow', narrowHtml);
    // ⚠️ abcjs 会给容器写内联 style（inline-block / width:100% / padding-bottom 比例高度 / overflow:hidden），
    //    留着会让 wrapper 的 100% 宽度变成「相对 0 宽」⇒ SVG 量出 0。清掉，让 main.css 的 display:flex 生效。
    h.removeAttribute('style');
    h.setAttribute('data-static', '');
    h.classList.add('is-rendered');
  });
  const faces = window.__scoreFontFaces || [];
  if (faces.length && !document.querySelector('style[data-score-font]')) {
    const style = document.createElement('style');
    style.setAttribute('data-score-font', '');
    style.textContent = faces.join('\n');
    document.head.appendChild(style);
  }
  return hosts.length;
}

const main = async () => {
  if (!existsSync(DIST)) {
    console.error(`[inline-scores] 没找到构建产物：${DIST}`);
    process.exit(1);
  }
  const files = (await walk(DIST)).filter((f) => f.endsWith('.html'));
  const pages = [];
  for (const f of files) {
    // 草稿池（drafts/）不进 git、只在本机 dev 里看 ⇒ 构建产物里不处理，保持客户端渲染那套
    if (f.split(sep).includes('drafts')) continue;
    const html = await readFile(f, 'utf8');
    if (/class="(?:abc|jianpu)-score"|class="[^"]*\b(?:abc|jianpu)-score\b/.test(html)) pages.push(f);
  }
  if (!pages.length) {
    console.log('[inline-scores] 没有含谱面的页面，跳过');
    return;
  }

  const { server, port } = await startServer(DIST);
  // ⚠️ CI（Cloudflare Pages 等）里没装 Playwright 浏览器是常态：这时跳过静态化，
  //    页面照旧走客户端渲染，别让整个构建失败。
  let browser;
  try {
    browser = await chromium.launch();
  } catch (err) {
    server.close();
    console.warn('[inline-scores] 启动 Chromium 失败，跳过谱面静态化（页面会退回客户端渲染）。');
    console.warn('  原因：' + String(err?.message ?? err).split('\n')[0]);
    console.warn('  本机修复：npx playwright install chromium');
    console.warn('  CI：在构建命令前加 npx playwright install chromium（需要系统库时加 --with-deps）');
    return;
  }
  let total = 0;
  try {
    for (const file of pages) {
      const rel = file.slice(DIST.length).split(sep).join('/');
      const url = `http://127.0.0.1:${port}${rel === '/index.html' ? '/' : rel.replace(/\/index\.html$/, '')}`;
      // 缓存键 = 页面 HTML 的哈希（源码/样式没变就不重跑渲染）
      const source = await readFile(file, 'utf8');
      const key = createHash('sha1').update(source).digest('hex').slice(0, 16);
      const cacheFile = join(CACHE, `${key}.json`);
      const page = await browser.newPage({ viewport: WIDE_VIEWPORT });
      try {
        await page.goto(url, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready);

        let payload;
        if (existsSync(cacheFile)) {
          payload = JSON.parse(await readFile(cacheFile, 'utf8'));
        } else {
          // 等页面脚本把渲染入口挂上来（两段都是 async init）
          await page
            .waitForFunction(() => window.__scoreRender && window.__scoreRender.abc && window.__scoreRender.jianpu, null, { timeout: 15000 })
            .catch(() => {});
          await page.waitForTimeout(SETTLE_MS);
          const wide = await page.evaluate(collectAtWidth, { abc: WIDE, jianpu: WIDE, phase: 'wide' });

          await page.setViewportSize(NARROW_VIEWPORT);
          await page.waitForTimeout(SETTLE_MS);
          const narrow = await page.evaluate(collectAtWidth, { abc: NARROW.abc, jianpu: NARROW.jianpu, phase: 'narrow' });

          payload = {
            pairs: wide.map((w, i) => ({ wide: w, narrow: narrow[i] })),
            faces: await page.evaluate(() => window.__scoreFontFaces || []),
          };
          await mkdir(CACHE, { recursive: true });
          await writeFile(cacheFile, JSON.stringify(payload), 'utf8');
        }

        const used = await page.evaluate(applyInPage, payload);
        total += used;

        await writeFile(file, await page.content(), 'utf8');
        console.log(`[inline-scores] ${rel} → ${used} 块谱面${existsSync(cacheFile) ? '' : '（新缓存）'}`);
      } catch (err) {
        console.error(`[inline-scores] ${rel} 失败：${err.message}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`[inline-scores] 完成，共 ${total} 块谱面`);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
