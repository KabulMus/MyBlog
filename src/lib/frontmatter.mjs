// frontmatter 的解析 / 序列化（单一来源）
//
// 谁在用：
//   · Node 侧：scripts/lib/post-io.mjs（CLI 脚本、/__editor/api 保存）、astro.config.mjs；
//   · 浏览器侧：/admin 的「源码」视图 —— 要能就地改 frontmatter，就得在页面里解析它，
//     而且解析/写回的规则必须跟 Node 一模一样，否则「源码里改的」和「表单里改的」会写出两种 YAML。
//
// 约定（跟站点一直以来的形状一致）：
//   · 只覆盖本站用到的形状：引号字符串 / 布尔 / `['a', 'b']` 行内数组 / YAML 的 `- item` 列表；
//   · 写回时字段顺序固定（FM_ORDER），空值整行丢掉；
//   · 单引号字符串里的撇号**写两遍**（`''`）—— 反斜杠转义是非法 YAML（js-yaml 会整篇 500，踩过）。
//
// ⚠️ 本文件是 .mjs：浏览器与 Node 都要能直接 import（别引 node: 内置模块）。

/** frontmatter 字段顺序（写回时保持一致，避免 YAML 抖动） */
export const FM_ORDER = ['layout', 'title', 'author', 'translator', 'date', 'publishDate', 'image', 'imageCredit', 'source', 'sourceUrl', 'license', 'draft', 'ai', 'category', 'tags', 'warning', 'score'];

const quoteYaml = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** 反向：剥掉外层引号，再把 `''` 还原成 `'`（顺手认老的 `\'` 写法，历史文件还能读正） */
const unquoteYaml = (s) => s.replace(/^['"]|['"]$/g, '').replace(/''/g, "'").replace(/\\'/g, "'");

function parseScalar(s) {
	if (s === '') return '';
	if (s === 'true') return true;
	if (s === 'false') return false;
	const arr = /^\[([\s\S]*)\]$/.exec(s);
	if (arr) {
		return arr[1]
			.split(',')
			.map((x) => x.trim())
			.filter(Boolean)
			.map((x) => unquoteYaml(x));
	}
	return unquoteYaml(s);
}

/**
 * 极简 frontmatter 解析：只覆盖本站用到的形状
 * （引号字符串 / 布尔 / `['a', 'b']` 行内数组 / YAML 的 `- item` 列表）
 */
export function parseFrontmatter(raw) {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
	if (!m) return { data: {}, body: raw, hasFrontmatter: false };
	const lines = m[1].split(/\r?\n/);
	const data = {};
	for (let i = 0; i < lines.length; i++) {
		const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(lines[i]);
		if (!kv) continue;
		const key = kv[1];
		const value = kv[2].trim();
		if (value === '') {
			const items = [];
			while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
				items.push(parseScalar(lines[++i].replace(/^\s*-\s+/, '').trim()));
			}
			data[key] = items.length ? items : '';
		} else {
			data[key] = parseScalar(value);
		}
	}
	return { data, body: raw.slice(m[0].length), hasFrontmatter: true };
}

/** 把 frontmatter 写回（字段顺序固定，数组用 `['a', 'b']` 行内形式 —— 与 new-post.mjs 一致） */
export function serializeFrontmatter(data) {
	const keys = [...FM_ORDER.filter((k) => k in data), ...Object.keys(data).filter((k) => !FM_ORDER.includes(k))];
	const out = keys.map((key) => {
		const v = data[key];
		if (Array.isArray(v)) return `${key}: [${v.map((x) => quoteYaml(x)).join(', ')}]`;
		if (typeof v === 'boolean') return `${key}: ${v}`;
		if (v === '' || v === null || v === undefined) return null;
		return `${key}: ${quoteYaml(v)}`;
	});
	return '---\n' + out.filter(Boolean).join('\n') + '\n---\n';
}
