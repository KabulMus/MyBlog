// ⚡️ 智能引号状态机（唯一一份实现）：
//   · 站点渲染层：astro.config.mjs 的 rehypeSmartQuotesBody 处理 Markdown 正文（跨节点配对、等长写回）；
//   · 标题/元信息/版权卡片/RSS：src/lib/posts.ts 的 renderTitleHtml / renderTypographicHtml / titleToText；
//   · 站内文章链接短代码：src/lib/post-link.mjs 的 postLinkParts（站点 remarkPostLink 与编辑器共用）。
// 不依赖任何硬编码单词列表：只靠结构（前后字符 + 是否存在配对的闭引号）判断开引号 / 闭引号 / 撇号。
// 只替换直引号 " 和 '，对已经转换好的弯引号是幂等的（重复调用不会变）。
//
// ⚠️ 本文件是 .mjs：浏览器（编辑器）与 Node（astro.config.mjs / 构建期 remark 插件）都要能直接 import，
//    别引 node: 内置模块。

/**
 * @param {string} text
 * @returns {string}
 */
export function smartQuotes(text) {
  // 双引号对：标准处理
  text = text.replace(/"([^"\n]*)"/g, '\u201C$1\u201D');
  const chars = text.split('');
  const positions = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === "'") positions.push(i);
  }
  if (positions.length === 0) return text;
  const isAlnum = (ch) => /[A-Za-z0-9]/.test(ch);
  // 状态机：inQuote 表示当前是否处于开引号内部。
  // 规则：
  //   不在引号内：前是字母 → 撇号（it's）；否则 → 开引号 ‘
  //   在引号内：后是字母 → 撇号；后是空白/结尾 → 闭引号 ’
  //   在引号内后跟标点：若后面还有 ' → 是撇号（如 somethin'.' 中间那个），否则是闭引号
  let inQuote = false;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "'") continue;
    const prev = i > 0 ? chars[i - 1] : '';
    const next = i < chars.length - 1 ? chars[i + 1] : '';
    if (inQuote) {
      if (isAlnum(next)) {
        chars[i] = '\u2019'; // 后是字母 → 撇号（it's）
      } else if (next === '' || /\s/.test(next)) {
        chars[i] = '\u2019'; // 后是空白/结尾 → 闭引号
        inQuote = false;
      } else {
        // 后是标点：若后面还有 ' → 当前是撇号（最后那个才是闭引号）
        if (positions.some((p) => p > i)) {
          chars[i] = '\u2019';
        } else {
          chars[i] = '\u2019'; // 闭引号
          inQuote = false;
        }
      }
    } else {
      if (isAlnum(prev)) {
        chars[i] = '\u2019'; // 前是字母 → 撇号（it's）
      } else {
        // 候选开引号：只有后面存在“闭引号候选”（某个 ' 后是非字母/结尾）才当开引号，
        // 否则是开头撇号缩写（'cause / 'Twas / 'em / 'til）
        const hasClosing = positions.some(
          (j) => j > i && (j === chars.length - 1 || !isAlnum(chars[j + 1]))
        );
        if (hasClosing) {
          chars[i] = '\u2018'; // 开引号
          inQuote = true;
        } else {
          chars[i] = '\u2019'; // 开头撇号（'cause 等）
        }
      }
    }
  }
  return chars.join('');
}
