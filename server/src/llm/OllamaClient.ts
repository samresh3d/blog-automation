import axios, { AxiosError } from "axios";

export interface GenerateConfig {
  format?: string;
  system?: string;
  options?: Record<string, unknown>;
  keepAlive?: string;
}

export class OllamaClient {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens?: number;

  constructor() {
    this.baseUrl = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(/\/$/, "");
    this.model = process.env.OLLAMA_MODEL ?? "gemma3:4b";
    this.timeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS ?? 240_000);
    this.maxTokens = this.parseMaxTokens(process.env.OLLAMA_MAX_TOKENS);

    if (!this.baseUrl) {
      throw new Error("OLLAMA_BASE_URL is not configured");
    }

    if (!this.model) {
      throw new Error("OLLAMA_MODEL is not configured");
    }
  }

  async generate(prompt: string, config: GenerateConfig = {}): Promise<string> {
    if (!prompt.trim()) {
      throw new Error("Prompt must not be empty");
    }

    try {
      const payload: Record<string, unknown> = {
        model: this.model,
        prompt,
        stream: false,
      };

      if (config.system) {
        payload.system = config.system;
      }

      if (config.format) {
        payload.format = config.format;
      }

      const mergedOptions: Record<string, unknown> = {
        ...(config.options ?? {}),
      };

      if (this.maxTokens && Number.isFinite(this.maxTokens)) {
        if (mergedOptions.num_predict === undefined) {
          mergedOptions.num_predict = this.maxTokens;
        }
      }

      if (Object.keys(mergedOptions).length > 0) {
        payload.options = mergedOptions;
      }

      payload.keep_alive = config.keepAlive ?? "5m";

      const response = await axios.post(
        `${this.baseUrl}/api/generate`,
        payload,
        {
          timeout: this.timeoutMs,
        }
      );

      const data = response.data;

      if (data && typeof data.response === "string") {
        return data.response.trim();
      }

      if (typeof data === "string") {
        return data.trim();
      }

      return JSON.stringify(data);
    } catch (error) {
      const axiosError = error as AxiosError;
      const status = axiosError.response?.status;
      const statusText = axiosError.response?.statusText;
      const body = axiosError.response?.data;
      const errorCode = axiosError.code;

      console.error("Ollama generate error", {
        status,
        statusText,
        body,
        errorCode,
        message: axiosError.message,
      });

      if (axiosError.code === "ECONNABORTED") {
        throw new Error(
          `Ollama generation timed out after ${this.timeoutMs}ms. Try simplifying the prompt or ensure the model is warmed up.`
        );
      }

      if (!axiosError.response) {
        throw new Error(
          `Failed to reach Ollama at ${this.baseUrl}. Is the service running? (${axiosError.message})`
        );
      }

      throw new Error(
        `Failed to generate text from Ollama: ${status} ${statusText ?? ""}`.trim()
      );
    }
  }

  private parseMaxTokens(rawValue: string | undefined): number | undefined {
    if (!rawValue) {
      return undefined;
    }

    const parsed = Number(rawValue);

    if (!Number.isFinite(parsed) || parsed <= 0) {
      console.warn(
        `Ignoring invalid OLLAMA_MAX_TOKENS value (${rawValue}). Expected positive number.`
      );
      return undefined;
    }

    return Math.floor(parsed);
  }
}
