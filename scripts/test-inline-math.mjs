// 行内公式保护层单元测试：node scripts/test-inline-math.mjs
//
// 只测纯函数（src/editor/md/inline-math.js）：
//   · scanInlineMath          —— 谁算公式、谁是字面量美元
//   · encodeInlineMath        —— 进编辑器前（markdown-it 那关）
//   · repairInlineMathForSave —— 存回文件前（序列化器那关）
// 中间环节各模拟一次：markdown-it 的 unescape、序列化器的转义与实体。
import { decodeInlineMath, encodeInlineMath, repairInlineMathForSave, scanInlineMath } from '../src/editor/md/inline-math.js';

let failed = 0;
function check(cond, msg) {
	if (cond) console.log('  ✅ ' + msg);
	else {
		failed++;
		console.error('  ❌ ' + msg);
	}
}
const eq = (a, b) => a === b;

/** 模拟 markdown-it 的行内转义解码（ESCAPED 表 = 全部 ASCII 标点） */
const markdownItUnescape = (s) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
/** 模拟序列化器：prosemirror-markdown 的 esc + tiptap-markdown 的 escapeHTML */
const serializeText = (s) =>
	s
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/[`*\\~[\]_]/g, (m) => '\\' + m);
/**
 * 模拟「进编辑器」那半程：`\$` 先用私用区字符顶住（markdown-io 的 DALLAR，否则 markdown-it
 * 会把反斜杠吃掉）→ markdown-it → 文档里把它摊回 `\$` 两个字符。
 */
const loadIntoDoc = (s) => markdownItUnescape(encodeInlineMath(s.replace(/\\\$/g, '\uE000'))).replace(/\uE000/g, '\\$');

const CASES = [
	String.raw`$f(x)=\cos x$`,
	String.raw`$[0,\pi]$`,
	String.raw`$\{1,2,3\}$`,
	String.raw`$\left\{x \mid x>0\right\}$`,
	String.raw`$50\%$、$a\&b$、$x\#y$`,
	String.raw`$\begin{pmatrix}1\\2\end{pmatrix}$`,
	String.raw`$a\,b$、$a\;b$、$a\!b$、$a\:b$`,
	String.raw`$a*b*c$ 与 $a_b$ 与 $2*3$`,
	String.raw`$a<b>c$`,
	String.raw`$a` + '`' + String.raw`b$`,
	String.raw`$\tilde{x}$、$\sim$、$\approx$`,
	String.raw`$\text{"hi"}$ 与 $\text{'hi'}$`,
	String.raw`$$\omega = \frac{100}{3}$$`,
	String.raw`答案为 $$\omega = \frac{100}{3}$$ 请核对。`,
	String.raw`$x$ 与 $y$ 之间夹中文。`,
	String.raw`已知 $f(x)=\cos x$，价格 \$400–\$1,400。`,
];

console.log('存回文件前（repairInlineMathForSave）：公式逐字还原、字面量美元保持 \\$');
for (const src of CASES) {
	check(eq(repairInlineMathForSave(serializeText(src)), src), JSON.stringify(src));
}

console.log('\n进编辑器前（encodeInlineMath）：markdown-it 解码后仍是原文');
for (const src of CASES) {
	check(eq(loadIntoDoc(src), src), JSON.stringify(src));
}

console.log('\n整条往返：原文 → markdown-it → 序列化器 → 存回，逐字一致');
for (const src of CASES) {
	const roundTripped = repairInlineMathForSave(serializeText(loadIntoDoc(src)));
	check(eq(roundTripped, src), JSON.stringify(src));
}

console.log('\n裸 $ 一律落成 \\$（免得「一对手滑的美元符号」把中间文字变成公式）');
check(eq(repairInlineMathForSave('about $50 to'), String.raw`about \$50 to`), '落单的 $');
check(eq(repairInlineMathForSave('15$'), String.raw`15\$`), '紧贴数字的 $');
check(eq(repairInlineMathForSave('$$'), String.raw`\$\$`), '没配对的 $$');
check(eq(repairInlineMathForSave(String.raw`$x$ 与 5$`), String.raw`$x$ 与 5\$`), '只转义公式外的 $，公式照抄');
check(eq(repairInlineMathForSave(String.raw`\$x\$`), String.raw`\$x\$`), '已经转义的不重复加');

console.log('\n字面量美元不参与配对（scanInlineMath）');
check(eq(scanInlineMath(String.raw`about \$50 to \$80`).spans.length, 0), String.raw`\$50 to \$80 不是公式`);
check(eq(scanInlineMath('about $50 to $80').spans.length, 1), String.raw`裸的 $50 to $80 在 remark 眼里就是公式（写作时要自己加 \）`);
check(eq(scanInlineMath(String.raw`\$50 与 $x$`).spans.length, 1), '转义的不影响后面的真公式');
check(eq(scanInlineMath('$a\n\nb$').spans.length, 0), '空行两侧的 $ 不配对');
check(eq(scanInlineMath(String.raw`$$a\\b$$`).spans[0]?.innerEnd, 6), '$$…$$ 要求同样长度的定界符');

console.log('\n不该动的东西');
check(eq(decodeInlineMath(String.raw`代码里的 \cos 不是公式`), String.raw`代码里的 \cos 不是公式`), '公式外的反斜杠不动');
check(eq(encodeInlineMath(String.raw`傻*校长`), String.raw`傻*校长`), '没有 $ 的强调符不动');
check(eq(repairInlineMathForSave(String.raw`傻*校长`), String.raw`傻*校长`), '普通文字里的 * 不动');
check(eq(encodeInlineMath('(≈ $400–$1,400)'), '(≈ $400–$1,400)'), '货币写法原样保留');

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
