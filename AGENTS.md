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
