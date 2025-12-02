import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
import { ContentBlock } from "../types/StrapiArticle";
import { logLlmTranscript } from "../utils/llmDebug";

interface ArticleWriterInput {
  topic: string;
  outline: string;
}

interface WriterResponseItem {
  type: "paragraph" | "quote";
  text: string;
  author?: string;
}

interface ArticleWriterOutput {
  contentBlocks: ContentBlock[];
  raw: string;
  usedRepair: boolean;
}

export class ArticleWriterAgent
  implements Agent<ArticleWriterInput, ArticleWriterOutput>
{
  readonly name = "ArticleWriterAgent";
  readonly description =
    "Produces devotional article content blocks based on an outline.";

  constructor(
    private readonly llm: OllamaClient,
    private readonly jsonRepair?: JsonRepairAgent
  ) {}

  async run(input: ArticleWriterInput): Promise<ArticleWriterOutput> {
    const topic = input.topic?.trim();
    const outline = input.outline?.trim();

    if (!topic) {
      throw new Error("ArticleWriterAgent requires a topic");
    }

    if (!outline) {
      throw new Error("ArticleWriterAgent requires an outline");
    }

    const prompt = this.buildPrompt(topic, outline);
    let raw = await this.llm.generate(prompt, { format: "json" });
    logLlmTranscript("writer:initial", prompt, raw);

    let { blocks, fromJson } = this.parseBlocks(raw);
    let usedRepair = false;

    if (!fromJson && this.jsonRepair) {
      try {
        const repaired = await this.jsonRepair.run({
          raw,
          schema:
            '{"contentBlocks": [{"type": "paragraph" | "quote", "text": string, "author"?: string}]}',
          context: `Topic: ${topic}`,
          instructions:
            "Return between 5 and 8 contentBlocks. Only one block should have type \"quote\" and it must include author \"Samresh Pathak\".",
          stage: "writer:repair",
        });
        raw = repaired.json;
        const repairedParse = this.parseBlocks(raw);
        if (repairedParse.blocks.length > 0) {
          blocks = repairedParse.blocks;
          fromJson = repairedParse.fromJson;
          usedRepair = repairedParse.fromJson;
        }
      } catch (repairError) {
        console.warn("Writer repair attempt failed", repairError);
      }
    }

    return {
      contentBlocks: blocks,
      raw,
      usedRepair,
    };
  }

  private buildPrompt(topic: string, outline: string): string {
    return [
      "You are a devotional article writer for Jagannath Tales.",
      "Write warm, reverent narrative paragraphs that a broad audience can follow.",
      "Focus on storytelling: show actions, emotions, dialogue, and sensory detail in past tense.",
      "Respond strictly in JSON matching this schema:",
      '{"contentBlocks": [{"type": "paragraph" | "quote", "text": string, "author"?: string}]}',
      "Guidelines:",
      "- Follow the outline order to craft 5 to 7 flowing story paragraphs (type=\"paragraph\").",
      "- Bring the devotional figures to life with concrete scenes, brief dialogue, and inner reflections.",
      "- Keep each paragraph between 3 and 6 sentences, avoiding bullet lists or exposition-only summaries.",
      "- Weave devotional insight naturally through the events, showing Jagannath's intervention.",
      "- Conclude with a short inspirational quote (type=\"quote\") credited to Samresh Pathak.",
      `Topic: ${topic}`,
      "Outline:",
      outline,
    ].join("\n");
  }

  private parseBlocks(raw: string): {
    blocks: ContentBlock[];
    fromJson: boolean;
  } {
    const fallbackParagraphs = this.extractFallbackParagraphs(raw);

    const jsonCandidate = this.extractJson(raw);

    if (!jsonCandidate) {
      return {
        blocks: this.ensureQuote([...fallbackParagraphs]),
        fromJson: false,
      };
    }

    try {
      const parsed = JSON.parse(jsonCandidate) as {
        contentBlocks?: WriterResponseItem[];
      };

      if (!parsed.contentBlocks || !Array.isArray(parsed.contentBlocks)) {
        return {
          blocks: this.ensureQuote([...fallbackParagraphs]),
          fromJson: false,
        };
      }

      const blocks = parsed.contentBlocks
        .map((item) => this.mapToContentBlock(item))
        .filter((block): block is ContentBlock => Boolean(block));

      if (blocks.length === 0) {
        return {
          blocks: this.ensureQuote([...fallbackParagraphs]),
          fromJson: false,
        };
      }

      return {
        blocks: this.ensureQuote(blocks),
        fromJson: true,
      };
    } catch (error) {
      console.warn("Failed to parse writer output", error);
      return {
        blocks: this.ensureQuote([...fallbackParagraphs]),
        fromJson: false,
      };
    }
  }

  private mapToContentBlock(item: WriterResponseItem): ContentBlock | null {
    const text = item.text?.trim();

    if (!text) {
      return null;
    }

    if (item.type === "quote") {
      return {
        __component: "story.quote",
        text,
        author: item.author ?? "Samresh Pathak",
      };
    }

    return {
      __component: "story.paragraph",
      text,
    };
  }

  private extractJson(raw: string): string | null {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");

    if (start === -1 || end === -1) {
      return null;
    }

    return raw.slice(start, end + 1);
  }

  private extractFallbackParagraphs(raw: string): ContentBlock[] {
    return raw
      .split(/\n{2,}/)
      .map((section) => section.trim())
      .filter((section) => section.length > 0)
      .map<ContentBlock>((paragraph) => ({
        __component: "story.paragraph",
        text: paragraph,
      }));
  }

  private ensureQuote(blocks: ContentBlock[]): ContentBlock[] {
    const hasQuote = blocks.some(
      (block) => block.__component === "story.quote"
    );

    if (!hasQuote) {
      return [
        ...blocks,
        {
          __component: "story.quote",
          text: "Faith transforms adversity into grace.",
          author: "Samresh Pathak",
        },
      ];
    }

    return blocks.map((block) => {
      if (block.__component === "story.quote") {
        return {
          __component: "story.quote",
          text: block.text,
          author: block.author ?? "Samresh Pathak",
        };
      }

      return block;
    });
  }
}
