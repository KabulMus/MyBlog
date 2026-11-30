// 文章仓库读写（CLI 脚本与本地编辑器 /admin 共用）
// ⚠️ 只在 Node 侧使用（编辑器路由只在 dev 下挂载，见 astro.config.mjs）。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const BLOG_ROOT = join('src', 'pages', 'blog');

/** 吐槽（rant）的体裁标记：跟 src/config/tags.ts 的 RANT_TAG 是同一个词 */
export const RANT_TAG = 'rant';

/** 六个内容目录（中文/英文 × 成篇/吐槽 + 草稿），顺序 = 编辑器下拉里的展示顺序 */
export const POST_DIRS = [
  { dir: BLOG_ROOT, lang: 'zh', draft: false },
  { dir: join(BLOG_ROOT, 'rants'), lang: 'zh', draft: false, rant: true },
  { dir: join(BLOG_ROOT, 'en-US'), lang: 'en', draft: false },
  { dir: join(BLOG_ROOT, 'en-US', 'rants'), lang: 'en', draft: false, rant: true },
  { dir: join(BLOG_ROOT, 'drafts'), lang: 'zh', draft: true },
  { dir: join(BLOG_ROOT, 'en-US', 'drafts'), lang: 'en', draft: true },
];

/** frontmatter 字段顺序（写回时保持一致，避免 YAML 抖动） */
export const FM_ORDER = ['layout', 'title', 'author', 'date', 'image', 'imageCredit', 'draft', 'ai', 'category', 'tags', 'warning', 'score'];

const toPosix = (p) => p.split(sep).join('/');

function listMarkdownFiles(root) {
  const files = [];
  const scanRoot = resolve(root);
  const excludedAtRoot = scanRoot === resolve(BLOG_ROOT)
    ? new Set(['en-US', 'rants', 'drafts'])
    : scanRoot === resolve(join(BLOG_ROOT, 'en-US'))
      ? new Set(['rants', 'drafts'])
      : new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (dir === scanRoot && excludedAtRoot.has(entry.name)) continue;
        if (entry.name !== 'images') walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(join(root, relative(scanRoot, join(dir, entry.name))));
      }
    }
  };
  walk(scanRoot);
  return files;
}

/** 只接受 src/pages/blog 下的 .md，其他一律拒绝（防止路径穿越） */
export function resolvePostPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) throw new Error('缺少文章路径');
  const abs = resolve(String(relPath).trim());
  const root = resolve(BLOG_ROOT) + sep;
  if (!abs.startsWith(root)) throw new Error('路径不在 src/pages/blog 内：' + relPath);
  if (!abs.toLowerCase().endsWith('.md')) throw new Error('只允许操作 .md 文件：' + relPath);
  return abs;
}

/** 源码路径 → 站点 URL（草稿也在 dev 下可访问） */
export function postUrl(relPath) {
  const posix = toPosix(relPath);
  return '/' + posix.replace(/^src\/pages\//, '').replace(/(?:\/index)?\.md$/, '');
}

/**
 * YAML 单引号字符串的转义规则：里面的撇号**写两遍**（`''`）。
 * ⚠️ 以前这里写的是 `\'`（反斜杠转义）—— 那是**非法 YAML**：只有下面那个「极简解析」认，
 *    js-yaml（Astro 解析 frontmatter 用的）会直接报 `bad indentation of a mapping entry`，
 *    整篇路由 500。标题里带一个撇号就能踩到（踩过）。
 */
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

function readMeta(relPath) {
  const raw = readFileSync(relPath, 'utf8');
  const { data, body } = parseFrontmatter(raw);
  const st = statSync(relPath);
  // 吐槽没有 title（信息流里不用标题）⇒ 拿正文首行当编辑器下拉里的行名
  const firstLine =
    String(body || '')
      .split('\n')
      .map((line) => line.replace(/^[\s#>*-]+/, '').trim())
      .find(Boolean) || '';
  return {
    path: toPosix(relPath),
    url: postUrl(relPath),
    title: String(data.title || firstLine.slice(0, 40) || '（无标题）'),
    date: String(data.date || ''),
    category: Array.isArray(data.category) ? data.category : data.category ? [data.category] : [],
    tags: Array.isArray(data.tags) ? data.tags : data.tags ? [data.tags] : [],
    warning: Array.isArray(data.warning) ? data.warning : data.warning ? [data.warning] : [],
    ai: data.ai === true || data.ai === 'true',
    // frontmatter 里的草稿标记（跟目录级那个 `draft` 不是一回事：正文目录里也可能写 draft: true）
    isDraft: data.draft === true || data.draft === 'true',
    hasFrontmatter: undefined,
    bytes: st.size,
    mtime: st.mtimeMs,
  };
}

/** 列出全部文章（按日期倒序）；每个目录单独容错，缺目录不算错 */
export function listPosts() {
  const posts = [];
  for (const { dir, lang, draft, rant } of POST_DIRS) {
    if (!existsSync(dir)) continue;
    for (const rel of listMarkdownFiles(dir)) {
      try {
        const meta = readMeta(rel);
        // 草稿在草稿池里（目录不区分体裁），所以还看 frontmatter 的 tag
        posts.push(Object.assign(meta, { lang, draft, file: toPosix(rel), rant: !!rant || meta.tags.includes(RANT_TAG) }));
      } catch (err) {
        posts.push({ path: toPosix(rel), url: postUrl(rel), lang, draft, rant: !!rant, file: toPosix(rel), title: '（解析失败）', date: '', category: [], tags: [], warning: [], ai: false, bytes: 0, mtime: 0, error: String(err.message) });
      }
    }
  }
  /**
   * 文章序号（跟站点 Layout.astro 那套完全一致）：**同语言**、在正文目录里且 frontmatter 不是草稿、
   * 按日期正序排 ⇒ 1..N。站点文章页标题下面那个 `#17` 就是这个数，编辑器下拉行首显示的必须是同一个，
   * 不能按编辑器自己的展示顺序另编一套。日期相同的用文件名兜底，保证每次读出来顺序一致。
   */
  const rank = { zh: 0, en: 0 };
  const numbered = posts
    .filter((p) => !p.draft && !p.isDraft && !p.rant)
    .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime() || a.file.localeCompare(b.file));
  for (const p of numbered) p.index = ++rank[p.lang];

  return posts.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.file.localeCompare(b.file));
}

/** 读原文（不做任何改写） */
export function readPost(relPath) {
  const abs = resolvePostPath(relPath);
  const raw = readFileSync(abs, 'utf8');
  const { data, body, hasFrontmatter } = parseFrontmatter(raw);
  return { path: toPosix(relPath), url: postUrl(relPath), raw, body, frontmatter: data, hasFrontmatter };
}

/** 写原文；`content` 是完整文件内容（含 frontmatter），编辑器只负责拼对 */
export function writePost(relPath, content) {
  if (typeof content !== 'string') throw new Error('内容必须是字符串');
  const abs = resolvePostPath(relPath);
  if (!existsSync(abs)) throw new Error('文件不存在：' + relPath);
  writeFileSync(abs, content, 'utf8');
  return { path: toPosix(relPath), bytes: Buffer.byteLength(content, 'utf8'), mtime: statSync(abs).mtimeMs };
}

/** 新建文件（父目录不存在则建），已存在时 `overwrite` 为假就报错 */
export function createPost(relPath, content, overwrite = false) {
  const abs = resolvePostPath(relPath);
  if (existsSync(abs) && !overwrite) throw new Error('文件已存在：' + relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return { path: toPosix(relPath), bytes: Buffer.byteLength(content, 'utf8') };
}

/**
 * 删掉一篇原文。
 * ⚠️ 只删传入的这一个文件：中英是两份独立文件，删哪份就只动哪份（`resolvePostPath`
 *    已经保证范围锁死在 src/pages/blog 下的 .md）；要不要先确认由调用方负责。
 */
export function deletePost(relPath) {
  const abs = resolvePostPath(relPath);
  if (!existsSync(abs)) throw new Error('文件不存在：' + relPath);
  unlinkSync(abs);
  return { path: toPosix(relPath) };
}

const IMAGE_EXT = new Set(['webp', 'png', 'jpg', 'jpeg', 'gif', 'avif']);

/**
 * 存一张从编辑器粘贴/拖进来的图片。
 * · 落在文章的 `images/` 下：名字里的路径分隔符与奇怪字符一律清掉（防目录穿越），
 *   扩展名只放行图片类；重名**不覆盖**，改成 `-1`、`-2`…（二进制写坏了 git 里救不回来）。
 * · 英文文章的配图写进**对应的中文那份**的 `images/`（两种语言共用一套，不在 en-US 里再建一份），
 *   返回的 url 按当前文章目录算相对路径。
 */
export function saveImage(name, buf, postPath) {
  if (!buf || !buf.length) throw new Error('图片内容为空');
  if (!postPath) throw new Error('缺少文章路径');
  const postFile = resolvePostPath(postPath);
  if (postFile.split(sep).pop() !== 'index.md') throw new Error('图片必须关联到文章目录');
  if (!existsSync(postFile)) throw new Error('文章不存在：' + postPath);
  const postDir = dirname(postFile);
  const pairDir = postDir.includes(`${sep}en-US${sep}`) ? postDir.replace(`${sep}en-US${sep}`, sep) : '';
  const imageDir = join(pairDir && existsSync(join(pairDir, 'index.md')) ? pairDir : postDir, 'images');
  const raw = String(name || '');
  const ext = (raw.match(/\.([a-z0-9]+)$/i)?.[1] || 'webp').toLowerCase();
  const base =
    raw
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 80) || 'image';
  mkdirSync(imageDir, { recursive: true });
  const suffix = IMAGE_EXT.has(ext) ? ext : 'webp';
  let file = `${base}.${suffix}`;
  for (let n = 1; existsSync(join(imageDir, file)); n++) file = `${base}-${n}.${suffix}`;
  const imagePath = join(imageDir, file);
  writeFileSync(imagePath, buf);
  const rel = toPosix(relative(postDir, imagePath));
  return {
    file,
    url: rel.startsWith('.') ? rel : './' + rel,
    previewUrl: '/' + toPosix(relative('.', imagePath)),
    bytes: buf.length,
  };
}

// ── 新建文章 ────────────────────────────────────────────────
// ⚠️ 模板与命名规则只有这一份：CLI 的 `npm run new` 和编辑器顶栏的「新建」都走 newPostBlueprint。
//    （以前 new-post.mjs 里手写了整套模板，编辑器再抄一遍就等着两边跑偏。）

/** 文件名用的 slug：小写、非字母数字一律折成短横 */
export function slugify(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const pad2 = (n) => String(n).padStart(2, '0');

/** 本地时间的 `YYYY-MM-DDTHH:MM` —— frontmatter 的 date 就是这个形状 */
export function nowStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 新文章的两个文件（中文 + en-US）：
 * · 文件名 `${日期}-${slug}/index.md`，日期就是 frontmatter 里 date 的前 10 位；
 * · 草稿落各自的 drafts/ 子目录，文章图片放在同级 images/；
 * · frontmatter 一律走 serializeFrontmatter（字段顺序、引号转义跟编辑器保存时完全一致）；
 * · 「AI 翻译」标记分中英两份各自开关（aiZh / aiEn）—— 不限定英文版：
 *   中文写的、AI 翻成英文是一种情况，英文写的、AI 翻成中文是另一种，两边都可能。
 */
export function newPostBlueprint({ titleZh, titleEn, slug, date, draft = false, rant = false, category, tags, warning, aiZh = false, aiEn = false } = {}) {
  // ⚠️ 标题不能是空串：serializeFrontmatter 会把空值整行丢掉，写出去就是一篇没有 title 的文章。
  //    某一侧没填就拿另一侧顶上（编辑器那边两侧都必填，这是兜底）。
  //    吐槽是例外：它压根不写 title（信息流靠日期和正文），所以也不必填标题。
  const isRant = rant === true || (Array.isArray(tags) && tags.includes(RANT_TAG));
  const zhTitle = String(titleZh ?? '').trim();
  const enTitle = String(titleEn ?? '').trim();
  if (!isRant && !zhTitle && !enTitle) throw new Error('中文标题和英文标题至少要有一个');
  const title = { zh: zhTitle || enTitle, en: enTitle || zhTitle };
  const clean = slugify(slug) || slugify(enTitle) || slugify(zhTitle) || 'post';
  const inRants = isRant && !draft;
  const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(date || '')) ? String(date).slice(0, 16) : nowStamp();
  const slugDir = `${stamp.slice(0, 10)}-${clean}`;
  const base = {
    date: stamp,
    draft: draft === true,
  };
  if (inRants) {
    // 正式吐槽：体裁由目录表达 ⇒ 分类 / 标签 / 警告一概不写
  } else if (isRant) {
    // 吐槽草稿：草稿池不分体裁，还得靠这枚 tag 认，发布时 publish-draft 负责摘掉
    base.tags = [RANT_TAG];
  } else {
    const tagsOut = (Array.isArray(tags) ? tags : []).filter((t) => t !== RANT_TAG);
    if (tagsOut.length) base.tags = tagsOut;
    base.category = Array.isArray(category) && category.length ? category : ['essays'];
    base.warning = Array.isArray(warning) ? warning : [];
  }
  const make = (lang) => {
    const dir = join(BLOG_ROOT, ...(lang === 'en' ? ['en-US'] : []), ...(inRants ? ['rants'] : []), ...(draft ? ['drafts'] : []), slugDir);
    // blog/ 起算两级，语言、体裁、草稿和文章目录各占一级
    const depth = 3 + (lang === 'en' ? 1 : 0) + (inRants ? 1 : 0) + (draft ? 1 : 0);
    const data = { layout: '../'.repeat(depth) + 'layouts/Layout.astro', ...(isRant ? {} : { title: title[lang] }), ...base };
    if (lang === 'en' ? aiEn : aiZh) data.ai = true;
    return { path: toPosix(join(dir, 'index.md')), lang, content: serializeFrontmatter(data) };
  };
  return [make('zh'), make('en')];
}

/** 落盘。⚠️ 先把两个目标都查一遍再写：不能一个成、一个败，留下半篇文章 */
export function createNewPost(opts, overwrite = false) {
  const files = newPostBlueprint(opts);
  for (const f of files) {
    if (existsSync(resolvePostPath(f.path)) && !overwrite) throw new Error('文件已存在：' + f.path);
  }
  return files.map((f) => Object.assign(createPost(f.path, f.content, overwrite), { lang: f.lang }));
}

// ── AI 翻译：中文原文 → 英文对应文件 ─────────────────────────
// 编辑器顶栏那枚「AI 翻译」用（文案与提示词在 scripts/lib/translate.mjs）。

/** layout 的相对层级：从 blog/ 起算两级，blog 下面每多一层目录再加一级 */
function layoutDepth(relPath) {
  const dir = toPosix(dirname(relPath)).replace(/^src\/pages\/blog\/?/, '');
  return 2 + dir.split('/').filter(Boolean).length;
}

function rewriteArticleImageReferences(content, sourcePath, targetPath, movedArticle) {
  const sourceDir = dirname(resolvePostPath(sourcePath));
  const targetDir = dirname(resolvePostPath(targetPath));
  const movedFromDir = movedArticle ? dirname(resolvePostPath(movedArticle.from)) : '';
  const movedToDir = movedArticle ? dirname(resolvePostPath(movedArticle.to)) : '';
  return String(content).replace(
    /(?:\.\/images\/|(?:\.\.\/)+[\w.-]+(?:\/[\w.-]+)*\/images\/)[\w.-]+\.(?:avif|gif|jpe?g|png|webp)/gi,
    (reference) => {
      let imagePath = resolve(sourceDir, reference);
      if (!imagePath.startsWith(resolve(BLOG_ROOT) + sep)) throw new Error('文章图片路径超出 blog 目录：' + reference);
      if (movedArticle && imagePath.startsWith(movedFromDir + sep)) {
        imagePath = resolve(movedToDir, relative(movedFromDir, imagePath));
      }
      const relativePath = toPosix(relative(targetDir, imagePath));
      return relativePath.startsWith('.') ? relativePath : './' + relativePath;
    },
  );
}

export function movePost(sourcePath, targetPath) {
  const sourceAbs = resolvePostPath(sourcePath);
  const targetAbs = resolvePostPath(targetPath);
  if (sourceAbs.split(sep).pop() !== 'index.md' || targetAbs.split(sep).pop() !== 'index.md') {
    throw new Error('只能移动文章目录中的 index.md');
  }
  if (!existsSync(sourceAbs)) throw new Error('文件不存在：' + sourcePath);
  if (existsSync(targetAbs) || existsSync(dirname(targetAbs))) throw new Error('目标文章目录已存在：' + targetPath);

  const raw = readFileSync(sourceAbs, 'utf8');
  const { hasFrontmatter } = parseFrontmatter(raw);
  if (!hasFrontmatter) throw new Error('文章缺少 frontmatter：' + sourcePath);
  const layout = '../'.repeat(layoutDepth(targetPath)) + 'layouts/Layout.astro';
  const movedArticle = { from: sourcePath, to: targetPath };
  const content = rewriteArticleImageReferences(raw, sourcePath, targetPath, movedArticle)
    .replace(/^layout:\s*.*$/m, `layout: '${layout}'`);

  const counterpartFiles = [...new Set([counterpartPath(sourcePath), counterpartPath(targetPath)])]
    .map((path) => ({ path, abs: resolvePostPath(path) }))
    .filter(({ abs }) => existsSync(abs))
    .map(({ path, abs }) => {
      const raw = readFileSync(abs, 'utf8');
      return {
        abs,
        raw,
        content: rewriteArticleImageReferences(raw, path, path, movedArticle),
      };
    });

  const sourceDir = dirname(sourceAbs);
  const targetDir = dirname(targetAbs);
  mkdirSync(dirname(targetDir), { recursive: true });
  const copyDirectory = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const fromPath = join(from, entry.name);
      const toPath = join(to, entry.name);
      if (entry.isDirectory()) copyDirectory(fromPath, toPath);
      else if (entry.isFile()) copyFileSync(fromPath, toPath);
      else throw new Error('文章目录中有不支持的文件类型：' + fromPath);
    }
  };
  const removeDirectory = (dir) => {
    const errors = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          errors.push(...removeDirectory(path));
        } else if (entry.isFile()) {
          unlinkSync(path);
        } else {
          errors.push('不支持删除的文件类型：' + path);
        }
      } catch (error) {
        errors.push(`${path}: ${String(error.message)}`);
      }
    }
    if (errors.length === 0) {
      try {
        rmdirSync(dir);
      } catch (error) {
        errors.push(`${dir}: ${String(error.message)}`);
      }
    }
    return errors;
  };

  const attemptedCounterparts = [];
  try {
    copyDirectory(sourceDir, targetDir);
    writeFileSync(targetAbs, content, 'utf8');
    for (const counterpart of counterpartFiles) {
      attemptedCounterparts.push(counterpart);
      writeFileSync(counterpart.abs, counterpart.content, 'utf8');
    }
    unlinkSync(sourceAbs);
  } catch (error) {
    for (const counterpart of attemptedCounterparts) writeFileSync(counterpart.abs, counterpart.raw, 'utf8');
    const cleanupErrors = removeDirectory(targetDir);
    if (cleanupErrors.length) {
      throw new Error(`${String(error.message)}；目标清理失败：${cleanupErrors.join('; ')}`);
    }
    throw error;
  }
  const cleanupWarning = removeDirectory(sourceDir);
  return {
    path: toPosix(targetPath),
    url: postUrl(targetPath),
    ...(cleanupWarning.length ? { cleanupWarning: cleanupWarning.join('; ') } : {}),
  };
}

/**
 * 这篇文章属于哪种语言：看目录（`blog/en-US/...` 就是英文）。
 * 只认 POST_DIRS 里那几层，别拿文件名猜。
 */
export function langOfPath(relPath) {
  const posix = toPosix(String(relPath || '').trim()).replace(/^\.\//, '');
  const rest = posix.replace(/^src\/pages\/blog\//, '');
  if (rest === posix) throw new Error('不是 blog 下的文章：' + relPath);
  return rest.startsWith('en-US/') ? 'en' : 'zh';
}

/**
 * 这篇文章的「另一种语言」对应路径：文件名、体裁目录（rants/）、草稿池（drafts/）全部原样带过去，
 * 只在 `blog/` 下面插入或摘掉那一级 `en-US`。
 */
export function counterpartPath(relPath) {
  const posix = toPosix(String(relPath || '').trim()).replace(/^\.\//, '');
  const rest = posix.replace(/^src\/pages\/blog\//, '');
  if (rest === posix) throw new Error('不是 blog 下的文章：' + relPath);
  return rest.startsWith('en-US/')
    ? 'src/pages/blog/' + rest.slice('en-US/'.length)
    : 'src/pages/blog/en-US/' + rest;
}

/**
 * 把「原文 + 译文」拼成对应语言那份文件的完整内容并落盘（已存在则覆盖）。
 * 方向不限：中文原文就写到英文那份，英文原文就写到中文那份（目标路径自己推）。
 * ⚠️ frontmatter 一律不采用模型输出：除了 title，其余字段全部照抄原文那份 ——
 *    让模型改 YAML 会把字段顺序弄乱、引号写坏，还可能把 tags 翻成别的语言。
 * · layout 层级按目标文件自己的位置算（en-US/ 多一层）
 * · ai: true —— 这份是 AI 翻的，站点卡片上的「AI」标就是这个意思
 * · 吐槽没有 title，就不写 title 那一行
 */
export function writeTranslation(sourcePath, { title, body }) {
  const source = readPost(sourcePath);
  const target = counterpartPath(source.path);
  const data = { ...source.frontmatter };
  if (typeof data.image === 'string') {
    data.image = rewriteArticleImageReferences(data.image, source.path, target);
  }
  const cleanTitle = String(title ?? '').trim();
  if (cleanTitle) data.title = cleanTitle;
  else delete data.title;
  data.layout = '../'.repeat(layoutDepth(target)) + 'layouts/Layout.astro';
  data.ai = true;

  const translatedBody = rewriteArticleImageReferences(body, source.path, target);
  const content = serializeFrontmatter(data) + '\n' + String(translatedBody).trim() + '\n';
  const existed = existsSync(resolvePostPath(target));
  createPost(target, content, true);
  return { path: target, bytes: Buffer.byteLength(content, 'utf8'), overwritten: existed };
}
