import fs from 'fs';
import path from 'path';
import { ArticleInput, ArticleResultSummary, UpsertFlags } from '../types';
import { getConfig } from '../config';
import { validateInput, findArticleBySlug, buildArticleData, createArticle, updateArticle } from '../services/articles';
import { resolveAuthorId } from '../services/authors';
import { resolveMediaId } from '../utils/media';
import { resolveQuoteIds } from '../services/quotes';
import { httpRequest } from '../http';
import { slugify } from '../utils/slug';

function readJSON(filePath: string): any {
  const abs = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
  const text = fs.readFileSync(abs, 'utf-8');
  return JSON.parse(text);
}

export async function upsertArticleFromObject(obj: ArticleInput, flags?: UpsertFlags): Promise<ArticleResultSummary> {
  const verbose = !!flags?.verbose;
  const nowISO = new Date().toISOString();

  // Overrides
  if (flags?.publish) obj.status = 'published';

  validateInput(obj);

  const slug = slugify(obj.slug || obj.title);

  if (flags?.dryRun) {
    console.log('[DRY RUN] Plan for slug:', slug);
    if (obj.author?.value) {
      console.log(` - Author: lookup by ${obj.author.connectBy || 'name'}='${obj.author.value}'` + (flags?.allowAuthorCreate ? ' (create if missing)' : ''));
    }
    if (obj.featuredImage != null) {
      if (typeof obj.featuredImage === 'number') {
        console.log(` - FeaturedImage: use existing media id=${obj.featuredImage}`);
      } else {
        console.log(` - FeaturedImage: upload file '${obj.featuredImage}' -> use returned id`);
      }
    }
    if (obj.quotes && obj.quotes.length) {
      for (const q of obj.quotes) {
        const by = q.connectBy || 'slug';
        if (by === 'slug') console.log(` - Quote: lookup by slug='${q.value}'` + (q.fallbackCreate ? ' (create if missing)' : ''));
        else console.log(` - Quote: lookup by author='${q.author}' source='${q.source}'` + (q.fallbackCreate ? ' (create if missing)' : ''));
      }
    }
    const payloadPreview = buildArticleData(
      obj,
      {
        authorId: obj.author ? (typeof obj.author.value === 'string' ? null : null) : null,
        featuredImageId: typeof obj.featuredImage === 'number' ? obj.featuredImage : null,
        quoteIds: Array.isArray(obj.quotes) ? [] : [],
      },
      nowISO
    );
    console.log('[DRY RUN] Payload (placeholders for unresolved relations):');
    console.log(JSON.stringify({ data: payloadPreview }, null, 2));
    return {
      action: 'UPDATED',
      id: -1,
      slug,
      status: (obj.status as any) || 'draft',
      publishedAt: payloadPreview.publishedAt as string | null,
      authorId: undefined,
      featuredImageId: typeof obj.featuredImage === 'number' ? obj.featuredImage : undefined,
      quoteIds: undefined,
    };
  }

  // Resolve relations
  const cfg = getConfig();
  const authorId = obj.author?.value
    ? await resolveAuthorId(cfg, obj.author.value, { allowCreate: flags?.allowAuthorCreate, verbose, connectBy: obj.author.connectBy })
    : null;
  const featuredImageId = await resolveMediaId(obj.featuredImage as any, verbose);
  const quoteIds = await resolveQuoteIds(cfg, obj.quotes, verbose);

  const payload = buildArticleData(obj, { authorId, featuredImageId, quoteIds }, nowISO);

  const existing = await findArticleBySlug(slug);
  let id: number;
  let action: 'CREATED' | 'UPDATED';
  if (existing) {
    if (verbose) console.log(`Found existing article id=${existing.id} slug=${slug} -> updating`);
    id = await updateArticle(existing.id, payload);
    action = 'UPDATED';
  } else {
    if (verbose) console.log(`No article found for slug=${slug} -> creating`);
    id = await createArticle(payload);
    action = 'CREATED';
  }

  const status = (payload.publishedAt ? 'published' : 'draft') as 'draft' | 'published';

  if (flags?.preview) {
    try {
      const { data } = await httpRequest<any>({
        url: '/api/pages-articles',
        method: 'GET',
        params: {
          'filters[slug][$eq]': slug,
          populate: '*',
        },
      });
      const item = data?.data?.[0];
      if (item) console.log('Preview populate=*:', JSON.stringify(item, null, 2));
    } catch (e) {
      console.warn('Preview failed:', (e as any)?.message || e);
    }
  }

  return {
    action,
    id,
    slug,
    status,
    publishedAt: (payload.publishedAt as string | null) ?? null,
    authorId: authorId ?? undefined,
    featuredImageId: featuredImageId ?? undefined,
    quoteIds: quoteIds.length ? quoteIds : undefined,
  };
}

export async function upsertArticleFromFile(filePath: string, flags?: UpsertFlags) {
  const obj = readJSON(filePath) as ArticleInput;
  return upsertArticleFromObject(obj, flags);
}
