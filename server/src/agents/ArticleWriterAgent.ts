import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
import { ContentBlock } from "../types/StrapiArticle";
import { logLlmTranscript } from "../utils/llmDebug";
import { STRICT_JSON_SYSTEM_PROMPT } from "../utils/promptPresets";
import {
  RetryDumpContext,
  writeStageExchange,
  writeStageRetryDump,
} from "../utils/agentRetryDump";

interface ArticleWriterInput {
  topic: string;
  outline: string;
  runId?: string;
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
    const runId = input.runId?.trim();

    if (!topic) {
      throw new Error("ArticleWriterAgent requires a topic");
    }

    if (!outline) {
      throw new Error("ArticleWriterAgent requires an outline");
    }

    const maxAttempts = 2;
    let attempt = 0;
    let raw = "";
    let parseResult = { blocks: [] as ContentBlock[], fromJson: false };

    while (attempt < maxAttempts) {
      const isRetry = attempt > 0;
      const prompt = this.buildPrompt(topic, outline, isRetry);
      const startedAt = Date.now();
      raw = await this.llm.generate(prompt, {
        system: STRICT_JSON_SYSTEM_PROMPT,
        recoverTruncatedJson: true,
        maxRecoverAttempts: 3,
      });
      const durationMs = Date.now() - startedAt;
      logLlmTranscript(
        isRetry ? `writer:retry-${attempt}` : "writer:initial",
        prompt,
        raw
      );

      await this.recordExchange(
        attempt,
        prompt,
        raw,
        { topic, runId },
        isRetry,
        durationMs
      );

      parseResult = this.parseBlocks(raw);

      if (parseResult.fromJson) {
        break;
      }

      const trimmed = raw.trim();
      if (trimmed.length < 32 && attempt + 1 < maxAttempts) {
        await this.logRetryRaw(attempt, raw, { topic, runId });
        attempt += 1;
        continue;
      }

      break;
    }

    let { blocks, fromJson } = parseResult;
    let usedRepair = false;
    const trimmedRaw = raw.trim();

    if (!fromJson && this.jsonRepair && trimmedRaw) {
      try {
        const repaired = await this.jsonRepair.run({
          raw: trimmedRaw,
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

  private buildPrompt(topic: string, outline: string, isRetry = false): string {
    const schemaExample =
      '{"contentBlocks":[{"type":"paragraph","text":"string"},{"type":"quote","text":"string","author":"Samresh Pathak"}]}'
        .replace(/\s+/g, " ");

    const lines = [
      "You are writing a devotional story article in the style of classic magazine essays about Lord Jagannath and His devotees.",
      "Return a single JSON object matching this shape (or clearly labeled sections we can convert):",
      schemaExample,
      "Overall style:",
      "- The article should feel like a timeless spiritual tale similar to traditional narratives about saints' experiences with Lord Jagannath (without copying any existing text).",
      "- Focus on one main experience, incident, or miracle connected to the Topic and Outline.",
      "- Blend vivid storytelling with gentle explanation of the deeper spiritual meaning.",
      "- Use warm, simple English with occasional Indian devotional terms like 'darshan', 'prasadam', 'bhakta', 'mandir', 'Mahaprabhu', etc., where natural.",
      "",
      "Rules:",
      "- Provide 5 to 7 items in contentBlocks (or equivalent paragraphs we can remap).",
      "- All but one item should be \"type\": \"paragraph\" with 4–7 sentence devotional narration.",
      "- Include exactly one \"type\": \"quote\" with \"author\": \"Samresh Pathak\" and one short inspirational sentence.",
      "",
      "Rules for narrative structure:",
      "- The first 1–2 paragraph blocks should set the scene: time, place (for example Jagannath Puri, mandir, street, river, etc.), who the devotee is, and their inner struggle or longing.",
      "- The middle paragraph blocks should narrate the key experience or turning point in detail: what the devotee saw, felt, heard, and understood, step by step.",
      "- The last paragraph block(s) should connect the incident to a universal lesson for the reader about faith, surrender, and Lord Jagannath's compassion or omnipresence.",
      "- Keep the story in past tense and third person (he/she/they), but you may address the reader directly in the closing reflections.",
      "- Respect cultural context and do not use sarcasm, dark humor or disrespectful tone.",
      "",
      "Important constraints:",
      "- Keep the response as pure JSON when possible; if that is difficult, provide clearly separated paragraphs we can transform.",
      "- Do not add extra top-level fields beyond contentBlocks.",
      "",
      `Topic: ${topic}`,
      "Outline to follow, use it as the backbone of the story:",
      outline,
    ];

    if (isRetry) {
      lines.push(
        "",
        "Reminder: The previous response did not contain usable content. Provide full paragraphs (ideally JSON) so we can convert them."
      );
    }

    return lines.join("\n");
  }

  private async logRetryRaw(
    attempt: number,
    raw: string,
    context: RetryDumpContext
  ): Promise<void> {
    try {
      const filePath = await writeStageRetryDump("writer", attempt, raw, context);
      console.warn(
        `[ArticleWriterAgent] retrying after attempt ${attempt + 1}; raw response stored at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[ArticleWriterAgent] retrying after attempt ${attempt + 1}; failed to store raw response`,
        error
      );
    }
  }

  private async recordExchange(
    attempt: number,
    prompt: string,
    response: string,
    context: RetryDumpContext,
    retry: boolean,
    durationMs: number
  ): Promise<void> {
    try {
      const filePath = await writeStageExchange(
        "writer",
        attempt,
        prompt,
        response,
        retry,
        durationMs,
        context
      );
      console.log(
        `[ArticleWriterAgent] saved LLM exchange for attempt ${attempt + 1} at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[ArticleWriterAgent] failed to store LLM exchange for attempt ${attempt + 1}`,
        error
      );
    }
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
        const partialBlocks = this.tryParsePartialContentBlocks(jsonCandidate);

        if (partialBlocks.length > 0) {
          return {
            blocks: this.ensureQuote(partialBlocks),
            fromJson: false,
          };
        }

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

      const partialBlocks = this.tryParsePartialContentBlocks(jsonCandidate);

      if (partialBlocks.length > 0) {
        return {
          blocks: this.ensureQuote(partialBlocks),
          fromJson: false,
        };
      }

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
      .filter((section) => section.length > 0 && !section.startsWith("{\"contentBlocks\""))
      .map<ContentBlock>((paragraph) => ({
        __component: "story.paragraph",
        text: paragraph,
      }));
  }

  private tryParsePartialContentBlocks(jsonCandidate: string): ContentBlock[] {
    const arrayStart = jsonCandidate.indexOf("[");

    if (arrayStart === -1) {
      return [];
    }

    const content = jsonCandidate.slice(arrayStart + 1);
    const items: ContentBlock[] = [];
    let buffer = "";
    let depth = 0;
    let inString = false;
    let escape = false;

    for (let index = 0; index < content.length; index += 1) {
      const char = content[index];

      if (inString) {
        buffer += char;

        if (escape) {
          escape = false;
          continue;
        }

        if (char === "\\") {
          escape = true;
          continue;
        }

        if (char === "\"") {
          inString = false;
        }

        continue;
      }

      if (char === "\"") {
        inString = true;
        buffer += char;
        continue;
      }

      if (char === "{") {
        depth += 1;
        buffer += char;
        continue;
      }

      if (char === "}") {
        if (depth > 0) {
          depth -= 1;
          buffer += char;

          if (depth === 0) {
            const candidate = buffer.trim();

            if (candidate) {
              try {
                const parsedItem = JSON.parse(candidate) as WriterResponseItem;
                const block = this.mapToContentBlock(parsedItem);

                if (block) {
                  items.push(block);
                }
              } catch {
                // Ignore malformed partial item
              }
            }

            buffer = "";
          }
        }

        continue;
      }

      if (char === "]" && depth === 0) {
        break;
      }

      if (char === "," && depth === 0) {
        buffer = "";
        continue;
      }

      if (depth > 0) {
        buffer += char;
      }
    }

    return items;
  }

  private ensureQuote(blocks: ContentBlock[]): ContentBlock[] {
    const result = [...blocks];

    const hasParagraph = result.some(
      (block) => block.__component === "story.paragraph"
    );

    if (!hasParagraph) {
      result.unshift({
        __component: "story.paragraph",
        text: "This devotional story will be completed after manual review.",
      });
    }

    const hasQuote = result.some(
      (block) => block.__component === "story.quote"
    );

    if (!hasQuote) {
      return [
        ...result,
        {
          __component: "story.quote",
          text: "Faith transforms adversity into grace.",
          author: "Samresh Pathak",
        },
      ];
    }

    return result.map((block) => {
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
