import rss from '@astrojs/rss';
import { titleToText, toDate, smartQuotes } from '../lib/posts';

// 中文 RSS：/rss.xml（只含中文文章）
export async function GET(context) {
  // 一份中文全量订阅：成篇的和吐槽都在里面
  const posts = [
    ...Object.values(import.meta.glob('./blog/**/index.md', { eager: true })),
  ]
    .filter((p) => p.url.startsWith('/blog/') && !p.url.startsWith('/blog/en-US/') && !p.url.includes('/drafts/') && p.frontmatter && !p.frontmatter.draft)
    .sort((a, b) => toDate(b.frontmatter.date) - toDate(a.frontmatter.date));

  return rss({
    title: smartQuotes("Ethan's Blog"),
    description: 'Ethan 的博客—音乐、创作、随笔与成就。',
    site: context.site,
    items: posts.map((post) => ({
      // RSS 只吃纯文本：标题里的行内标记（<i> 等）要剥掉，否则阅读器会显示字面标签；titleToText 同时套智能引号
      title: titleToText(post.frontmatter.title) || String(post.frontmatter.date || '').slice(0, 10),
      pubDate: toDate(post.frontmatter.date),
      description: smartQuotes(post.frontmatter.description || ''),
      link: post.url,
    })),
  });
}
