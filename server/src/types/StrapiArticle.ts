export interface Author {
  id: number;
  name: string;
  slug: string;
  bio: string;
}

export interface ImageFormat {
  ext: string;
  url: string;
  hash: string;
  mime: string;
  name: string;
  path: string | null;
  size: number;
  width: number;
  height: number;
  sizeInBytes: number;
}

export interface FeaturedImage {
  id: number;
  name: string;
  alternativeText: string | null;
  caption: string | null;
  width: number;
  height: number;
  formats: Record<string, ImageFormat>;
  hash: string;
  ext: string;
  mime: string;
  size: number;
  url: string;
  previewUrl: string | null;
  provider: string;
  provider_metadata: unknown | null;
}

export type ContentBlock =
  | {
      __component: "story.paragraph";
      text: string;
    }
  | {
      __component: "story.quote";
      text: string;
      author?: string;
    };

export interface Seo {
  metaTitle: string;
  metaDescription: string;
  keywords: string;
  canonicalURL: string | null;
}

export interface PageArticleData {
  title: string;
  slug: string;
  description: string;
  contentType: string;
  publishDate: string;
  readingTime: number;
  featured: boolean;
  imageAlt: string;
  author: Author;
  featuredImage: FeaturedImage;
  content: ContentBlock[];
  seo: Seo;
  quotes: unknown[];
}

export interface PageArticleCreatePayload {
  data: PageArticleData;
}
