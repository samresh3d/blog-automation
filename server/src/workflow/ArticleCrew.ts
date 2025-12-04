import { Agent } from "../agents/Agent";
import { StrapiClient } from "../strapi/StrapiClient";
import {
  Author,
  ContentBlock,
  FeaturedImage,
  PageArticleCreatePayload,
} from "../types/StrapiArticle";

interface CrewResult {
  created: unknown | null;
  payload: PageArticleCreatePayload;
  published: boolean;
}

interface CrewRunOptions {
  publish?: boolean;
  runId?: string;
}

export type ProgressStage = "planner" | "writer" | "seo" | "strapi";

export type ProgressStatus = "started" | "completed" | "error";

export interface ProgressUpdate {
  stage: ProgressStage;
  status: ProgressStatus;
  data?: Record<string, unknown>;
  message?: string;
}

export type ProgressReporter = (update: ProgressUpdate) => void;

const AUTHOR: Author = {
  id: 7,
  name: "Samresh Pathak",
  slug: "samresh-pathak",
  bio: "Samresh Pathak is a devotee and contributor to Jagannath Tales. He shares stories and teachings of Lord Jagannath to inspire others.",
};

const FEATURED_IMAGE: FeaturedImage = {
  id: 24,
  name: "prahlada_narasimha_banner.png",
  alternativeText:
    "Banner image depicting the story of Prahlada and Narasimha in Hindu mythology, showcasing themes of unwavering faith and divine protection.",
  caption: null,
  width: 1024,
  height: 1024,
  formats: {
    large: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/large_prahlada_narasimha_banner_aa752a64ae.png",
      hash: "large_prahlada_narasimha_banner_aa752a64ae",
      mime: "image/png",
      name: "large_prahlada_narasimha_banner.png",
      path: null,
      size: 2592.2,
      width: 1000,
      height: 1000,
      sizeInBytes: 2592201,
    },
    small: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/small_prahlada_narasimha_banner_aa752a64ae.png",
      hash: "small_prahlada_narasimha_banner_aa752a64ae",
      mime: "image/png",
      name: "small_prahlada_narasimha_banner.png",
      path: null,
      size: 689.08,
      width: 500,
      height: 500,
      sizeInBytes: 689081,
    },
    medium: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/medium_prahlada_narasimha_banner_aa752a64ae.png",
      hash: "medium_prahlada_narasimha_banner_aa752a64ae",
      mime: "image/png",
      name: "medium_prahlada_narasimha_banner.png",
      path: null,
      size: 1521.49,
      width: 750,
      height: 750,
      sizeInBytes: 1521488,
    },
    thumbnail: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/thumbnail_prahlada_narasimha_banner_aa752a64ae.png",
      hash: "thumbnail_prahlada_narasimha_banner_aa752a64ae",
      mime: "image/png",
      name: "thumbnail_prahlada_narasimha_banner.png",
      path: null,
      size: 70.29,
      width: 156,
      height: 156,
      sizeInBytes: 70290,
    },
  },
  hash: "prahlada_narasimha_banner_aa752a64ae",
  ext: ".png",
  mime: "image/png",
  size: 612.4,
  url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/prahlada_narasimha_banner_aa752a64ae.png",
  previewUrl: null,
  provider: "strapi-provider-upload-strapi-cloud",
  provider_metadata: null,
};

interface TopicPlannerOutput {
  outline: string;
  plan?: unknown;
  raw?: string;
  usedRepair?: boolean;
}

interface ArticleWriterOutput {
  contentBlocks: ContentBlock[];
  raw?: string;
  usedRepair?: boolean;
}

interface SEOAgentOutput {
  slug: string;
  description: string;
  seo: {
    metaTitle: string;
    metaDescription: string;
    keywords: string;
    canonicalURL: string | null;
  };
  raw?: string;
  usedRepair?: boolean;
}

export class ArticleCrew {
  constructor(
    private readonly topicPlanner: Agent<
      { topic: string; runId?: string },
      TopicPlannerOutput
    >,
    private readonly articleWriter: Agent<
      { topic: string; outline: string; runId?: string },
      ArticleWriterOutput
    >,
    private readonly seoAgent: Agent<
      { topic: string; outline: string; runId?: string },
      SEOAgentOutput
    >,
    private readonly strapiClient: StrapiClient
  ) {}

  async run(
    topic: string,
    reporter?: ProgressReporter,
    options: CrewRunOptions = {}
  ): Promise<CrewResult> {
    const normalizedTopic = topic.trim();

    if (!normalizedTopic) {
      throw new Error("Topic must not be empty");
    }

    const publish = options.publish ?? false;
    const runId = options.runId?.trim();

    const plannerResult = await this.executeStage(
      "planner",
      () =>
        this.topicPlanner.run({
          topic: normalizedTopic,
          runId,
        }),
      reporter,
      (result) => ({
        outlinePreview:
          result.outline.length > 240
            ? `${result.outline.slice(0, 237)}...`
            : result.outline,
        usedRepair: Boolean(result.usedRepair),
      })
    );

    const writerResult = await this.executeStage(
      "writer",
      () =>
        this.articleWriter.run({
          topic: normalizedTopic,
          outline: plannerResult.outline,
          runId,
        }),
      reporter,
      (result) => ({
        paragraphs: result.contentBlocks.filter(
          (block) => block.__component === "story.paragraph"
        ).length,
        quotes: result.contentBlocks.filter(
          (block) => block.__component === "story.quote"
        ).length,
        usedRepair: Boolean(result.usedRepair),
      })
    );

    const seoResult = await this.executeStage(
      "seo",
      () =>
        this.seoAgent.run({
          topic: normalizedTopic,
          outline: plannerResult.outline,
          runId,
        }),
      reporter,
      (result) => ({
        slug: result.slug,
        metaTitle: result.seo.metaTitle,
        usedRepair: Boolean(result.usedRepair),
      })
    );

    const payload: PageArticleCreatePayload = {
      data: {
        title: seoResult.seo.metaTitle || normalizedTopic,
        slug: seoResult.slug,
        description: seoResult.description,
        contentType: "devotion",
        publishDate: new Date().toISOString().slice(0, 10),
        readingTime: this.estimateReadingTime(writerResult.contentBlocks),
        featured: true,
        imageAlt: `Illustration inspired by ${normalizedTopic}.`,
        author: AUTHOR,
        featuredImage: FEATURED_IMAGE,
        content: writerResult.contentBlocks,
        seo: seoResult.seo,
        quotes: [],
      },
    };

    let created: unknown | null = null;

    if (publish) {
      created = await this.executeStage(
        "strapi",
        () => this.strapiClient.createArticle(payload),
        reporter,
        (result) => ({
          articleId: (result as any)?.data?.id ?? null,
        })
      );
    } else {
      reporter?.({
        stage: "strapi",
        status: "started",
        data: { skipped: true, reason: "Awaiting manual approval" },
      });
      reporter?.({
        stage: "strapi",
        status: "completed",
        data: { skipped: true, reason: "Awaiting manual approval" },
      });
    }

    return {
      created,
      payload,
      published: publish,
    };
  }

  private async executeStage<T>(
    stage: ProgressStage,
    action: () => Promise<T>,
    reporter?: ProgressReporter,
    toData?: (result: T) => Record<string, unknown>
  ): Promise<T> {
    const startedAt = Date.now();
    console.log(`[Crew] Stage ${stage} started`);
    reporter?.({ stage, status: "started" });

    try {
      const result = await action();

      const data = toData ? toData(result) : undefined;

      if (data !== undefined) {
        reporter?.({ stage, status: "completed", data });
        console.log(
          `[Crew] Stage ${stage} completed in ${Date.now() - startedAt}ms`,
          data
        );
      } else {
        reporter?.({ stage, status: "completed" });
        console.log(
          `[Crew] Stage ${stage} completed in ${Date.now() - startedAt}ms`
        );
      }

      return result;
    } catch (error) {
      reporter?.({
        stage,
        status: "error",
        message: error instanceof Error ? error.message : "Unknown error",
      });
      console.error(`[Crew] Stage ${stage} failed`, error);

      throw error;
    }
  }

  private estimateReadingTime(blocks: ContentBlock[]): number {
    const words = blocks
      .filter((block) => block.__component === "story.paragraph")
      .map((block) => block.text.split(/\s+/).length)
      .reduce((total, count) => total + count, 0);

    const minutes = Math.max(1, Math.round(words / 200));
    return minutes;
  }
}
