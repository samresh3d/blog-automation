import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
import { Seo } from "../types/StrapiArticle";
import { logLlmTranscript } from "../utils/llmDebug";

interface SEOAgentInput {
  topic: string;
  outline: string;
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

    if (!topic) {
      throw new Error("SEOAgent requires a topic");
    }

    if (!outline) {
      throw new Error("SEOAgent requires an outline");
    }

    const prompt = this.buildPrompt(topic, outline);
    let raw = await this.llm.generate(prompt, { format: "json" });
    logLlmTranscript("seo:initial", prompt, raw);

    let { data: parsed, fromJson } = this.parseResponse(raw);
    let usedRepair = false;

    if (!fromJson && this.jsonRepair) {
      try {
        const repaired = await this.jsonRepair.run({
          raw,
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

  private buildPrompt(topic: string, outline: string): string {
    return [
      "You are an SEO strategist for a Strapi-backed devotional site.",
      "Generate metadata optimized for discoverability while staying respectful.",
      "Respond strictly in JSON with this schema:",
      '{"slug": string, "description": string, "metaTitle": string, "metaDescription": string, "keywords": string, "canonicalURL": string | null}',
      "Requirements:",
      "- Create a concise slug in kebab-case (lowercase, hyphen separated).",
      "- Keep description to 1-2 sentences (<= 160 characters preferred).",
      "- Meta title <= 60 characters if possible.",
      "- Provide comma-separated keywords (3-8 phrases).",
      "- Use canonicalURL: null unless a specific canonical is obvious.",
      `Topic: ${topic}`,
      "Outline summary:",
      outline,
    ].join("\n");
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
