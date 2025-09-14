export type ContentType = 'devotion' | 'festival' | 'miracle';

export type StatusType = 'draft' | 'published';

export interface AuthorRef {
  connectBy: 'name' | 'slug';
  value: string;
}

export interface QuoteRef {
  connectBy?: 'slug' | 'authorSource';
  value?: string; // slug if connectBy=slug
  author?: string; // when connectBy=authorSource
  source?: string; // when connectBy=authorSource
  fallbackCreate?: Record<string, unknown>;
}

export interface SEOInput {
  metaTitle?: string | null;
  metaDescription?: string | null;
  keywords?: string | null;
  canonicalURL?: string | null;
}

export interface DZParagraph {
  __component: 'story.paragraph';
  text: string;
}

export interface DZQuote {
  __component: 'story.quote';
  text: string;
  author: string;
}

export type DZBlock = DZParagraph | DZQuote;

export interface ArticleInput {
  title: string;
  slug?: string;
  description?: string | null;
  contentType: ContentType;
  publishDate?: string | null; // YYYY-MM-DD
  readingTime?: number | null;
  featured?: boolean;
  imageAlt?: string | null;
  author?: AuthorRef | null;
  featuredImage?: number | string | null; // id or file path
  content?: DZBlock[];
  seo?: SEOInput | null;
  quotes?: QuoteRef[];
  status?: StatusType; // default draft
}

export interface UpsertFlags {
  publish?: boolean;
  dryRun?: boolean;
  verbose?: boolean;
  preview?: boolean;
  allowAuthorCreate?: boolean;
}

export interface ArticleResultSummary {
  action: 'CREATED' | 'UPDATED';
  id: number;
  slug: string;
  status: StatusType;
  publishedAt: string | null;
  authorId?: number | null;
  featuredImageId?: number | null;
  quoteIds?: number[];
}

export interface StrapiResponse<T> {
  data: T;
  meta?: unknown;
}

export interface StrapiEntity<T> {
  id: number;
  attributes: T;
}

export interface Config {
  baseURL: string;
  token: string;
  authorsUID: string; // default pages-authors
  quotesUID: string; // default quotes
  timeoutMs: number; // default 15000
}

