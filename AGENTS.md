## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## 公共样式、脚本与字体（ethan-static）

与主站 `../MyWebsite` 共用且完全一致的设计令牌、导航、主题按钮、页脚、Toast 与 Musical/Icons 字体，
放在独立仓库 `../MyStatic`。本站只提交同步产物：

- `src/vendor/site.css`、`public/js/site.js` 与 `src/vendor/theme-init.js`：由 `npm run sync:static` 从 `MyStatic/dist` 生成；
  CSS 经 `src/styles/main.css` 顶部 `@import` 排在站点样式之前，脚本在 `core.js` 之前加载；
  `npm run check:static` 可校验同步产物是否过期。
- `npm run build` 会在构建前自动同步；若独立 CI 中没有 `../MyStatic/dist`，则使用仓库里已提交的同步产物。
- 共享脚本通过父域 Cookie 在本站与主站间同步手动主题偏好（同次浏览器会话内），并处理菜单切换、点击外部收起菜单、ESC 关闭弹窗与 Toast；
  `theme-init.js` 在首次绘制前以内联方式读取偏好并设置主题。
  赞赏码和其他页面逻辑仍留在本站。
- `scripts/fonts/`：Musical / Icons 的构建期副本，仅供 `scripts/check-font-coverage.mjs`
  与 `scripts/build-music-icons.mjs` 读取；运行时字体来自 `https://static.ethan929.com/f/<hash>/`，
  不再随 `public/` 发布。
- 站点差异（`.navbar`、`.nav-container`、`footer` 容器、`.toast-notice svg` 等）仍留在
  `src/styles/main.css`，共享层只收两站逐字相同的规则。

## 正文约定（写作语法）

以下几条是站点渲染层（`astro.config.mjs` 的 remark 插件）与编辑器（`src/editor/md/`）
**共用同一个判定**的写法，写文章时按这个来：

- **图注**：图片独占一段，紧跟的下一段是「单独一句斜体」即视为图注
  （`![](./x.webp){.img-md}` + `*图注*`），见 `remarkFigure`。
- **出处行**：见 `remarkAttribution`。两种上下文，写法不同：
  - **引用块的最后一段**（可先空一行 `>` 再写）：以破折号开头 —— 中文 `——`、英文 `—`（一个 em dash）；
    渲染成 `<footer class="attribution">`，右对齐
  - **紧跟图片/图注之后的一段**：写 `来源：…` / `Source: …`，**不**加破折号；
    渲染成 `<p class="attribution attribution--fig">`，居中
  - 别处（正文里以破折号开头的续写）**不**受影响；出处里可以正常写链接、书名、`<ruby>`。
    编辑器里它仍是可编辑文本，只是被 `AttributionMarks`（纯装饰，不进文档）按上下文染成副文本色。
    图片卡片的「来源」栏就是图注来源那段：只填冒号后面的文字，`来源：` / `Source: ` 按文章语言自动补。
- **站内文章链接**：行内短代码 `{{post 2026-07-01-hi}}`（只认目录名/slug）。
  渲染成「空格 + `<a>图标 + #X · 文章标题</a>` + 空格」：X 是正文序号（与文章页标题下的 `#X`
  同一套：同语言、非吐槽、非草稿、按日期正序 1..N，`.post-link-index` 吃 `tabular-nums`），
  吐槽没有序号只显示标题（正文首行兜底）。目标跟随当前文章语言：英文文章链到英文版（英文标题），
  没有英文版退回中文版；草稿不作为目标。链接文本不走开明式标点（`rehypePunctFullWidth` 跳过
  `.post-link`），整段保持 `halt` 半宽。找不到目标时短代码原样保留并打印警告。
  共享定义（图标/正则/解析）在 `src/lib/post-link.mjs`；见 `astro.config.mjs` 的 `remarkPostLink`、
  `main.css` 的 `.post-link-*`。编辑器里是真格式（`postLink` 原子节点）：显示成同一副样子，
  工具条「文章链接」按钮或点已有链接打开选文章弹层（改目标/移除）。
- **文字样式预设**（`song` 粗宋 / `hei` 粗黑：居中放大的 900 字重衬线 / 无衬线宣言）：
  正文写 `<span class="text-style-<key>">文字</span>`；菜单图标是「宋」（900）「黑」（700，15px 下更清晰；正文样式仍是 900）
  字形转的 SVG path（也放在配置里，path 必须带 `stroke="none"`）。
  预设清单的真源是 `src/config/text-styles.ts`（editorConfig 注入编辑器），样式规则在 `main.css` 的
  `.typography-body .text-style-<key>`（站点与编辑器共用）——新增预设 = 配置里加一项 + CSS 里加一条。
  编辑器里是真格式（`textStyle` mark），并进工具条「正文 / 标题」下拉（同一个单选菜单）：选一项 =
  当前块设为正文 + 整块文字套上样式，再点当前项 = 取消，选正文 / 标题会把它摘掉；序列化回同一串 HTML，
  往返不动它。`<span style="…">` 这种内联写法仍按普通原始 HTML 处理（不做成格式）。
- **智能引号**：唯一实现是 `src/lib/smart-quotes.mjs`（`smartQuotes()`，别另抄一份；对已转换的弯引号幂等）。
  源码里一律写直引号。正文由 `astro.config.mjs` 的 `rehypeSmartQuotesBody` 处理；标题在所有出口都启用：
  文章 h1、首页 / 归档卡片、上一篇 / 下一篇（`renderTitleHtml`）、版权卡片的标题与作者 / 译者 / 来源 / 许可名称 / 说明、
  `<title>` / og:title / twitter:title / RSS 标题与描述（`titleToText` 会剥标签并套智能引号）、`{{post …}}` 链接标题
  （`postLinkParts`），以及编辑器里显示标题的地方（文章下拉、选文章弹层、postLink 节点）。frontmatter 原文与编辑器标题输入框保持直引号。
- **版权卡片字段**（`CopyrightCard.astro` + `Layout.astro`；编辑器「更多」里编辑，frontmatter 顺序见 `src/lib/frontmatter.mjs`）：
  `author`（默认 Ethan Shaw）、`translator`（译者，选填）、`source`（来源显示文字，如「维基文库」，也可直接写网址）+
  `sourceUrl`（来源链接，选填，渲染成与许可协议同款的链接；`source` 本身是网址时可不填，没写协议自动补 https）、
  `license`（许可协议预设 key，真源 `src/config/licenses.ts`，徽标在 `src/assets/licenses/<key>.svg`；不写或写了
  不认识的 key = 默认 `cc-by-nc-sa-4.0`，编辑器选回默认时不写这个字段）。tags 含 `quote`（摘抄）的文章：
  卡片「日期 / Date」一栏的值取 `publishDate`（所摘抄原文的发表日期，可只写到年 / 年-月 / 年-月-日，不带时间，
  见 Layout.astro 的 `formatPartialDate`），不再用文章自己的 `date`；编辑器只在 quote tag 点亮时显示
  「出版日期」一栏。日期数字带 `tabular-nums`（`.copyright-date`）。许可协议换选项时徽标 / 链接 / 说明文字一起跟着换。
  许可说明（`licenses.ts` 的 `zh` / `en`）和界面文案（标签、占位提示、aria-label 等）一律不使用括号，
  全角 `（）` 和半角 `()` 都不用；需要补充说明时用逗号或破折号展开。
- 图标 / 标签 / 分类的真源分别是 `src/vendor/site-icons.json`、`src/config/tags.ts`、
  `src/config/categories.ts`；`scripts/new-post.mjs` 里有一份需要手工同步的镜像表。

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
