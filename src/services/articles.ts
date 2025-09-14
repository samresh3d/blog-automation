import { httpRequest } from '../http';
import { ArticleInput, ArticleResultSummary, Config, DZBlock, StatusType } from '../types';
import { slugify } from '../utils/slug';

export async function findArticleBySlug(slug: string): Promise<{ id: number; slug: string } | null> {
  const { data } = await httpRequest<any>({
    url: '/api/pages-articles',
    method: 'GET',
    params: {
      'filters[slug][$eq]': slug,
      fields: 'id,slug',
      pagination: { pageSize: 1 },
    },
  });
  const items = data?.data || [];
  if (items.length > 0) return items[0];
  return null;
}

export async function createArticle(payload: Record<string, unknown>) {
  const { data } = await httpRequest<any>({
    url: '/api/pages-articles',
    method: 'POST',
    data: { data: payload },
    headers: { 'Content-Type': 'application/json' },
  });
  return data?.data?.id as number;
}

export async function updateArticle(id: number, payload: Record<string, unknown>) {
  const { data } = await httpRequest<any>({
    url: `/api/pages-articles/${id}`,
    method: 'PUT',
    data: { data: payload },
    headers: { 'Content-Type': 'application/json' },
  });
  return data?.data?.id as number;
}

export function validateInput(input: ArticleInput) {
  if (!input || typeof input !== 'object') throw new Error('Invalid input: expected object');
  if (!input.title) throw new Error('Validation: "title" is required');
  if (!input.contentType || !['devotion', 'festival', 'miracle'].includes(input.contentType)) {
    throw new Error('Validation: "contentType" must be one of devotion|festival|miracle');
  }
  const status: StatusType = (input.status as StatusType) || 'draft';
  if (!['draft', 'published'].includes(status)) throw new Error('Validation: "status" must be draft|published');
  if (input.publishDate) {
    const m = input.publishDate.match(/^\d{4}-\d{2}-\d{2}$/);
    if (!m) throw new Error('Validation: "publishDate" must be YYYY-MM-DD');
  }
  if (input.content) {
    for (const block of input.content as DZBlock[]) {
      if (!block.__component) throw new Error('Validation: content block missing __component');
      if (block.__component === 'story.paragraph') {
        if (!(block as any).text) throw new Error('Validation: story.paragraph requires text');
      } else if (block.__component === 'story.quote') {
        if (!(block as any).text || !(block as any).author) throw new Error('Validation: story.quote requires text and author');
      } else {
        throw new Error(`Validation: unsupported __component '${(block as any).__component}'`);
      }
    }
  }
}

export function buildArticleData(
  input: ArticleInput,
  relIds: { authorId?: number | null; featuredImageId?: number | null; quoteIds?: number[] },
  nowISO: string
) {
  return {
    title: input.title,
    slug: slugify(input.slug || input.title),
    description: input.description ?? null,
    contentType: input.contentType,
    publishDate: input.publishDate ?? null,
    readingTime: input.readingTime ?? null,
    featured: Boolean(input.featured),
    imageAlt: input.imageAlt ?? null,
    author: relIds.authorId ?? null,
    featuredImage: relIds.featuredImageId ?? null,
    content: input.content ?? [],
    seo: input.seo
      ? {
          metaTitle: input.seo.metaTitle ?? null,
          metaDescription: input.seo.metaDescription ?? null,
          keywords: input.seo.keywords ?? null,
          canonicalURL: input.seo.canonicalURL ?? null,
        }
      : null,
    quotes: relIds.quoteIds ?? [],
    publishedAt: input.status === 'published' ? nowISO : null,
  };
}
