// 版权卡片的「许可协议」预设（站点渲染层与编辑器 /admin 共用一份真源）
//
// 新增一个许可协议：
//   1. 在下面的 licenses 里加一项（key 只用小写字母 / 数字 / 连字符）；
//   2. 在 src/assets/licenses/<key>.svg 放对应的 CC 徽标（来自 creativecommons.org/mission/downloads 的大尺寸
//      88x31/svg 稿，按 cc-by-nc-sa-4.0.svg 的做法处理成单色/透明底：删掉 XML 声明与灰色背景层（#aab2ab）、
//      白底镂空 #ffffff 改 var(--card-bg)、补 viewBox="0 0 120 42"；旧式黑底徽标 cc0 / public-domain 的
//      白色部分改成内联 style="fill:var(--card-bg)"，黑色部分由 CopyrightCard 的 CSS 统一 fill: currentColor）；
//      「保留所有权利」没有官方徽标，是在 CC 的 Some Rights Reserved 徽标上改的（原始稿来自 presskit 的
//      cc.srr.primary.svg，100x100 画板里只有 Foreground 一组可用：去掉 defs/clipPath/渐变圆，外框路径带内联
//      style="fill:none"（否则会被 .license-badge svg path 的 fill:currentColor 盖掉），
//      viewBox="4.751 39.151 92 31"）：上方 CC 圆标换成公有领域徽标去掉斜杠后的单 C（环 + C 取自
//      public-domain.svg 的组合路径，去掉斜杠的两段镂空，断口用切线三次曲线补回；外半径归一到 8.5 与原徽标圆环
//      重合），下方 SOME 换成按同款窄体黑体（Helvetica Bold Condensed 风格）画的 A、L、L（笔画粗细对齐原字形：
//      竖 1.41 / 横 1.13~1.18），整行重新居中；
//   3. 编辑器「更多 → 许可协议」下拉按这份清单自动生成（index.astro 经 editorConfig.licenses 注入）。
// 文章 frontmatter 里的 `license` 存 key；不写（或写了不认识的 key）一律按默认 CC BY-NC-SA 4.0 处理。

export type LicenseDef = {
    key: string;
    /** 版权卡片 / 编辑器里显示的许可名称（也是链接文字）；英文页面用 nameEn 覆盖 */
    name: string;
    nameEn?: string;
    /** Creative Commons 官网路径（deed 链接 = https://creativecommons.org/<deed>/[deed.zh-hans]）；
     *  留空 = 没有外部说明页（如「保留所有权利」），卡片里只显示名字、不做成链接 */
    deed?: string;
    /** 版权卡片徽标右侧的说明（中文 / 英文） */
    zh: string;
    en: string;
};

export const DEFAULT_LICENSE = 'cc-by-nc-sa-4.0';

export const licenses: LicenseDef[] = [
    {
        key: 'cc-by-nc-sa-4.0',
        name: 'CC BY-NC-SA 4.0',
        deed: 'licenses/by-nc-sa/4.0',
        zh: '您可以自由地出于非商业目的共享和演绎本作品，惟须署名，并基于相同的许可协议。',
        en: 'You are free to share and adapt this work for non-commercial purposes, with attribution and under the same license.',
    },
    {
        key: 'cc-by-nc-nd-4.0',
        name: 'CC BY-NC-ND 4.0',
        deed: 'licenses/by-nc-nd/4.0',
        zh: '您可以自由地出于非商业目的共享本作品，惟须署名，且不得演绎。',
        en: 'You are free to share this work for non-commercial purposes, with attribution and without derivatives.',
    },
    {
        key: 'cc-by-nc-4.0',
        name: 'CC BY-NC 4.0',
        deed: 'licenses/by-nc/4.0',
        zh: '您可以自由地出于非商业目的共享和演绎本作品，惟须署名。',
        en: 'You are free to share and adapt this work for non-commercial purposes, with attribution.',
    },
    {
        key: 'cc-by-sa-4.0',
        name: 'CC BY-SA 4.0',
        deed: 'licenses/by-sa/4.0',
        zh: '您可以自由地共享和演绎本作品，包括出于商业目的，惟须署名，并基于相同的许可协议。',
        en: 'You are free to share and adapt this work for any purpose, even commercially, with attribution and under the same license.',
    },
    {
        key: 'cc-by-nd-4.0',
        name: 'CC BY-ND 4.0',
        deed: 'licenses/by-nd/4.0',
        zh: '您可以自由地共享本作品，包括出于商业目的，惟须署名，且不得演绎。',
        en: 'You are free to share this work for any purpose, even commercially, with attribution and without derivatives.',
    },
    {
        key: 'cc-by-4.0',
        name: 'CC BY 4.0',
        deed: 'licenses/by/4.0',
        zh: '您可以自由地共享和演绎本作品，包括出于商业目的，惟须署名。',
        en: 'You are free to share and adapt this work for any purpose, even commercially, with attribution.',
    },
    // CC0 1.0：作者主动放弃著作权、贡献至公有领域（与「公有领域」的区别：CC0 是权利人的放弃声明）
    {
        key: 'cc0-1.0',
        name: 'CC0 1.0',
        deed: 'publicdomain/zero/1.0',
        zh: '作者已依法放弃本作品的著作权及相关邻接权利，将其贡献至公有领域；您可以自由地共享和演绎本作品，甚至用于商业目的，无需署名或征得许可。',
        en: 'The author has waived copyright and related rights to this work where the law allows, and dedicated it to the public domain; you can share and adapt it, even for commercial purposes, without attribution or permission.',
    },
    // 公有领域：给著作权保护期已届满的摘抄（如鲁迅的作品）用；链接到 CC 的 Public Domain Mark 说明页
    {
        key: 'public-domain',
        name: '公有领域',
        nameEn: 'Public Domain',
        deed: 'publicdomain/mark/1.0',
        zh: '本作品已进入公有领域，不受著作权及相关邻接权利的限制；您可以自由地共享和演绎本作品，甚至用于商业目的，无需征得许可。',
        en: 'This work is in the public domain and free of known copyright restrictions, including related and neighboring rights; you can share and adapt it, even for commercial purposes, without asking permission.',
    },
    // 保留所有权利：给仍在版权保护期内的摘抄（出版不久的作品）用 —— 著作权属于原作者，别人不能代为套 CC 协议；
    // 没有对应的外部说明页，卡片里只显示名字（不做成链接）；徽标 all-rights-reserved.svg 由 SRR 徽标改写而来。
    {
        key: 'all-rights-reserved',
        name: '保留所有权利',
        nameEn: 'All Rights Reserved',
        zh: '原文的著作权归原作者所有，未经权利人许可，不得转载或用于商业用途。',
        en: 'The original work is protected by copyright and all rights belong to its author. Reproduction without permission is prohibited.',
    },
];

/** 显示名：英文页面优先用 nameEn（如 Public Domain），没有就用 name */
export function getLicenseName(license: LicenseDef, lang: 'zh' | 'en'): string {
    return lang === 'en' && license.nameEn ? license.nameEn : license.name;
}

/** key → 定义；空 / 不认识的一律回落到默认（CC BY-NC-SA 4.0） */
export function getLicense(key: string | undefined | null): LicenseDef {
    return licenses.find((l) => l.key === key) ?? licenses[0];
}

/** 官方 deed 链接：中文用 deed.zh-hans，英文用 canonical 链接（不带 deed 后缀）；没有 deed 的返回空串（不链接） */
export function licenseUrl(license: LicenseDef, lang: 'zh' | 'en'): string {
    if (!license.deed) return '';
    return `https://creativecommons.org/${license.deed}/${lang === 'zh' ? 'deed.zh-hans' : ''}`;
}
