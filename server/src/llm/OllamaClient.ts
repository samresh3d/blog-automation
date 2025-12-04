import axios, { AxiosError } from "axios";
import {
  DEFAULT_LENGTH_PRESET,
  LengthPreset,
} from "../types/LengthPreset";

const LENGTH_PRESET_TIMEOUT_MS: Record<LengthPreset, number> = {
  short: 720_000,
  medium: 900_000,
  detailed: 1_200_000,
};

export interface GenerateConfig {
  format?: string;
  system?: string;
  options?: Record<string, unknown>;
  keepAlive?: string;
  recoverTruncatedJson?: boolean;
  maxRecoverAttempts?: number;
}

export class OllamaClient {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens?: number;
  private readonly defaultNumPredict: number;

  constructor(options: { lengthPreset?: LengthPreset } = {}) {
    const { lengthPreset } = options;
    this.baseUrl = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(/\/$/, "");
    this.model = process.env.OLLAMA_MODEL ?? "gpt-oss:20b";
    this.timeoutMs = this.resolveTimeout(lengthPreset);
    this.maxTokens = this.parseMaxTokens(process.env.OLLAMA_MAX_TOKENS);
    this.defaultNumPredict = this.resolveDefaultNumPredict();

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

      if (mergedOptions.num_predict === undefined) {
        mergedOptions.num_predict = this.defaultNumPredict;
      } else if (this.maxTokens && Number.isFinite(this.maxTokens)) {
        const requested = Number(mergedOptions.num_predict);
        if (Number.isFinite(requested) && requested > this.maxTokens) {
          mergedOptions.num_predict = this.maxTokens;
        }
      }

      if (Object.keys(mergedOptions).length > 0) {
        payload.options = mergedOptions;
      }

      payload.keep_alive = config.keepAlive ?? "5m";

      const initialData = await this.postGenerate(payload);
      let result = this.extractResponseString(initialData);

      if (config.recoverTruncatedJson) {
        const recovered = await this.recoverIfTruncated(
          result,
          initialData,
          mergedOptions,
          config
        );
        if (recovered !== null) {
          result = recovered;
        }
      }

      return result.trim();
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

  private resolveTimeout(lengthPreset?: LengthPreset): number {
    const envTimeout = this.parseTimeoutMs(process.env.OLLAMA_TIMEOUT_MS);

    if (envTimeout !== undefined) {
      return envTimeout;
    }

    const preset = lengthPreset ?? DEFAULT_LENGTH_PRESET;
    return LENGTH_PRESET_TIMEOUT_MS[preset] ?? LENGTH_PRESET_TIMEOUT_MS[DEFAULT_LENGTH_PRESET];
  }

  private async postGenerate(payload: Record<string, unknown>): Promise<any> {
    const response = await axios.post(
      `${this.baseUrl}/api/generate`,
      payload,
      {
        timeout: this.timeoutMs,
      }
    );

    return response.data;
  }

  private extractResponseString(data: unknown): string {
    if (data && typeof (data as { response?: unknown }).response === "string") {
      return ((data as { response?: string }).response ?? "").trim();
    }

    if (typeof data === "string") {
      return data.trim();
    }

    return JSON.stringify(data ?? "");
  }

  private extractContext(data: unknown): number[] | undefined {
    if (!data || typeof data !== "object") {
      return undefined;
    }

    const context = (data as { context?: unknown }).context;

    if (Array.isArray(context)) {
      return context.filter((token) => Number.isFinite(token)) as number[];
    }

    return undefined;
  }

  private extractDoneReason(data: unknown): string | undefined {
    if (!data || typeof data !== "object") {
      return undefined;
    }

    const doneReason = (data as { done_reason?: unknown }).done_reason;

    if (typeof doneReason === "string") {
      return doneReason;
    }

    return undefined;
  }

  private async recoverIfTruncated(
    current: string,
    data: unknown,
    options: Record<string, unknown>,
    config: GenerateConfig
  ): Promise<string | null> {
    let assembled = current;
    const maxAttempts = Math.max(0, config.maxRecoverAttempts ?? 2);

    if (maxAttempts === 0) {
      return null;
    }

    const initialContext = this.extractContext(data);

    if (!initialContext || initialContext.length === 0) {
      return null;
    }

    if (!this.looksTruncatedJson(assembled, this.extractDoneReason(data))) {
      return null;
    }

    let attempts = 0;
    let context = initialContext;
    let doneReason = this.extractDoneReason(data);

    while (attempts < maxAttempts && this.looksTruncatedJson(assembled, doneReason)) {
      attempts += 1;

      const continuationPayload: Record<string, unknown> = {
        model: this.model,
        prompt: "",
        stream: false,
        context,
        keep_alive: config.keepAlive ?? "5m",
      };

      if (Object.keys(options).length > 0) {
        continuationPayload.options = options;
      }

      if (config.system) {
        continuationPayload.system = config.system;
      }

      if (config.format) {
        continuationPayload.format = config.format;
      }

      try {
        const continuationData = await this.postGenerate(continuationPayload);
        const chunk = this.extractResponseString(continuationData);

        if (!chunk) {
          break;
        }

        console.warn(
          `OllamaClient detected truncated JSON; appended continuation chunk (attempt ${attempts}).`
        );

        assembled = `${assembled}${chunk}`;

        const nextContext = this.extractContext(continuationData);
        if (nextContext && nextContext.length > 0) {
          context = nextContext;
        }

        doneReason = this.extractDoneReason(continuationData);
      } catch (continuationError) {
        console.warn(
          "OllamaClient continuation attempt failed",
          continuationError
        );
        break;
      }
    }

    return assembled;
  }

  private looksTruncatedJson(response: string, doneReason?: string): boolean {
    const trimmed = response.trimEnd();

    if (!trimmed) {
      return false;
    }

    const missingClosingArray = /"contentBlocks"/.test(trimmed) && !/\]\s*}\s*$/.test(trimmed);

    if (doneReason === "length") {
      if (missingClosingArray) {
        return true;
      }

      if (!/}\s*$/.test(trimmed)) {
        return true;
      }
    }

    if (doneReason && doneReason !== "length" && doneReason !== "stop") {
      // Unknown stop reason; avoid unnecessary continuation unless braces mismatch.
      const needsBalanceCheck = this.hasUnbalancedDelimiters(trimmed);
      return needsBalanceCheck;
    }

    if (!trimmed.includes("{")) {
      return false;
    }

    if (/}\s*$/.test(trimmed) && !missingClosingArray && !this.hasUnbalancedDelimiters(trimmed)) {
      return false;
    }

    return missingClosingArray || this.hasUnbalancedDelimiters(trimmed);
  }

  private hasUnbalancedDelimiters(value: string): boolean {
    const withoutStrings = value.replace(/"(?:\\.|[^"\\])*"/g, "");

    const curly = this.countBalance(withoutStrings, "{", "}");
    const square = this.countBalance(withoutStrings, "[", "]");

    return curly > 0 || square > 0;
  }

  private countBalance(text: string, openChar: string, closeChar: string): number {
    let balance = 0;

    for (const char of text) {
      if (char === openChar) {
        balance += 1;
      } else if (char === closeChar) {
        balance -= 1;
      }
    }

    return balance;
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

  private parseTimeoutMs(rawValue: string | undefined): number | undefined {
    if (!rawValue) {
      return undefined;
    }

    const parsed = Number(rawValue);

    if (!Number.isFinite(parsed) || parsed <= 0) {
      console.warn(
        `Ignoring invalid OLLAMA_TIMEOUT_MS value (${rawValue}). Expected positive number.`
      );
      return undefined;
    }

    return Math.floor(parsed);
  }

  private resolveDefaultNumPredict(): number {
    if (this.maxTokens && Number.isFinite(this.maxTokens)) {
      return this.maxTokens;
    }

    const fallback = Number(process.env.OLLAMA_DEFAULT_NUM_PREDICT ?? 2048);

    if (Number.isFinite(fallback) && fallback > 0) {
      return Math.floor(fallback);
    }

    return 2048;
  }
}
