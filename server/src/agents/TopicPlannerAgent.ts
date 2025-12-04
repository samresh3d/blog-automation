import { Agent } from "./Agent";
import { OllamaClient } from "../llm/OllamaClient";
import { JsonRepairAgent } from "./JsonRepairAgent";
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

interface TopicPlannerInput {
  topic: string;
  runId?: string;
  lengthPreset?: LengthPreset;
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
    const runId = input.runId?.trim();
    const lengthPreset = input.lengthPreset ?? DEFAULT_LENGTH_PRESET;
    const lengthConfig = LENGTH_PRESET_CONFIG[lengthPreset];

    if (!topic) {
      throw new Error("TopicPlannerAgent requires a topic");
    }

    const maxAttempts = 2;
    let attempt = 0;
    let raw = "";
    let plan: OutlinePlan | null = null;

    while (attempt < maxAttempts) {
      const isRetry = attempt > 0;
      const prompt = this.buildPrompt(topic, lengthPreset, isRetry);
      const startedAt = Date.now();
      raw = await this.llm.generate(prompt, {
        system: STRICT_JSON_SYSTEM_PROMPT,
        recoverTruncatedJson: true,
        maxRecoverAttempts: 3,
      });
      const durationMs = Date.now() - startedAt;
      logLlmTranscript(
        isRetry ? `planner:retry-${attempt}` : "planner:initial",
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

      plan = this.parsePlan(raw);

      if (plan) {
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

    let usedRepair = false;

    const trimmedRaw = raw.trim();

    if (!plan && this.jsonRepair && trimmedRaw) {
      try {
        const repaired = await this.jsonRepair.run({
          raw: trimmedRaw,
          schema:
            '{"synopsis": string, "sections": [{"heading": string, "summary": string, "bullets": string[]}]}',
          context: `Topic: ${topic}`,
          instructions:
            `Ensure sections array has between ${lengthConfig.planner.minSections} and ${lengthConfig.planner.maxSections} entries. Each section should include ${lengthConfig.planner.bulletCount.min}-${lengthConfig.planner.bulletCount.max} short bullets with no numbering.`,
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
      plan = this.buildFallbackPlan(topic, raw, lengthPreset);
    }

    const outline = this.formatOutline(plan);

    return {
      outline,
      plan,
      raw,
      usedRepair,
    };
  }

  private async logRetryRaw(
    attempt: number,
    raw: string,
    context: RetryDumpContext
  ): Promise<void> {
    try {
      const filePath = await writeStageRetryDump("planner", attempt, raw, context);
      console.warn(
        `[TopicPlannerAgent] retrying after attempt ${attempt + 1}; raw response stored at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[TopicPlannerAgent] retrying after attempt ${attempt + 1}; failed to store raw response`,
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
        "planner",
        attempt,
        prompt,
        response,
        retry,
        durationMs,
        context
      );
      console.log(
        `[TopicPlannerAgent] saved LLM exchange for attempt ${attempt + 1} at ${filePath}`
      );
    } catch (error) {
      console.warn(
        `[TopicPlannerAgent] failed to store LLM exchange for attempt ${attempt + 1}`,
        error
      );
    }
  }
  private buildPrompt(
    topic: string,
    lengthPreset: LengthPreset,
    isRetry = false
  ): string {
    const schemaExample =
      '{"synopsis":"string","sections":[{"heading":"string","summary":"string","bullets":["string", "string"]}]}'
        .replace(/\s+/g, " ");

    const lengthConfig = LENGTH_PRESET_CONFIG[lengthPreset];
    const sectionRange = `${lengthConfig.planner.minSections} to ${lengthConfig.planner.maxSections}`;
    const bulletRange = `${lengthConfig.planner.bulletCount.min}-${lengthConfig.planner.bulletCount.max}`;

    const lines = [
      "You are an expert devotional content planner.",
      "You expand a single topic into a structured outline for a long-form spiritual story article, similar in feel to classic magazine-style tales about saints and devotees (for example, narratives of experiences with Lord Jagannath), without copying any existing text.",
      "",
      "Return a single JSON object that matches this exact shape (or clearly labeled sections we can convert):",
      schemaExample,
      "",
      `Length preset: ${lengthConfig.label} (aim for ${sectionRange} sections). Match the scope and pacing to this preset so the writer can deliver a ${lengthConfig.label.toLowerCase()} article.`,
      "",
      "Guidelines:",
      `- Provide ${sectionRange} sections in the sections array.`,
      `- Each section must include non-empty heading, summary, and an array of ${bulletRange} short bullet strings.`,
      "- Avoid numbering, markdown, or additional commentary within the strings.",
      "- Keep the response as pure JSON when possible; if that is not feasible, output the information in a clearly structured format we can repair.",
      "",
      "Rules for content and style:",
      "- Use culturally sensitive, devotional language and ensure a clear narrative flow from beginning to end.",
      "- The synopsis should describe the overall spiritual journey or core incident in 2–4 sentences.",
      "- Section headings should be short, evocative, and story-like (e.g., 'Whispers at the Temple Gate', 'The Night of Doubt', 'Grace on the Pilgrim’s Path').",
      "- Section summaries should explain what happens in that part of the story: the setting, emotional state, and key spiritual movement.",
      "- Bullets should act like scene beats or focus points (e.g., key moments, inner conflicts, symbols, dialogues, or miracles), not generic advice.",
      "- Avoid explicit numbering in headings, summaries, or bullets (no '1)', '2)', 'Step 1', etc.).",
      "- Maintain contemporary relevance by occasionally linking the section’s idea to modern devotees, festivals, or practical faith.",
      "",
      "Suggested narrative flow (you may adapt to the Topic):",
      "- Early sections: background, setting, introduction of the devotee or main figure, and their longing or conflict.",
      "- Middle sections: the central experience, trial of faith, darshan, or turning point where divine grace becomes evident.",
      "- Later sections: inner transformation, spiritual lessons, and how this story speaks to present-day seekers.",
      "",
      `Topic to outline: ${topic}`,
    ];

    if (isRetry) {
      lines.push(
        "",
        "Reminder: The previous response was empty or malformed. Provide the complete outline in JSON if possible, otherwise write cleanly structured text so it can be repaired."
      );
    }

    return lines.join("\n");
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

  private buildFallbackPlan(
    topic: string,
    raw: string,
    lengthPreset: LengthPreset
  ): OutlinePlan {
    console.warn("Planner fallback activated due to malformed JSON response.");

    const sanitizedTopic = topic.replace(/\s+/g, " ").trim();
    const lengthConfig = LENGTH_PRESET_CONFIG[lengthPreset];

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
        heading: "Echoes of the Kirtan",
        summary:
          "Describe how community singing or kirtan deepens the devotee's hope and draws divine attention to their plea.",
        bullets: [
          "Highlight a memorable bhajan or chant",
          "Note the emotions shared by the devotees",
          "Show how the music changes the atmosphere",
        ],
      },
      {
        heading: "Guidance from the Elders",
        summary:
          "Share the counsel or gentle corrections offered by senior devotees that keep the seeker grounded in humility.",
        bullets: [
          "Describe a key piece of advice",
          "Explain how the devotee receives it",
          "Connect the advice to scripture or tradition",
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
        heading: "Festival of Gratitude",
        summary:
          "Relate how the devotee gives thanks through seva, festival service, or a small vow after receiving grace.",
        bullets: [
          "Mention a specific festival moment",
          "Show the devotee's offerings or service",
          "Tie the gratitude to future resolve",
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
        heading: "Carrying the Blessing Home",
        summary:
          "Illustrate how the devotee shares the blessing with family or community, keeping Lord Jagannath at the center of daily life.",
        bullets: [
          "Note changes in family or community life",
          "Share a simple practice adopted at home",
          "End with a hopeful message for readers",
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
    const availableSections = defaultSections.length;
    const targetMin = Math.min(lengthConfig.planner.minSections, availableSections);
    const targetMax = Math.min(lengthConfig.planner.maxSections, availableSections);
    const targetCount = Math.max(targetMin, Math.min(targetMax, availableSections));

    return {
      synopsis:
        synopsisFromRaw ??
        `A devotional exploration of ${sanitizedTopic}, highlighting steadfast faith, divine protection, and practical lessons for seekers.`,
      sections: defaultSections.slice(0, targetCount),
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
