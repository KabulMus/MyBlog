// 正文标题（替换 StarterKit 自带的 Heading）：正文里不出现 H1。
//
// 文章标题本身就是 Layout 里的 H1，正文再出现 H1 会破坏标题层级（工具条下拉里也不再有「标题 1」）。
//   · Markdown 快捷输入：敲 `# ` 也建成**二级标题**（`## `，与直接敲 `## ` 等价）；`### `…`###### ` 照旧；
//   · 键盘快捷键：只保留 Mod-Alt-2…6（Mod-Alt-1 不再映射到 H1）；
//   · 兜底护栏：任何途径（粘贴、载入旧稿等）产生的 H1 节点都会被改成 H2，正文里永远不会留下 H1；
//   · levels 去掉 1 ⇒ setHeading({ level: 1 }) / toggleHeading({ level: 1 }) 直接返回 false，h1 元素也渲染成 h2。
// ⚠️ 必须让「真编辑器」和「往返自检页」共用同一份（extensions.js 里注册，StarterKit 的 heading 关掉）。
import { Heading } from '@tiptap/extension-heading';
import { textblockTypeInputRule } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

export const BodyHeading = Heading.extend({
	addOptions() {
		return { ...(this.parent?.() ?? {}), levels: [2, 3, 4, 5, 6] };
	},
	addInputRules() {
		// 按级别升序排：第一条规则 `#{1,2}` 把 `# ` 和 `## ` 都建成二级标题；`### ` 起依次 3–6
		return [2, 3, 4, 5, 6].map((level) =>
			textblockTypeInputRule({
				find: new RegExp(`^(#{1,${level}})\\s$`),
				type: this.type,
				getAttributes: { level },
			})
		);
	},
	addKeyboardShortcuts() {
		return [2, 3, 4, 5, 6].reduce(
			(items, level) => ({
				...items,
				[`Mod-Alt-${level}`]: () => this.editor.commands.toggleHeading({ level }),
			}),
			{}
		);
	},
	addProseMirrorPlugins() {
		const parent = this.parent?.() ?? [];
		return [
			...parent,
			new Plugin({
				appendTransaction(trs, oldState, newState) {
					if (!trs.some((tr) => tr.docChanged)) return null;
					let tr = null;
					newState.doc.descendants((node, pos) => {
						if (node.type.name === 'heading' && node.attrs.level === 1) {
							tr = (tr || newState.tr).setNodeMarkup(pos, undefined, { ...node.attrs, level: 2 });
						}
						return true;
					});
					return tr;
				},
			}),
		];
	},
});
