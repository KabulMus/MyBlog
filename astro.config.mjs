import { defineConfig, fontProviders } from 'astro/config';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import sitemap from '@astrojs/sitemap';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { loadEnv } from 'vite';
// ⚠️ 这两个模块必须**静态导入**，不要写成 `await import('./scripts/lib/xxx.mjs')`：
//    astro.config.mjs 由 Vite 用 ModuleRunner 求值，dev server 起来后那个 runner 已经关闭，
//    处理器里再动态 import 会抛 `Vite module runner has been closed` ⇒ /__editor/api/* 全部 500，
//    编辑器「正在读取文章列表…」永远转圈（实测就是这么坏的）。
//    它们只依赖 node:fs / node:path，静态导入没有额外代价。
import * as io from './scripts/lib/post-io.mjs';
import * as tr from './scripts/lib/translate.mjs';
import { SENTENCE_END, CLOSERS, BOUNDARY, FOOTNOTE, keepsFullWidth, keepsFullWidthCloser } from './src/lib/punct-width.mjs';
import { parseFrontmatter } from './src/lib/frontmatter.mjs';
import { POST_LINK_ICON, POST_LINK_SOURCE, resolvePostLink, postLinkParts } from './src/lib/post-link.mjs';
import { smartQuotes } from './src/lib/smart-quotes.mjs';

// ⚡️ 正文引号统一走 src/lib/smart-quotes.mjs 的状态机（站点标题 / 编辑器 / post-link 同一份；替代 Astro 内置 retext-smartypants 的引号转换，避免其把
// 'cause/'Twas 等开头撇号误判为开引号的固有限制）。跨 text 节点拼接 → 统一处理 → 按原长度写回，
// 保证引号对跨越加粗/链接/代码时也能正确配对；code/pre/KaTeX 等受保护区域原样保留、不参与状态机。
// 块级元素集合：引号配对只在同一个块级元素内进行，避免跨段落/跨列表项串扰。
const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote',
  'td', 'th', 'dt', 'dd', 'figcaption', 'pre', 'div', 'section',
  'article', 'aside', 'caption', 'summary', 'details',
]);
const PLACEHOLDER = '\u0001';
function rehypeSmartQuotesBody() {
  return (tree) => {
    // 手动递归遍历，用显式 ancestors 数组维护祖先链（unist 节点没有 .parent 反向引用，
    // 不能用 p = p.parent 向上查找，否则所有文本都会落到同一个 root 组导致跨块串扰）
    const collected = [];
    (function walk(node, ancestors) {
      if (!node) return;
      if (node.type === 'text') {
        let isProtected = false;
        let block = null;
        for (let k = ancestors.length - 1; k >= 0; k--) {
          const a = ancestors[k];
          const cls = a.properties && a.properties.className;
          const isKatex =
            (Array.isArray(cls) && cls.includes('katex')) ||
            a.tagName === 'annotation' ||
            a.tagName === 'math';
          if (
            a.tagName === 'code' || a.tagName === 'pre' || a.tagName === 'kbd' ||
            a.tagName === 'samp' || a.tagName === 'script' || a.tagName === 'style' || isKatex
          ) {
            isProtected = true;
            break;
          }
          if (BLOCK_TAGS.has(a.tagName)) {
            block = a;
            break;
          }
        }
        collected.push({ node, isProtected, block: block || tree });
        return;
      }
      const children = node.children;
      if (children) {
        for (const child of children) {
          walk(child, ancestors.concat([node]));
        }
      }
    })(tree, []);

    // 按块级元素分组，组内拼接 → 状态机 → 按原长度写回
    const groups = new Map();
    for (const t of collected) {
      if (!groups.has(t.block)) groups.set(t.block, []);
      groups.get(t.block).push(t);
    }
    groups.forEach((nodes) => {
      let full = '';
      nodes.forEach((t) => {
        full += t.isProtected ? PLACEHOLDER.repeat(t.node.value.length) : t.node.value;
      });
      const transformed = smartQuotes(full);
      let offset = 0;
      nodes.forEach((t) => {
        const len = t.node.value.length;
        t.node.value = t.isProtected ? t.node.value : transformed.slice(offset, offset + len);
        offset += len;
      });
    });
  };
}

// ⚡️ 开明式标点：句末点号（。！？）只在「真的收尾」时占全角 —— 连用时（！！！）只有最后一个占，
// 后面紧跟闭标号时（（？）、他说「真吗？」）也压半宽；其余全角标点（，、；：括号书名号直角引号）
// 继续吃 body 的 halt 半宽。判定规则两边共用 src/lib/punct-width.mjs，编辑器的装饰读的是同一份。
// halt 是字体特性、只能整个元素一起开关，没法按字符选，所以只能把要全角的点号单独包一层，
// 用 .punct-full 把继承来的半宽撒销掉。
// ⚠️ 判定必须**跨行内元素**看邻居：`（依旧**周！深！**）` 那个感叹号在 <strong> 里，按单个文本节点
//    看它就是「节点末尾」（看不到后面的闭标号）⇒ 会被误判成全角。所以先把一整块的文字摊平再判。
// ⚠️ 必须排在 rehypeSmartQuotesBody **之后**：引号状态机是按文本节点长度等长写回的，
//    先切碎节点会让它的配对位置对不上。
// ⚠️ 不加码 blockquote/li/figcaption 之类的例外：断行规则和文本内容都不受 span 影响。
function rehypePunctFullWidth() {
  const PROTECTED = new Set(['code', 'pre', 'kbd', 'samp', 'script', 'style', 'math', 'annotation']);
  // 连用时才换中文字体的符号：省略号 … 和破折号 —
  const CJK_MARK = new Set(['\u2026', '\u2014']);
  // 脚注引用：remark-gfm 渲染成 <sup><a data-footnote-ref>（属性名可能被 hast 写成 dataFootNoteRef）
  const isFootnoteSup = (node) => {
    if (!node || node.tagName !== 'sup') return false;
    const scan = (n) => {
      if (!n || n.type !== 'element') return false;
      const p = n.properties || {};
      if (p.dataFootnoteRef != null || p['data-footnote-ref'] != null) return true;
      return (n.children || []).some(scan);
    };
    return scan(node);
  };
  return (tree) => {
    // 第一遍：按文档顺序把可见文字摊平成一条字符串（与逐字符对应的位置表并行维护）。
    // 受保护的整块、块级元素边界、硬换行（<br>）都插一个 BOUNDARY 哨兵：它既不是句末点号也
    // 不是闭标号，于是「段末的点号」和「后面跟着行内代码或换行的点号」都会诚实地按
    // 「后面没东西」处理 —— 那就是行尾，该压半宽。
    let text = '';
    const cells = [];
    // 站内文章链接（<a class="post-link">…，remarkPostLink 生成）：链接文本**完全使用 halt 半宽**，
    // 不遵循开明式标点 —— 文字照常摊进 text（周围标点仍能看见它的邻居），但 cells 记 null
    // ⇒ 不套 .punct-full / .punct-cjk，整段保持 body 继承的 halt 特性。
    (function collect(node, inPostLink) {
      if (PROTECTED.has(node.tagName)) { text += BOUNDARY; cells.push(null); return; }
      const cls = node.properties && node.properties.className;
      if (Array.isArray(cls) && cls.includes('katex')) { text += BOUNDARY; cells.push(null); return; }
      const isPostLink = Array.isArray(cls) && cls.includes('post-link');
      if (node.tagName === 'br') { text += BOUNDARY; cells.push(null); return; } // 硬换行：这里就是行尾
      // 脚注引用（<sup><a data-footnote-ref>…）也是「句末点号后面紧跟注释序号」的那种邻居：
      // 插 FOOTNOTE 哨兵，点号压半宽（跟编辑器的 footnoteRef 原子节点同一待遇）
      if (isFootnoteSup(node)) { text += FOOTNOTE; cells.push(null); return; }
      if (node.type === 'text') {
        for (let i = 0; i < node.value.length; i++) { text += node.value[i]; cells.push(inPostLink ? null : { node, i }); }
        return;
      }
      const children = node.children;
      if (!children) return;
      const isBlock = BLOCK_TAGS.has(node.tagName);
      if (isBlock) { text += BOUNDARY; cells.push(null); }
      for (const child of children) collect(child, inPostLink || isPostLink);
      if (isBlock) { text += BOUNDARY; cells.push(null); }
    })(tree, false);

    // 第二遍：判完再把命中的文本节点按字符切开
    const hits = new Map(); // 文本节点 → Map(字符下标 → 类名)
    const mark = (cell, cls) => {
      let m = hits.get(cell.node);
      if (!m) { m = new Map(); hits.set(cell.node, m); }
      m.set(cell.i, cls);
    };
    for (let k = 0; k < text.length; k++) {
      const cell = cells[k];
      if (!cell) continue;
      const full = (SENTENCE_END.has(text[k]) && keepsFullWidth(text, k))
        || (CLOSERS.has(text[k]) && keepsFullWidthCloser(text, k));
      if (full) mark(cell, 'punct-full');
    }
    // 连用的省略号（……）、破折号（——）：西文那一对字形又窄又挤，改由中文字体画。
    // 单个的不动 —— 一个 … 是西文省略号，本来就该用西文字体。
    for (let k = 0; k < text.length; ) {
      const ch = text[k];
      if (!CJK_MARK.has(ch)) { k++; continue; }
      let end = k;
      while (end < text.length && text[end] === ch) end++;
      if (end - k >= 2) {
        for (let m = k; m < end; m++) {
          const cell = cells[m];
          if (cell) mark(cell, 'punct-cjk');
        }
      }
      k = end;
    }
    if (!hits.size) return;

    (function apply(node) {
      const children = node.children;
      if (!children) return;
      const out = [];
      for (const child of children) {
        if (child.type !== 'text') { apply(child); out.push(child); continue; }
        const hit = hits.get(child);
        if (!hit || !hit.size) { out.push(child); continue; }
        let buf = '';
        const flush = () => { if (buf) { out.push({ type: 'text', value: buf }); buf = ''; } };
        for (let i = 0; i < child.value.length; i++) {
          const cls = hit.get(i);
          if (!cls) { buf += child.value[i]; continue; }
          flush();
          out.push({
            type: 'element',
            tagName: 'span',
            properties: { className: [cls] },
            children: [{ type: 'text', value: child.value[i] }],
          });
        }
        flush();
      }
      node.children = out;
    })(tree);
  };
}

// ⚡️ 图片尺寸 + 图注的 Markdown 写法支持（Pandoc 风格）：
//   ![alt](./images/xxx.webp){.img-md}
//   *图注*（markdown 斜体，可省略）
// 编译成 <p><img class="img-md"><em>图注</em></p>，复用现有 p:has(img) 居中 + em 图注样式；
// 图注是普通 md 文本节点，智能引号也能正常生效。
// 注意：普通 ![]() 也认 —— 只要「图片独占一段」且下一段正好是单独一句斜体，那句就被当图注并进来
// （有没有 {.xxx} 尺寸类都一样）。
function remarkFigure() {
  return (tree) => {
    const children = tree.children;
    for (let i = 0; i < children.length; i++) {
      const p = children[i];
      if (!p || p.type !== 'paragraph') continue;
      const kids = p.children;
      const imgIdx = kids.findIndex((c) => c.type === 'image');
      if (imgIdx === -1) continue;
      const img = kids[imgIdx];
      // 图片后紧跟 {.xxx} → 提取 class（没写就不动 class）
      let cls = null;
      let clsIdx = -1;
      const after = kids[imgIdx + 1];
      if (after && after.type === 'text') {
        const m = after.value.match(/^\s*\{\s*\.?([\w-]+)\s*\}\s*$/);
        if (m) { cls = m[1]; clsIdx = imgIdx + 1; }
      }
      // 「图片自己占一段」的判定：除了图片、{...} 和空白，段里没别的行内东西
      const others = kids.filter((c, i) => i !== imgIdx && i !== clsIdx && !(c.type === 'text' && !c.value.trim()));
      if (cls) {
        img.data = img.data || {};
        img.data.hProperties = img.data.hProperties || {};
        img.data.hProperties.class = cls;
        if (clsIdx !== -1) kids.splice(clsIdx, 1);
      }
      // 下一个兄弟段落若是「单独一句斜体」→ 作为图注并入本段。
      // ⚠️ 不要求先有尺寸类：`![Placeholder](x.webp)` + 下一行 `*图注*` 也是合法图注
      //    （站点里已经有文章这么写）。以前只在写了 {.xxx} 时才合并 ⇒ 那种图注在页面上
      //    只是一条普通斜体段落，还会被「中文斜体 = 宋体」的规则套上。
      // ⚠️ 只认「图片自己占一段」的情形：行内图片后面跟的斜体段落照旧不动它。
      const next = children[i + 1];
      if (
        others.length === 0 &&
        next && next.type === 'paragraph' &&
        next.children.length === 1 &&
        next.children[0].type === 'emphasis'
      ) {
        kids.push(next.children[0]);
        children.splice(i + 1, 1);
      }
    }
  };
}

// 📎 出处行（引用出处 / 图注来源），两处写法不同：
//   · 引用出处：以破折号开头 —— 中文「——」，英文「—」（西文排版本来就一个 em dash）
//   · 图注来源：直接写「来源：…」/「Source: …」，**不**加破折号
//
// 只在两个上下文里生效（刻意不做成全局规则）：
//   ① 引用块的最后一段 → <blockquote><footer class="attribution">
//   ② 紧跟「独占一段的图片（含图注）」之后的一段 → <p class="attribution attribution--fig">
//
// 为什么不能全局：正文里本来就有以破折号开头的续写（「——建议腾讯音乐和视觉中国…坐一桌。」），
// 全局生效会把它变成灰色小字。
//
// ⚠️ 必须排在 remarkFigure **之后**：图注是在那一步并进图片段落的，这里要认「带图注的图」。
// ⚠️ 出处行里的内容一律当普通行内 markdown（可写链接、书名、ruby），只加语义和类名。
function remarkAttribution() {
  return (tree, file) => {
    const isEn = String(file?.path || '').includes('en-US');
    // 英文认单个 em dash（也兼容误写成两个）；中文只认破折号 ——，免得把正文里单个 — 的续写算进去
    const quoteDashRe = isEn ? /^—{1,2}/ : /^——/;
    // 图注来源：来源：… / Source: …（老写法以破折号起头，仍然认）
    const figureSourceRe = /^(?:来源[:：]|source\s*:)/i;
    const textOf = (node) => {
      if (!node) return '';
      if (typeof node.value === 'string') return node.value;
      return (node.children || []).map(textOf).join('');
    };
    const isQuoteAttribution = (node) =>
      node && node.type === 'paragraph' && quoteDashRe.test(textOf(node).trimStart());
    const isFigureSource = (node) => {
      if (!node || node.type !== 'paragraph') return false;
      const text = textOf(node).trimStart();
      return figureSourceRe.test(text) || quoteDashRe.test(text);
    };
    // 图注段落（remarkFigure 跑完后）：除了图片、图注（emphasis）和空白，段里没别的东西
    const isFigure = (node) => {
      if (!node || node.type !== 'paragraph') return false;
      const kids = node.children || [];
      if (!kids.some((c) => c.type === 'image')) return false;
      return kids.every((c) => c.type === 'image' || c.type === 'emphasis' || (c.type === 'text' && !c.value.trim()));
    };
    const setClass = (node, className) => {
      node.data = node.data || {};
      node.data.hProperties = node.data.hProperties || {};
      node.data.hProperties.className = className;
    };

    const visit = (node) => {
      const kids = node.children;
      if (!Array.isArray(kids)) return;
      for (let i = 0; i < kids.length; i++) {
        const cur = kids[i];
        const next = kids[i + 1];
        // ② 图注/图片段之后的来源行（「来源：…」/「Source: …」，老写法破折号也认）
        if (isFigure(cur) && isFigureSource(next)) setClass(next, 'attribution attribution--fig');
        visit(cur);
      }
      // ① 引用块末段的出处行（破折号；优先于 ②：同一个段落要按引用来渲染）
      if (node.type === 'blockquote' && node.children.length > 1 && isQuoteAttribution(node.children[node.children.length - 1])) {
        const last = node.children[node.children.length - 1];
        last.data = last.data || {};
        last.data.hName = 'footer'; // 出处用 <footer>：HTML 规范里就是干这个的
        setClass(last, 'attribution');
      }
    };
    visit(tree);
  };
}

// ⚡️ 视频嵌入短代码（避免每次复制整段 iframe）：
//   {{youtube VIDEO_ID}}           → YouTube 播放器（点击加载）
//   {{bilibili AID BVID CID}}      → B 站播放器（点击加载）
// 编译成 .video-embed 点击加载占位；按钮文案按源文件路径是否含 en-US 自动切中/英。
function remarkEmbed() {
  return (tree, file) => {
    const isEn = String(file.path || '').includes('en-US');
    const label = isEn ? 'Load video' : '点击加载视频';
    const children = tree.children;
    for (let i = 0; i < children.length; i++) {
      const p = children[i];
      if (!p || p.type !== 'paragraph') continue;
      const text = (p.children || []).map((c) => (c.type === 'text' ? c.value : '')).join('').trim();
      const m = text.match(/^\{\{(youtube|bilibili)\s+([^}]+)\}\}$/);
      if (!m) continue;
      const kind = m[1];
      const args = m[2].trim().split(/\s+/).filter(Boolean);
      let src = '';
      let logo = '';
      let note = '';
      let noteLabel = '';
      if (kind === 'youtube') {
        if (!args[0]) continue;
        const id = args[0];
        src = 'https://www.youtube.com/embed/' + encodeURIComponent(id);
        // 可选参数 cn → 在占位 logo 下方显示「中国大陆可能无法访问」提示（开关）
        if (args[1] === 'cn') {
          note = isEn ? 'Not directly accessible in Chinese mainland' : '中国大陆无法直接访问';
          noteLabel = isEn ? 'Region restricted' : '区域限制';
        }
        // 正式 YouTube logo（红播放钮 #F03 + 白三角 + 文字用 currentColor 随主题黑白转换：亮=近黑、暗=近白）
        logo = '<svg viewBox="0 0 42.75 9.23" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
          '<path fill="currentColor" d="M15.95,8.72v-2.52l-1.58-5.23h1.2l.59,2.37c.15.58.29,1.18.35,1.65h.07c.09-.53.22-1.1.36-1.64l.61-2.37h1.2l-1.6,5.23v2.52h-1.19Z"/>' +
          '<path fill="currentColor" d="M20.35,2.91c-1.4,0-1.88.8-1.88,2.54v.83c0,1.56.3,2.54,1.85,2.54s1.86-.93,1.86-2.54v-.83c0-1.55-.32-2.54-1.83-2.54ZM20.94,6.8c0,.76-.13,1.23-.62,1.23s-.61-.48-.61-1.23v-1.86c0-.65.09-1.22.61-1.22.54,0,.62.61.62,1.22v1.86Z"/>' +
          '<path fill="currentColor" d="M22.97,7.3V3.02h1.21v4.22c0,.47.11.75.47.75.28,0,.58-.16.71-.39V3.02h1.22v5.7h-.92l-.05-.7h-.05c-.35.51-.77.79-1.44.79-.88,0-1.15-.59-1.15-1.51Z"/>' +
          '<polygon fill="currentColor" points="27.79 8.72 27.79 1.92 26.38 1.92 26.38 .97 30.39 .97 30.39 1.92 28.99 1.92 28.99 8.72 27.79 8.72"/>' +
          '<path fill="currentColor" d="M30.17,7.3V3.02h1.21v4.22c0,.47.11.75.47.75.28,0,.58-.16.71-.39V3.02h1.22v5.7h-.92l-.05-.7h-.05c-.35.51-.77.79-1.44.79-.88,0-1.15-.59-1.15-1.51Z"/>' +
          '<path fill="currentColor" d="M37.22,2.89c-.59,0-1.01.26-1.29.68h-.06c.04-.55.06-1.03.06-1.4V.67h-1.18v4.96s0,3.1,0,3.1h1.03l.09-.56h.03c.28.38.69.61,1.25.61.93,0,1.32-.8,1.32-2.5v-.88c0-1.59-.18-2.51-1.25-2.51ZM37.27,6.28c0,1.06-.16,1.69-.65,1.69-.23,0-.55-.11-.69-.32v-3.39c.12-.32.4-.56.71-.56.5,0,.63.6.63,1.71v.87Z"/>' +
          '<path fill="currentColor" d="M42.75,6.26v-.95c0-1.38-.13-2.4-1.72-2.4-1.49,0-1.82,1-1.82,2.46v1c0,1.42.3,2.46,1.78,2.46,1.17,0,1.78-.59,1.71-1.72l-1.04-.06c-.01.7-.17.99-.64.99-.59,0-.62-.56-.62-1.39v-.39h2.34ZM40.41,5.11c0-.89.04-1.43.6-1.43s.6.53.6,1.43v.47h-1.2v-.47Z"/>' +
          '<path fill="#F03" d="M13.38,4.61s0,2.16-.29,3.18c-.15.56-.6,1.01-1.18,1.17-1.04.28-5.23.28-5.23.28,0,0-4.18,0-5.22-.28-.57-.16-1.03-.61-1.19-1.17-.28-1.03-.28-3.18-.28-3.18,0,0,0-2.14.28-3.15C.44.88.89.44,1.46.29c1.04-.29,5.22-.29,5.22-.29,0,0,4.19,0,5.23.29.58.15,1.03.59,1.18,1.17.29,1.01.29,3.15.29,3.15Z"/>' +
          '<path fill="#fff" d="M8.77,4.62l-3.46-1.96v3.93l3.46-1.96Z"/></svg>';
      } else if (kind === 'bilibili') {
        if (args.length < 3) continue;
        src = '//player.bilibili.com/player.html?isOutside=true&aid=' + args[0] + '&bvid=' + args[1] + '&cid=' + args[2] + '&p=1&autoplay=0';
        // 正式 Bilibili logo（单色蓝 #0cb6f2，黑/白底均可读）
        logo = '<svg viewBox="0 0 32.95 9.96" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path fill="#0cb6f2" d="M3.21,0c.14,0,.28.07.35.18l.85,1.22c.27-.01.54-.01.82-.01.26,0,.52,0,.78,0l.85-1.21c.08-.11.21-.18.35-.18h.04c.11,0,.22.04.3.1.25.17.3.5.13.75l-.42.6c.54.04,1.07.08,1.59.13.69.08,1.34.71,1.41,1.4.12,1.04.19,2.12.19,3.21,0,.72-.03,1.44-.08,2.15-.05.69-.68,1.34-1.37,1.41-1.22.14-2.5.21-3.79.21s-2.57-.07-3.79-.21c-.69-.08-1.31-.73-1.37-1.41-.05-.71-.08-1.43-.08-2.15,0-1.08.06-2.16.19-3.21.08-.69.73-1.32,1.41-1.4.51-.06,1.03-.1,1.55-.13l-.42-.6c-.06-.09-.09-.2-.09-.31,0-.3.24-.54.54-.54h.04ZM1.86,2.57c-.36.02-.69.34-.71.7-.06.93-.1,1.88-.1,2.83,0,.66.01,1.31.05,1.96.02.36.33.69.7.71,1.12.08,2.28.12,3.45.12s2.33-.04,3.45-.12c.36-.02.68-.35.7-.71.03-.65.05-1.31.05-1.96,0-.96-.04-1.9-.1-2.83-.03-.36-.35-.68-.71-.71-1.1-.07-2.23-.11-3.38-.11s-2.28.04-3.38.12ZM1.82,5.27l.04.09c.06.16.25.25.41.19.58-.21,1.14-.44,1.75-.62.23-.07.35-.29.26-.51h0c-.08-.23-.34-.35-.57-.27-.44.15-1.09.39-1.65.59-.22.08-.33.32-.24.53ZM3.82,5.96h0c.09,0,.16.07.18.16.13.72.78.81,1.02.07.02-.08.11-.15.19-.15.08,0,.17.07.2.15.26.73.86.66,1.03-.07.02-.09.1-.16.19-.16s.17.07.17.16c-.01.47-.33.96-.86.97-.29,0-.54-.16-.7-.4-.01-.02-.03-.02-.04,0-.16.24-.41.4-.7.4-.42.04-.86-.45-.86-.97,0-.09.08-.16.17-.16ZM8.64,5.27l-.04.09c-.06.16-.25.25-.41.19-.59-.21-1.15-.44-1.76-.62-.22-.07-.35-.29-.26-.51h0c.09-.23.34-.35.57-.27.44.15,1.1.39,1.65.59.22.08.33.32.25.53ZM11.5.9s0-.05.04-.06l1.63-.6h0s.05.02.05.05c-.1,1.93-.02,3.86.22,5.78,0,.04.04.06.06.05,1.21-.14,2.43.11,3.47.71,1.25.71.39,1.65-.23,2.03-1.21.75-2.64,1.05-4.05.88-.03,0-.05-.02-.05-.05-.23-2.95-.61-5.88-1.14-8.79ZM15.84,7.78s.02-.06-.02-.08c-.51-.27-1.05-.46-1.62-.57h-.01s-.05.03-.05.06c.06.61.18,1.44.21,1.56,0,0,0,.01,0,.02.01.02.04.03.06.02.52-.27.99-.6,1.42-1h0ZM17.17,3.33s-.04.04-.02.06l.28,1.39s.04.04.06.04l.37-.05s.05-.03.05-.06l-.19-1.39s-.04-.05-.06-.05l-.46.06h-.02ZM17.48,5.37l.77,3.84s.02.04.05.04l.8-.09s.05-.04.05-.06l-.47-3.88s-.04-.05-.06-.05l-1.09.13s-.05.03-.05.06ZM17.94,3.23l.45-.05s.05.02.05.04l.18,1.41s-.02.05-.05.05l-.43.05s-.06-.02-.06-.05l-.18-1.4s.01-.05.04-.05ZM18.81,1.44l.88,7.28s.03.05.06.05h.72s.05-.03.05-.06l-.63-7.4s0,0,0,0c0-.03-.03-.05-.06-.04l-.97.12s-.05.03-.05.06ZM20.72,3.29s.04-.04.06-.04h.46s.05.02.05.05l.02,1.41s-.02.05-.05.05h-.38s-.05-.02-.05-.05l-.11-1.42h0ZM20.92,5.24s-.05.03-.05.06l.3,3.91s.02.05.05.05h.78s.05-.02.05-.05v-3.91s-.02-.05-.05-.05h-1.08ZM21.46,3.29s.04-.04.06-.04h.44s.04.03.04.05v1.41s-.02.05-.05.05h-.4s-.05-.02-.05-.05l-.04-1.41h0ZM22.38.93s0-.05.04-.06l1.62-.59s.02,0,.02,0c.02,0,.05.02.04.05-.09,1.92-.02,3.84.23,5.75,0,.04.03.06.06.05,1.21-.14,2.42.11,3.47.71,1.25.71.39,1.65-.24,2.03-1.21.75-2.64,1.06-4.05.88-.03,0-.05-.02-.05-.05-.23-2.94-.61-5.87-1.14-8.77ZM26.71,7.78s.02-.06-.02-.08c-.5-.28-1.05-.46-1.62-.57h-.01s-.05.03-.05.06c.06.61.18,1.44.21,1.56,0,0,0,.01,0,.01.02.03.05.04.07.02.52-.27.99-.6,1.42-1h0ZM28.07,3.33s-.04.03-.04.05l.28,1.39s.03.05.06.04l.37-.05s.05-.03.05-.06l-.19-1.39s-.03-.05-.06-.05l-.46.06h0ZM28.42,5.3s-.05.04-.04.06l.77,3.84s.03.04.05.04l.81-.09s.05-.04.04-.06l-.47-3.88s-.04-.05-.06-.05l-1.09.13h0ZM28.85,3.23l.43-.05s.05.02.05.04l.17,1.41s-.01.05-.04.05l-.43.05h0s-.05-.02-.05-.05l-.18-1.4s.02-.05.05-.05ZM29.71,1.44l.88,7.28s.03.05.05.05h.72s.05-.03.05-.06l-.63-7.4h0s-.03-.05-.06-.05l-.97.12s-.05.03-.05.06ZM31.67,3.25h.45s.05.02.05.05l.03,1.41s-.02.05-.05.05h-.38s-.05-.02-.05-.05l-.11-1.42s.02-.05.05-.05ZM31.82,5.24s-.05.03-.05.06l.3,3.91s.02.05.05.05h.78s.05-.02.05-.05v-3.91s-.02-.05-.05-.05h-1.08ZM32.41,3.25h.44s.05.03.05.05v1.41s-.02.05-.05.05h-.4s-.05-.02-.05-.05l-.03-1.41s.02-.05.05-.05Z"/></svg>';
      } else {
        continue;
      }
      const buttonLabel = note ? label + (isEn ? '. ' : '；') + note : label;
      const html =
        '<div class="video-embed" data-pagefind-ignore data-embed-src="' + src + '">' +
        '<button class="video-embed-btn" type="button" aria-label="' + buttonLabel + '">' +
        '<span class="video-embed-center">' +
        '<span class="video-embed-logo">' + logo + '</span>' +
        (note ? '<span class="video-embed-note" aria-hidden="true">' +
          '<svg class="video-embed-note-region-mark" viewBox="0 0 25 14" fill="none" focusable="false">' +
          '<path d="M9.8 3.1c-.8-.75-1.6-1.1-2.7-1.1C4.2 2 2.8 4 2.8 7s1.4 5 4.3 5c1.1 0 1.9-.35 2.7-1.1M14.1 11.8V2.2l7.7 9.6V2.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '<svg viewBox="0 0 48 48" fill="none" focusable="false">' +
          '<path d="M24 44.0002C35.0457 44.0002 44 35.0459 44 24.0002C44 12.9545 35.0457 4.00024 24 4.00024C12.9543 4.00024 4 12.9545 4 24.0002C4 35.0459 12.9543 44.0002 24 44.0002Z" stroke="currentColor" stroke-width="4" />' +
          '<path d="M6 30.9856C8.63192 32.041 10.5266 32.041 11.6839 30.9856C13.4199 29.4025 11.9219 24.5978 14.3532 23.2727C16.7844 21.9476 20.4886 27.8214 23.9508 25.8887C27.4129 23.9559 23.6246 18.8023 26.0272 16.713C28.4298 14.6237 31.554 16.98 32.1001 13.4865C32.6462 9.99304 29.5521 11.5082 28.9584 8.20693C28.5625 6.00611 28.5625 4.84884 28.9584 4.73511" stroke="currentColor" stroke-width="4" stroke-linecap="round" />' +
          '<path d="M29.0209 43.3505C27.1468 41.4325 26.4721 39.6497 26.9969 38.0019C27.7841 35.5303 29.0826 35.6764 29.6488 34.1482C30.2149 32.6199 28.6156 30.4433 32.1643 28.5826C34.5301 27.3421 37.783 28.7794 41.9228 32.8944" stroke="currentColor" stroke-width="4" stroke-linecap="round" /></svg>' +
          '<span class="video-embed-note-label">' + noteLabel + '</span></span>' : '') +
        '</span>' +
        '</button></div>';
      children[i] = { type: 'html', value: html };
    }
  };
}

// 📄 站内文章链接短代码（行内，可夹在段落文字中间）：
//   {{post 2026-07-01-hi}}   按目录名（slug）引用（只支持这一种写法）
// 渲染成：空格 + <a>图标 + #X · 文章标题</a> + 空格。
//   · X 是正文序号（与文章页标题下的 #X 同一套：同语言、非吐槽、非草稿、按日期正序 1..N），
//     放在 .post-link-index 里吃 tabular-nums；吐槽没有序号，只显示标题。
//   · 图标由 src/lib/post-link.mjs 统一提供（编辑器里也用同一份），包在 <a> 里。
//   · 链接文本不遵循开明式标点逻辑（见下面 rehypePunctFullWidth），整段保持 body 的 halt 半宽。
// 目标文章跟随当前文章语言：en-US 文章优先链到英文版（英文标题），没有英文版就退回中文版；中文文章同理。
// 找不到目标（或引用写错，包括老的 {{post #N}}）时原样保留短代码并打一条警告，不拦截构建。
// ⚠️ 必须挂在行内 text 节点上做，不能像 remarkEmbed 那样整段替换 —— 这个短代码前后通常都有正文。
const POST_LINK_ROOT = fileURLToPath(new URL('./src/pages/blog', import.meta.url));
// [子目录, 语言, 是否吐槽] —— 草稿池（drafts/）不参与：草稿不能作为链接目标
const POST_LINK_DIRS = [
  { sub: '', lang: 'zh', rant: false, skip: new Set(['en-US', 'rants', 'drafts']) },
  { sub: 'rants', lang: 'zh', rant: true, skip: new Set() },
  { sub: 'en-US', lang: 'en', rant: false, skip: new Set(['rants', 'drafts']) },
  { sub: 'en-US/rants', lang: 'en', rant: true, skip: new Set() },
];
let postLinkCache = { sig: '', posts: [] };

function scanPostLinks() {
  const entries = [];
  for (const d of POST_LINK_DIRS) {
    const dir = join(POST_LINK_ROOT, d.sub);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || d.skip.has(e.name)) continue;
      const abs = join(dir, e.name, 'index.md');
      if (!existsSync(abs)) continue;
      entries.push({ abs, slug: e.name, lang: d.lang, rant: d.rant });
    }
  }
  // 缓存签名：每篇 index.md 的 mtime + 大小。dev 下改标题/日期或增删文章都会变 ⇒ 重建索引
  const sig = entries
    .map((e) => {
      const st = statSync(e.abs);
      return e.abs + '|' + st.mtimeMs + '|' + st.size;
    })
    .sort()
    .join('\n');
  if (sig === postLinkCache.sig) return postLinkCache.posts;

  const posts = [];
  for (const e of entries) {
    const raw = readFileSync(e.abs, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    // 正文目录里标了 draft: true 的也不作为目标
    if (data.draft === true || data.draft === 'true') continue;
    const isRant = e.rant || (Array.isArray(data.tags) && data.tags.includes('rant'));
    const date = String(data.date || '');
    // 吐槽没有 title（跟编辑器列表 / post-io readMeta 一样拿正文首行当兜底标题）
    const firstLine =
      String(body || '')
        .split('\n')
        .map((line) => line.replace(/^[\s#>*-]+/, '').trim())
        .find(Boolean) || '';
    const title = String(data.title || firstLine.slice(0, 40) || '（无标题）').trim();
    const url = '/' + ['blog', ...(e.lang === 'en' ? ['en-US'] : []), ...(e.rant ? ['rants'] : []), e.slug].join('/') + '/';
    posts.push({ slug: e.slug, lang: e.lang, rant: isRant, title, date, url, file: e.abs });
  }
  // 正文序号：与 Layout.astro 的 postIndex 同一套（同语言、非吐槽、非草稿、按日期正序 1..N；同日期按文件路径兜底）
  for (const lang of ['zh', 'en']) {
    posts
      .filter((p) => p.lang === lang && !p.rant)
      .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime() || a.file.localeCompare(b.file))
      .forEach((p, i) => {
        p.index = i + 1;
      });
  }
  postLinkCache = { sig, posts };
  return posts;
}

function remarkPostLink() {
  const POST_LINK_RE = new RegExp(POST_LINK_SOURCE, 'g');
  return (tree, file) => {
    const filePath = String((file && file.path) || '');
    const lang = /[\\/]en-US[\\/]/.test(filePath) ? 'en' : 'zh';
    const posts = scanPostLinks(); // 带缓存（按 mtime/大小签名），每篇只重建一次索引
    const walk = (node) => {
      const kids = node.children;
      if (!Array.isArray(kids)) return;
      const out = [];
      let changed = false;
      for (const child of kids) {
        // 已有链接里不能再塞 <a>；代码/公式/HTML 等节点没有 children，不会被误伤
        if (child.type === 'link' || child.type === 'linkReference') {
          out.push(child);
          continue;
        }
        if (child.type === 'text' && child.value.includes('{{')) {
          const value = child.value;
          const parts = [];
          let last = 0;
          let m;
          POST_LINK_RE.lastIndex = 0;
          while ((m = POST_LINK_RE.exec(value))) {
            const post = resolvePostLink(posts, m[1], lang);
            if (!post) {
              console.warn(`[post-link] 找不到文章 "${m[1]}"（${filePath || '未知文件'}），短代码原样保留（只支持 {{post 目录名}}）`);
              continue;
            }
            if (m.index > last) parts.push({ type: 'text', value: value.slice(last, m.index) });
            const { index, title } = postLinkParts(post);
            // 图标包在 <a> 里（currentColor 跟随链接色）；序号单独包 span 吃 tabular-nums
            const linkChildren = [{ type: 'html', value: POST_LINK_ICON }];
            if (index != null) {
              linkChildren.push(
                { type: 'html', value: '<span class="post-link-index">' },
                { type: 'text', value: '#' + index },
                { type: 'html', value: '</span>' },
                { type: 'text', value: ' · ' },
              );
            }
            linkChildren.push({ type: 'text', value: title });
            parts.push(
              { type: 'text', value: ' ' },
              {
                type: 'link',
                url: post.url,
                title: null,
                data: { hProperties: { className: ['post-link'] } },
                children: linkChildren,
              },
              { type: 'text', value: ' ' },
            );
            last = m.index + m[0].length;
          }
          if (parts.length) {
            if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
            out.push(...parts);
            changed = true;
            continue;
          }
        }
        if (child.children) walk(child);
        out.push(child);
      }
      if (changed) node.children = out;
    };
    walk(tree);
  };
}

// 🎼 ABC 乐谱围栏支持：```abc 代码块 → 编译成 .abc-score 占位。
// 源码兜底保留在 <pre class="abc-source"><code> 里（无 JS 时退化为普通代码块；该区域在
// rehype 阶段是 raw html，不会进入智能引号/高亮流程，ABC 文本不会被破坏）；
// 页面脚本见 Layout.astro：检测到 .abc-score 时懒加载 abcjs 就地渲染 SVG，并按主题取色。
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function remarkAbc() {
  return (tree) => {
    const children = tree.children;
    for (let i = 0; i < children.length; i++) {
      const n = children[i];
      if (!n || n.type !== 'code') continue;
      if (n.lang !== 'abc' && n.lang !== 'abcjs') continue;
      const code = escapeHtml(n.value || '');
      children[i] = {
        type: 'html',
        value:
          '<div class="abc-score" data-pagefind-ignore>' +
          '<pre class="abc-source"><code class="language-abc">' + code + '</code></pre></div>',
      };
    }
  };
}

// 🎼 简谱围栏支持：```jianpu 代码块 → .jianpu-score 占位（源码兜底在 <pre class="jianpu-source">）。
// 页面脚本（Layout.astro）检测到 .jianpu-score 时懒加载 simple-notation 渲染。
// 围栏内容约定：可选头部行 title/composer/lyricist/key/beat/time/tempo/lyric:…，其余为谱面文本（如 1,1,5,5|6,6,5,-|…）。
function remarkJianpu() {
  return (tree) => {
    const children = tree.children;
    for (let i = 0; i < children.length; i++) {
      const n = children[i];
      if (!n || n.type !== 'code') continue;
      if (n.lang !== 'jianpu' && n.lang !== 'jp') continue;
      const code = escapeHtml(n.value || '');
      children[i] = {
        type: 'html',
        value:
          '<div class="jianpu-score" data-pagefind-ignore>' +
          '<pre class="jianpu-source"><code class="language-jianpu">' + code + '</code></pre></div>',
      };
    }
  };
}

/**
 * ⚡️ 简谱：simple-notation 把整份 Bravura 以 base64 字面量（417,800 字符 ≈ 306 KB）内嵌在自己的 JS 里
 * （运行时拼成 `url('data:application/x-font-woff;base64,${XX}')` 注入 <style>），这也是它体积的大头
 * （535 KB → 剥掉后只剩 ~117 KB）。
 *
 * 这个插件在打包/开发时把那串 data URI 换成静态文件 URL：
 *   ① JS chunk 少 418 KB（gzip 少 ~312 KB）
 *   ② 字体独立成文件 → 可长缓存，且只有页面真的用到变音记号/休止符时才下载
 * 字体由 scripts/build-bravura-font.mjs 从库内嵌的那份抽出并 subset（6.1 KB，码位/字形与原字体一致）。
 * ⚠️ 同时把那份 base64 字面量清空：dev 模式不做 tree-shaking，不清空等于白忙。
 */
function jianpuBravuraFont() {
  const FONT_URL = '/fonts/Bravura-Symbols.woff2';
  const RE_USE = /data:application\/x-font-woff;base64,\$\{\w+\}/;
  const RE_DEF = /"([A-Za-z0-9+/]{50000,}={0,2})"/;
  return {
    name: 'jianpu-bravura-font-url',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('simple-notation') || !code.includes('data:application/x-font-woff')) return null;
      if (!RE_USE.test(code)) {
        console.warn('[jianpu] 没匹配到内嵌 Bravura 的 data URI —— simple-notation 版本可能变了');
        return null;
      }
      return { code: code.replace(RE_USE, FONT_URL).replace(RE_DEF, '""'), map: null };
    },
  };
}

/**
 * 🎼 五线谱/简谱切换：把**紧贴着的**两个乐谱占位（即 ````abc` + ````jianpu` 两个围栏）合成一个可切换组件。
 *
 * 设计取舍（2026-09-13 与作者确认）：
 *   ① **不引入新语法**：还是普普通通的 ````abc` / ````jianpu` 两个围栏 —— 乐理文章里只想用一种记谱法时就单独写一个，照旧单独渲染；
 *   ② **只有「紧贴」才配对**（中间只有空行/空白），中间夹了正文就各算各的 → 语义可预测；
 *   ③ 只配对**一对**：两者记谱法不同才配；连写三个时只配前两个，第三个保持独立；
 *   ④ **源文件里先写的那种就是默认显示的那一种**（作者可控）；
 *   ⑤ **单独一种记谱法也套同一个圆角外框**（`is-single`，没有右上角控件）→ 全文谱面外观统一，
 *      但它不带 data-notation，切换器脚本会直接跳过它（不会误藏）。
 *
 * ⚠️ 必须排在 remarkAbc / remarkJianpu **之后**：那两个已经把 code 节点换成了 html 占位，这里只认它们产出的 div。
 * 产出结构：
 *   <div class="score-switch" data-pagefind-ignore>
 *     <div class="score-switch-tabs" role="group" aria-label="记谱法">…两个按钮…</div>
 *     <div class="abc-score" data-notation="abc">…</div>
 *     <div class="jianpu-score" data-notation="jianpu">…</div>
 *   </div>
 * 两块仍带原来的类名 → 现有两套渲染逻辑与样式直接生效；块间的隐藏/切换由 Layout.astro 的 initScoreSwitches 负责。
 */
const SCORE_PANE_RE = /^<div class="(abc|jianpu)-score"/;
// 🎼 右上角「转换」按钮的图标（作者提供的正式图）。
// ⚠️ 颜色**不能**照抄源图里的 `stroke="#333"` —— 用 currentColor，跟随按钮的 color/hover（和代码块的复制按钮一样）。
// ⚠️ 源图 viewBox 是 48 栅格、原 stroke-width=4（视觉粗细 1/12）；图标固定渲染 14px，
//    要跟旁边复制按钮（24 栅格 / 2.4 = 1/10）看起来一样粗 → 这里用 4.8（≈ 1/10）。嫌粗嫌细就改这一个数。
const SCORE_CONVERT_ICON =
  '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<path d="M42 19H6"/>' +
  '<path d="M30 7 42 19"/>' +
  '<path d="M6.8 29h36"/>' +
  '<path d="M6.8 29 18.8 41"/>' +
  '</svg>';
// 站内双语：en-US 目录下的文章用英文标签（中文页用中文）。
// 工具栏排版照抄代码块的「语言标签 + 复制按钮」→ 这里就是「当前记谱法 + 转换按钮」。
const NOTATION_LABEL = {
  zh: { abc: '五线谱', jianpu: '简谱', group: '记谱法', toAbc: '转换为五线谱', toJianpu: '转换为简谱' },
  en: {
    // 故意不对称：staff 本身就是「五线谱」这个词（配上五线 + 音符毫无歧义）；
    // 而简谱在英语世界少见，光写 Numbered 容易看不出是「记谱法」→ 这侧保留 notation。
    abc: 'Staff',
    jianpu: 'Numbered notation',
    group: 'Notation',
    toAbc: 'Switch to staff notation',
    toJianpu: 'Switch to numbered notation',
  },
};
function remarkScoreSwitch() {
  return (tree, file) => {
    const filePath = String((file && file.path) || '');
    const L = /[\\/]en-US[\\/]/.test(filePath) ? NOTATION_LABEL.en : NOTATION_LABEL.zh;
    const kids = tree.children;
    const out = [];
    for (let i = 0; i < kids.length; i++) {
      const a = kids[i];
      const b = kids[i + 1];
      const ak = a && a.type === 'html' && a.value ? SCORE_PANE_RE.exec(a.value) : null;
      const bk = b && b.type === 'html' && b.value ? SCORE_PANE_RE.exec(b.value) : null;
      if (ak && bk && ak[1] !== bk[1]) {
        const first = ak[1];
        const other = first === 'abc' ? 'jianpu' : 'abc';
        const toLabel = (kind) => (kind === 'abc' ? L.toAbc : L.toJianpu);
        // 非默认的那块在**静态 HTML 里就带上 hidden**：没 JS 时也不会两块一起显示（JS 接手后会自己管）
        const pane = (kind, value) =>
          value.replace(
            SCORE_PANE_RE,
            '<div class="$1-score" data-notation="' +
              kind +
              '" data-label="' +
              L[kind] +
              '"' +
              (kind === first ? '' : ' hidden') +
              '>'
          );
        out.push({
          type: 'html',
          value:
            '<div class="score-switch" data-pagefind-ignore>' +
            '<div class="score-toolbar" role="group" aria-label="' +
            L.group +
            '">' +
            '<span class="score-lang" data-score-lang>' +
            '<span data-lang-for="abc" data-active="' +
            (first === 'abc' ? 'true' : 'false') +
            '"' +
            (first === 'abc' ? '' : ' aria-hidden="true"') +
            '>' +
            L.abc +
            '</span>' +
            '<span data-lang-for="jianpu" data-active="' +
            (first === 'jianpu' ? 'true' : 'false') +
            '"' +
            (first === 'jianpu' ? '' : ' aria-hidden="true"') +
            '>' +
            L.jianpu +
            '</span>' +
            '</span>' +
            '<button type="button" class="score-convert-btn" data-score-convert' +
            ' data-label-abc="' +
            L.toAbc +
            '" data-label-jianpu="' +
            L.toJianpu +
            '" aria-label="' +
            toLabel(other) +
            '">' +
            SCORE_CONVERT_ICON +
            '</button>' +
            '</div>' +
            pane(ak[1], a.value) +
            pane(bk[1], b.value) +
            '</div>',
        });
        i++; // 跳过 b
        continue;
      }
      // 单独一种记谱法：也套同样的圆角外框 + 右上角**同样形式**的标签条，
      // 只是没有转换按钮（只有一种记谱法，没得转换）→ 高度用 CSS 的 min-height 跟按钮对齐
      out.push(
        ak
          ? {
              type: 'html',
              value:
                '<div class="score-switch is-single">' +
                '<div class="score-toolbar">' +
                '<span class="score-lang"><span data-lang-for="' +
                ak[1] +
                '" data-active="true">' +
                L[ak[1]] +
                '</span></span>' +
                '</div>' +
                a.value +
                '</div>',
            }
          : a
      );
    }
    tree.children = out;
  };
}

// 🎵 音乐卡片：```music 围栏 → .music-card
// 字段（每行 `key: value`）：
//   title / artist / cover（本地图，写 /images/xxx.webp）
//   平台链接各占一个字段：qqmusic / wyy / spotify / applemusic，值就是链接；
//   四个图标总是全排出来，填了链接的可点（main 色），没填的是 sub 色且不可点。
// ⚠️ 图标是 scripts/build-music-icons.mjs 从 Icons 字体抽出的纯 SVG。
// ⚠️ 卡片不进站内搜索索引（data-pagefind-ignore），但打印时照常显示。
const MUSIC_PLATFORMS = {
  qqmusic: { glyph: 'qqmusic', label: 'QQ音乐' },
  wyy: { glyph: 'wyy', label: '网易云音乐' },
  spotify: { glyph: 'spotify', label: 'Spotify' },
  applemusic: { glyph: 'AppleMusic', label: 'Apple Music' },
};
const MUSIC_ORDER = ['qqmusic', 'wyy', 'applemusic', 'spotify'];
function remarkMusic() {
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 图标路径由 scripts/build-music-icons.mjs 从 Icons 字体抽出（纯 SVG，不依赖字体连字）
  const ICONS = JSON.parse(readFileSync(new URL('./src/generated/music-icons.json', import.meta.url), 'utf8'));
  const iconSvg = (glyph) => {
    const ic = ICONS[glyph];
    if (!ic) return '';
    return (
      '<svg class="music-icon" viewBox="' + ic.viewBox + '" aria-hidden="true" focusable="false">' +
      '<g transform="' + ic.transform + '"><path d="' + ic.d + '"/></g></svg>'
    );
  };
  return (tree, file) => {
    // 英文页把 Spotify / Apple 排在前面（英文读者习惯），中文页保持 QQ / 网易云 在前
    const isEn = /[\\/]en-US[\\/]/.test(String((file && file.path) || ''));
    const order = isEn ? ['spotify', 'applemusic', 'qqmusic', 'wyy'] : MUSIC_ORDER;
    // Apple Music 会按浏览器的语言重定向：系统语言跟链接里的地区不一致时，专辑页会被甩到首页。
    // 补一个 l 参数固定界面语言（地区路径不动），跳转就落在那首歌上了。
    const withAppleLang = (href) => {
      if (!/^https:\/\/(?:music|geo)\.apple\.com\//i.test(href)) return href;
      try {
        const u = new URL(href);
        u.searchParams.set('l', isEn ? 'en-US' : 'zh-CN');
        return u.toString();
      } catch {
        return href;
      }
    };
    const children = tree.children;
    for (let i = 0; i < children.length; i++) {
      const n = children[i];
      if (!n || n.type !== 'code' || n.lang !== 'music') continue;

      const fields = {};
      for (const line of String(n.value || '').split(/\r?\n/)) {
        const m = /^\s*([A-Za-z]+)\s*[:：]\s*(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const value = m[2].trim();
        // 歌词已经去掉了：即使旧文章里还写着 lyrics，也直接忽略
        if (!value || key === 'lyric' || key === 'lyrics') continue;
        fields[key] = value;
      }

      // 封面：`./images/x.webp`（文章目录里的图）、`../../xxx/images/x.webp`（英文稿指向中文目录）、
      // `/images/x.webp`（public 下）、以及 http(s) 外链；其他写法当没填
      const coverRaw = String(fields.cover || '');
      const cover =
        /^https?:\/\//i.test(coverRaw) || /^(?:\/|\.{1,2}\/|\.{1,2}\/?images\/|images\/)/i.test(coverRaw)
          ? coverRaw
          : '';
      const linksHtml = order.map((key) => {
        const meta = MUSIC_PLATFORMS[key];
        const raw = /^https?:\/\//i.test(fields[key] || '') ? fields[key] : '';
        const href = raw && key === 'applemusic' ? withAppleLang(raw) : raw;
        if (!href) {
          return '<span class="music-link music-link--' + key + ' is-off" aria-hidden="true">' + iconSvg(meta.glyph) + '</span>';
        }
        return (
          '<a class="music-link music-link--' + key + '" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer" aria-label="' +
          esc(meta.label) + '">' + iconSvg(meta.glyph) + '</a>'
        );
      }).join('');
      // 封面走相对路径时必须交给 Astro 的图片管线（`./images/x.webp` 是文章目录里的源文件，
      // 不在 public 下，浏览器直接按 URL 取会 404）⇒ 拆成「HTML 开头 + 真 image 节点 + HTML 结尾」，
      // 中间那个 mdast image 会被 Astro 换成 /_image?...（构建时输出到 _astro/）。
      const coverIsRelative = cover && !/^(?:https?:\/\/|\/)/i.test(cover);
      // 卡片内部（封面与卡片外壳由下面按情况拼，这里只写「封面之后」的部分）
      const innerHtml =
        '<div class="music-body">' +
        '<div class="music-meta">' +
        '<div class="music-title">' + esc(fields.title || '') + '</div>' +
        (fields.translation ? '<div class="music-translation">' + esc(fields.translation) + '</div>' : '') +
        (fields.artist ? '<div class="music-artist">' + esc(fields.artist) + '</div>' : '') +
        '</div>' +
        '<div class="music-links">' + linksHtml + '</div>' +
        '</div>' +
        '<span class="music-watermark" aria-hidden="true">' +
        '<span class="music-watermark-text">MUSIC</span>' +
        '<svg class="music-watermark-mark" viewBox="0 0 48 48" fill="none">' +
        '<path d="M24 6V35" stroke="currentColor" stroke-width="6" stroke-linecap="square" stroke-linejoin="miter"/>' +
        '<path d="M10 36.04C10 33.2565 12.2565 31 15.04 31H24V36.96C24 39.7435 21.7435 42 18.96 42H15.04C12.2565 42 10 39.7435 10 36.96V36.04Z" fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="miter"/>' +
        '<path fill-rule="evenodd" clip-rule="evenodd" d="M24 14.0664L36.8834 17.1215V9.01341L24 6.00002V14.0664Z" stroke="currentColor" stroke-width="6" stroke-linecap="square" stroke-linejoin="miter"/>' +
        '</svg>' +
        '</span>' +
        '</div>';
      const cardOpen = '<div class="music-card" data-pagefind-ignore>';
      if (coverIsRelative) {
        children.splice(
          i,
          1,
          { type: 'html', value: cardOpen + '<div class="music-cover">' },
          { type: 'image', url: cover, alt: '' },
          { type: 'html', value: '</div>' + innerHtml }
        );
        i += 2;
      } else {
        const coverHtml = cover ? '<div class="music-cover"><img src="' + esc(cover) + '" alt="" loading="lazy" decoding="async"></div>' : '';
        children[i] = { type: 'html', value: cardOpen + coverHtml + innerHtml };
      }
    }
  };
}

// ⚡️ dev 下文章 / 配图变动不要推整页刷新：/admin 开着的时候，磁盘上的改动会把编辑器连未保存的修改一起刷掉。
//    失效照旧走（预览 iframe 重新请求就是新内容），只把发出去的 full-reload 拦下来；浏览器等用户自己刷新。
//    ⚠️ Astro 自己发的是 environment.hot.send，不走 server.ws.send，所以拦在 hot.send 这一层。
function blogHoldReload() {
  const inBlog = (file) => /[\\/]src[\\/]pages[\\/]blog[\\/]/.test(String(file ?? ''));
  let hold = false;
  return {
    name: 'blog-hold-reload',
    apply: 'serve',
    configureServer(server) {
      for (const environment of Object.values(server.environments ?? {})) {
        const hot = environment.hot;
        if (!hot?.send) continue;
        const send = hot.send.bind(hot);
        hot.send = (payload, ...rest) => {
          if (hold && payload && payload.type === 'full-reload') return;
          return send(payload, ...rest);
        };
      }
    },
    // 插件的 hotUpdate 先于 Astro 自己那条跑 ⇒ 在这里记下「这次改动来自文章」，刷新消息当场就能认出来
    hotUpdate({ file }) {
      hold = inBlog(file);
      setTimeout(() => {
        hold = false;
      }, 0);
    },
  };
}

// ⚡️ 本地博客编辑器（/admin）—— 两半，都只在 dev 下存在：
//   ① blogEditor()：给 Astro 注入 /admin 路由（生产构建里没有这个页面）；
//   ② blogEditorApi()：给 Vite dev server 挂一个文件读写接口（apply:'serve' ⇒ 构建时根本不加载），
//      数据层复用 scripts/lib/post-io.mjs，与 CLI 脚本同一套读写/校验逻辑。
//    设计语言直接复用 main.css 的 token ⇒ 界面跟站点一致；预览用 iframe 指向真实文章页 ⇒ 自定义语法全部保真。
function blogEditor() {
  return {
    name: 'blog-editor',
    hooks: {
      'astro:config:setup': ({ command, injectRoute }) => {
        if (command !== 'dev') return;
        injectRoute({ pattern: '/admin', entryPoint: './src/editor/index.astro' });
        injectRoute({ pattern: '/admin/roundtrip', entryPoint: './src/editor/roundtrip.astro' });
      },
    },
  };
}

function blogEditorApi() {
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
        if (raw.length > 8 * 1024 * 1024) reject(new Error('请求体过大'));
      });
      req.on('end', () => {
        try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(new Error('JSON 解析失败：' + e.message)); }
      });
      req.on('error', reject);
    });

  // 图片上传走**原始二进制**（不裹 JSON/base64，省掉 33% 膨胀）
  const readBinary = (req, limit = 16 * 1024 * 1024) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(new Error('图片太大（上限 ' + Math.round(limit / 1024 / 1024) + ' MB）'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  // 白名单：只允许跑这两个脚本（编辑器里「发布」按钮用的），**不**做成通用命令执行器
  const TASKS = {
    pub: 'scripts/publish.mjs',
  };

  // 跑一个脚本并把 stdout/stderr 合在一起回给编辑器（发布要几十秒，就让它等着）
  const runTask = async (task) => {
    const entry = TASKS[task];
    if (!entry) return { code: -1, output: '未知任务：' + task };
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [entry], { cwd: process.cwd(), env: { ...process.env, NO_COLOR: '1' } });
      let out = '';
      const onData = (c) => {
        out += c.toString();
        if (out.length > 200000) out = out.slice(-200000); // 只留尾部，别把内存撑爆
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('close', (code) => resolve({ code: code ?? 0, output: out.trim() || '（没有任何输出）' }));
      child.on('error', (err) => resolve({ code: -1, output: String(err.message) }));
    });
  };

  return {
    name: 'blog-editor-api',
    apply: 'serve',
    configureServer(server) {
      const imageDir = resolve(server.config.publicDir, 'images');
      const imageTypes = {
        '.gif': 'image/gif',
        '.jpeg': 'image/jpeg',
        '.jpg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
      };
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        let pathname;
        try {
          pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
        } catch {
          res.statusCode = 400;
          return res.end('Bad image URL');
        }
        const match = pathname.match(/^\/images\/([^/]+)$/);
        if (!match || match[1].includes('\\')) return next();
        const file = resolve(imageDir, match[1]);
        if (!file.startsWith(imageDir + sep) || !existsSync(file)) return next();
        res.setHeader('content-type', imageTypes[extname(file).toLowerCase()] || 'application/octet-stream');
        res.setHeader('cache-control', 'no-cache');
        if (req.method === 'HEAD') return res.end();
        const stream = createReadStream(file);
        stream.on('error', (error) => {
          server.config.logger.error(`Failed to serve image ${file}: ${error.message}`);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end('Failed to read image');
          } else {
            res.destroy(error);
          }
        });
        stream.pipe(res);
      });
      server.middlewares.use('/__editor/api', async (req, res) => {
        const send = (code, data) => {
          res.statusCode = code;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(data));
        };
        try {
          const url = new URL(req.url || '/', 'http://localhost');
          const route = url.pathname.replace(/\/+$/, '') || '/';
          if (req.method === 'GET' && route === '/posts') return send(200, io.listPosts());
          if (req.method === 'GET' && route === '/post') {
            const p = url.searchParams.get('path');
            if (!p) return send(400, { error: '缺少 path 参数' });
            return send(200, io.readPost(p));
          }
          if (req.method === 'PUT' && route === '/post') {
            const body = await readBody(req);
            // 两种写法：直接给整份 content，或分开给 frontmatter + body（由 Node 侧按固定字段顺序拼回）
            const content =
              typeof body.content === 'string'
                ? body.content
                : io.serializeFrontmatter(body.frontmatter || {}) + '\n' + String(body.body ?? '');
            return send(200, io.writePost(body.path, content));
          }
          if (req.method === 'POST' && route === '/post') {
            const body = await readBody(req);
            return send(200, io.createPost(body.path, body.content, !!body.overwrite));
          }
          if (req.method === 'POST' && route === '/move-post') {
            const body = await readBody(req);
            return send(200, io.movePost(body.source, body.target));
          }
          // 删除一篇原文（只删这一个文件，中英各一份互不影响）
          if (req.method === 'DELETE' && route === '/post') {
            const body = await readBody(req);
            if (!body.path) return send(400, { error: '缺少 path 参数' });
            return send(200, io.deletePost(body.path));
          }
          // 图片上传：body = 原始二进制，文件名（含扩展名）走查询参数 `name`
          if (req.method === 'POST' && route === '/image') {
            const buf = await readBinary(req);
            return send(200, io.saveImage(url.searchParams.get('name'), buf, url.searchParams.get('path')));
          }
          // 新建文章：中文 + en-US 两份一起建（模板/命名在 scripts/lib/post-io.mjs 的 newPostBlueprint）
          if (req.method === 'POST' && route === '/new-post') {
            const body = await readBody(req);
            return send(200, { files: io.createNewPost(body, !!body.overwrite) });
          }
          // 跑白名单里的脚本（发布）
          if (req.method === 'POST' && route === '/run') {
            const body = await readBody(req);
            return send(200, await runTask(String(body.task || '')));
          }
          // AI 翻译：中文原文 → 英文。流式吐纯文本（前端边收边显示），目标路径放在 x-target-path 头里。
          // ⚠️ key 不落进代码：读项目根目录的 .env（DEEPSEEK_API_KEY，可选 DEEPSEEK_MODEL / DEEPSEEK_BASE_URL）。
          if (req.method === 'POST' && route === '/translate') {
            const body = await readBody(req);
            const detail = io.readPost(body.path);
            // 方向由源文件语言定：中文原文 → 英文那份，英文原文 → 中文那份
            const direction = io.langOfPath(detail.path) === 'en' ? 'en2zh' : 'zh2en';
            const target = io.counterpartPath(detail.path);
            const env = loadEnv(process.env.NODE_ENV || 'development', process.cwd(), '');
            const apiKey = env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '';
            if (!apiKey) {
              return send(400, { error: '没找到 DEEPSEEK_API_KEY：在项目根目录的 .env 里加一行 DEEPSEEK_API_KEY=sk-…' });
            }
            const srcTitle = typeof detail.frontmatter.title === 'string' ? detail.frontmatter.title.trim() : '';
            // 客户端断开（关弹层）就掐掉上游，别白烧 token；标题那一小段也用它
            const ac = new AbortController();
            res.on('close', () => {
              if (!res.writableEnded) ac.abort();
            });
            const common = {
              apiKey,
              baseUrl: env.DEEPSEEK_BASE_URL || undefined,
              model: env.DEEPSEEK_MODEL || undefined,
              signal: ac.signal,
            };
            // ⚠️ 标题先单独翻（另发一个小请求）：流一开始吐字，响应头就再也改不了了，所以必须在设头之前拿到。
            //    这样正文那一流里只有正文，模型就算「忘了写标题」也吃不掉第一句话；
            //    反过来，这一步失败就当整体失败——宁可不出译文，也不能悄悄把标题写错。
            const style = tr.readStyleGuide();
            // 目标文章已存在且标题已填 ⇒ 复用现有标题、只翻内容（不另发请求翻标题）；
            // 目标不存在或标题为空 ⇒ 照旧单独翻标题。
            let outTitle = '';
            if (srcTitle) {
              let existingTitle = '';
              try {
                const targetPost = io.readPost(target);
                existingTitle = typeof targetPost.frontmatter.title === 'string' ? targetPost.frontmatter.title.trim() : '';
              } catch {
                // 目标还不存在
              }
              outTitle = existingTitle || (await tr.translateTitle({ ...common, title: srcTitle, direction, style }));
            }

            res.statusCode = 200;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.setHeader('cache-control', 'no-store');
            res.setHeader('x-target-path', encodeURIComponent(target));
            res.setHeader('x-title', encodeURIComponent(outTitle));
            await tr.streamTranslation({
              ...common,
              messages: tr.buildMessages({ style, body: detail.body, direction }),
              onDelta: (delta) => res.write(delta),
            });
            res.write(tr.DONE_MARK); // 收尾哨兵：少了它前端按「翻译被截断」处理
            return res.end();
          }
          // 只翻一个标题（新建文章弹窗上那枚小按钮用：中文标题 → 英文标题）。
          // 用的还是 translateTitle —— 跟顶栏那套同一份提示词、同一份 TRANSLATION-STYLE.md。
          if (req.method === 'POST' && route === '/translate/title') {
            const body = await readBody(req);
            const title = String(body.title || '').trim();
            if (!title) return send(400, { error: '标题是空的' });
            const env = loadEnv(process.env.NODE_ENV || 'development', process.cwd(), '');
            const apiKey = env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '';
            if (!apiKey) {
              return send(400, { error: '没找到 DEEPSEEK_API_KEY：在项目根目录的 .env 里加一行 DEEPSEEK_API_KEY=sk-…' });
            }
            const out = await tr.translateTitle({
              apiKey,
              baseUrl: env.DEEPSEEK_BASE_URL || undefined,
              model: env.DEEPSEEK_MODEL || undefined,
              title,
              direction: 'zh2en',
              style: tr.readStyleGuide(),
            });
            return send(200, { title: out });
          }
          // 把译文写成英文文件（frontmatter 由 Node 侧拼，见 post-io 的 writeTranslation）
          if (req.method === 'POST' && route === '/translate/write') {
            const body = await readBody(req);
            if (!body.path) return send(400, { error: '缺少 path 参数' });
            return send(200, io.writeTranslation(body.path, { title: body.title, body: body.body }));
          }
          return send(404, { error: '未知接口：' + req.method + ' ' + route });
        } catch (err) {

          // 已经开始流式吐字的场合，响应头早发出去了 ⇒ 这里不能再补 JSON，直接掐断
          if (res.headersSent) {
            try {
              res.end();
            } catch {}
            return;
          }
          send(500, { error: String((err && err.message) || err) });
        }
      });
    },
  };
}

// ⚡️ 正文图片：默认懒加载 + **补上 width/height**。
// 为什么必须补宽高：`.typography-body p:has(img)` 是 flex 列容器，图只写了 max-width:100% + height:auto，
// 加载前没有任何确定尺寸 ⇒ 占位 0×0，图片一到位整页往下窜（实测 CLS 就是这么来的）。
// 有了 width/height 属性，浏览器先按属性算出的宽高比留位，尺寸到了再填。
// Markdown 中由文章目录导入的图片由 Astro 自动补尺寸；这里也兼容仍从 public/images 引入的原生 HTML 图片。
import { imageSize } from 'image-size';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const imageDimCache = new Map();
function readImageSize(src) {
  if (imageDimCache.has(src)) return imageDimCache.get(src);
  let dim = null;
  if (typeof src === 'string' && src.startsWith('/images/')) {
    try {
      const file = fileURLToPath(new URL(`./public${src}`, import.meta.url));
      const { width, height } = imageSize(readFileSync(file));
      if (width && height) dim = { width, height };
    } catch {
      // 图不在了就跳过（不阻断构建）
    }
  }
  imageDimCache.set(src, dim);
  return dim;
}

function rehypeLazyImages() {
  return (tree) => {
    const markImages = (node) => {
      if (node.type === 'element' && node.tagName === 'img') {
        node.properties ??= {};
        node.properties.loading ??= 'lazy';
        node.properties.decoding ??= 'async';
        const dim = readImageSize(node.properties.src);
        if (dim) {
          node.properties.width ??= dim.width;
          node.properties.height ??= dim.height;
        }
      }
      for (const child of node.children ?? []) markImages(child);
    };
    markImages(tree);
  };
}

// 宽表格：给每个 <table> 套一层横向滚动容器，表格只在自身区域内左右滑动，不把整页撑宽。
// 样式见 main.css 的 .table-scroll（容器负责外边距与滚动条，内层表格自己不再留 margin）。
function rehypeWrapTables() {
  return (tree) => {
    const wrap = (node) => {
      if (!Array.isArray(node.children)) return;
      node.children = node.children.map((child) => {
        wrap(child);
        if (child.type === 'element' && child.tagName === 'table') {
          return {
            type: 'element',
            tagName: 'div',
            properties: { className: ['table-scroll'] },
            children: [child],
          };
        }
        return child;
      });
    };
    wrap(tree);
  };
}

export default defineConfig({
  site: 'https://blog.ethan929.com',
  // 旧地址 → 新地址（列表页改名：/rants ⇒ /ramblings、/posts ⇒ /archives）。
  // 静态构建时 Astro 会为每条生成一个 meta refresh 落地页，老链接、RSS 订阅里的地址都还能用。
  // ⚠️ 只重定向列表页；文章仍在 /blog/rants/<slug>（目录名是体裁，不是路由别名）。
  redirects: {
    '/rants': '/ramblings',
    '/en-US/rants': '/en-US/ramblings',
    '/posts': '/archives',
    '/en-US/posts': '/en-US/archives',
  },
  // ⚡️ Google Sans Flex / Encode Sans SC 由 Astro Fonts API 在构建时从 Google Fonts 获取并自托管；
  //    JetBrains Mono 通过 FontFaces 的 Google Fonts CSS API 直接加载。
  //    InterVariable 则由 scripts/build-inter-fonts.mjs 从 rsms.me 下载并自托管。
  //    Source Serif 4 不在这个列表里：它带 `size-adjust: 110%`（正文排版按这个调过），
  //    Fonts API 没有暴露 size-adjust ⇒ 改为本地自托管（src/styles/fonts/，@font-face 在 source-serif-4.css）。
  fonts: [
    {
      provider: fontProviders.google(),
      name: 'Encode Sans SC',
      cssVariable: '--font-encode-sans-sc',
      weights: ['100 900'],
      subsets: ['latin'],
      fallbacks: [],
      // 宽度轴：分类按钮的 font-stretch 靠它
      options: { experimental: { variableAxis: { wdth: ['75', '125'] } } },
    },
    {
      provider: fontProviders.google(),
      name: 'Google Sans Flex',
      cssVariable: '--font-google-sans-flex',
      weights: ['1 1000'],
      subsets: ['latin'],
      fallbacks: [],
      // swap keeps the fallback visible while GSF loads; preload reduces the time before the font swap.
      display: 'swap',
      // opsz 控制光学尺寸，wdth 用于首页标题宽度拟合，wght 支持最粗的站名标题。
      options: { experimental: { variableAxis: { opsz: ['6', '144'], wdth: ['25', '151'] } } },
    },
    // 中文两族通过 FontFaces 中的 Google Fonts CSS API <link> 加载，以避免将大量 unicode-range 规则内联进页面。
  ],
  markdown: {
    remarkPlugins: [remarkFigure, remarkAttribution, remarkEmbed, remarkAbc, remarkJianpu, remarkScoreSwitch, remarkMusic, remarkMath, remarkPostLink], // ⚡️ 图片尺寸/图注 + 出处行 + 视频短代码 + ABC 五线谱 + 简谱 + 「紧贴的两种记谱法合成切换器」+ 音乐卡片 + 识别 $ $$ 语法 + 站内文章链接短代码 {{post …}}
    rehypePlugins: [rehypeKatex, rehypeSmartQuotesBody, rehypePunctFullWidth, rehypeLazyImages, rehypeWrapTables], // 正文图片默认懒加载；宽表格套横向滚动容器；独立题图由 Layout 提高优先级
    // ⚡️ 关闭内置 smartypants 的引号转换，改由 rehypeSmartQuotesBody 统一接管；
    //    保留破折号/省略号；backticks 也关闭（否则正文两个单引号 '' 会被合并成右双引号 ”）
    smartypants: {
      quotes: false,
      dashes: true,
      ellipses: true,
      backticks: false,
    },
  },
  vite: {
    plugins: [jianpuBravuraFont(), blogEditorApi(), blogHoldReload()],
    server: {
      watch: {
        ignored: ['**/public/images/**'],
      },
    },
    optimizeDeps: {
      // ⚡️ 简谱库必须走普通 transform（见上面 jianpuBravuraFont），不能被 esbuild 预打包绕过
      exclude: ['simple-notation'],
    },
    css: {
      // ⚡️ 方案 2-1：直接强制指定 vite 的 CSS 目标，覆盖默认的激进压缩
      target: ['chrome80', 'safari13', 'firefox75', 'edge80']
    },
    build: {
      // ⚡️ 方案 2-2：如果上面还不行，可以尝试把默认的 cssMinify 换成 esbuild（更守规矩）
      cssMinify: 'esbuild' 
    }
  },
  integrations: [
    sitemap({
      // 旧地址的 meta refresh 落地页不该进 sitemap（否则搜索引擎会收录一个假页面）
      filter: (page) => !/^\/(?:en-US\/)?(?:rants|posts)\/?$/.test(new URL(page).pathname),
    }),
    blogEditor(),
  ],
  server: {
    host: true
  }
});