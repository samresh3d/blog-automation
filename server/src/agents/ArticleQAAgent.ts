import { Agent } from "./Agent";
import { ContentBlock } from "../types/StrapiArticle";
import {
  LENGTH_PRESET_CONFIG,
  LengthPreset,
} from "../types/LengthPreset";

interface ArticleQAInput {
  topic: string;
  lengthPreset: LengthPreset;
  contentBlocks: ContentBlock[];
}

interface ArticleQAResult {
  passed: true;
  paragraphCount: number;
  quoteCount: number;
  sentenceCountRange: {
    min: number;
    max: number;
  };
}

export class ArticleQAAgent
  implements Agent<ArticleQAInput, ArticleQAResult>
{
  readonly name = "ArticleQAAgent";
  readonly description = "Validates devotional article content blocks.";

  async run(input: ArticleQAInput): Promise<ArticleQAResult> {
    const topic = input.topic?.trim();
    const blocks = Array.isArray(input.contentBlocks)
      ? input.contentBlocks
      : [];
    const lengthPreset = input.lengthPreset;
    const config = LENGTH_PRESET_CONFIG[lengthPreset];

    if (!topic) {
      throw new Error("QA agent requires a topic");
    }

    if (!config) {
      throw new Error(`Unsupported length preset: ${lengthPreset}`);
    }

    if (blocks.length === 0) {
      throw new Error("QA validation failed: no content blocks generated");
    }

    const paragraphBlocks = blocks.filter(
      (block) => block.__component === "story.paragraph"
    );
    const quoteBlocks = blocks.filter(
      (block) => block.__component === "story.quote"
    );

    const issues: string[] = [];

    if (paragraphBlocks.length < config.writer.minParagraphs) {
      issues.push(
        `expected at least ${config.writer.minParagraphs} paragraphs, received ${paragraphBlocks.length}`
      );
    }

    if (paragraphBlocks.length > config.writer.maxParagraphs) {
      issues.push(
        `expected no more than ${config.writer.maxParagraphs} paragraphs, received ${paragraphBlocks.length}`
      );
    }

    if (quoteBlocks.length !== 1) {
      issues.push(
        `expected exactly 1 quote block, received ${quoteBlocks.length}`
      );
    }

    const placeholderParagraph = paragraphBlocks.find((block) =>
      /will be completed after manual review/i.test(block.text)
    );

    if (placeholderParagraph) {
      issues.push("contains placeholder fallback copy from the writer stage");
    }

    let minSentenceCount = Number.POSITIVE_INFINITY;
    let maxSentenceCount = 0;

    for (const block of paragraphBlocks) {
      const sentences = this.countSentences(block.text);
      minSentenceCount = Math.min(minSentenceCount, sentences);
      maxSentenceCount = Math.max(maxSentenceCount, sentences);

      if (sentences < config.writer.sentencesPerParagraph.min) {
        issues.push(
          `paragraph "${this.preview(block.text)}" has only ${sentences} sentences`
        );
      }

      if (sentences > config.writer.sentencesPerParagraph.max) {
        issues.push(
          `paragraph "${this.preview(block.text)}" has ${sentences} sentences`
        );
      }

      const wordCount = this.countWords(block.text);
      if (wordCount < 25) {
        issues.push(
          `paragraph "${this.preview(block.text)}" is too short (${wordCount} words)`
        );
      }
    }

    if (minSentenceCount === Number.POSITIVE_INFINITY) {
      minSentenceCount = 0;
    }

    if (issues.length > 0) {
      throw new Error(`QA validation failed: ${issues.join("; ")}`);
    }

    return {
      passed: true,
      paragraphCount: paragraphBlocks.length,
      quoteCount: quoteBlocks.length,
      sentenceCountRange: {
        min: minSentenceCount,
        max: maxSentenceCount,
      },
    };
  }

  private countSentences(text: string): number {
    const fragments = text
      .split(/(?<=[.!?])\s+/)
      .map((fragment) => fragment.trim())
      .filter((fragment) => fragment.length > 0);
    return fragments.length;
  }

  private countWords(text: string): number {
    return text
      .split(/[\s]+/)
      .map((fragment) => fragment.trim())
      .filter((fragment) => fragment.length > 0).length;
  }

  private preview(text: string, maxLength = 48): string {
    const trimmed = text.replace(/\s+/g, " ").trim();
    if (trimmed.length <= maxLength) {
      return trimmed;
    }
    return `${trimmed.slice(0, maxLength - 1)}…`;
  }
}
