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
import {
  DEFAULT_LENGTH_PRESET,
  LENGTH_PRESET_CONFIG,
  LengthPreset,
} from "../types/LengthPreset";

interface ArticleWriterInput {
  topic: string;
  outline: string;
  runId?: string;
  lengthPreset?: LengthPreset;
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
    const lengthPreset = input.lengthPreset ?? DEFAULT_LENGTH_PRESET;
    const lengthConfig = LENGTH_PRESET_CONFIG[lengthPreset];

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
      const prompt = this.buildPrompt(topic, outline, lengthPreset, isRetry);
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

      parseResult = this.parseBlocks(raw, topic);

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
            `Return between ${lengthConfig.writer.minParagraphs} and ${lengthConfig.writer.maxParagraphs} contentBlocks. Only one block should have type "quote" and it must include author "Samresh Pathak". Each paragraph block should have ${lengthConfig.writer.sentencesPerParagraph.min}-${lengthConfig.writer.sentencesPerParagraph.max} short sentences.`,
          stage: "writer:repair",
        });
        raw = repaired.json;
        const repairedParse = this.parseBlocks(raw, topic);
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

  private buildPrompt(
    topic: string,
    outline: string,
    lengthPreset: LengthPreset,
    isRetry = false
  ): string {
    const schemaExample =
      '{"contentBlocks":[{"type":"paragraph","text":"string"},{"type":"quote","text":"string","author":"Samresh Pathak"}]}'
        .replace(/\s+/g, " ");

    const lengthConfig = LENGTH_PRESET_CONFIG[lengthPreset];
    const paragraphRange = `${lengthConfig.writer.minParagraphs} to ${lengthConfig.writer.maxParagraphs}`;
    const sentenceRange = `${lengthConfig.writer.sentencesPerParagraph.min}-${lengthConfig.writer.sentencesPerParagraph.max}`;

    const lines = [
      "You are writing a devotional story article in very simple Indian English about Lord Jagannath and His devotees.",
      "Return a single JSON object matching this shape (or clearly labeled sections we can convert):",
      schemaExample,
      "",
      `Length preset: ${lengthConfig.label} (aim for ${paragraphRange} total content blocks, including one quote). Match your pacing and detail to this preset.`,
      "",
      "Overall style:",
      "- Write in very easy, clear English that a 10–12 year old child in India can understand.",
      "- Use common, everyday words only. Avoid poetic or difficult words like: thrum, celestial, unwavering, subtle, illuminate, omnipresence, resonance, etc.",
      "- Prefer short sentences (10–15 words). Avoid long, complex sentences with many commas.",
      "- Tone should be warm, devotional and simple, like a story told in a satsang or pravachan.",
      "- You may use a few natural Indian devotional words like 'darshan', 'prasadam', 'bhakta', 'mandir', 'Mahaprabhu', but keep the rest very simple.",
      "- Avoid heavy or literary language. Do NOT try to sound like a classic English novel.",
      "",
      "Rules:",
      `- Provide ${paragraphRange} items in contentBlocks (or equivalent paragraphs we can remap).`,
      `- All but one item should be "type": "paragraph" with ${sentenceRange} short sentences.`,
      "- Include exactly one \"type\": \"quote\" with \"author\": \"Samresh Pathak\" and one short inspirational line.",
      "- The quote should also be simple and easy to understand.",
      "",
      "Rules for narrative structure:",
      "- The first 1–2 paragraph blocks should set the scene: time, place (for example Jagannath Puri, mandir, street, river, etc.), who the devotee is, and their inner struggle or longing. Keep it simple.",
      "- The middle paragraph blocks should narrate the key experience or turning point: what the devotee saw, felt, heard, and understood, step by step, in simple words.",
      "- The last paragraph block(s) should connect the incident to a clear, simple lesson for the reader about faith, surrender, and Lord Jagannath's love.",
      "- Keep the story in past tense and third person (he/she/they), but you may speak to the reader directly in the final 1–2 sentences.",
      "- Respect cultural context. Do not use sarcasm, dark humor, or any disrespectful tone.",
      "",
      "Language constraints (very important):",
      "- Imagine your reader is a normal Indian person who is not very comfortable with difficult English.",
      "- Do NOT use high-level or poetic vocabulary.",
      "- If you think of a difficult word, immediately replace it with a simpler one.",
      "- Use clear, direct expressions instead of metaphors.",
      "- Avoid words that many people in small towns may not understand.",
      "",
      "Formatting constraints:",
      "- Keep the response as pure JSON when possible.",
      "- Do not add extra top-level fields beyond contentBlocks.",
      "",
      `Topic: ${topic}`,
      "Outline to follow, use it as the backbone of the story:",
      outline,
    ];

    if (isRetry) {
      lines.push(
        "",
        "Reminder: The previous response did not contain usable content. Provide full, simple paragraphs (ideally JSON) so we can convert them.",
        "Again: Use only easy words and short sentences suitable for a 10–12 year old child in India."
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


  private parseBlocks(
    raw: string,
    topic: string
  ): {
    blocks: ContentBlock[];
    fromJson: boolean;
  } {
    const fallbackParagraphs = this.extractFallbackParagraphs(raw);

    const jsonCandidate = this.extractJson(raw);

    if (!jsonCandidate) {
      return {
        blocks: this.ensureQuote([...fallbackParagraphs], topic),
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
            blocks: this.ensureQuote(partialBlocks, topic),
            fromJson: false,
          };
        }

        return {
          blocks: this.ensureQuote([...fallbackParagraphs], topic),
          fromJson: false,
        };
      }

      const blocks = parsed.contentBlocks
        .map((item) => this.mapToContentBlock(item))
        .filter((block): block is ContentBlock => Boolean(block));

      if (blocks.length === 0) {
        return {
          blocks: this.ensureQuote([...fallbackParagraphs], topic),
          fromJson: false,
        };
      }

      return {
        blocks: this.ensureQuote(blocks, topic),
        fromJson: true,
      };
    } catch (error) {
      console.warn("Failed to parse writer output", error);

      const partialBlocks = this.tryParsePartialContentBlocks(jsonCandidate);

      if (partialBlocks.length > 0) {
        return {
          blocks: this.ensureQuote(partialBlocks, topic),
          fromJson: false,
        };
      }

      return {
        blocks: this.ensureQuote([...fallbackParagraphs], topic),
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

  private ensureQuote(blocks: ContentBlock[], topic: string): ContentBlock[] {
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
      return [...result, this.buildFallbackQuote(topic)];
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

  private buildFallbackQuote(topic: string): ContentBlock {
    const simplified = topic.replace(/\s+/g, " ").trim();

    return {
      __component: "story.quote",
      text: `May the story of ${simplified} kindle deeper faith in Lord Jagannath's grace.`,
      author: "Samresh Pathak",
    };
  }
}
