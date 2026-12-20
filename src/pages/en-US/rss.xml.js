import rss from '@astrojs/rss';
import { titleToText, toDate, smartQuotes } from '../../lib/posts';

// 英文 RSS：/en-US/rss.xml（只含英文文章）
export async function GET(context) {
  // One full English feed: include full posts and rants, but never drafts
  const posts = [
    ...Object.values(import.meta.glob('../blog/en-US/**/index.md', { eager: true })),
  ]
    .filter((p) => p.url.startsWith('/blog/en-US/') && !p.url.includes('/drafts/') && p.frontmatter && !p.frontmatter.draft)
    .sort((a, b) => toDate(b.frontmatter.date) - toDate(a.frontmatter.date));

  return rss({
    title: smartQuotes("Ethan's Blog (EN)"),
    description: smartQuotes("Ethan's blog—music, creation, essays & achievements."),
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
