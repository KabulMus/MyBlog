// 行内「特殊样式」的扩展：站点正文里那几种靠行内 HTML 写的格式
//
//   <mark>高亮</mark>   <sup>上标</sup>   <sub>下标</sub>   <kbd>Ctrl</kbd>   脚注引用 [^1]
//
// 这些在 markdown 里都是「行内 HTML / GFM 脚注」写法。编辑器原来只能把它们当生文本保护起来
// （结果画面上是一串占位符），现在给它们真格式：
//   · 标签名单里的那几个 → 一个带 tag 属性的 mark，序列化时原样写回 <tag>…</tag>；
//   · 脚注引用 → 一个行内原子节点，序列化时原样写回 [^N]。
// 样式全部沿用 main.css 里 .typography-body 那套（编辑器正文容器就带这个类）。
//
// 注：`<ruby>汉<rt>hàn</rt></ruby>` 的**内层**（rt/rp）单独走一种 mark（htmlInlineRt），见下面 RICH_TAGS/RT_TAGS。
// ⚠️ 本文件是 .js：Vite 只对 .ts 剥离类型，.js 是原样发给浏览器的 ⇒ **不要写 TS 类型标注**（会 SyntaxError）。

import { Extension, Mark, Node } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { SENTENCE_END, CLOSERS, BOUNDARY, FOOTNOTE, keepsFullWidth, keepsFullWidthCloser } from '../../lib/punct-width.mjs';
import { POST_LINK_ICON, resolvePostLink, postLinkParts } from '../../lib/post-link.mjs';
import { INLINE_CODE_MASK, scanInlineMath } from './inline-math.js';

/** 能当「真格式」用的行内 HTML 标签（markdown-io 那边也按这个名单识别成对标签）
 *  ⚠️ 加新标签前先想清楚「会不会叠在同一段文字上」：这里每个标签都用 htmlInline 这一种 mark，
 *     而 ProseMirror 不允许**同一种 mark** 在一个 text node 上出现两次
 *     （会抛 RangeError: Invalid collection of marks）。
 *     所以嵌套标签（ruby 套 rt）必须把内层单独做成另一种 mark，见下面 RT_TAGS。 */
export const RICH_TAGS = ['mark', 'sup', 'sub', 'kbd', 'ruby'];

/** 嵌套在 ruby 里的那两种：rt = 注音，rp = 不支持 ruby 时的兼容括号
 *  ⚠️ 必须是**另一种 mark**（htmlInlineRt），不能并进 RICH_TAGS：理由同上。
 *     声明顺序也重要 —— htmlInline 在前，序列化时才会先写 <ruby> 再写 <rt>。 */
export const RT_TAGS = ['rt', 'rp'];

/** 两个名单的并集：markdown-io 拿去识别成对标签 */
export const INLINE_TAG_MARKS = [...RICH_TAGS, ...RT_TAGS];

/** 造一个「带 tag 属性的 mark」：渲染成对应标签、序列化时原样写回 <tag>…</tag>，样式交给 main.css */
const makeInlineMark = (name, tags) =>
	Mark.create({
		name,
		addAttributes() {
			return { tag: { default: tags[0] } };
		},
		parseHTML() {
			return tags.map((tag) => ({ tag, getAttrs: (el) => ({ tag: el.tagName.toLowerCase() }) }));
		},
		renderHTML({ mark }) {
			return [mark.attrs.tag, 0]; // 直接渲染成对应的标签，样式交给 main.css
		},
		addStorage() {
			return {
				markdown: {
					// ⚠️ tiptap-markdown 的 mark 序列化格式就是 { open, close, parse }
					serialize: {
						open: (state, mark) => '<' + mark.attrs.tag + '>',
						close: (state, mark) => '</' + mark.attrs.tag + '>',
						parse: {},
					},
				},
			};
		},
	});

/** <mark> <sup> <sub> <kbd> <ruby>：同一种 mark，用 tag 属性区分 */
export const HtmlInline = makeInlineMark('htmlInline', RICH_TAGS);

/** <rt> <rp>：ruby 里面那层，必须是另一种 mark（否则跟 <ruby> 撞"同类型不能叠"的规则） */
export const HtmlInlineRt = makeInlineMark('htmlInlineRt', RT_TAGS);

/**
 * 文字样式预设（粗宋 / 粗黑）：<span class="text-style-KEY">…</span> → 带 key 的 mark。
 *   · 样式规则在 main.css 的 .typography-body .text-style-<key>（编辑器正文也带 .typography-body ⇒ 直接看到最终样式）；
 *   · 预设清单在 src/config/text-styles.ts，工具条「样式」菜单按清单套用 / 取消；
 *   · 序列化回 `<span class="text-style-<key>">…</span>`，与手写 markdown 完全一致（往返不动它）。
 *   ⚠️ 配对解析在 md/markdown-io.js 的 protectInline（只认这一种写法，不带别的属性）。
 */
export const TextStyle = Mark.create({
	name: 'textStyle',
	addAttributes() {
		return {
			key: {
				default: '',
				parseHTML: (el) => {
					const m = /(?:^|\s)text-style-([\w-]+)/.exec(el.getAttribute('class') || '');
					return m ? m[1] : null;
				},
			},
		};
	},
	parseHTML() {
		return [{ tag: 'span[class*="text-style-"]' }];
	},
	renderHTML({ mark }) {
		return ['span', { class: 'text-style-' + mark.attrs.key }, 0];
	},
	addStorage() {
		return {
			markdown: {
				serialize: {
					open: (state, mark) => '<span class="text-style-' + mark.attrs.key + '">',
					close: () => '</span>',
					parse: {},
				},
			},
		};
	},
});

/** 脚注引用 [^1]（行内原子节点；定义行 [^1]: … 就是「引用节点 + 冒号 + 文字」） */
export const FootnoteRef = Node.create({
	name: 'footnoteRef',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: false,
	addAttributes() {
		return {
			label: {
				default: '1',
				parseHTML: (el) => el.getAttribute('data-footnote-ref') ?? '1',
			},
		};
	},
	parseHTML() {
		return [{ tag: 'sup[data-footnote-ref]' }];
	},
	/**
	 * ⚠️ 星标：让脚注引用**能删**。
	 * 这个节点是 atom + selectable:false ⇒ 默认 Backspace 的处理是「先把前一个节点选中，再删」，
	 * 而它偏偏选不中 ⇒ **什么也不发生**（光标原地不动，用户以为卡住了）。
	 * 试过改成 selectable:true：更糟 —— Backspace 会把整个定义段落**并进上一块**（内容被搅乱）。
	 * 所以这里显式接管：光标紧贴引用节点时，Backspace / Delete 直接删掉这一个节点的范围；
	 * 其余任何位置都返回 false，交回默认行为（在正文里删字不受影响）。
	 * 另外：如果删的是**定义段首那个标记**（段落第一个子节点、后面紧跟 ': '），
	 * 就连这一整段一起删 —— 单删标记会剩下一个孤零零的「: 正文」，没有任何意义。
	 */
	addKeyboardShortcuts() {
		const deleteNeighbor = (dir) => () => {
			const { state, view } = this.editor;
			const sel = state.selection;
			if (!sel.empty || !sel.$cursor) return false;
			const ref = dir < 0 ? sel.$cursor.nodeBefore : sel.$cursor.nodeAfter;
			if (!ref || ref.type.name !== this.name) return false;
			const para = sel.$cursor.parent;
			// ⚠️ 用 para.child(1)：ProseMirror 的 Node 上没有 nextSibling（那是 DOM 的 API，会拿到 null）
			const next = para.childCount > 1 ? para.child(1) : null;
			const isDefMarker = para.type.name === 'paragraph' && para.firstChild === ref &&
				!!next && next.isText && next.text.startsWith(':');
			let tr = state.tr;
			if (isDefMarker) {
				tr = tr.delete(sel.$cursor.before(), sel.$cursor.after());
				// 万一把整篇删空了，补一个空段落（doc 不能没有块）
				if (!tr.doc.content.size) tr = tr.insert(0, state.schema.nodes.paragraph.create());
			} else {
				const from = dir < 0 ? sel.from - ref.nodeSize : sel.from;
				tr = tr.delete(from, from + ref.nodeSize);
			}
			view.dispatch(tr);
			return true;
		};
		return { Backspace: deleteNeighbor(-1), Delete: deleteNeighbor(1) };
	},
	renderHTML({ node }) {
		return ['sup', { class: 'md-fn-ref', 'data-footnote-ref': node.attrs.label }, node.attrs.label];
	},
	addStorage() {
		return {
			markdown: {
				serialize(state, node) {
					state.write('[^' + node.attrs.label + ']');
				},
				parse: {},
			},
		};
	},
});

/* ── 站内文章链接 {{post slug}} ─────────────────────────────
   站点渲染层是 astro.config.mjs 的 remarkPostLink：空格 + <a>图标 + #X · 标题</a> + 空格。
   编辑器里是行内原子节点 postLink（attrs.slug 是唯一真源）：
     · 画面按文章列表解析成「图标 + #X · 标题」（跟站点一致，序号 tabular-nums）；
     · 序列化回 `{{post slug}}`，往返一个字符都不改；
     · 点它打开选文章的弹层（改目标 / 移除），Ctrl/⌘+点击走既有逻辑打开文章页。
   文章列表 / 当前语言由 index.astro 在 loadList / loadPost 时灌进来（setPostLinkContext）；
   弹层由 index.astro 注册（setPostLinkEditHandler）。往返自检页没灌上下文 ⇒ 显示成灰色原文占位。 */
let postLinkCtx = { posts: [], lang: 'zh' };
let postLinkEditHandler = null;
const postLinkListeners = new Set();

/** 灌入文章列表与当前文章语言，并刷新所有已挂载的文章链接节点 */
export function setPostLinkContext(posts, lang) {
	postLinkCtx = { posts: posts || [], lang: lang === 'en' ? 'en' : 'zh' };
	for (const fn of postLinkListeners) {
		try { fn(); } catch { /* 视图拆建过程中忽略 */ }
	}
}

/** 注册「点击文章链接」回调：({ slug, pos, el }) => void */
export function setPostLinkEditHandler(fn) {
	postLinkEditHandler = typeof fn === 'function' ? fn : null;
}

export const PostLink = Node.create({
	name: 'postLink',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: true,
	addAttributes() {
		return {
			slug: {
				default: '',
				parseHTML: (el) => el.getAttribute('data-post-slug') ?? '',
			},
		};
	},
	parseHTML() {
		return [{ tag: 'a[data-post-slug]' }];
	},
	// 只在复制/导出 HTML 的兜底路径里用到；正文往返走 addStorage.markdown
	renderHTML({ node }) {
		return ['a', { class: 'post-link', 'data-post-slug': node.attrs.slug }, '{{post ' + node.attrs.slug + '}}'];
	},
	addNodeView() {
		return ({ node, getPos }) => {
			const dom = document.createElement('a');
			dom.className = 'post-link md-post-link';
			dom.contentEditable = 'false';
			let current = node;
			const render = () => {
				const slug = String(current.attrs.slug || '');
				const post = resolvePostLink(postLinkCtx.posts, slug, postLinkCtx.lang);
				dom.dataset.postSlug = slug;
				dom.classList.remove('is-missing');
				dom.innerHTML = '';
				if (!post) {
					// 列表未加载 / 找不到目标：显示灰色原文（跟站点「原样保留短代码」一个意思）
					dom.removeAttribute('href');
					dom.classList.add('is-missing');
					dom.textContent = '{{post ' + slug + '}}';
					return;
				}
				dom.setAttribute('href', post.url);
				dom.insertAdjacentHTML('beforeend', POST_LINK_ICON);
				const { index, title } = postLinkParts(post);
				if (index != null) {
					const idx = document.createElement('span');
					idx.className = 'post-link-index';
					idx.textContent = '#' + index;
					dom.appendChild(idx);
					dom.appendChild(document.createTextNode(' · '));
				}
				dom.appendChild(document.createTextNode(title));
			};
			const onClick = (e) => {
				if (e.ctrlKey || e.metaKey) return; // Ctrl/⌘+点击交给 index.astro 的「打开链接」监听
				if (e.button !== 0) return;
				e.preventDefault();
				if (postLinkEditHandler) postLinkEditHandler({ slug: String(current.attrs.slug || ''), pos: Number(getPos()), el: dom });
			};
			dom.addEventListener('click', onClick);
			postLinkListeners.add(render);
			render();
			return {
				dom,
				update(updated) {
					if (updated.type.name !== 'postLink') return false;
					current = updated;
					render();
					return true;
				},
				// 整块交给 DOM 自己处理点击（不让 ProseMirror 去摆选区/开 NodeSelection）
				stopEvent(e) {
					return e.type === 'click' || e.type === 'mousedown' || e.type === 'mouseup';
				},
				ignoreMutation() {
					return true;
				},
				destroy() {
					dom.removeEventListener('click', onClick);
					postLinkListeners.delete(render);
				},
			};
		};
	},
	addStorage() {
		return {
			markdown: {
				serialize(state, node) {
					state.write('{{post ' + node.attrs.slug + '}}');
				},
				parse: {},
			},
		};
	},
});

/**
 * 脚注**定义段落**的护栏：段首那个引用节点不能被「并进别的段落」。
 *
 * 为什么需要：定义段落是靠「段落第一个子节点是 footnoteRef、紧跟 ': '」被识别的。
 * 一旦被 Backspace / Delete 合并进上一段，`[^N]: …` 就落到行中间，remark-gfm 不再认它是定义
 * ⇒ **存出去文章里的脚注就坏了**（静默损坏，最坑）。实测：光标放在定义段首按一下 Backspace 就会这样。
 *
 * 规则：事务前凡是「定义段首」的引用节点，只要事务后**还在文档里**，就必须仍然是某个段落的第一个子节点；
 * 否则整笔事务拒掉。（引用节点被整体删掉是允许的 —— 那是用户确实要删这个脚注。）
 */
export const FootnoteDefGuard = Extension.create({
	name: 'footnoteDefGuard',
	addProseMirrorPlugins() {
		// 「定义段」= 第一个子节点是 footnoteRef、且紧跟的文字以 ':' 开头的那种段落
		const isDef = (node) => {
			if (node.type.name !== 'paragraph') return false;
			if (!node.firstChild || node.firstChild.type.name !== 'footnoteRef') return false;
			const next = node.childCount > 1 ? node.child(1) : null;
			return !!next && next.isText && next.text.startsWith(':');
		};
		const defStarts = (doc) => {
			const set = new Set();
			doc.descendants((node, pos, parent, index) => {
				if (node.type.name === 'footnoteRef' && parent && parent.type.name === 'paragraph' && index === 0) set.add(node);
				return true;
			});
			return set;
		};
		const firstChildFlags = (doc) => {
			const map = new Map();
			doc.descendants((node, pos, parent, index) => {
				if (node.type.name === 'footnoteRef') map.set(node, !!parent && parent.type.name === 'paragraph' && index === 0);
				return true;
			});
			return map;
		};
		return [
			new Plugin({
				// ⚠️ 用 tr.doc（Transaction 已经算好的结果），**不要**用 state.apply(tr)：
				//    apply 会再跑一遍 filterTransaction ⇒ 无限递归 → 爆栈（踩过）。
				filterTransaction(tr, state) {
					const before = defStarts(state.doc);
					if (!before.size) return true;
					const after = firstChildFlags(tr.doc);
					for (const ref of before) {
						if (after.has(ref) && after.get(ref) === false) return false;
					}
					return true;
				},
			}),
			// 给定义段打个 .is-fn-def 类，供 CSS 上「注释」样式（副文本色、小一号）。
			// ⚠️ 为什么不用纯 CSS：CSS 区分不了「段首就是引用」和「引用在段中」
			//    —— 段首那截正文是文字节点，选择器看不见它（:first-child 只数元素）。
			new Plugin({
				props: {
					decorations(state) {
						const decos = [];
						state.doc.descendants((node, pos) => {
							if (isDef(node)) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'is-fn-def' }));
							return true;
						});
						return DecorationSet.create(state.doc, decos);
					},
				},
			}),
		];
	},
});

/**
 * 开明式标点（编辑器侧）：两层 —— ① 静态判「该占全角」的句末点号（连用只留最后一个，后跟闭标号
 * 或段末/硬换行压半宽）；② 布局完再量一遍，把落在**行尾**的点号也压半宽，下一行开头窄过半格时
 * 把它粘住。两层都用**装饰**（不进文档 ⇒ markdown 序列化、roundtrip 自检都不受影响）。
 * 规则与站点渲染层共用 src/lib/punct-width.mjs，行尾那套与 Layout.astro 的脚本同一个思路。
 *
 * 撤掉站点 body 传下来的 halt 半宽 —— 对齐站点渲染层的 rehypePunctFullWidth，
 * 判定规则两边共用 src/lib/punct-width.mjs。
 *
 * ⚠️ 必须用**装饰**而不是真格式：装饰不进文档、不参与序列化 ⇒ 存回 markdown 还是原文；
 *    要是写成真格式，正文里会多出一堆 <span>，整篇文章的 diff 全红。
 * ⚠️ 代码块和行内代码里的点号不动：站点那边 rehypePunctFullWidth 也跳过 code/pre/kbd，
 *    两边规则得一致，否则编辑器里看到的和发布结果不一样。
 */
const punctKey = new PluginKey('punctFullWidth');

/* ── 出处行（引用出处 / 图注来源）────────────────────────────
   整段以 `——` 开头的段落，按位置区分两种：
     · 引用块的最后一段          → .is-attribution--quote（右对齐）
     · 紧跟图片卡片（rawBlock kind=image）的段落 → .is-attribution--fig（居中）
   规则与 astro.config.mjs 的 remarkAttribution 逐字对齐：那边认「blockquote 末段 / 图注段之后」，
   这里认「blockquote 末段 / rawBlock(image) 之后」——图片在编辑器里是原子卡片，不是段落。

   ⚠️ 纯装饰（不进文档、不参与序列化）⇒ 存回去还是原文，往返自检不受影响。
   ⚠️ 正文里以破折号开头的续写（如「——建议腾讯音乐…坐一桌。」）**不**在两种上下文里，不会被套上。 */
/** 出处行的识别：
 *  · 引用出处：以破折号开头（中文 ——、英文 —）
 *  · 图注来源：以「来源：」/「Source:」开头（也兼容老写法的破折号）
 *  ⚠️ 三种写法都认，但作用范围不同（见 AttributionMarks 里的上下文判定）。 */
const DASH_PREFIX = /^\s*—{1,2}/;
const FIGURE_SOURCE_PREFIX = /^\s*(?:来源[:：]|source\s*:)/i;
const attributionKey = new PluginKey('attributionMarks');
const isEmptyParagraph = (node) => !!node && node.type.name === 'paragraph' && node.content.size === 0;

export const AttributionMarks = Extension.create({
	name: 'attributionMarks',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: attributionKey,
				props: {
					decorations(state) {
						const decos = [];
						state.doc.descendants((node, pos) => {
							if (node.type.name !== 'paragraph') return true;
							const text = node.textContent || '';
							if (!DASH_PREFIX.test(text) && !FIGURE_SOURCE_PREFIX.test(text)) return true;
							const $pos = state.doc.resolve(pos);
							const parent = $pos.parent;
							const index = $pos.index();
							// 引用块：只看「最后一个**非空**段落」（末尾留空段落时也算，序列化后本来就等价）
							let isQuoteEnd = false;
							if (DASH_PREFIX.test(text) && parent.type.name === 'blockquote') {
								let last = parent.childCount - 1;
								while (last > 0 && isEmptyParagraph(parent.child(last))) last--;
								isQuoteEnd = last > 0 && last === index;
							}
							// 图注之后：往前跳过空段落，看最近的非空块是不是图片卡片
							let afterImage = false;
							if (!isQuoteEnd) {
								let i = index - 1;
								while (i >= 0 && isEmptyParagraph(parent.child(i))) i--;
								const prev = i >= 0 ? parent.child(i) : null;
								afterImage = !!prev && prev.type.name === 'rawBlock' && prev.attrs?.kind === 'image';
							}
							if (!isQuoteEnd && !afterImage) return true;
							const cls = isQuoteEnd ? 'is-attribution is-attribution--quote' : 'is-attribution is-attribution--fig';
							decos.push(Decoration.node(pos, pos + node.nodeSize, { class: cls }));
							return true;
						});
						return DecorationSet.create(state.doc, decos);
					},
				},
			}),
		];
	},
});

export const PunctFullWidth = Extension.create({
	name: 'punctFullWidth',
	addProseMirrorPlugins() {
		const markPositions = (doc) => {
			const positions = [];
			doc.descendants((block, blockPos) => {
				// 代码块不是普通文字，不进这套判定（它里面的点号本来就不该动）
				if (!block.isTextblock || block.type.name === 'codeBlock' || block.type.name === 'pre') return true;
				// ⚠️ 得把一整块的文字摊平再判：`（依旧**周！深！**）` 那个感叹号在加粗里，
				//    按单个文本节点看是「节点末尾」（看不见后面的闭标号）⇒ 会误判成全角。
				//    硬换行和行内代码那里要插哨兵：它们后面就是行尾（或者是不该当邻居的东西），
				//    没哨兵的话点号会跨过它们把后面的字当成邻居。
				let text = '';
				const cells = [];
				block.descendants((node, pos) => {
					if (node.type.name === 'hardBreak') {
						text += BOUNDARY;
						cells.push(null);
						return true;
					}
					// 脚注引用是原子节点：像站点渲染层那样插 FOOTNOTE 哨兵，
					// 让「。^1」里的点号也压半宽（而不是被跳过、当成段末）
					if (node.type.name === 'footnoteRef') {
						text += FOOTNOTE;
						cells.push(null);
						return true;
					}
					if (!node.isText) return true;
					if (node.marks.some((m) => m.type.name === 'code')) {
						text += BOUNDARY;
						cells.push(null);
						return true;
					}
					const start = blockPos + 1 + pos;
					for (let i = 0; i < node.text.length; i++) {
						text += node.text[i];
						cells.push(start + i);
					}
					return true;
				});
				for (let k = 0; k < text.length; k++) {
					if (cells[k] === null) continue;
					const full = (SENTENCE_END.has(text[k]) && keepsFullWidth(text, k))
						|| (CLOSERS.has(text[k]) && keepsFullWidthCloser(text, k));
					if (!full) continue;
					positions.push(cells[k]);
				}
				return true;
			});
			return positions;
		};

		// ——② 运行时：量行尾 ——
		// 为什么只能量：CSS 选择器看不见行盒，「这个字是不是本行最后一个」只有布局完才知道。
		// ⚠️ 量出来的位置用 posAtDOM 换算成**文档位置**再挂装饰：装饰按文档位置排，
		//    抱着 DOM 引用的话，用户再敲一个字就跟丢了。
		const measure = (view) => {
			const fontSize = parseFloat(getComputedStyle(view.dom).fontSize) || 16;
			const half = fontSize / 2;
			// ⚠️ 判「下一项塞不塞得进那半格」的界限要比半格**宽一点**：text-autospace 会在中西交界处
			//    插 1/8em，那截空隙会算进「下一行第一个字」的盒子里（实测数字 `1` 的推进才 6.4px，
			//    量出来却是 8.4px）⇒ 照半格判会漏粘；更要紧的是行里本来就留着 justify 摊开的零点几格空，所以判据得宽到「粘住的那一截绝不可能塞得进去」。
			const glueLimit = fontSize * 2;
			const chars = [];
			const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
			let node;
			while ((node = walker.nextNode())) {
				const text = node.nodeValue;
				for (let i = 0; i < text.length; i++) {
					const ch = text[i];
					if (ch === ' ' || ch === '\t' || ch === '\n' || ch === BOUNDARY) continue;
					const range = document.createRange();
					range.setStart(node, i);
					range.setEnd(node, i + 1);
					const rect = range.getBoundingClientRect();
					if (!rect.width && !rect.height) continue; // 藏起来的内容
					chars.push({ node, i, ch, top: rect.top, width: rect.width });
				}
			}
			const lines = [];
			for (const c of chars) {
				const line = lines[lines.length - 1];
				if (line && Math.abs(c.top - line.top) <= fontSize * 0.5) line.items.push(c);
				else lines.push({ top: c.top, items: [c] });
			}
			const lineEnd = [];
			const glue = [];
			// 把 chars[start] 开始那几项粘成一整块（合计宽过 glueLimit 为止），范围记进 glue
			const glueFrom = (start) => {
				let acc = 0;
				let count = 0;
				while (start + count < chars.length && acc <= glueLimit) acc += chars[start + count++].width;
				if (!count) return;
				const first = chars[start];
				const tail = chars[start + count - 1];
				glue.push([view.posAtDOM(first.node, first.i), view.posAtDOM(tail.node, tail.i + 1)]);
			};
			chars.forEach((c, i) => {
				// 行末恒半形：句末点号、以及「。」里的右标号，落在行尾都压半宽
				if (!SENTENCE_END.has(c.ch) && !CLOSERS.has(c.ch)) return;
				const span = c.node.parentElement;
				if (!span || !span.classList.contains('punct-full')) return; // 静态已经压半宽的不用管
				const after = chars[i + 1];
				if (!after) return;
				// ① 落在行尾：压半宽，并把下一行开头粘住
				if (Math.abs(after.top - c.top) >= fontSize * 0.5) {
					lineEnd.push(view.posAtDOM(c.node, c.i));
					glueFrom(i + 1);
					return;
				}
				// ② 上一轮压过、后面那个字现在跑到同一行了 ⇒ 压缩把它吸上来了（行里本来就有 justify 留下的空）。
				//    这时必须粘住它，否则下一轮复验会以为这处不该压，装饰会来回闪。
				if (span.classList.contains('punct-line-end')) glueFrom(i + 1);
			});
			return { lineEnd, glue };
		};
		return [
			new Plugin({
				key: punctKey,
				state: {
					init: () => ({ lineEnd: [], glue: [] }),
					apply(tr, value) {
						const next = tr.getMeta(punctKey);
						if (next) return next;
						if (!tr.docChanged) return value;
						// 文档改了：位置跟着挪，不然装饰会指到别的字上
						return {
							lineEnd: value.lineEnd.map((pos) => tr.mapping.map(pos, -1)),
							glue: value.glue.map(([from, to]) => [tr.mapping.map(from, -1), tr.mapping.map(to, 1)]),
						};
					},
				},
				props: {
					decorations(state) {
						const extra = punctKey.getState(state) || { lineEnd: [], glue: [] };
						const atLineEnd = new Set(extra.lineEnd);
						// ⚠️ 两个类必须合到**同一个** span 上：分成两层嵌套 span 的话，
						//    main.css / editor.css 里 `.punct-full.punct-line-end` 这条选择器就匹不上了。
						const decos = markPositions(state.doc).map((pos) =>
							Decoration.inline(pos, pos + 1, {
								class: atLineEnd.has(pos) ? 'punct-full punct-line-end' : 'punct-full',
							})
						);
						extra.glue.forEach(([from, to]) => {
							if (to > from) decos.push(Decoration.inline(from, to, { class: 'punct-line-head' }));
						});
						return DecorationSet.create(state.doc, decos);
					},
				},
				view(editorView) {
					let timer = 0;
					const apply = (measured) => {
						const current = punctKey.getState(editorView.state);
						if (current && JSON.stringify(current) === JSON.stringify(measured)) return; // 没变就不派事务，不然自激
						editorView.dispatch(editorView.state.tr.setMeta(punctKey, measured));
					};
					const run = () => {
						let measured;
						try {
							measured = measure(editorView);
						} catch {
							return; // 视图正在被拆（换文档之类）时 posAtDOM 会抛，安静跳过
						}
						const current = punctKey.getState(editorView.state) || { lineEnd: [], glue: [] };
						// ⚠️ 刚量到「一个行尾都没有」而上一轮有：多半是量在了 ProseMirror 重建 DOM 的半截上
						//    （那时盒子是零大的，被逐字收集跳过了）。隔一帧再量一次确认，免得装饰一闪一闪。
						if (current.lineEnd.length && !measured.lineEnd.length) {
							requestAnimationFrame(() => {
								let again;
								try {
									again = measure(editorView);
								} catch {
									return;
								}
								apply(again.lineEnd.length ? again : measured);
							});
							return;
						}
						apply(measured);
					};
					// ⚠️ 得等 ProseMirror 把 DOM 更新完再量，否则量到的是上一版布局
					const schedule = () => {
						clearTimeout(timer);
						timer = setTimeout(run, 150);
					};
					run();
					if (document.fonts && document.fonts.ready) document.fonts.ready.then(run); // 字体换了行尾也换
					const observer = 'ResizeObserver' in window ? new ResizeObserver(schedule) : null;
					if (observer) observer.observe(editorView.dom);
					window.addEventListener('resize', schedule);
					return {
						update(view, prevState) {
							if (view.state.doc !== prevState.doc) schedule(); // 只认文档变化，光标动一下不用重量
						},
						destroy() {
							clearTimeout(timer);
							if (observer) observer.disconnect();
							window.removeEventListener('resize', schedule);
						},
					};
				},
			}),
		];
	},
});

/**
 * 行内公式的**视觉**标记（纯装饰，不进文档 ⇒ 序列化、往返自检都不受影响）：
 *   · `$…$` 整段套一个「代码片」那样的浅底框 —— 一眼能看出哪段会被 KaTeX 吃掉；
 *   · 字面量美元 `\$` 的那个反斜杠藏起来 —— 画面上就是正文样式的 `$`。
 *
 * 判定规则与 markdown-io 的往返层共用 src/editor/md/inline-math.js，免得「以为在公式里」
 * 和「真的在公式里」两套标准（漂移的后果是画面骗人）。
 */
const inlineMathKey = new PluginKey('inlineMathMarks');

export const InlineMathMarks = Extension.create({
	name: 'inlineMathMarks',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: inlineMathKey,
				props: {
					decorations(state) {
						const decos = [];
						state.doc.descendants((block, blockPos) => {
							if (!block.isTextblock || block.type.name === 'codeBlock' || block.type.name === 'pre') return true;
							// 摊平整块文字，顺便记下每个字符的文档位置（跨 mark 的 span 也能一次套住）
							let text = '';
							const cells = [];
							block.descendants((node, pos) => {
								if (!node.isText) {
									text += '\u0002'; // 原子节点（脚注引用等）：当边界，公式不会跨过它
									cells.push(null);
									return true;
								}
								// 行内代码里的 `$` 不算定界符：字符换成遮罩占位符（等长 ⇒ 下标不错位），位置记 null
								// ⇒ 只要 span 碰到行内代码就不上框（站点那边代码是独立的构造，也吃不到公式）。
								if (node.marks.some((m) => m.type.name === 'code')) {
									text += INLINE_CODE_MASK.repeat(node.text.length);
									for (let i = 0; i < node.text.length; i++) cells.push(null);
									return true;
								}
								const start = blockPos + 1 + pos;
								for (let i = 0; i < node.text.length; i++) {
									text += node.text[i];
									cells.push(start + i);
								}
								return true;
							});
							const { spans, escapes } = scanInlineMath(text);
							for (const span of spans) {
								const from = cells[span.start];
								const to = cells[span.end - 1];
								if (from == null || to == null) continue;
								decos.push(Decoration.inline(from, to + 1, { class: 'md-inline-math' }));
							}
							for (const at of escapes) {
								const pos = cells[at];
								if (pos == null) continue;
								decos.push(Decoration.inline(pos, pos + 1, { class: 'md-dollar-escape' }));
							}
							return true;
						});
						return DecorationSet.create(state.doc, decos);
					},
				},
			}),
		];
	},
});

/**
 * 脚注自动编号：按「正文里引用的出现顺序」重排 `[^N]`，定义段跟着一起改。
 *
 * 为什么需要：remark-gfm 渲染时是按**引用的出现顺序**编号的（所以部署后永远看着是 1-2-3），
 * 但编辑器里显示的是原文的 `[^N]` —— 中间插一条、或删掉一条，就会变成 1-3-2 这种看着像坏了的编号。
 *
 * 规则：先按文档顺序收集**行内引用**（定义段首那个是定义标记，不算），编号 1…N；
 *      行内引用 + 「有对应引用的定义标记」按**旧编号**去映射表里换新号；
 *      「没有对应引用的孤立定义」不参与重排，直接排到 N 之后（既不撞号，也能一眼看出是没用的定义）。
 * 只有真需要改时才返回事务（否则打字、选区变化都要被它算一遍），所以幂等、不会自激循环。
 */
export const FootnoteRenumber = Extension.create({
	name: 'footnoteRenumber',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				appendTransaction(trs, oldState, newState) {
					if (!trs.some((tr) => tr.docChanged)) return null;
					const body = [];                 // 行内引用的旧编号（按出现顺序）
					const isMarker = (parent, index) => !!parent && parent.type.name === 'paragraph' && index === 0;
					newState.doc.descendants((node, pos, parent, index) => {
						if (node.type.name === 'footnoteRef' && !isMarker(parent, index)) body.push(String(node.attrs.label));
						return true;
					});
					if (!body.length) return null;
					const bodySet = new Set(body);
					const map = new Map();
					body.forEach((old, i) => {
						if (!map.has(old)) map.set(old, String(i + 1));
					});
					let extra = body.length;          // 孤立定义往后排
					const decide = (old, marker) => {
						if (!marker) return map.get(old) || null;
						return bodySet.has(old) ? map.get(old) || null : String(++extra);
					};
					let tr = null;
					newState.doc.descendants((node, pos, parent, index) => {
						if (node.type.name !== 'footnoteRef') return true;
						const next = decide(String(node.attrs.label), isMarker(parent, index));
						if (!next || next === String(node.attrs.label)) return true;
						tr = (tr || newState.tr).setNodeMarkup(pos, undefined, { ...node.attrs, label: next });
						return true;
					});
					return tr;
				},
			}),
		];
	},
});
