import { Agent } from "../agents/Agent";
import { ArticleQAAgent } from "../agents/ArticleQAAgent";
import { StrapiClient } from "../strapi/StrapiClient";
import {
  Author,
  ContentBlock,
  FeaturedImage,
  PageArticleCreatePayload,
} from "../types/StrapiArticle";
import {
  DEFAULT_LENGTH_PRESET,
  LengthPreset,
} from "../types/LengthPreset";

interface CrewResult {
  created: unknown | null;
  payload: PageArticleCreatePayload;
  published: boolean;
}

interface CrewRunOptions {
  publish?: boolean;
  runId?: string;
  lengthPreset?: LengthPreset;
}

export type ProgressStage = "planner" | "writer" | "qa" | "seo" | "strapi";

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
  id: 179,
  name: "jagannath-story-placeholder.png",
  alternativeText: "Lord Jagannath seated serenely inside the temple sanctum, illustrated in warm golden hues.",
  caption: null,
  width: 1536,
  height: 1024,
  formats: {
    large: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/large_jagannath_story_placeholder_4031d77c20.png",
      hash: "large_jagannath_story_placeholder_4031d77c20",
      mime: "image/png",
      name: "large_jagannath_story_placeholder.png",
      path: null,
      size: 2168.44,
      width: 1000,
      height: 667,
      sizeInBytes: 2168440,
    },
    medium: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/medium_jagannath_story_placeholder_4031d77c20.png",
      hash: "medium_jagannath_story_placeholder_4031d77c20",
      mime: "image/png",
      name: "medium_jagannath_story_placeholder.png",
      path: null,
      size: 1295.63,
      width: 750,
      height: 500,
      sizeInBytes: 1295630,
    },
    small: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/small_jagannath_story_placeholder_4031d77c20.png",
      hash: "small_jagannath_story_placeholder_4031d77c20",
      mime: "image/png",
      name: "small_jagannath_story_placeholder.png",
      path: null,
      size: 592.11,
      width: 500,
      height: 333,
      sizeInBytes: 592110,
    },
    thumbnail: {
      ext: ".png",
      url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/thumbnail_jagannath_story_placeholder_4031d77c20.png",
      hash: "thumbnail_jagannath_story_placeholder_4031d77c20",
      mime: "image/png",
      name: "thumbnail_jagannath_story_placeholder.png",
      path: null,
      size: 59.05,
      width: 156,
      height: 104,
      sizeInBytes: 59050,
    },
  },
  hash: "jagannath_story_placeholder_4031d77c20",
  ext: ".png",
  mime: "image/png",
  size: 825,
  url: "https://supreme-gem-31f8ab630c.media.strapiapp.com/jagannath_story_placeholder.png",
  previewUrl: null,
  provider: "strapi-provider-upload-strapi-cloud",
  provider_metadata: null,
};

interface TopicPlannerOutput {
  outline: string;
  plan?: {
    synopsis?: string | null;
  } | null;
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
      { topic: string; runId?: string; lengthPreset?: LengthPreset },
      TopicPlannerOutput
    >,
    private readonly articleWriter: Agent<
      {
        topic: string;
        outline: string;
        runId?: string;
        lengthPreset?: LengthPreset;
      },
      ArticleWriterOutput
    >,
    private readonly qaAgent: ArticleQAAgent,
    private readonly seoAgent: Agent<
      {
        topic: string;
        outline: string;
        runId?: string;
        lengthPreset?: LengthPreset;
      },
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
    const lengthPreset = options.lengthPreset ?? DEFAULT_LENGTH_PRESET;

    const plannerResult = await this.executeStage(
      "planner",
      () =>
        this.topicPlanner.run({
          topic: normalizedTopic,
          runId,
          lengthPreset,
        }),
      reporter,
      (result) => ({
        outlinePreview:
          result.outline.length > 240
            ? `${result.outline.slice(0, 237)}...`
            : result.outline,
        usedRepair: Boolean(result.usedRepair),
        lengthPreset,
      })
    );

    const writerResult = await this.executeStage(
      "writer",
      () =>
        this.articleWriter.run({
          topic: normalizedTopic,
          outline: plannerResult.outline,
          runId,
          lengthPreset,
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
        lengthPreset,
      })
    );

    await this.executeStage(
      "qa",
      () =>
        this.qaAgent.run({
          topic: normalizedTopic,
          contentBlocks: writerResult.contentBlocks,
          lengthPreset,
        }),
      reporter,
      (result) => ({
        paragraphs: result.paragraphCount,
        quotes: result.quoteCount,
        sentences: result.sentenceCountRange,
        lengthPreset,
      })
    );

    const seoResult = await this.executeStage(
      "seo",
      () =>
        this.seoAgent.run({
          topic: normalizedTopic,
          outline: plannerResult.outline,
          runId,
          lengthPreset,
        }),
      reporter,
      (result) => ({
        slug: result.slug,
        metaTitle: result.seo.metaTitle,
        usedRepair: Boolean(result.usedRepair),
        lengthPreset,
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
        imageAlt: this.buildImageAlt(normalizedTopic),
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

  private buildImageAlt(topic: string): string {
    const simplifiedTopic = topic.replace(/\s+/g, " ").trim();
    return `Illustration inspired by ${simplifiedTopic}.`;
  }
}
