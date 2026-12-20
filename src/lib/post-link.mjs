// 站内文章链接短代码 {{post slug}} 的共享定义（单一来源）
//
// 谁在用：
//   · Node 侧：astro.config.mjs 的 remarkPostLink（站点渲染层）；
//   · 浏览器侧：编辑器（md/inline-extensions.js 的 PostLink 节点、md/markdown-io.js 的往返保护）。
// 两边必须用同一份图标、同一个正则、同一套目标解析规则，免得「编辑器里看到的」和「发出来的」对不上。
//
// ⚠️ 本文件是 .mjs：浏览器与 Node 都要能直接 import（别引 node: 内置模块）。
import { smartQuotes } from './smart-quotes.mjs';

// 图标：源图写死的 stroke="#333" 换成 currentColor（跟着链接色/主题走），重复的 stroke-* 合并到根 svg；
// 线宽从 4 依次降到 3.5、3（略细于文字笔画，跟正文更协调；图标与文字之间的间距见 main.css 的 .post-link-icon）。
export const POST_LINK_ICON =
  '<svg class="post-link-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  '<rect x="8" y="4" width="32" height="40" rx="2"/>' +
  '<path d="M16 4H25V20L20.5 16L16 20V4Z"/>' +
  '<path d="M16 28H26"/>' +
  '<path d="M16 34H32"/>' +
  '</svg>';

/** 短代码源码（不含标志位；需要全局匹配时用 postLinkRegExp('g') 现建，避免 lastIndex 串状态） */
export const POST_LINK_SOURCE = '\\{\\{\\s*post\\s+([^\\s{}]+)\\s*\\}\\}';

export const postLinkRegExp = (flags = 'g') => new RegExp(POST_LINK_SOURCE, flags);

/** 文章对象的 slug = 目录名。编辑器 API 返回的 Post 没有 slug 字段，从 path 里取 */
export const postSlugOf = (post) => {
  if (post && post.slug) return String(post.slug);
  const parts = String((post && post.path) || '').split('/').filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 1] === 'index.md' ? parts[parts.length - 2] : '';
};

/**
 * 解析 {{post slug}} 指向的文章：
 *   · 优先当前文章语言（en-US 文章 → 英文版），没有就退回另一语言；
 *   · 草稿永远不作为目标（草稿池 draft 与 frontmatter 的 draft/isDraft 都排除）。
 */
export function resolvePostLink(posts, slug, lang) {
  if (!slug) return null;
  const live = (posts || []).filter((p) => p && !p.draft && !p.isDraft && postSlugOf(p) === slug);
  return live.find((p) => p.lang === lang) || live.find((p) => p.lang !== lang) || null;
}

/**
 * 链接文本的组成：正文（非吐槽）有 #序号，吐槽没有序号只有标题。
 * title 已经过智能引号处理（站点 remarkPostLink、编辑器节点 / 选文章弹层共用这一份，
 * 跟正文的 rehypeSmartQuotesBody 幂等：已转换的弯引号不会再变）。
 */
export function postLinkParts(post) {
  const index = post && typeof post.index === 'number' ? post.index : null;
  return { index, title: smartQuotes(String((post && post.title) || '')) };
}

/** 纯文本形式（如 `#7 · 标题`），用于 title/aria 等场合；页面/编辑器里序号要单独包 span 才吃 tabular-nums */
export function postLinkText(post) {
  const { index, title } = postLinkParts(post);
  return (index != null ? '#' + index + ' · ' : '') + title;
}
