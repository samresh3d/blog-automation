import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
import { logLlmTranscript } from "../utils/llmDebug";

interface TopicPlannerInput {
  topic: string;
}

interface OutlineSection {
  heading: string;
  summary: string;
  bullets?: string[];
}

interface OutlinePlan {
  synopsis?: string;
  sections: OutlineSection[];
}

interface TopicPlannerOutput {
  outline: string;
  plan: OutlinePlan | null;
  raw: string;
  usedRepair: boolean;
}

export class TopicPlannerAgent
  implements Agent<TopicPlannerInput, TopicPlannerOutput>
{
  readonly name = "TopicPlannerAgent";
  readonly description =
    "Expands a devotional or mythology topic into a structured outline.";

  constructor(
    private readonly llm: OllamaClient,
    private readonly jsonRepair?: JsonRepairAgent
  ) {}

  async run(input: TopicPlannerInput): Promise<TopicPlannerOutput> {
    const topic = input.topic?.trim();

    if (!topic) {
      throw new Error("TopicPlannerAgent requires a topic");
    }

    const prompt = this.buildPrompt(topic);
    let raw = await this.llm.generate(prompt, { format: "json" });
    logLlmTranscript("planner:initial", prompt, raw);

    let usedRepair = false;

    let plan = this.parsePlan(raw);

    if (!plan && this.jsonRepair) {
      try {
        const repaired = await this.jsonRepair.run({
          raw,
          schema:
            '{"synopsis": string, "sections": [{"heading": string, "summary": string, "bullets": string[]}]}',
          context: `Topic: ${topic}`,
          instructions:
            "Ensure sections array has between 5 and 7 entries. Each bullet must be short and free of numbering.",
          stage: "planner:repair",
        });

        raw = repaired.json;
        plan = this.parsePlan(raw);
        usedRepair = Boolean(plan);
      } catch (repairError) {
        console.warn("Planner repair attempt failed", repairError);
      }
    }

    if (!plan) {
      plan = this.buildFallbackPlan(topic, raw);
    }

    const outline = this.formatOutline(plan);

    return {
      outline,
      plan,
      raw,
      usedRepair,
    };
  }

  private buildPrompt(topic: string): string {
    return [
      "You are a planner for devotional and mythology articles.",
      "Create a concise outline that can guide an article writer.",
      "Respond strictly in JSON matching this schema:",
      '{"synopsis": string, "sections": [{"heading": string, "summary": string, "bullets": string[]}]}',
      "Guidelines:",
      "- Prefer 5 to 7 sections.",
      "- Focus on narrative flow, devotion, key teachings, and contemporary relevance.",
      "- Keep bullet points short; avoid markdown or numbering.",
      "- Use culturally sensitive and respectful language.",
      `Topic: ${topic}`,
    ].join("\n");
  }

  private parsePlan(raw: string): OutlinePlan | null {
    const jsonCandidate = this.extractJson(raw);

    if (!jsonCandidate) {
      return null;
    }

    try {
      const parsed = JSON.parse(jsonCandidate) as OutlinePlan;

      if (!Array.isArray(parsed.sections)) {
        return null;
      }

      return parsed;
    } catch (error) {
      console.warn("Failed to parse planner output", error);
      return null;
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

  private formatOutline(plan: OutlinePlan): string {
    const lines: string[] = [];

    if (plan.synopsis) {
      lines.push(`Synopsis: ${plan.synopsis.trim()}`);
    }

    plan.sections.forEach((section, index) => {
      lines.push(`Section ${index + 1}: ${section.heading}`);
      lines.push(`  Summary: ${section.summary}`);

      if (section.bullets && section.bullets.length > 0) {
        section.bullets.forEach((bullet) => {
          lines.push(`  - ${bullet}`);
        });
      }
    });

    return lines.join("\n");
  }

  private buildFallbackPlan(topic: string, raw: string): OutlinePlan {
    console.warn("Planner fallback activated due to malformed JSON response.");

    const sanitizedTopic = topic.replace(/\s+/g, " ").trim();

    const defaultSections: OutlineSection[] = [
      {
        heading: `Setting the Scene: ${sanitizedTopic}`,
        summary:
          "Introduce the key figures, geographic context, and devotional setting that frame this narrative.",
        bullets: [
          "Outline cultural or scriptural origin",
          "Highlight central characters",
          "Foreshadow the core devotional conflict",
        ],
      },
      {
        heading: "The Devotee's Resolve",
        summary:
          "Describe the devotee's early displays of faith, formative teachings, and guiding principles.",
        bullets: [
          "Describe early devotion and practices",
          "Note mentors or divine inspirations",
          "Share key quotes or teachings",
        ],
      },
      {
        heading: "Trials and Divine Intervention",
        summary:
          "Detail the central conflict, the test of faith, and the moment divine protection becomes evident.",
        bullets: [
          "Summarize antagonists or obstacles",
          "Highlight emotional turning points",
          "Explain how divine protection manifests",
        ],
      },
      {
        heading: "Lessons for Devotees",
        summary:
          "Extract spiritual lessons, virtues, and philosophical insights that devotees can apply today.",
        bullets: [
          "List timeless teachings",
          "Emphasize resilience of faith",
          "Connect to scriptural references",
        ],
      },
      {
        heading: "Living the Narrative Today",
        summary:
          "Offer modern reflections, community practices, and ways to embody the story's protective grace.",
        bullets: [
          "Suggest devotional observances",
          "Share community or festival connections",
          "Encourage personal meditation or seva",
        ],
      },
      {
        heading: "Conclusion and Prayer",
        summary:
          "Close with enduring relevance, a concise prayerful sentiment, and an invitation to reflect.",
        bullets: [
          "Affirm the story's promise",
          "Offer a short reflective prayer",
          "Invite readers to continue their devotion",
        ],
      },
    ];

    const synopsisFromRaw = this.extractFirstSentence(raw);

    return {
      synopsis:
        synopsisFromRaw ??
        `A devotional exploration of ${sanitizedTopic}, highlighting steadfast faith, divine protection, and practical lessons for seekers.`,
      sections: defaultSections,
    };
  }

  private extractFirstSentence(text: string): string | null {
    const sentenceMatch = text
      .replace(/\s+/g, " ")
      .match(/^[^.!?]{40,300}[.!?]/);

    if (!sentenceMatch) {
      return null;
    }

    return sentenceMatch[0].trim();
  }
}
