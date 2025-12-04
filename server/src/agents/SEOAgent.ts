import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
import { Seo } from "../types/StrapiArticle";
import { logLlmTranscript } from "../utils/llmDebug";
import { STRICT_JSON_SYSTEM_PROMPT } from "../utils/promptPresets";
import {
  RetryDumpContext,
  writeStageExchange,
  writeStageRetryDump,
} from "../utils/agentRetryDump";
import { LengthPreset } from "../types/LengthPreset";

interface SEOAgentInput {
  topic: string;
  outline: string;
  runId?: string;
  lengthPreset?: LengthPreset;
}

interface SEOAgentOutput {
  slug: string;
  description: string;
  seo: Seo;
  raw: string;
  usedRepair: boolean;
}

interface SEOResponseShape {
  slug?: string;
  description?: string;
  metaTitle?: string;
  metaDescription?: string;
  keywords?: string;
  canonicalURL?: string | null;
}

export class SEOAgent implements Agent<SEOAgentInput, SEOAgentOutput> {
  readonly name = "SEOAgent";
  readonly description = "Produces SEO metadata for the devotional article.";

  constructor(
    private readonly llm: OllamaClient,
    private readonly jsonRepair?: JsonRepairAgent
  ) {}

  async run(input: SEOAgentInput): Promise<SEOAgentOutput> {
    const topic = input.topic?.trim();
    const outline = input.outline?.trim();
    const runId = input.runId?.trim();

    if (!topic) {
      throw new Error("SEOAgent requires a topic");
    }

    if (!outline) {
      throw new Error("SEOAgent requires an outline");
    }

    const maxAttempts = 2;
    let attempt = 0;
    let raw = "";
    let parseResult = { data: {} as SEOResponseShape, fromJson: false };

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
        isRetry ? `seo:retry-${attempt}` : "seo:initial",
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

      parseResult = this.parseResponse(raw);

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

    let { data: parsed, fromJson } = parseResult;
    let usedRepair = false;
    const trimmedRaw = raw.trim();

    if (!fromJson && this.jsonRepair && trimmedRaw) {
      try {
        const repaired = await this.jsonRepair.run({
          raw: trimmedRaw,
          schema:
            '{"slug": string, "description": string, "metaTitle": string, "metaDescription": string, "keywords": string, "canonicalURL": string | null}',
          context: `Topic: ${topic}`,
          instructions:
            "Slug must be lowercase kebab-case. Description <= 160 characters. Meta title <= 60 characters. Keywords must be comma-separated phrases.",
          stage: "seo:repair",
        });

        raw = repaired.json;
        const repairedParse = this.parseResponse(raw);
        parsed = repairedParse.data;
        usedRepair = repairedParse.fromJson;
      } catch (repairError) {
        console.warn("SEO repair attempt failed", repairError);
      }
    }

    const slug = this.slugify(parsed.slug ?? topic);
    const description =
      parsed.description?.trim() || `Explore ${topic} in depth.`;

    const seo: Seo = {
      metaTitle: parsed.metaTitle?.trim() || topic,
      metaDescription:
        parsed.metaDescription?.trim() || description.slice(0, 155),
      keywords: parsed.keywords?.trim() || this.deriveKeywords(topic),
      canonicalURL: parsed.canonicalURL ?? null,
    };

    return {
      slug,
      description,
      seo,
      raw,
      usedRepair,
    };
  }

  private buildPrompt(topic: string, outline: string, isRetry = false): string {
    const schemaExample =
      '{"slug":"string","description":"string","metaTitle":"string","metaDescription":"string","keywords":"string","canonicalURL":null}'
        .replace(/\s+/g, " ");

    const lines = [
      "Return a single JSON object matching this shape (or clearly listed fields we can convert):",
      schemaExample,
      "Rules:",
      "- slug: concise lowercase kebab-case without diacritics.",
      "- description: 1-2 sentences, maximum 160 characters, devotional tone.",
      "- metaTitle: <= 60 characters, compelling and respectful.",
      "- metaDescription: expand on description with <= 155 characters when possible.",
      "- keywords: comma-separated list of 3-8 relevant phrases.",
      "- canonicalURL: use null unless a specific canonical link is obvious.",
      "- Keep the response as pure JSON when possible; if not, list the fields clearly so we can repair them.",
      `Topic: ${topic}`,
      "Outline summary:",
      outline,
    ];

    if (isRetry) {
      lines.push(
        "",
        "Reminder: The previous response was unusable. Provide all SEO fields (preferably JSON) so they can be converted."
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
      const filePath = await writeStageRetryDump("seo", attempt, raw, context);
      console.warn(
        `[SEOAgent] retrying after attempt ${attempt + 1}; raw response stored at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[SEOAgent] retrying after attempt ${attempt + 1}; failed to store raw response`,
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
        "seo",
        attempt,
        prompt,
        response,
        retry,
        durationMs,
        context
      );
      console.log(
        `[SEOAgent] saved LLM exchange for attempt ${attempt + 1} at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[SEOAgent] failed to store LLM exchange for attempt ${attempt + 1}`,
        error
      );
    }
  }

  private parseResponse(raw: string): {
    data: SEOResponseShape;
    fromJson: boolean;
  } {
    const jsonCandidate = this.extractJson(raw);

    if (!jsonCandidate) {
      return {
        data: {},
        fromJson: false,
      };
    }

    try {
      const parsed = JSON.parse(jsonCandidate) as SEOResponseShape;
      return {
        data: parsed ?? {},
        fromJson: true,
      };
    } catch (error) {
      console.warn("Failed to parse SEO output", error);
      return {
        data: {},
        fromJson: false,
      };
    }
  }

  private extractJson(raw: string): string | null {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");

    if (start === -1 || end === -1) {
      return null;
    }

    return raw.slice(start, end + 1);
  }

  private slugify(input: string): string {
    return input
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-");
  }

  private deriveKeywords(topic: string): string {
    return topic
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 3)
      .slice(0, 6)
      .join(", ");
  }
}
