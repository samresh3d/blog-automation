import { Agent } from "./Agent";
import { OllamaClient, GenerateConfig } from "../llm/OllamaClient";
import { logLlmTranscript } from "../utils/llmDebug";
import { STRICT_JSON_SYSTEM_PROMPT } from "../utils/promptPresets";

export interface JsonRepairInput {
  raw: string;
  schema: string;
  context?: string;
  instructions?: string;
  stage?: string;
}

export interface JsonRepairOutput {
  json: string;
}

export class JsonRepairAgent
  implements Agent<JsonRepairInput, JsonRepairOutput>
{
  readonly name = "JsonRepairAgent";
  readonly description = "Repairs malformed JSON strings to match a target schema.";

  constructor(private readonly llm: OllamaClient) {}

  async run(input: JsonRepairInput): Promise<JsonRepairOutput> {
    const raw = input.raw?.trim();

    if (!raw) {
      throw new Error("JsonRepairAgent requires raw content to repair");
    }

    const prompt = this.buildPrompt(input);

    const generation = await this.llm.generate(prompt, this.buildConfig());
    logLlmTranscript(input.stage ?? "repair", prompt, generation);
    const candidate = this.extractJson(generation);
    const jsonText = candidate ?? generation.trim();

    try {
      JSON.parse(jsonText);
    } catch (error) {
      throw new Error(
        "JSON repair failed: LLM did not return valid JSON for the requested schema."
      );
    }

    return {
      json: jsonText,
    };
  }

  private buildPrompt(input: JsonRepairInput): string {
    const lines: string[] = [
      "You are a meticulous JSON repair expert.",
      "Convert the provided content into STRICT JSON that matches the schema exactly.",
      "Do not include markdown, comments, or explanations in the output.",
      "If the input is incomplete, infer sensible defaults while staying faithful to the schema.",
      "Schema:",
      input.schema.trim(),
    ];

    if (input.context) {
      lines.push("Context:");
      lines.push(input.context.trim());
    }

    if (input.instructions) {
      lines.push("Additional instructions:");
      lines.push(input.instructions.trim());
    }

    lines.push("Malformed content:");
    lines.push(input.raw.trim());
    lines.push("Return only valid JSON.");

    return lines.join("\n\n");
  }

  private buildConfig(): GenerateConfig {
    return {
      format: "json",
      system: STRICT_JSON_SYSTEM_PROMPT,
      options: {
        temperature: 0.1,
        num_predict: 1024,
      },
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
}
