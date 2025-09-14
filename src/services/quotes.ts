import { httpRequest } from '../http';
import { Config, QuoteRef } from '../types';

async function findQuoteIdBySlug(uid: string, slug: string): Promise<number | null> {
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'GET',
    params: {
      'filters[slug][$eq]': slug,
      fields: 'id,slug',
      pagination: { pageSize: 1 },
    },
  });
  const items = data?.data || [];
  return items[0]?.id || null;
}

async function findQuoteIdByAuthorSource(uid: string, author: string, source: string): Promise<number | null> {
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'GET',
    params: {
      'filters[author][$eq]': author,
      'filters[source][$eq]': source,
      fields: 'id,author,source',
      pagination: { pageSize: 1 },
    },
  });
  const items = data?.data || [];
  return items[0]?.id || null;
}

async function createQuote(uid: string, payload: Record<string, unknown>): Promise<number> {
  const { data } = await httpRequest<any>({
    url: `/api/${uid}`,
    method: 'POST',
    data: { data: payload },
    headers: { 'Content-Type': 'application/json' },
  });
  return data?.data?.id as number;
}

export async function resolveQuoteIds(cfg: Config, quotes?: QuoteRef[], verbose?: boolean): Promise<number[]> {
  if (!quotes || quotes.length === 0) return [];
  const uid = cfg.quotesUID;
  const results: number[] = [];
  for (const q of quotes) {
    const connectBy = q.connectBy || 'slug';
    let id: number | null = null;
    
    if (connectBy === 'slug') {
      const slug = (q.value || '').toString();
      if (!slug) continue;
      id = await findQuoteIdBySlug(uid, slug);
    } else if (connectBy === 'authorSource') {
      const author = q.author || '';
      const source = q.source || '';
      if (!author || !source) continue;
      id = await findQuoteIdByAuthorSource(uid, author, source);
    }
    if (!id && q.fallbackCreate) {
      id = await createQuote(uid, q.fallbackCreate);
      if (verbose) console.log(`Created quote -> ${id}`);
    }
    if (id) results.push(id);
  }
  return results;
}
