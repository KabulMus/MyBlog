// 自定义块的「就地编辑」视图（M2）
//
// 背景：abc / 简谱 / 公式 / 表格 / 单独成行的图片不能交给富文本内核（会被解析坏），
// 所以它们统统是 rawBlock 节点 —— source 属性里存着**原文**，序列化时原样吐回。
// M2 把这张卡片做成**能就地改**的控件，但守住同一条底线：
//   · 用户没碰的行，一个字符都不动（每行都记着原始 raw 串，只有改过的行才重写）；
//   · 所有控件最终只写回 rawBlock.source 这一个属性 ⇒ markdown 往返依旧无损。
//
// 乐谱头部（abc 的 X/T/C/M/L/Q/K、简谱的 title/key/beat/time/…）不让人手写：
// 摆成小表单，空着就是不写这一行（"用不着的参数就留空"）。

import { UPLOAD_ICON, requestImageName, uploadImage, resolveImagePreviewUrl } from './upload-image.js';

/** 卡片里没有 toast（那是编辑器外壳的），用事件把它叫出来（index.astro 接了这条） */
const tellEditor = (msg, kind = 'ok') => document.dispatchEvent(new CustomEvent('editor-toast', { detail: { msg, kind } }));

/**
 * 卡片搬运：**手搓拖动**，不走原生 HTML5 拖放。
 * 为什么：原生拖动一旦开始，光标就交给系统了，CSS 的 cursor 一律失效 ——
 * 想让「搬着东西的那只手」全程跟着指针（一直到松手都是攥着的），只能自己搬：
 *   pointerdown 记下这块 → pointermove 算落点、画落点线 → pointerup 一笔事务搬过去。
 * 落点用 PM 原生拖动同一套算法（`dropPoint`：吸附到块边界；落回原位＝不动），
 * 搬运是「删原位置 + 插到落点」一笔事务 ⇒ Ctrl+Z 一次就能撤回来。
 * ⚠️ 手柄因此**不能**带 draggable：不然移动时浏览器还会自己起一次原生拖动，两套打架。
 */

/** 整段拖动只用一个落点线元素，反复摆位置 */
const dropLine = document.createElement('div');
dropLine.className = 'md-drop-line';
dropLine.hidden = true;
(document.body || document.documentElement).append(dropLine);

/** 最近的可滚动祖先（拖到边缘时自动滚屏用） */
function scrollParent(el) {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const oy = getComputedStyle(p).overflowY;
		if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
	}
	return null;
}

/** 把落点线摆到 target 这个文档位置对应的那条缝上（块边界上：块顶或块底） */
function placeDropLine(view, target) {
	const $pos = view.state.doc.resolve(target);
	let el = null;
	let edge = 'top';
	if ($pos.nodeAfter && $pos.depth === 0) {
		el = view.nodeDOM(target);
	} else if ($pos.nodeBefore) {
		el = view.nodeDOM(target - $pos.nodeBefore.nodeSize);
		edge = 'bottom';
	}
	const rect = (el && el.getBoundingClientRect ? el : view.dom).getBoundingClientRect();
	const y = (edge === 'bottom' ? rect.bottom : rect.top) + window.scrollY;
	dropLine.style.left = rect.left + window.scrollX + 'px';
	dropLine.style.width = rect.width + 'px';
	dropLine.style.top = y - 1 + 'px';
}

/** 从手柄按下：开始一次卡片搬运 */
function beginCardDrag(editor, dom, getPos, downEvent) {
	const view = editor.view;
	const pos = getPos();
	if (typeof pos !== 'number') return;
	const node = view.state.doc.nodeAt(pos);
	if (!node) return;
	downEvent.preventDefault(); // 别让这次按下变成选字 / 原生拖动
	// 按下的那一刻就攥拳（不等移动）：光标归 CSS 管，松手才还回去
	document.documentElement.classList.add('is-card-dragging');

	const from = pos;
	const to = pos + node.nodeSize;
	const startX = downEvent.clientX;
	const startY = downEvent.clientY;
	const scroller = scrollParent(view.dom);
	let started = false; // 过了位移阈值才算真在拖（不然点一下也会晃一下）
	let target = null; // 当前落点（文档位置），null = 放不下 / 落回原位
	let lastY = startY;
	let raf = 0;

	/**
	 * 落点：posAtCoords → 就着吸到「块与块之间那条缝」。
	 * （PM 有个 `dropPoint` 干这事，但 `@tiptap/pm/view` 那个优化包没把它 export 出来，
	 *  自己来：指针落在某块上半 ⇒ 插到它前面，下半 ⇒ 插到它后面。落回自己前后 ＝ 没动。）
	 */
	const computeTarget = (x, y) => {
		const hit = view.posAtCoords({ left: x, top: y });
		if (!hit) return null;
		const doc = view.state.doc;
		const $pos = doc.resolve(hit.pos);
		let at = hit.pos;
		if ($pos.depth > 0) {
			const start = $pos.before(1);
			const block = doc.nodeAt(start);
			if (!block) return null;
			const el = view.nodeDOM(start);
			const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
			const lowerHalf = rect ? y > rect.top + rect.height / 2 : false;
			at = lowerHalf ? start + block.nodeSize : start;
		}
		return at === from || at === to ? null : at;
	};

	const paint = () => {
		if (target != null) placeDropLine(view, target);
	};

	/** 帧循环：拖到窗口上下边缘时自动滚屏（原生拖动是浏览器帮滚的，手搓得自己来） */
	const tick = () => {
		raf = 0;
		if (!started) return;
		if (scroller) {
			const r = scroller.getBoundingClientRect();
			const edge = 64;
			const step = 14;
			if (lastY < r.top + edge) scroller.scrollTop -= step;
			else if (lastY > r.bottom - edge) scroller.scrollTop += step;
		}
		paint();
		raf = requestAnimationFrame(tick);
	};

	const onMove = (event) => {
		lastY = event.clientY;
		if (!started) {
			if (Math.abs(event.clientX - startX) < 4 && Math.abs(event.clientY - startY) < 4) return;
			started = true;
			dom.classList.add('is-dragging');
			dropLine.hidden = false;
			if (scroller) raf = requestAnimationFrame(tick);
		}
		target = computeTarget(event.clientX, event.clientY);
		dropLine.hidden = target == null;
		paint();
	};

	const finish = (commit) => {
		window.removeEventListener('pointermove', onMove);
		window.removeEventListener('pointerup', onUp);
		window.removeEventListener('pointercancel', onCancel);
		window.removeEventListener('keydown', onKey, true);
		if (raf) cancelAnimationFrame(raf);
		document.documentElement.classList.remove('is-card-dragging');
		dom.classList.remove('is-dragging');
		dropLine.hidden = true;
		if (!commit || !started || target == null) return;
		// 删原位置 + 插到落点：一笔事务（Ctrl+Z 一次撤），位置映射跟 PM 原生拖动一样
		const tr = view.state.tr;
		tr.delete(from, to);
		tr.insert(tr.mapping.map(target), node);
		view.dispatch(tr);
	};

	const onUp = () => finish(true);
	const onCancel = () => finish(false);
	const onKey = (event) => {
		if (event.key === 'Escape') finish(false);
	};

	window.addEventListener('pointermove', onMove);
	window.addEventListener('pointerup', onUp);
	window.addEventListener('pointercancel', onCancel);
	window.addEventListener('keydown', onKey, true);
}

const h = (tag, cls, text) => {
	const el = document.createElement(tag);
	if (cls) el.className = cls;
	if (text != null) el.textContent = text;
	return el;
};

/** 每种块在卡片头上的徽标 + 配色（配色取站点成对的 --color-*-bg / --color-* token） */
const BADGE = {
	abc: { label: 'abc 乐谱', color: 'indigo' },
	jianpu: { label: '简谱', color: 'amber' },
	code: { label: '代码块', color: 'blue' },
	math: { label: '公式块', color: 'purple' },
	table: { label: '表格', color: 'cyan' },
	image: { label: '图片', color: 'green' },
	music: { label: '音乐卡片', color: 'rose' },
	html: { label: '原始 HTML', color: 'red' },
	raw: { label: '源码块', color: 'blue' },
};

/**
 * 头部字段表（[字段名, 中文标签, 提示]）。
 * · abc 常用那 7 个（其余 R/P/O/Z… 不铺开：源里出现了就落到「其他头部行」里，照样能改）
 * · 简谱 = 站点 Layout.astro 里 parseJianpuSource 认的常见那几个（其余落到「其他头部行」里）
 * placeholder 写的是「不写这行时渲染器会用什么默认值」，空着就等于用默认值。
 */
const SPECS = {
	abc: {
		fields: [
			['X', '编号', '谱子编号，通常 1'],
			['T', '标题', '曲名；可写多行标题（第二行请到「其他头部行」里加）'],
			['C', '作曲', '作曲 / 来源'],
			['M', '拍号', '不写默认 4/4'],
			['L', '默认时值', '留空 = 跟随拍号的分母（如 2/4 就是四分音符）'],
			['Q', '速度', '每分钟多少拍，如 90'],
			['K', '调号', '必填，且必须是头部的最后一行'],
		],
		wide: ['T'],
		// 「默认时值」用下拉框：abc 写**分数形式**的音符时值（`1/1` 全音符 … `1/16` 十六分音符）。
		// 第一项「默认」= 空值 = 源里不写这一行（abcjs 自己按 1/8 算）。
		selects: {
			L: [['', '默认'], ['1/1', '全音符'], ['1/2', '二分音符'], ['1/4', '四分音符'], ['1/8', '八分音符'], ['1/16', '十六分音符']],
		},
		placeholders: { X: '1', T: '曲名', C: '作曲 / 来源', M: '2/4', L: '1/4', Q: '90', K: 'C' },
		// 字段名区分大小写；K: 之后的行归正文（abc 标准：头部到 K: 为止）
		lineRe: /^\s*([A-Za-z])\s*[:：]\s*(.*)$/,
		sameKey: (a, b) => a === b,
		stopAfter: (key) => key === 'K',
	},
	jianpu: {
		fields: [
			['title', '标题', '曲名'],
			['composer', '作曲', '作曲'],
			['key', '调号', '如 C / G / F'],
			['beat', '拍号', '分数写法，如 2/4（不写默认 4/4）'],
			['len', '默认时值', '留空 = 跟随拍号的分母（如 2/4 就是四分音符）'],
			['tempo', '速度', '每分钟多少拍'],
			['lyric', '歌词', '可写多行歌词（第二行请到「其他头部行」里加）'],
		],
		wide: ['title', 'lyric'],
		// 「默认时值」用下拉框：简谱这边 `len:` 写的是**分母**（`4` = 四分音符）。
		// 第一项「默认」= 空值 = 源里不写这一行（站点那边会**跟随拍号的分母**）。
		selects: {
			len: [['', '默认'], ['1', '全音符'], ['2', '二分音符'], ['4', '四分音符'], ['8', '八分音符'], ['16', '十六分音符']],
		},
		placeholders: { title: '曲名', composer: '作曲', key: 'C', beat: '2/4', len: '4 / 8 / 16', tempo: '90', lyric: '歌词' },
		// 只认站点解析器认的那几个键（否则谱面里带冒号的行会被误判成字段）；
		// 另外认与 abc 对齐的单字母别名（T/C/K/M/L/Q/W）
		// ⚠️ `lyricist`（作词）与 `wrap`（每行小节）**不再铺开成字段**（用户 2026-10-01 要求）；
		//    拍号也合成一个字段（写 `2/4`，过去是 `beat:` + `time:` 两行，两个键现在都还认、也都能写分数）。
		//    它们仍然在这个 lineRe 里 —— 源里出现了就落到「其他头部行」里，照样能改，不会掉进谱面正文。
		lineRe: /^\s*(title|composer|lyricist|key|beat|time|len|tempo|lyric|wrap|[tckmlqw])\s*[:：]\s*(.*)$/i,
		sameKey: (a, b) => jianpuKey(a) === jianpuKey(b),
		stopAfter: null,
	},
	// 音乐卡片（remarkMusic 认的那几个键）：没有正文，头部填完就是全部内容
	music: {
		fields: [
			['title', '歌名', '必填'],
			['translation', '译名', '可留空'],
			['artist', '歌手', '可留空'],
			['cover', '封面', '文章 images/ 下的路径'],
			['qqmusic', 'QQ音乐', '分享链接'],
			['wyy', '网易云', '分享链接'],
			['applemusic', 'Apple Music', '分享链接'],
			['spotify', 'Spotify', '分享链接'],
		],
		wide: ['title', 'cover', 'qqmusic', 'wyy', 'applemusic', 'spotify'],
		placeholders: {
			title: '歌曲原名',
			translation: '歌曲译名',
			artist: '歌手',
			cover: './images/xxx.webp',
			qqmusic: 'songDetail/xxxxx',
			wyy: '#/song?id=xxxxx',
			applemusic: 'song/xxxxx',
			spotify: 'track/xxxxx',
		},
		// 这一栏是图片路径 ⇒ 右侧挂一枚上传按钮（跟图片卡片「路径」那行同一个按钮）
		uploadable: ['cover'],
		lineRe: /^\s*(title|translation|artist|cover|qqmusic|wyy|spotify|applemusic)\s*[:：]\s*(.*)$/i,
		sameKey: (a, b) => a.toLowerCase() === b.toLowerCase(),
		stopAfter: null,
		noBody: true,
		// 填的不是 http(s) 开头的就当 ID，自动补平台前缀
		normalizeValue: (key, v) => {
			const value = v.trim();
			if (!value || /^https?:\/\//i.test(value)) return value;
			const prefix = key === 'applemusic' ? MUSIC_APPLE_PREFIX() : MUSIC_PREFIXES[key];
			if (!prefix) return value;
			return prefix + value.replace(/^\/+/, '');
		},
	},
};

/**
 * 音乐平台的固定链接头部（用户给的）：编辑器里只填后面的 ID / 路径，写回源码时自动拼上。
 * Apple Music 分地区：中文稿子走 /cn/、英文稿子走 /us/（由当前文章路径决定，见 setMusicLang）。
 */
const MUSIC_PREFIXES = {
	qqmusic: 'https://y.qq.com/n/ryqq_v2/songDetail/',
	wyy: 'https://music.163.com/#/song?id=',
	spotify: 'https://open.spotify.com/track/',
};
let musicLang = 'zh';
export function setMusicLang(lang) {
	musicLang = lang === 'en' ? 'en' : 'zh';
}
const MUSIC_APPLE_PREFIX = () => (musicLang === 'en' ? 'https://music.apple.com/us/song/' : 'https://music.apple.com/cn/song/');

/** 简谱头部字段的单字母别名（与 abc 对齐）：`T:` = `title:`、`C:` = `composer:` … */
const JIANPU_HEAD_ALIAS = { t: 'title', c: 'composer', k: 'key', m: 'beat', l: 'len', q: 'tempo', w: 'lyric' };
const jianpuKey = (key) => (key.length === 1 ? JIANPU_HEAD_ALIAS[key.toLowerCase()] ?? key.toLowerCase() : key.toLowerCase());

const FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const IMAGE_LINE_RE = /^(\s*)!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"([^"]*)")?\s*\)(\{[^}]*\})?(\s*)$/;
/**
 * 图注行 = 单独一句 markdown 斜体（跟 astro.config.mjs 里 remarkFigure 认的那条一致）。
 * ⚠️ 只认 `*…*`：站点那侧 markdown-it 也吃 `_…_`，但编辑器是按行认的，多认一种写法
 * 就得多一套转义判断，而全站图注都写的星号。
 */
export const CAPTION_LINE_RE = /^\s*\*([^*]+)\*\s*$/;
/** 图注来源行 = 图片/图注之后单独成段的「来源：…」/「Source: …」，老的破折号写法也认
 *  （跟 remarkAttribution 的 figureSourceRe 一致）。 */
export const ATTRIBUTION_LINE_RE = /^\s*(?:来源[:：]|source\s*:|—{1,2})/i;
/** 拆出「来源：…」/「Source: …」/「——…」的前缀，剩下的才是要填进卡片的内容 */
const splitSourcePrefix = (line) => {
	const m = /^\s*(来源[:：]|source\s*:|—{1,2})\s*/i.exec(line);
	if (!m) return { prefix: '', text: line.trim() };
	// 规范成卡片写回时用的样子：中文「来源：」，英文「Source: 」；破折号写法归到「按语言取默认」
	const raw = m[1];
	const prefix = /^—/.test(raw) ? '' : /^来源/.test(raw) ? '来源：' : 'Source: ';
	return { prefix, text: line.slice(m[0].length).trim() };
};

/** 围栏源码 → { open, lang, body, close }（open/close 是原始行文本，body 是原始行数组） */
export function splitFence(source) {
	const lines = String(source).split('\n');
	const open = lines[0] ?? '';
	const m = FENCE_OPEN_RE.exec(open);
	const mark = m && m[2][0] === '~' ? '~' : '`';
	const min = m ? m[2].length : 3;
	const closeRe = new RegExp('^\\s*' + mark + '{' + Math.max(min, 3) + ',}\\s*$');
	const last = lines[lines.length - 1];
	const hasClose = lines.length > 1 && closeRe.test(last);
	return {
		open,
		lang: m ? m[3].trim().split(/\s+/)[0] : '',
		body: hasClose ? lines.slice(1, -1) : lines.slice(1),
		close: hasClose ? last : null,
	};
}

/**
 * body 行 → { rows, gap, score }：
 * 开头连续的字段行收集成 rows（每行记住原始 raw），中间的空行记为 gap，其余是谱面。
 * 认不出字段行的（普通代码块）spec 为 null ⇒ rows 空、全部当谱面。
 */
export function splitHeader(body, spec) {
	const rows = [];
	let i = 0;
	if (spec) {
		for (; i < body.length; i++) {
			const m = spec.lineRe.exec(body[i]);
			if (!m) break;
			rows.push({ key: m[1], value: m[2], raw: body[i] });
			if (spec.stopAfter && spec.stopAfter(m[1])) {
				i++;
				break;
			}
		}
	}
	let gap = 0;
	while (i + gap < body.length && body[i + gap].trim() === '') gap++;
	return { rows, gap, score: body.slice(i + gap) };
}

/**
 * rows → 头部行数组。规则：
 * · raw 为 null 的行 = 空字段 / 被删掉的行 ⇒ **不写进源**（"用不着的参数就留空"）；
 * · **源里原有的行**位置原样保留（一个字符都不动）；
 * · **表单新填的行**（added）按字段表的规范顺序插进去 —— abc 的 K 必须是头部的最后一行，
 *   漏了这个判断新字段就会落在 K 后面，而 K 之后按 abc 标准算「正文」⇒ 重新打开时
 *   那个字段会跑到谱面代码里去（踩过）。
 */
function buildHeader(rows, spec) {
	const out = rows.filter((r) => r.raw && !r.added).map((r) => ({ key: r.key, raw: r.raw }));
	const rank = (key) => {
		const idx = spec.fields.findIndex((f) => spec.sameKey(f[0], key));
		return idx < 0 ? spec.fields.length : idx;
	};
	for (const row of rows) {
		if (!row.added || !row.raw) continue;
		const idx = (() => {
			const tail = spec.fields.findIndex((f) => spec.sameKey(f[0], 'K'));
			const tailAt = tail < 0 || !spec.stopAfter ? -1 : out.findIndex((o) => spec.sameKey(o.key, 'K'));
			for (let i = 0; i < out.length; i++) if (rank(out[i].key) > rank(row.key)) return i;
			return tailAt >= 0 ? tailAt : out.length;
		})();
		out.splice(idx, 0, { key: row.key, raw: row.raw });
	}
	return out.map((r) => r.raw);
}

/**
 * 图片块 → { indent, alt, src, title, cls, cap, gap, source, srcGap, tail, rest }
 * （认不出图片行就返回 null，退回纯文本框）。块可能带图注和出处，见 splitBody。
 */
export function parseImageLine(source) {
	const lines = String(source).split('\n');
	const m = IMAGE_LINE_RE.exec(lines[0] ?? '');
	if (!m) return null;
	// 图注 = 跳过紧跟的空行后，第一行非空行要是「单独一句斜体」
	let gap = 0;
	while (lines[1 + gap] != null && lines[1 + gap].trim() === '') gap++;
	const capLine = lines[1 + gap];
	const capM = capLine != null ? CAPTION_LINE_RE.exec(capLine) : null;
	let consumed = capM ? 2 + gap : 1;
	// 来源 = 图注（或图片）之后、跳过空行后的第一行「来源：…」/「Source: …」（老的破折号写法也认）
	let srcGap = 0;
	let srcLine = null;
	let j = consumed;
	while (lines[j] != null && lines[j].trim() === '') j++;
	if (lines[j] != null && ATTRIBUTION_LINE_RE.test(lines[j])) {
		srcGap = j - consumed;
		srcLine = lines[j].trim();
		consumed = j + 1;
	}
	const parsed = srcLine ? splitSourcePrefix(srcLine) : null;
	return {
		indent: m[1],
		alt: m[2],
		src: m[3],
		title: m[4],
		cls: m[5] ?? '',
		tail: m[6],
		// 没有图注（或那行不是图注）⇒ 空串，卡片里就是个空输入框
		cap: capM ? capM[1] : '',
		// 图注跟图片之间隔了几个空行：原样保留（用户没碰过的行不改一个字）
		gap: capM ? gap : 0,
		// 来源只存「来源：」/「Source: 」后面的文字（前缀由 buildImageLine 按文章语言补）
		source: parsed ? parsed.text : '',
		// 作者原先用的是哪种前缀（空的 = 没写过 / 老破折号写法 ⇒ 写回时按语言取默认）
		srcPrefix: parsed ? parsed.prefix : '',
		// 来源跟图注之间隔了几个空行
		srcGap: srcLine ? srcGap : 0,
		// 除图注/来源之外多出来的行：原样留着
		rest: lines.slice(consumed),
	};
}

/** 文章是英文 ⇒「Source: 」，中文 ⇒「来源：」 */
const figureSourcePrefix = () =>
	String(document.documentElement.lang || '').toLowerCase().startsWith('en') ? 'Source: ' : '来源：';

const buildImageLine = (o) => {
	// ⚠️ title 得带上：以前这里只拼 src，`![a](x "标题")` 里那个标题一改别的字段就没了
	const out = [`${o.indent}![${o.alt}](${o.src}${o.title != null ? ` "${o.title}"` : ''})${o.cls}${o.tail}`];
	if (o.cap) {
		out.push(...Array(o.gap ?? 0).fill(''));
		out.push(`${o.indent}*${o.cap}*`);
	}
	if (o.source) {
		// ⚠️ 来源前面**至少空一行**：不空行的话 markdown 会把这一行接到图注/图片那一段里，
		//    站点那边就不再是「独立一段」，remarkAttribution 也就认不出它是来源了。
		const gap = Math.max(o.cap ? (o.srcGap ?? 1) : 1, 1);
		out.push(...Array(gap).fill(''));
		out.push(`${o.indent}${o.srcPrefix || figureSourcePrefix()}${o.source}`);
	}
	out.push(...o.rest);
	return out.join('\n');
};

/** GFM 表格行 → 单元格数组（去掉首尾竖线，逐格 trim） */
const splitTableRow = (line) => {
	let s = line.trim();
	if (s.startsWith('|')) s = s.slice(1);
	if (s.endsWith('|')) s = s.slice(0, -1);
	return s.split('|').map((c) => c.trim());
};

/** 对齐：`---` 默认（左）/ `:--` 左 / `:-:` 中 / `--:` 右 */
const ALIGN = [
	{ id: 'none', label: '默认', cell: '---' },
	{ id: 'left', label: '左', cell: ':--' },
	{ id: 'center', label: '中', cell: ':-:' },
	{ id: 'right', label: '右', cell: '--:' },
];
const alignOf = (c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : /^:-+$/.test(c) ? 'left' : 'none');
// ⚠️ 必须和 ALIGN 能写出来的东西对得上：GFM 分隔格是 `:?-+:?`（**一个**短横也算），
//    原来写成 `-{2,}` ⇒ 中心对齐的 `:-:` 自己写出去、自己认不出来，网格会退化成文本框（踩过）。
const isDelimCell = (c) => /^:?-+:?$/.test(c.replace(/\s+/g, ''));

/**
 * RawBlock 的 NodeView：一张卡片 = 徽标 + 元信息 + 就地编辑控件。
 * 所有控件最终都只写回 node.attrs.source（⇒ 往返依旧无损）。
 */
export function createBlockNodeView({ node: initialNode, getPos, editor }) {
	let node = initialNode;
	/** 当前 DOM 里呈现的那份源码：用户自己敲的改动要同步进来，否则 update() 会重建 DOM 把光标顶掉 */
	let rendered = null;
	/** 表格卡片的「源码」开关（网格 ↔ 原文），按卡片记着 */
	let tableSource = false;

	const dom = h('div', 'md-block');
	dom.contentEditable = 'false';
	const head = h('div', 'md-block-head');
	const bodyHost = h('div', 'md-block-body');

	// 拖动手柄：卡片本体不让 PM 插手（stopEvent），所以搬运只挂在这枚手柄上，
	// 而且是**手搓拖动**（自己算落点、自己画落点线），理由见 beginCardDrag 上面的说明。
	const grip = h('span', 'md-block-grip');
	grip.setAttribute('role', 'button');
	grip.setAttribute('tabindex', '-1');
	grip.setAttribute('aria-label', '拖动手柄');
	grip.innerHTML =
		'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
	// ⚠️ 刻意不设 draggable：拖动是手搓的（见 beginCardDrag 上面的说明）
	grip.addEventListener('pointerdown', (event) => beginCardDrag(editor, dom, getPos, event));
	dom.append(head, bodyHost);

	/** 自适应高度；⚠️ 还没挂进文档 / 代码字体刚换进来时 scrollHeight 不准，所以带重试 */
	const growArea = (ta, retry = 8) => {
		if (!ta.isConnected) {
			if (retry > 0) requestAnimationFrame(() => growArea(ta, retry - 1));
			return;
		}
		ta.style.height = 'auto';
		ta.style.height = ta.scrollHeight + 'px';
	};

	/** 多行源码输入：软换行；行号画在同一份文本的覆盖层上，跟着换行自动对齐 */
	const makeArea = (host, value, onInput, cls = 'md-input') => {
		const box = h('div', 'md-code');
		const lines = h('div', 'md-lines');
		lines.setAttribute('aria-hidden', 'true');
		const ta = h('textarea', cls);
		ta.spellcheck = false;
		ta.wrap = 'soft';
		ta.value = value;

		const paint = () => {
			const src = ta.value.split('\n');
			for (let i = 0; i < src.length; i++) {
				let line = lines.children[i];
				if (!line) {
					line = h('span', 'md-line');
					line.append(h('span', 'md-line-n'), document.createTextNode(''));
					lines.append(line);
				}
				line.firstChild.textContent = String(i + 1);
				// 空行也给个零宽空格，否则覆盖层少一行，后面的行号全往上错
				line.lastChild.nodeValue = src[i] || '\u200b';
			}
			while (lines.children.length > src.length) lines.lastElementChild.remove();
		};

		ta.addEventListener('input', () => {
			paint();
			growArea(ta);
			onInput(ta.value);
		});
		paint();
		box.append(lines, ta);
		host.append(box);
		requestAnimationFrame(() => growArea(ta));
		document.fonts?.ready.then(() => growArea(ta));
		return ta;
	};

	// ⚠️ 不用 title：浏览器自带的悬浮提示用户明确不要。改用 aria-label，读屏还在、悬浮不弹。
	const makeField = (value, placeholder, onInput, cls = '', tip = '') => {
		const input = h('input', 'md-field-input' + (cls ? ' ' + cls : ''));
		input.type = 'text';
		input.value = value;
		input.placeholder = placeholder;
		input.spellcheck = false;
		if (tip) input.setAttribute('aria-label', tip);
		input.addEventListener('input', () => onInput(input.value));
		return input;
	};

	/**
	 * 头部字段表里的**下拉框**（现在只有「默认时值」用）：复用 `.editor-select` 那一整套
	 * （弹层美化 + 描边箭头都在 @supports (appearance: base-select) 的共享块里）—— 别再自己写一套原生样式的下拉。
	 * ⚠️ 源里写了表外的值（手写的 `L: 1/32` / `len: 64`）要**原样挂一项**进去，别给它吞掉。
	 * 空值（源里没这一行）在表里就有对应项（「默认」）⇒ 浏览器不会显示成空白。
	 */
	const makeSelect = (value, options, onChange, tip = '') => {
		const sel = document.createElement('select');
		sel.className = 'editor-select md-cell-select';
		for (const [v, label] of options) {
			const o = document.createElement('option');
			o.value = v;
			o.textContent = label;
			sel.append(o);
		}
		if (!options.some(([v]) => v === value)) {
			const o = document.createElement('option');
			o.value = value;
			o.textContent = '原样保留：' + value;
			sel.append(o);
		}
		sel.value = value;
		if (tip) sel.setAttribute('aria-label', tip);
		sel.addEventListener('change', () => onChange(sel.value));
		return sel;
	};

	/** 重建卡片头 */
	const makeHead = (label, color) => {
		head.replaceChildren(grip);
		const badge = h('span', 'md-block-badge', label);
		badge.dataset.color = color;
		head.append(badge);
	};

	/**
	 * 卡片头的「删除」：图标按钮（跟顶栏那枚同一个垃圾桶图形，viewBox 48 / 描边 4）。
	 * 没有可见文字 ⇒ 含义靠 aria-label 给读屏（站点不用 title 悬浮提示）；颜色/描边走 CSS，
	 * 所以 .md-block-mini:hover 那套「hover 转红」照旧生效。
	 */
	const makeDeleteBtn = () => {
		const del = h('button', 'md-block-mini md-block-mini--icon');
		del.type = 'button';
		del.setAttribute('aria-label', '删掉整块（可 Ctrl+Z 撤销）');
		del.innerHTML =
			'<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 10V44H39V10H9Z"/><path d="M20 20V33"/><path d="M28 20V33"/><path d="M4 10H44"/><path d="M16 10L19.289 4H28.7771L32 10H16Z"/></svg>';
		del.addEventListener('click', () => {
			const pos = getPos();
			if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
		});
		return del;
	};

	/** 写回源码。⚠️ 先认领 rendered 再到 PM 里改属性：顺序反了会走「外部刷新」分支，把光标顶掉 */
	const write = (next) => {
		if (next === node.attrs.source) return;
		rendered = next;
		const pos = getPos();
		if (typeof pos !== 'number') return;
		editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, source: next }));
	};

	// ── 围栏卡片（代码块 / abc / 简谱共用）──────────────────────
	function renderFence(source) {
		const { open, lang, body, close } = splitFence(source);
		const spec = /^(jianpu|jp)$/i.test(lang) ? SPECS.jianpu : /^abc/i.test(lang) ? SPECS.abc : /^music$/i.test(lang) ? SPECS.music : null;
		const meta = spec === SPECS.jianpu ? BADGE.jianpu : spec === SPECS.abc ? BADGE.abc : spec === SPECS.music ? BADGE.music : BADGE.code;
		makeHead(spec || !lang ? meta.label : meta.label + ' · ' + lang, meta.color);

		const { rows, gap, score } = splitHeader(body, spec);
		let scoreArea = null;
		let langInput = null;
		const curScore = () => (scoreArea ? scoreArea.value : score.join('\n'));

		const rebuild = () => {
			const m = FENCE_OPEN_RE.exec(open);
			const nextLang = langInput ? langInput.value : lang;
			const openLine = m ? m[1] + m[2] + nextLang : open;
			const lines = [openLine, ...buildHeader(rows, spec), ...Array(gap).fill('')];
			const scoreText = curScore();
			if (scoreText !== '') lines.push(...scoreText.split('\n'));
			if (close != null) lines.push(close);
			write(lines.join('\n'));
		};

		if (spec) {
			// 乐谱两块就是「一个 abc 一个 jianpu」⇒ 语言不用人填（要新建就直接用工具条上的两个按钮）
			head.append(makeDeleteBtn());
		} else {
			// ⚠️ 用普通输入框、**不挂 datalist**：挂了之后 Chrome 会在右端画一个原生的下拉小三角，
			//    跟站点的控件语言完全不是一回事（用户：没用，删掉）。
			langInput = makeField(lang, '语言（js / python / css …）', () => rebuild(), 'md-lang-input');
			langInput.setAttribute('aria-label', '围栏语言（第一行 ``` 后面的那个词）');
			head.append(langInput, makeDeleteBtn());
		}

		if (spec) {
			/** 找这个字段对应的行；没有就现建一个「虚拟行」（raw 为 null，填了才写进源） */
			const entryOf = (key) => {
				let row = rows.find((r) => spec.sameKey(r.key, key));
				if (!row) {
					row = { key, value: '', raw: null, added: true };
					rows.push(row);
				}
				return row;
			};

			const fields = h('div', 'md-fields');
			const grid = h('div', 'md-fields-grid');
			for (const [key, label, tip] of spec.fields) {
				const cell = h('label', 'md-cell' + (spec.wide.includes(key) ? ' md-cell--wide' : ''));
				const name = h('span', 'md-cell-label', label);
				// 字段说明原来挂在 label 的 title 上（悬浮提示）；现在改挂到 input 的 aria-label（见下面的 makeField），
				// 标签只剩「K」「beat」这种可见缩写，鼠标悬浮不再弹提示。
				const row = rows.find((r) => spec.sameKey(r.key, key));
				const setValue = (v) => {
					const entry = entryOf(key);
					// 音乐卡片那几栏支持「只填 ID」：交给 spec 拼前缀（其他块没有这个钩子，原样用）
					const value = spec.normalizeValue ? spec.normalizeValue(key, v) : v;
					entry.value = value;
					// 清空 = 这一行不写（"用不着的参数就留空嘛"）；原样没动过的行连 raw 都不换
					entry.raw = value === '' ? null : `${entry.key}: ${value}`;
					rebuild();
				};
				// 「默认时值」这类值域固定的字段用下拉框（表在 spec.selects 里），其余仍是输入框。
				// 「默认」那一项的值是空串 ⇒ 选中它等于把这一行删掉（回到渲染器的默认）。
				const opts = spec.selects?.[key];
				const input = opts
					? makeSelect(row ? row.value : '', opts, setValue, tip)
					: makeField(row ? row.value : '', spec.placeholders?.[key] ?? key, setValue, 'md-cell-input', tip);
				cell.append(name, input);
				if (spec.uploadable && spec.uploadable.includes(key)) {
					const file = h('input', 'md-upload-file');
					file.type = 'file';
					file.accept = 'image/*';
					file.hidden = true;
					const uploadBtn = h('button', 'md-field-btn');
					uploadBtn.type = 'button';
					uploadBtn.setAttribute('aria-label', '上传图片');
					uploadBtn.innerHTML = UPLOAD_ICON;
					uploadBtn.addEventListener('click', () => file.click());
					file.addEventListener('change', async () => {
						const picked = file.files?.[0];
						file.value = ''; // 清掉才能「同一个文件再选一次也触发 change」
						if (!picked) return;
						try {
							const name = await requestImageName(picked.name);
							if (name === null) return;
							tellEditor('图片转码上传中…');
							const out = await uploadImage(picked, name);
							input.value = out.url;
							// 走一遍输入框自己的回调：值 / 源码都在那一处更新
							input.dispatchEvent(new Event('input', { bubbles: true }));
							tellEditor(`已上传 ${out.url}（${Math.max(1, Math.round(Number(out.bytes ?? 0) / 1024))} KB）`);
						} catch (err) {
							tellEditor('图片上传失败：' + String(err?.message ?? err), 'err');
						}
					});
					cell.append(uploadBtn, file);
				}
				grid.append(cell);
			}
			fields.append(grid);

			// 「其他头部行」：字段表之外的（abc 的 R/P/O/Z…）+ 手动加的行
			const extras = h('div', 'md-extras');
			const renderExtras = () => {
				extras.replaceChildren();
				for (const row of rows.filter((r) => !spec.fields.some((f) => spec.sameKey(f[0], r.key)))) {
					const line = h('div', 'md-field');
					const keyInput = makeField(row.key, '字段名', (v) => {
						row.key = v;
						row.raw = v && row.value !== '' ? `${v}: ${row.value}` : null;
						renderExtras();
						rebuild();
					}, 'md-field-key');
					const valInput = makeField(row.value, '值', (v) => {
						row.value = v;
						row.raw = row.key && v !== '' ? `${row.key}: ${v}` : null;
						rebuild();
					}, 'md-field-val');
					const rm = h('button', 'md-field-del', '×');
					rm.type = 'button';
					rm.setAttribute('aria-label', '删掉这一行');
					rm.addEventListener('click', () => {
						const at = rows.indexOf(row);
						if (at >= 0) rows.splice(at, 1);
						renderExtras();
						rebuild();
					});
					line.append(h('label', 'md-field-label', '附加字段'), keyInput, valInput, rm);
					extras.append(line);
				}
			};

			const addBtn = h('button', 'md-field-add', '+ 其他头部行');
			addBtn.type = 'button';
			addBtn.setAttribute('aria-label', '字段表之外的头部行（比如 abc 的 R: 曲风、T: 第二行标题）');
			addBtn.addEventListener('click', () => {
				rows.push({ key: '', value: '', raw: null, added: true });
				renderExtras();
				const keys = extras.querySelectorAll('.md-field-key');
				keys[keys.length - 1]?.focus();
			});
			renderExtras();
			fields.append(extras, addBtn);
			bodyHost.append(fields);
		}

		scoreArea = spec?.noBody ? null : makeArea(bodyHost, score.join('\n'), () => rebuild(), 'md-input md-input--score');
	}

	// ── 图片卡片 ────────────────────────────────────────────
	function renderImage(source) {
		const info = parseImageLine(source);
		if (!info) return renderPlain(source, BADGE.image); // 认不出来就退回纯文本框，绝不乱猜
		makeHead(BADGE.image.label, BADGE.image.color);
		head.append(makeDeleteBtn());

		const wrap = h('div', 'md-image');
		const thumb = h('div', 'md-image-thumb');
		thumb.dataset.state = 'loading';
		const img = h('img', 'md-image-preview');
		img.alt = info.alt;
		img.loading = 'lazy';
		img.src = resolveImagePreviewUrl(info.src);
		img.addEventListener('load', () => { thumb.dataset.state = 'ok'; });
		img.addEventListener('error', () => { thumb.dataset.state = 'missing'; });
		thumb.append(img, h('span', 'md-image-note md-image-note--missing', '找不到文件'), h('span', 'md-image-note md-image-note--loading', '读取中…'));

		const fields = h('div', 'md-fields');
		const put = (key, label, placeholder) => {
			const line = h('div', 'md-field');
			line.append(h('label', 'md-field-label', label));
			const input = makeField(info[key] ?? '', placeholder, (v) => {
				info[key] = v;
				if (key === 'src') {
					thumb.dataset.state = 'loading';
					img.src = resolveImagePreviewUrl(v);
				}
				write(buildImageLine(info));
			}, 'md-field-val');
			line.append(input);
			fields.append(line);
		};
		// ⚠️ 「路径 / 图注 / 出处 / 尺寸」四栏：「说明」（alt）那栏删了 —— 插入时默认就是 Placeholder
		// 那种，留着也没人填（alt 依旧原样保留在源里，改别的字段不会弄丢它）。
		// 路径那行右侧挂个上传按钮：选图 → 转 webp 存进文章 images/ → 路径自动填好。
		const srcLine = h('div', 'md-field');
		srcLine.append(h('label', 'md-field-label', '路径'));
		const srcInput = makeField(info.src ?? '', './images/image.webp', (v) => {
			info.src = v;
			thumb.dataset.state = 'loading';
			img.src = resolveImagePreviewUrl(v);
			write(buildImageLine(info));
		}, 'md-field-val');
		const uploadFile = h('input', 'md-upload-file');
		uploadFile.type = 'file';
		uploadFile.accept = 'image/*';
		uploadFile.hidden = true;
		const uploadBtn = h('button', 'md-field-btn');
		uploadBtn.type = 'button';
		uploadBtn.setAttribute('aria-label', '上传图片');
		uploadBtn.innerHTML = UPLOAD_ICON;
		uploadBtn.addEventListener('click', () => uploadFile.click());
		uploadFile.addEventListener('change', async () => {
			const picked = uploadFile.files?.[0];
			uploadFile.value = ''; // 清掉才能「同一个文件再选一次也触发 change」
			if (!picked) return;
			try {
				const name = await requestImageName(picked.name);
				if (name === null) return;
				thumb.dataset.state = 'loading';
				tellEditor('图片转码上传中…');
				const out = await uploadImage(picked, name);
				srcInput.value = out.url;
				// 走一遍输入框自己的回调：info.src / 缩略图 / 源码 都在那一处更新，别在这兒再抄一遍
				srcInput.dispatchEvent(new Event('input', { bubbles: true }));
				tellEditor(`已上传 ${out.url}（${Math.max(1, Math.round(Number(out.bytes ?? 0) / 1024))} KB）`);
			} catch (err) {
				thumb.dataset.state = 'missing';
				tellEditor('图片上传失败：' + String(err?.message ?? err), 'err');
			}
		});
		srcLine.append(srcInput, uploadBtn, uploadFile);
		fields.append(srcLine);
		// 图注写的是**纯文字**，两侧的星号由 buildImageLine 自己套（空着就不写这一行）
		put('cap', '图注', '配图说明');
		// 来源同理：卡片里只写冒号后面的文字，`来源：`/`Source: ` 由 buildImageLine 按语言补
		put('source', '来源', '出处或作者');

		// 尺寸做成下拉：站点只有 .img-sm（40%）/ .img-md（65%）两个类，不写类就是满宽（大）
		const sizeLine = h('div', 'md-field');
		sizeLine.append(h('label', 'md-field-label', '尺寸'));
		const sizeSel = document.createElement('select');
		// 复用工具条/顶栏那套 select（.editor-select 在 @supports (appearance: base-select) 里统一定制了
		// 弹层卡片样式与描边箭头）—— 别再自己写一套原生样式的下拉
		sizeSel.className = 'editor-select md-card-select';
		const SIZES = [['{.img-sm}', '小'], ['{.img-md}', '中'], ['', '大']];
		for (const [value, label] of SIZES) {
			const o = document.createElement('option');
			o.value = value;
			o.textContent = label;
			sizeSel.append(o);
		}
		// 源文件里要是写了别的类（手写的），原样挂一项进去，千万别给它弄丢
		if (!SIZES.some((s) => s[0] === info.cls)) {
			const o = document.createElement('option');
			o.value = info.cls;
			o.textContent = '原样保留：' + (info.cls || '（空）');
			sizeSel.append(o);
		}
		sizeSel.value = info.cls;
		sizeSel.addEventListener('change', () => {
			info.cls = sizeSel.value;
			write(buildImageLine(info));
		});
		sizeLine.append(sizeSel);
		fields.append(sizeLine);

		wrap.append(thumb, fields);
		bodyHost.append(wrap);
	}

	/** 其余块（公式 / 表格 / HTML / 兜底）：整段源码直接改 */
	function renderPlain(source, badge) {
		makeHead(badge.label, badge.color);
		head.append(makeDeleteBtn());
		makeArea(bodyHost, source, (v) => write(v));
	}

	// ── 表格卡片（GFM 网格编辑）──────────────────────────────
	function renderTable(source) {
		const lines = String(source).split('\n');
		const rows = lines.map((raw) => {
			const cells = splitTableRow(raw);
			return { cells, raw, delim: cells.length > 0 && cells.every(isDelimCell) };
		});
		const delimRow = rows.find((r) => r.delim) ?? null;
		const delimAt = delimRow ? rows.indexOf(delimRow) : -1;
		const align = delimRow ? delimRow.cells.map(alignOf) : [];
		let cols = Math.max(1, ...rows.filter((r) => !r.delim).map((r) => r.cells.length));
		const sepLine = () => '| ' + Array.from({ length: cols }, (_, i) => (ALIGN.find((a) => a.id === align[i]) ?? ALIGN[0]).cell).join(' | ') + ' |';
		const lineOf = (cells) => '| ' + cells.join(' | ') + ' |';
		// 只重写「碰过」的行（raw 为 null 的），其余原样吐回
		const rebuild = () => write(rows.map((r) => (r.raw ? r.raw : r.delim ? sepLine() : lineOf(r.cells))).join('\n'));

		makeHead(BADGE.table.label, BADGE.table.color);
		const srcBtn = h('button', 'md-block-mini', tableSource ? '表格' : '源码');
		srcBtn.type = 'button';
		srcBtn.setAttribute('aria-label', tableSource ? '切回网格编辑' : '切到原文（改复杂结构时用）');
		srcBtn.addEventListener('click', () => {
			tableSource = !tableSource;
			render();
		});
		head.append(srcBtn, makeDeleteBtn());

		if (tableSource) {
			makeArea(bodyHost, source, (v) => write(v));
			return;
		}

		const grid = h('div', 'md-table-grid');
		grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(92px, 1fr))';
		let rowNo = 0;

		// 对齐行（在网格里占一整行；对齐符只在改过时才重写）
		if (delimRow) {
			for (let i = 0; i < cols; i++) {
				const cell = h('label', 'md-table-align');
				const sel = document.createElement('select');
				for (const a of ALIGN) {
					const o = document.createElement('option');
					o.value = a.id;
					o.textContent = a.label;
					sel.append(o);
				}
				sel.value = align[i] ?? 'none';
				sel.setAttribute('aria-label', '第 ' + (i + 1) + ' 列对齐');
				sel.addEventListener('change', () => {
					align[i] = sel.value;
					delimRow.raw = null;
					rebuild();
				});
				cell.append(sel);
				grid.append(cell);
			}
		}

		rows.forEach((row, ri) => {
			if (row.delim) return;
			const isHead = delimAt >= 0 && ri < delimAt;
			rowNo += 1; // 行号按「看得见的行」数（分隔行不占号）
			for (let ci = 0; ci < cols; ci++) {
				if (ci >= row.cells.length) {
					grid.append(h('span', 'md-table-gap')); // 参差不齐的行：占位，别把后面几行顶错列
					continue;
				}
				const input = h('input', 'md-table-cell');
				input.type = 'text';
				input.value = row.cells[ci];
				input.dataset.head = isHead ? '1' : '0';
				input.setAttribute('aria-label', '第 ' + rowNo + ' 行 · 第 ' + (ci + 1) + ' 列');
				input.addEventListener('input', () => {
					if (row.cells[ci] === input.value) return;
					row.cells[ci] = input.value;
					row.raw = null;
					rebuild();
				});
				grid.append(input);
			}
		});

		const tools = h('div', 'md-table-tools');
		const tool = (label, tip, fn) => {
			const b = h('button', 'md-block-mini', label);
			b.type = 'button';
			b.setAttribute('aria-label', tip);
			b.addEventListener('click', fn);
			tools.append(b);
		};
		// 结构变了 ⇒ 整个网格重画（此时所有行都得重写）
		const restructure = (mutate) => {
			mutate();
			for (const r of rows) r.raw = null;
			cols = Math.max(1, ...rows.filter((r) => !r.delim).map((r) => r.cells.length));
			rebuild();
			render();
		};
		tool('＋ 行', '在末尾加一行', () => restructure(() => rows.push({ cells: Array.from({ length: cols }, () => ''), raw: null })));
		tool('－ 行', '删掉最后一行', () =>
			restructure(() => {
				for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].delim && rows.length > 1) { rows.splice(i, 1); break; }
			})
		);
		tool('＋ 列', '在末尾加一列', () =>
			restructure(() => {
				for (const r of rows) r.cells.push('');
				align.push('none');
			})
		);
		tool('－ 列', '删掉最后一列', () =>
			restructure(() => {
				if (cols <= 1) return;
				for (const r of rows) if (r.cells.length) r.cells.pop();
				align.pop();
			})
		);

		const scroll = h('div', 'md-table-scroll');
		scroll.append(grid);
		bodyHost.append(scroll, tools);
	}

	function render() {
		const kind = node.attrs.kind;
		const source = node.attrs.source;
		rendered = source;
		dom.dataset.kind = kind;
		head.replaceChildren();
		bodyHost.replaceChildren();

		if (kind === 'fence') {
			// 连开引号都认不出来（极端情况）⇒ 纯文本框
			return FENCE_OPEN_RE.test(splitFence(source).open) ? renderFence(source) : renderPlain(source, BADGE.code);
		}
		if (kind === 'image') return renderImage(source);
		if (kind === 'math') return renderPlain(source, BADGE.math);
		if (kind === 'table') return renderTable(source);
		if (kind === 'html') return renderPlain(source, BADGE.html);
		return renderPlain(source, BADGE.raw);
	}

	render();

	return {
		dom,
		// 卡片里全是表单控件：事件别让 ProseMirror 插手（否则输入会被吞/被拦）
		stopEvent: () => true,
		// DOM 的变动（图片加载、value 更新…）由我们自己管，PM 不用管
		ignoreMutation: () => true,
		update(next) {
			if (next.type !== node.type) return false;
			node = next;
			if (next.attrs.source !== rendered || next.attrs.kind !== dom.dataset.kind) render();
			return true;
		},
	};
}
