// 行内公式（`$…$` / `$$…$$`，站点走 remark-math + rehype-katex）在编辑器里的保护层
//
// 编辑器把公式当**纯文本**存着 —— 看到的就是 LaTeX 原文，可以直接改，不做假预览。
// 问题在两侧的 Markdown 处理都会改写 span 里面的内容，两头都得防：
//
//   进（encodeInlineMath）：markdown-it 会把 `\{` `\%` `\,` `\\` 这些当**转义**吃掉
//     （`$\{n\}$` 存进编辑器就成了 `${n}$`，回不来了），还会把 `*` `_` `` ` `` `<b>` 当语法
//     （`$a*b*c$` 会变成强调）。所以先把 span 里的 ASCII 标点统统加 `\` 转义 ——
//     markdown-it 只当普通字符，它自己的 unescape 又正好把 `\X` 还原成 `X`
//     ⇒ 进编辑器后仍是原文，一个字不差（markdown-it 的 ESCAPED 表含全部 ASCII 标点）。
//
//   出（repairInlineMathForSave）：prosemirror-markdown 会把 `\` 写成 `\\`、`[` 写成 `\[`、`_` 写成 `\_`，
//     tiptap-markdown 的 Text 序列化器还会把 `<` / `>` 写成 `&lt;` / `&gt;`
//     ⇒ 存回去 KaTeX 就废了（`\cos` 变 `\\cos`，`[0,\pi]` 变 `\[0,\\pi\]`）。
//     这里在 span 内把序列化器**加上去的**那些转义 / 实体解回去。
//
// 钱的事（`about $50 to $80`）：按 remark-math 的规则，正文里任意一对 `$` 都会被当成公式，
// 所以**不在 span 里的 `$` 一律落成 `\$`**（想写字面量美元符号也这么写，文件里就不会有
// 「碰巧成对」的裸 `$`）；反过来 `\$` 是字面量，不参与配对。
//
// ⚠️ 本文件是 .js：Vite 只对 .ts 剥离类型，.js 是原样发给浏览器的 ⇒ **不要写 TS 类型标注**。

/** ASCII 标点：markdown-it 的 ESCAPED 表正好就是这一整段（`\X` 会被解码成 X）。 */
const ASCII_PUNCT_RE = /[!-/:-@[-`{-~]/g;

/** 行内代码（`` `…` ``）的遮罩占位符：编辑器里用它与代码内容等长替换，保证下标不错位。 */
export const INLINE_CODE_MASK = '\u0003';

/** 行内代码（`` `…` ``）的区间（含两侧反引号）。没有闭合的当普通字符，不算代码。 */
function findInlineCodeSpans(text) {
	const spans = [];
	if (text.indexOf('`') < 0) return spans;
	let i = 0;
	while (i < text.length) {
		if (text[i] !== '`') {
			i++;
			continue;
		}
		let size = 0;
		while (text[i + size] === '`') size++;
		let close = -1;
		for (let j = i + size; j < text.length; ) {
			if (text[j] === '`') {
				let run = 0;
				while (text[j + run] === '`') run++;
				if (run === size) {
					close = j;
					break;
				}
				j += run; // 长度对不上的反引号串当数据跳过
				continue;
			}
			j++;
		}
		if (close < 0) {
			i += size;
			continue;
		}
		spans.push([i, close + size]);
		i = close + size;
	}
	return spans;
}

/** 把行内代码整段换成等长占位符（`$` 就参与不了配对了） */
function maskInlineCode(text) {
	const spans = findInlineCodeSpans(text);
	if (!spans.length) return text;
	let out = '';
	let cursor = 0;
	for (const [from, to] of spans) {
		out += text.slice(cursor, from) + INLINE_CODE_MASK.repeat(to - from);
		cursor = to;
	}
	return out + text.slice(cursor);
}

/** 只处理行内代码**之外**的片段（代码内容原样保留）。
 *  markdown-io 的 protectInline 也用它跳过程序代码里的 {{post …}} 短代码。 */
export function mapOutsideInlineCode(text, transform) {
	const spans = findInlineCodeSpans(text);
	if (!spans.length) return transform(text);
	let out = '';
	let cursor = 0;
	for (const [from, to] of spans) {
		out += transform(text.slice(cursor, from)) + text.slice(from, to);
		cursor = to;
	}
	return out + transform(text.slice(cursor));
}

/**
 * 扫出所有行内公式 span 与所有「转义美元」的位置。
 *
 * 规则对齐 micromark-extension-math（remark-math 的底层）：
 *   · 定界符 1+ 个 `$`，闭合必须**同样长度**；空行处断开（跨段落的两个 `$` 不是一个公式）；
 *   · span **外**的 `\$` 是字面量美元，不参与配对（markdown-it / micromark 的转义规则）；
 *   · span **内**的 `$` 一律当闭合（micromark 的 mathText 状态机不认反斜杠转义，别自作聪明）；
 *   · 行内代码里的 `$` 不参与（code span 先被解析掉，`` 用 `$` 表示美元 `` 里的那个不算定界符）。
 *
 * 返回的 start/end 是定界符区间的左闭右开下标；escapes 是 `\$` 里那个反斜杠的下标。
 */
export function scanInlineMath(source) {
	const text = maskInlineCode(source);
	const spans = [];
	const escapes = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch === '\\') {
			if (text[i + 1] === '$') escapes.push(i);
			i += 2; // 跳过反斜杠和它转义的那个字符（`\\` 也算一对）
			continue;
		}
		if (ch !== '$') {
			i++;
			continue;
		}
		let size = 0;
		while (text[i + size] === '$') size++;
		let close = -1;
		for (let j = i + size; j < text.length; ) {
			if (text[j] === '$') {
				let run = 0;
				while (text[j + run] === '$') run++;
				if (run === size) {
					close = j;
					break;
				}
				j += run; // 长度对不上的 `$` 串当数据跳过
				continue;
			}
			if (text[j] === '\n') {
				let k = j + 1;
				while (text[k] === ' ' || text[k] === '\t') k++;
				if (text[k] === '\n') break; // 空行：不跨段配对
			}
			j++;
		}
		if (close < 0) {
			i += size;
			continue;
		}
		spans.push({ start: i, end: close + size, innerStart: i + size, innerEnd: close });
		i = close + size;
	}
	return { spans, escapes };
}

/** span 内：交给 markdown-it 之前把 ASCII 标点全部转义 */
const encodeInner = (inner) => inner.replace(ASCII_PUNCT_RE, (m) => '\\' + m);

/** span 内：序列化器加上的 `\X` 与 `&lt;` / `&gt;` 解回原样 */
const decodeInner = (inner) =>
	inner
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/\\([\s\S])/g, '$1');

/** 逐 span 处理内部文字，定界符照抄 */
function mapInlineMath(text, transform) {
	let out = '';
	let cursor = 0;
	for (const span of scanInlineMath(text).spans) {
		out += text.slice(cursor, span.innerStart) + transform(text.slice(span.innerStart, span.innerEnd));
		cursor = span.innerEnd;
	}
	return out + text.slice(cursor);
}

export const encodeInlineMath = (text) => mapInlineMath(text, encodeInner);

export const decodeInlineMath = (text) => mapInlineMath(text, decodeInner);

/**
 * span 外（普通文字）：还没转义的 `$`（包括 `$$`）一律落成 `\$` ——
 * 免得一对手滑的美元符号把中间那段文字变成公式。行内代码里的 `$` 不动。
 * ⚠️ 用后行断言而不是「吃掉前一个字符」的写法：`$$` 连着两个时，
 *    吃掉前一个字符的版本会漏掉第二个（踩过）。
 */
function repairPlainDollars(text) {
	return mapOutsideInlineCode(text, (chunk) => chunk.replace(/(?<!\\)\$/g, () => '\\$'));
}

/** 存回文件前：span 内解转义，span 外把裸 `$` 落成 `\$` */
export function repairInlineMathForSave(text) {
	// 序列化器会把文档里的 `\$` 写成 `\\$`（转义了那个反斜杠）⇒ 先修回来再扫，
	// 否则 `\\$` 里的 `$` 会被当成定界符，把 `\$400–\$1,400` 误判成公式。
	const normalized = text.replace(/\\\\\$/g, () => '\\$');
	let out = '';
	let cursor = 0;
	for (const span of scanInlineMath(normalized).spans) {
		out +=
			repairPlainDollars(normalized.slice(cursor, span.start)) + // span 之间的普通文字
			normalized.slice(span.start, span.innerStart) + // 开定界符：照抄
			decodeInner(normalized.slice(span.innerStart, span.innerEnd)) + // span 内部：解转义
			normalized.slice(span.innerEnd, span.end); // 闭定界符：照抄
		cursor = span.end;
	}
	return out + repairPlainDollars(normalized.slice(cursor));
}
