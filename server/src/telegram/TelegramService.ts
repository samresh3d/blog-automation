import { EventEmitter } from "events";
import axios, { AxiosError, AxiosInstance } from "axios";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import { Agent as HttpsAgent } from "https";
import { lookup as dnsLookup } from "dns";
import { join, resolve } from "path";

import { TelegramRunStore } from "./TelegramRunStore";
import {
  TelegramRunRecord,
  TelegramRunStage,
  TelegramRunStageEvent,
  TelegramRunStatus,
} from "./types";
import {
  DEFAULT_LENGTH_PRESET,
  LengthPreset,
} from "../types/LengthPreset";
import { ArticleCrew, ProgressUpdate } from "../workflow/ArticleCrew";
import { PageArticleCreatePayload } from "../types/StrapiArticle";
import { StrapiClient } from "../strapi/StrapiClient";
import { delay as sleep } from "../utils/delay";

export interface TelegramServiceOptions {
  botToken: string;
  allowedUserId: string;
  runStore: TelegramRunStore;
  heartbeatIntervalMs?: number;
  pollingTimeoutMs?: number;
  createArticleCrew: (lengthPreset: LengthPreset) => ArticleCrew;
  strapiPublisher?: (payload: PageArticleCreatePayload) => Promise<unknown>;
  strapiHealthCheck?: () => Promise<void>;
  approvedPayloadDir?: string;
}

export type TelegramServiceLogLevel = "info" | "warn" | "error";

export interface TelegramServiceEventMap {
  heartbeat: { timestamp: string };
  log: { level: TelegramServiceLogLevel; message: string; details?: unknown };
  fatal: { error: Error };
}

interface TelegramChat {
  id: number;
  type: string;
  username?: string;
}

interface TelegramUser {
  id: number;
  is_bot: boolean;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface TelegramMessage {
  message_id: number;
  chat: TelegramChat;
  date: number;
  text?: string;
  from?: TelegramUser;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface TelegramSendMessageResponse {
  message_id: number;
  chat: TelegramChat;
}

interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

type ApprovalAction = "approve" | "reject" | "regen";

interface RegisteredCallback {
  id: string;
  runId: string;
  approvalToken: string;
  action: ApprovalAction;
  createdAt: number;
}

interface ProcessRunOptions {
  runId: string;
  topic: string;
  chatId: number;
  lengthPreset: LengthPreset;
  sourceMessageId?: number;
}

const STAGE_ORDER: TelegramRunStage[] = ["planner", "writer", "qa", "seo", "publish"];

const STAGE_LABELS: Record<TelegramRunStage, string> = {
  planner: "Outline",
  writer: "Draft",
  qa: "QA",
  seo: "SEO",
  publish: "Publish",
};

const STAGE_STATUS_ICONS: Record<"pending" | "started" | "completed" | "error", string> = {
  pending: "⏳",
  started: "🔄",
  completed: "✅",
  error: "❌",
};

const RUN_STATUS_ICONS: Partial<Record<TelegramRunStatus, string>> = {
  queued: "🗓️",
  running: "🛠️",
  awaiting_approval: "🟡",
  publishing: "🚀",
  published: "✅",
  failed: "❌",
  rejected: "🚫",
  retry_requested: "🔁",
  cancelled: "🛑",
  stopped: "⛔",
  approved: "✅",
};

const DEFAULT_APPROVED_DIR = resolve(
  __dirname,
  "..",
  "..",
  "data",
  "telegram",
  "approved"
);

export class TelegramService extends EventEmitter {
  private readonly botToken: string;
  private readonly allowedUserId: string;
  private readonly runStore: TelegramRunStore;
  private readonly heartbeatIntervalMs: number;
  private readonly pollingTimeoutMs: number;
  private readonly createArticleCrew: (lengthPreset: LengthPreset) => ArticleCrew;
  private readonly strapiPublisher: (payload: PageArticleCreatePayload) => Promise<unknown>;
  private readonly strapiHealthCheck: () => Promise<void>;
  private readonly approvedPayloadDir: string;
  private readonly articleBaseUrl: string | null;
  private readonly previewBaseUrl: string | null;
  private readonly cancellableStatuses: Set<TelegramRunStatus>;
  private readonly api: AxiosInstance;
  private running = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastHeartbeatAt: string | null = null;
  private pollAbortController: AbortController | null = null;
  private pollPromise: Promise<void> | null = null;
  private updateOffset = 0;
  private readonly activeRuns = new Set<string>();
  private readonly callbackActions = new Map<string, RegisteredCallback>();
  private readonly runCallbacks = new Map<string, Set<string>>();
  private readonly strapiWarmupPromises = new Map<string, Promise<void>>();

  constructor(options: TelegramServiceOptions) {
    super();
    this.botToken = options.botToken;
    this.allowedUserId = options.allowedUserId;
    this.runStore = options.runStore;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5 * 60 * 1000;
    this.pollingTimeoutMs = Math.max(5_000, options.pollingTimeoutMs ?? 30_000);
    this.createArticleCrew = options.createArticleCrew;
    this.strapiPublisher = options.strapiPublisher ?? ((payload) => {
      const client = new StrapiClient();
      return client.createArticle(payload);
    });
    this.strapiHealthCheck = options.strapiHealthCheck ?? (async () => {
      const client = new StrapiClient();
      await client.ping();
    });
    this.approvedPayloadDir = options.approvedPayloadDir ?? DEFAULT_APPROVED_DIR;
    this.articleBaseUrl =
      process.env.ARTICLE_PUBLIC_BASE_URL?.trim() ||
      process.env.PUBLIC_SITE_BASE_URL?.trim() ||
      null;
    this.previewBaseUrl =
      process.env.TELEGRAM_PREVIEW_BASE_URL?.trim() ||
      process.env.PUBLIC_APP_BASE_URL?.trim() ||
      null;
    this.cancellableStatuses = new Set([
      "queued",
      "running",
      "awaiting_approval",
      "retry_requested",
      "publishing",
    ]);
    const httpsAgent = new HttpsAgent({
      keepAlive: true,
      lookup: (hostname: string, options: any, callback: any) => {
        dnsLookup(hostname, { family: 4, all: false }, callback);
      },
    });

    this.api = axios.create({
      baseURL: `https://api.telegram.org/bot${this.botToken}/`,
      timeout: this.pollingTimeoutMs + 10_000,
      httpsAgent,
    });
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;
    this.emit("log", {
      level: "info",
      message: "TelegramService started",
    });

    this.scheduleHeartbeat();
    this.pollAbortController = new AbortController();
    this.pollPromise = this.pollLoop(this.pollAbortController.signal);
  }

  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }

    this.running = false;

    if (this.pollAbortController) {
      this.pollAbortController.abort();
      this.pollAbortController = null;
    }

    try {
      await this.pollPromise;
    } catch (error) {
      this.emit("log", {
        level: "warn",
        message: "Poll loop rejected during shutdown",
        details: error,
      });
    } finally {
      this.pollPromise = null;
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.emit("log", {
      level: "info",
      message: "TelegramService stopped",
    });
  }

  isRunning(): boolean {
    return this.running;
  }

  getLastHeartbeatAt(): string | null {
    return this.lastHeartbeatAt;
  }

  override on<Event extends keyof TelegramServiceEventMap>(
    event: Event,
    listener: (payload: TelegramServiceEventMap[Event]) => void
  ): this {
    return super.on(event, listener);
  }

  override once<Event extends keyof TelegramServiceEventMap>(
    event: Event,
    listener: (payload: TelegramServiceEventMap[Event]) => void
  ): this {
    return super.once(event, listener);
  }

  async handleApprovalAction(
    action: ApprovalAction,
    runId: string,
    approvalToken: string
  ): Promise<TelegramRunRecord> {
    const run = this.runStore.getRun(runId);
    if (!run) {
      throw new Error("Run not found");
    }

    if (run.approvalToken !== approvalToken) {
      throw new Error("Invalid approval token");
    }

    switch (action) {
      case "approve":
        {
          const approvedAt = new Date().toISOString();
          const updated = this.runStore.updateRunStatus(run.runId, {
            status: run.status,
            approvedAt,
          });
          return await this.publishRun(updated ?? run);
        }
      case "reject":
        return await this.rejectRun(run);
      case "regen":
        return await this.regenerateRun(run);
      default:
        throw new Error(`Unsupported action: ${action}`);
    }
  }

  private scheduleHeartbeat(): void {
    this.emitHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.emitHeartbeat();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private emitHeartbeat(): void {
    if (!this.running) {
      return;
    }
    const timestamp = new Date().toISOString();
    this.lastHeartbeatAt = timestamp;
    this.emit("heartbeat", { timestamp });
  }

  private async pollLoop(signal: AbortSignal): Promise<void> {
    let backoffMs = 1_000;

    while (this.running && !signal.aborted) {
      try {
        const updates = await this.fetchUpdates(signal);
        backoffMs = 1_000;

        for (const update of updates) {
          this.updateOffset = update.update_id + 1;
          await this.handleUpdate(update);
        }
      } catch (error) {
        if (!this.running || signal.aborted) {
          break;
        }

        const axiosError = error as AxiosError;
        const isAbort = axiosError?.code === "ERR_CANCELED" || signal.aborted;

        if (isAbort) {
          break;
        }

        this.emit("log", {
          level: "warn",
          message: "Telegram poll failed; backing off",
          details: {
            error: axiosError?.message ?? error,
            backoffMs,
          },
        });

        await this.delay(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, 60_000);
      }
    }
  }

  private async fetchUpdates(signal: AbortSignal): Promise<TelegramUpdate[]> {
    const params = {
      timeout: Math.floor(this.pollingTimeoutMs / 1000),
      allowed_updates: ["message", "callback_query"],
      offset: this.updateOffset,
    };

    const response = await this.api.get<{ ok: boolean; result: TelegramUpdate[] }>(
      "getUpdates",
      {
        params,
        signal,
      }
    );

    if (!response.data?.ok || !Array.isArray(response.data.result)) {
      return [];
    }

    return response.data.result;
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (!this.running) {
      return;
    }

    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }

    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
    }
  }

  private async handleMessage(message: TelegramMessage): Promise<void> {
    const from = message.from;
    if (!from || !this.isAllowedUser(from.id)) {
      return;
    }

    const text = (message.text ?? "").trim();
    if (!text) {
      await this.sendMessage(message.chat.id, "I only understand text ideas right now.");
      return;
    }

    if (text.startsWith("/start")) {
      await this.sendMessage(
        message.chat.id,
        "Send me a devotional story idea. I'll craft a preview and wait for your approval before publishing."
      );
      return;
    }

    const normalized = this.normaliseIdeaText(text);
    if (!normalized.topic) {
      await this.sendMessage(
        message.chat.id,
        "Please include a topic after /newidea or just send the idea directly."
      );
      return;
    }

    await this.cancelExistingRunsForChat(message.chat.id);

    const run = this.runStore.createRun(
      {
        topic: normalized.topic,
        chatId: message.chat.id,
        messageId: message.message_id,
        lengthPreset: normalized.lengthPreset,
        publish: false,
        metadata: {
          sourceMessageId: message.message_id,
          via: "telegram",
        },
      },
      undefined
    );

    const statusMessage = await this.sendMessage(
      message.chat.id,
      this.buildStatusMessage(run),
      {
        parse_mode: "HTML",
      }
    );

    this.runStore.updateRunStatus(run.runId, {
      status: run.status,
      messageId: statusMessage.message_id,
      metadata: {
        ...(run.metadata ?? {}),
        acknowledgedAt: new Date().toISOString(),
      },
    });

    void this.processRun({
      runId: run.runId,
      topic: run.topic,
      chatId: message.chat.id,
      lengthPreset: normalized.lengthPreset,
      sourceMessageId: message.message_id,
    });
  }

  private async handleCallback(callback: TelegramCallbackQuery): Promise<void> {
    const from = callback.from;
    if (!from || !this.isAllowedUser(from.id)) {
      await this.answerCallback(callback.id, {
        text: "Unauthorized",
        show_alert: true,
      });
      return;
    }

    const data = callback.data ?? "";
    const action = this.resolveCallbackAction(data);

    if (!action) {
      await this.answerCallback(callback.id, {
        text: "Unknown action",
        show_alert: true,
      });
      return;
    }

    const chatId = callback.message?.chat.id;

    await this.answerCallback(callback.id, {
      text: "Processing...",
    });

    void (async () => {
      try {
        await this.handleApprovalAction(action.action, action.runId, action.approvalToken);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Action failed";
        this.emit("log", {
          level: "warn",
          message: "Approval action failed",
          details: {
            runId: action.runId,
            action: action.action,
            error: message,
          },
        });
        if (chatId) {
          await this.sendMessage(chatId, `⚠️ ${message}`);
        }
      }
    })();
  }

  private async cancelExistingRunsForChat(chatId: number): Promise<void> {
    const runs = this.runStore.listByChat(chatId);
    if (runs.length === 0) {
      return;
    }

    for (const run of runs) {
      if (!this.cancellableStatuses.has(run.status)) {
        continue;
      }

      this.revokeCallbacks(run.runId);
      const cancelledAt = new Date().toISOString();

      this.runStore.updateRunStatus(run.runId, {
        status: "cancelled",
        lastError: "Cancelled because a newer idea arrived.",
        approvalToken: randomUUID(),
        cancelledAt,
      });

      await this.updateRunMessage(run.runId);
    }
  }

  private async processRun(options: ProcessRunOptions): Promise<void> {
    if (this.activeRuns.has(options.runId)) {
      return;
    }

    this.activeRuns.add(options.runId);

    this.emit("log", {
      level: "info",
      message: `Processing Telegram idea run ${options.runId}`,
      details: {
        topic: options.topic,
        lengthPreset: options.lengthPreset,
      },
    });

    try {
      const startedAt = new Date().toISOString();

      this.runStore.updateRunStatus(options.runId, {
        status: "running",
        lastError: null,
        stageEvents: [],
        metadata: {
          processingStartedAt: startedAt,
          sourceMessageId: options.sourceMessageId,
        },
      });

      await this.updateRunMessage(options.runId);

      const crew = this.createArticleCrew(options.lengthPreset);
      const events: ProgressUpdate[] = [];

      const reporter = (update: ProgressUpdate) => {
        events.push(update);
        const stageEvent = this.progressUpdateToStageEvent(update);
        if (stageEvent) {
          this.runStore.appendStageEvent(options.runId, stageEvent);
          void this.updateRunMessage(options.runId);
        }

        if (update.stage === "seo" && update.status === "started") {
          this.ensureStrapiWarmup(options.runId);
        }
      };

      const { payload } = await crew.run(options.topic, reporter, {
        publish: false,
        runId: options.runId,
        lengthPreset: options.lengthPreset,
      });

      const approvalToken = randomUUID();
      const approvalRequestedAt = new Date().toISOString();

      this.runStore.updateRunStatus(options.runId, {
        status: "awaiting_approval",
        payload,
        strapiSlug: payload.data.slug,
        lastError: null,
        approvalToken,
        metadata: {
          events,
          processingStartedAt: startedAt,
          processingCompletedAt: approvalRequestedAt,
          lengthPreset: options.lengthPreset,
        },
        approvalRequestedAt,
      });

      this.ensureStrapiWarmup(options.runId);

      this.revokeCallbacks(options.runId);
      await this.updateRunMessage(options.runId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      this.runStore.updateRunStatus(options.runId, {
        status: "failed",
        lastError: message,
      });
      await this.updateRunMessage(options.runId);
      await this.sendMessage(
        options.chatId,
        `Generation failed: ${message}. Try again later or request a regeneration.`
      );
      this.emit("log", {
        level: "error",
        message: `Run ${options.runId} failed`,
        details: error,
      });
    } finally {
      this.activeRuns.delete(options.runId);
    }
  }

  private async publishRun(run: TelegramRunRecord): Promise<TelegramRunRecord> {
    if (run.status !== "awaiting_approval") {
      throw new Error("Run is not awaiting approval");
    }

    this.revokeCallbacks(run.runId);
    if (!run.payload) {
      throw new Error("Run payload is missing");
    }

    const publishStartedAt = new Date().toISOString();
    await this.appendPublishStageEvent(run.runId, "started", "Preparing publish request", undefined, publishStartedAt);

    const publishingRun = this.runStore.updateRunStatus(run.runId, {
      status: "publishing",
      metadata: {
        publishingStartedAt: publishStartedAt,
      },
      approvalToken: randomUUID(),
    });

    await this.updateRunMessage(run.runId);

    const approvedAt = publishingRun?.approvedAt ?? run.approvedAt ?? publishStartedAt;
    const payloadWithTimestamp = this.applyPublishTimestamp(
      (publishingRun?.payload ?? run.payload) as PageArticleCreatePayload,
      approvedAt
    );

    try {
      const backupSaved = await this.saveApprovedPayload(run, payloadWithTimestamp);
      await this.appendPublishStageEvent(
        run.runId,
        backupSaved ? "completed" : "error",
        backupSaved ? "Manual publish backup saved" : "Manual publish backup failed"
      );

      await this.appendPublishStageEvent(run.runId, "started", "Checking Strapi availability");
      await this.waitForStrapiAvailability(run.runId);
      await this.appendPublishStageEvent(run.runId, "completed", "Strapi is reachable");

      await this.appendPublishStageEvent(run.runId, "started", "Publishing to Strapi");

      const response = await this.publishWithRetry(payloadWithTimestamp, run.runId);
      const articleId = (response as any)?.data?.id ?? null;
      const publishedAt = new Date().toISOString();

      await this.appendPublishStageEvent(run.runId, "completed", "Publish succeeded", {
        articleId,
      }, publishedAt);

      const updated = this.runStore.updateRunStatus(run.runId, {
        status: "published",
        payload: payloadWithTimestamp,
        strapiArticleId: articleId,
        strapiSlug:
          payloadWithTimestamp?.data?.slug ?? publishingRun?.strapiSlug ?? run.strapiSlug ?? null,
        lastError: null,
        metadata: {
          publishedAt,
        },
      });

      await this.updateRunMessage(run.runId);

      return updated ?? run;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Publish failed";
      const failedAt = new Date().toISOString();

      await this.appendPublishStageEvent(run.runId, "error", message, undefined, failedAt);

      const updated = this.runStore.updateRunStatus(run.runId, {
        status: "failed",
        lastError: message,
      });
      await this.updateRunMessage(run.runId);
      throw error;
    }
  }

  private async publishWithRetry(
    payload: PageArticleCreatePayload,
    runId: string
  ): Promise<unknown> {
    const maxAttempts = 3;
    const baseDelayMs = 30_000;
    let attempt = 0;
    let lastError: unknown;

    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        return await this.strapiPublisher(payload);
      } catch (error) {
        lastError = error;
        const strapiUnavailable =
          error instanceof Error && /Failed to create Strapi article/i.test(error.message);

        if (!strapiUnavailable) {
          throw error;
        }

        if (attempt >= maxAttempts) {
          break;
        }

        const waitMs = baseDelayMs * attempt;
        this.emit("log", {
          level: "warn",
          message: "Strapi publish failed; retrying",
          details: {
            runId,
            attempt,
            waitMs,
          },
        });

        await sleep(waitMs);
      }
    }

    throw lastError ?? new Error("Failed to create Strapi article");
  }

  private async rejectRun(run: TelegramRunRecord): Promise<TelegramRunRecord> {
    if (run.status !== "awaiting_approval") {
      throw new Error("Run is not awaiting approval");
    }

    this.revokeCallbacks(run.runId);

    const updated = this.runStore.updateRunStatus(run.runId, {
      status: "rejected",
      approvalToken: randomUUID(),
      metadata: {
        rejectedAt: new Date().toISOString(),
      },
    });

    await this.updateRunMessage(run.runId);

    return updated ?? run;
  }

  private async regenerateRun(run: TelegramRunRecord): Promise<TelegramRunRecord> {
    if (run.status !== "awaiting_approval") {
      throw new Error("Run is not awaiting approval");
    }

    this.revokeCallbacks(run.runId);

    const updated = this.runStore.updateRunStatus(run.runId, {
      status: "retry_requested",
      metadata: {
        retryRequestedAt: new Date().toISOString(),
      },
      stageEvents: [],
      approvalToken: randomUUID(),
    });

    await this.updateRunMessage(run.runId);

    void this.processRun({
      runId: run.runId,
      topic: run.topic,
      chatId: run.chatId,
      lengthPreset: run.lengthPreset,
    });

    return updated ?? run;
  }

  private async updateRunMessage(runId: string): Promise<void> {
    const run = this.runStore.getRun(runId);
    if (!run) {
      return;
    }

    const replyMarkup =
      run.status === "awaiting_approval" ? this.buildApprovalKeyboard(run) : null;
    const text = this.buildStatusMessage(run);
    const options: Record<string, unknown> = {
      parse_mode: "HTML",
    };

    if (replyMarkup) {
      options.reply_markup = replyMarkup;
    }

    const previousMessageId = run.messageId ?? null;
    const sent = await this.sendMessage(run.chatId, text, options);

    this.runStore.updateRunStatus(run.runId, {
      status: run.status,
      messageId: sent.message_id,
    });

    if (previousMessageId && previousMessageId !== sent.message_id) {
      await this.deleteMessage(run.chatId, previousMessageId);
    }
  }

  private buildApprovalKeyboard(run: TelegramRunRecord): InlineKeyboardMarkup | null {
    if (!run.approvalToken) {
      return null;
    }

    this.revokeCallbacks(run.runId);

    const approve = this.registerCallback(run.runId, run.approvalToken, "approve");
    const reject = this.registerCallback(run.runId, run.approvalToken, "reject");
    const regen = this.registerCallback(run.runId, run.approvalToken, "regen");

    const rows: InlineKeyboardButton[][] = [];
    const previewUrl = this.buildPreviewUrl(run);
    if (previewUrl) {
      rows.push([{ text: "Preview 📄", url: previewUrl }]);
    }

    rows.push([
      { text: "Approve ✅", callback_data: approve },
      { text: "Regenerate 🔁", callback_data: regen },
    ]);
    rows.push([{ text: "Reject ❌", callback_data: reject }]);

    return {
      inline_keyboard: rows,
    };
  }

  private buildStatusMessage(run: TelegramRunRecord): string {
    const payload = run.payload as PageArticleCreatePayload | undefined;
    const title = payload?.data?.title ?? run.topic;

    const lines: string[] = [];
    lines.push(`<b>${this.escapeHtml(title)}</b>`);

    const statusLine = this.describeRunStatus(run);
    if (statusLine) {
      lines.push(statusLine);
    }

    lines.push(`Length: ${this.describeLengthPreset(run.lengthPreset)}`);

    const stageSection = this.buildStageSection(run);
    if (stageSection) {
      lines.push("", stageSection);
    }

    if (run.status === "awaiting_approval" && payload) {
      const previewSection = this.buildPreviewSection(payload);
      if (previewSection.length > 0) {
        lines.push("", ...previewSection);
      }
      lines.push("", "<i>Approve to publish, regenerate, or reject.</i>");
    }

    if (run.status === "published") {
      const articleUrl = this.buildArticleUrl(run);
      if (articleUrl) {
        lines.push("", `<a href="${this.escapeHtml(articleUrl)}">View article</a>`);
      } else if (run.strapiSlug) {
        lines.push("", `Slug: ${this.escapeHtml(run.strapiSlug)}`);
      }
    }

    if (run.status === "failed" && run.lastError) {
      lines.push("", `❌ ${this.escapeHtml(run.lastError)}`);
    }

    if (run.status === "cancelled" && run.lastError) {
      lines.push("", `⚠️ ${this.escapeHtml(run.lastError)}`);
    }

    const lastStageUpdate = this.getLatestStageTimestamp(run);
    const lastUpdate = lastStageUpdate ?? run.updatedAt;
    if (lastUpdate) {
      const formatted = this.formatTimestamp(lastUpdate);
      if (formatted) {
        lines.push("", `<i>Last update ${this.escapeHtml(formatted)}</i>`);
      }
    }

    return lines.join("\n").replace(/\n{3,}/g, "\n\n");
  }

  private describeRunStatus(run: TelegramRunRecord): string {
    const icon = RUN_STATUS_ICONS[run.status] ?? "ℹ️";

    switch (run.status) {
      case "queued":
        return `${icon} Waiting in queue`;
      case "running":
        return `${icon} Draft in progress`;
      case "awaiting_approval":
        return `${icon} Awaiting your approval`;
      case "publishing":
        return `${icon} Publishing to Strapi`;
      case "published":
        return `${icon} Published to Strapi`;
      case "retry_requested":
        return `${icon} Regeneration requested`;
      case "rejected":
        return `${icon} Rejected`;
      case "failed":
        return `${icon} Failed`;
      case "cancelled":
        return `${icon} Cancelled`;
      case "stopped":
        return `${icon} Stopped`;
      case "approved":
        return `${icon} Approved`; // rarely used but covered
      default:
        return `${icon} ${this.escapeHtml(run.status)}`;
    }
  }

  private describeLengthPreset(preset: LengthPreset): string {
    switch (preset) {
      case "short":
        return "Short";
      case "medium":
        return "Medium";
      case "detailed":
        return "Detailed";
      default:
        return preset;
    }
  }

  private buildStageSection(run: TelegramRunRecord): string {
    const parts: string[] = ["<b>Stage progress</b>"];

    for (const stage of STAGE_ORDER) {
      parts.push(this.describeStage(run, stage));
    }

    return parts.join("\n");
  }

  private describeStage(run: TelegramRunRecord, stage: TelegramRunStage): string {
    const events = Array.isArray(run.stageEvents)
      ? run.stageEvents.filter((event) => event.stage === stage)
      : [];

    const latest = events.length > 0 ? events[events.length - 1] : null;

    let state: "pending" | "started" | "completed" | "error" = "pending";

    if (latest) {
      state = latest.status;
    }

    const icon = STAGE_STATUS_ICONS[state];
    const label = STAGE_LABELS[stage];
    const time = latest?.timestamp ? this.formatTimestamp(latest.timestamp) : null;
    const statusCopy: Record<"pending" | "started" | "completed" | "error", string> = {
      pending: "Pending",
      started: "In progress",
      completed: "Completed",
      error: "Error",
    };

    let line = `- ${label}: ${icon} ${statusCopy[state]}`;
    if (time) {
      line += ` @ ${this.escapeHtml(time)}`;
    }

    if (latest?.message && state === "error") {
      line += ` · ${this.escapeHtml(latest.message)}`;
    }

    return line;
  }

  private buildPreviewSection(payload: PageArticleCreatePayload): string[] {
    const lines: string[] = ["<b>Preview</b>"];
    const readingTime = payload.data.readingTime ?? 0;
    lines.push(`<i>${readingTime} minute read</i>`);

    if (payload.data.description) {
      lines.push(this.escapeHtml(payload.data.description));
    }

    const snippet = this.buildContentSnippet(payload);
    if (snippet) {
      lines.push(this.escapeHtml(snippet));
    }

    return lines;
  }

  private getLatestStageTimestamp(run: TelegramRunRecord): string | null {
    if (!Array.isArray(run.stageEvents) || run.stageEvents.length === 0) {
      return null;
    }

    const latest = run.stageEvents[run.stageEvents.length - 1];
    return latest?.timestamp ?? null;
  }

  private formatTimestamp(timestamp: string): string | null {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) {
      return null;
    }

    return date.toLocaleString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    });
  }

  private progressUpdateToStageEvent(update: ProgressUpdate): TelegramRunStageEvent | null {
    const stageMap: Record<string, TelegramRunStage> = {
      planner: "planner",
      writer: "writer",
      qa: "qa",
      seo: "seo",
      strapi: "publish",
    };

    const stage = stageMap[update.stage];
    if (!stage) {
      return null;
    }

    return {
      stage,
      status: update.status,
      message: update.message,
      data: update.data,
      timestamp: new Date().toISOString(),
    };
  }

  private applyPublishTimestamp(
    payload: PageArticleCreatePayload,
    publishTimestamp: string
  ): PageArticleCreatePayload {
    const next: PageArticleCreatePayload = {
      data: {
        ...payload.data,
        publishDate: publishTimestamp,
      },
    };

    return next;
  }

  private buildArticleUrl(run: TelegramRunRecord): string | null {
    if (!this.articleBaseUrl || !run.strapiSlug) {
      return null;
    }

    const base = this.articleBaseUrl.replace(/\/$/, "");
    return `${base}/${run.strapiSlug}`;
  }

  private buildPreviewUrl(run: TelegramRunRecord): string | null {
    if (!this.previewBaseUrl || !run.approvalToken) {
      return null;
    }

    const base = this.previewBaseUrl.replace(/\/$/, "");
    return `${base}/api/telegram/runs/${run.runId}/preview?token=${encodeURIComponent(
      run.approvalToken
    )}`;
  }

  private async appendPublishStageEvent(
    runId: string,
    status: "started" | "completed" | "error",
    message?: string,
    data?: Record<string, unknown>,
    timestamp?: string
  ): Promise<void> {
    const event: TelegramRunStageEvent = {
      stage: "publish",
      status,
      timestamp: timestamp ?? new Date().toISOString(),
    };

    if (message) {
      event.message = message;
    }

    if (data) {
      event.data = data;
    }

    this.runStore.appendStageEvent(runId, event);
    await this.updateRunMessage(runId);
  }

  private async saveApprovedPayload(
    run: TelegramRunRecord,
    payload: PageArticleCreatePayload
  ): Promise<boolean> {
    try {
      await fs.mkdir(this.approvedPayloadDir, { recursive: true });

      const payloadPath = join(this.approvedPayloadDir, `${run.runId}.payload.json`);
      await fs.writeFile(payloadPath, JSON.stringify(payload, null, 2), "utf8");

      const baseUrl = (process.env.STRAPI_BASE_URL ?? "https://your-strapi.example.com").replace(/\/$/, "");
      const token = (process.env.STRAPI_TOKEN ?? "<YOUR_STRAPI_TOKEN>").trim() || "<YOUR_STRAPI_TOKEN>";

      const scriptPath = join(this.approvedPayloadDir, `${run.runId}.curl.sh`);
      const script = String.raw`#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PAYLOAD_FILE="$SCRIPT_DIR/${run.runId}.payload.json"

curl -X POST \
  "${baseUrl}/api/pages-articles" \
  -H "Authorization: Bearer ${token}" \
  -H "Content-Type: application/json" \
  --data-binary @"$PAYLOAD_FILE"

# Windows PowerShell equivalent:
# $payloadPath = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "${run.runId}.payload.json"
# Invoke-RestMethod -Method Post -Uri "${baseUrl}/api/pages-articles" -Headers @{ Authorization = "Bearer ${token}"; "Content-Type" = "application/json" } -InFile $payloadPath
`;

      await fs.writeFile(scriptPath, script, "utf8");
      try {
        await fs.chmod(scriptPath, 0o755);
      } catch {
        // ignore chmod errors on platforms that do not support it
      }

      this.emit("log", {
        level: "info",
        message: "Manual publish backup saved",
        details: {
          runId: run.runId,
          payloadPath,
          scriptPath,
        },
      });

      return true;
    } catch (error) {
      this.emit("log", {
        level: "warn",
        message: "Failed to persist manual publish backup",
        details: {
          runId: run.runId,
          error,
        },
      });
      return false;
    }
  }

  private async waitForStrapiAvailability(runId: string): Promise<void> {
    const warmup = this.strapiWarmupPromises.get(runId);
    if (warmup) {
      try {
        await warmup;
      } catch {
        // ignore warm-up errors; availability loop will handle retries
      }
    }

    const maxAttempts = 10;
    const waitMs = 30_000;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.strapiHealthCheck();
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error ?? "Unknown error");

        if (attempt >= maxAttempts) {
          throw new Error(`Strapi is not reachable: ${message}`);
        }

        this.emit("log", {
          level: "warn",
          message: "Strapi unavailable; retrying",
          details: {
            runId,
            attempt,
            waitMs,
            error: message,
          },
        });

        await this.appendPublishStageEvent(
          runId,
          "started",
          `Strapi unavailable, retrying in ${Math.round(waitMs / 1000)}s (attempt ${attempt}/${maxAttempts})`
        );

        await sleep(waitMs);
      }
    }
  }

  private resolveCallbackAction(data: string): RegisteredCallback | null {
    if (!data.startsWith("cb|")) {
      return null;
    }

    const id = data.slice(3);
    const record = this.callbackActions.get(id);

    if (!record) {
      return null;
    }

    return record;
  }

  private registerCallback(
    runId: string,
    approvalToken: string,
    action: ApprovalAction
  ): string {
    const id = randomUUID().replace(/-/g, "").slice(0, 24);
    const record: RegisteredCallback = {
      id,
      runId,
      approvalToken,
      action,
      createdAt: Date.now(),
    };

    this.callbackActions.set(id, record);

    if (!this.runCallbacks.has(runId)) {
      this.runCallbacks.set(runId, new Set());
    }

    this.runCallbacks.get(runId)!.add(id);
    this.pruneCallbacks();
    return `cb|${id}`;
  }

  private revokeCallbacks(runId: string): void {
    const ids = this.runCallbacks.get(runId);
    if (!ids) {
      return;
    }
    for (const id of ids) {
      this.callbackActions.delete(id);
    }
    this.runCallbacks.delete(runId);
  }

  private pruneCallbacks(): void {
    if (this.callbackActions.size <= 200) {
      return;
    }

    const cutoff = Date.now() - 24 * 60 * 60 * 1000;

    for (const [id, record] of this.callbackActions.entries()) {
      if (record.createdAt < cutoff) {
        this.callbackActions.delete(id);
        const set = this.runCallbacks.get(record.runId);
        set?.delete(id);
        if (set && set.size === 0) {
          this.runCallbacks.delete(record.runId);
        }
      }
    }
  }

  private async sendMessage(
    chatId: number,
    text: string,
    options: Record<string, unknown> = {}
  ): Promise<TelegramSendMessageResponse> {
    const response = await this.api.post<{ ok: boolean; result: TelegramSendMessageResponse }>(
      "sendMessage",
      {
        chat_id: chatId,
        text,
        ...options,
      }
    );

    if (!response.data?.ok || !response.data.result) {
      throw new Error("Failed to send Telegram message");
    }

    return response.data.result;
  }

  private async deleteMessage(chatId: number, messageId: number): Promise<void> {
    try {
      await this.api.post("deleteMessage", {
        chat_id: chatId,
        message_id: messageId,
      });
    } catch (error) {
      this.emit("log", {
        level: "warn",
        message: "Failed to delete Telegram message",
        details: error,
      });
    }
  }

  private async answerCallback(
    callbackId: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.api.post("answerCallbackQuery", {
        callback_query_id: callbackId,
        ...payload,
      });
    } catch (error) {
      this.emit("log", {
        level: "warn",
        message: "Failed to answer callback query",
        details: error,
      });
    }
  }

  private normaliseIdeaText(text: string): { topic: string; lengthPreset: LengthPreset } {
    let working = text.trim();

    if (working.toLowerCase().startsWith("/newidea")) {
      working = working.replace(/^\/newidea\s*/i, "");
    }

    const tokens = working.split(/\s+/);
    let preset: LengthPreset = DEFAULT_LENGTH_PRESET;
    const filtered: string[] = [];

    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (lower === "#short") {
        preset = "short";
        continue;
      }
      if (lower === "#medium") {
        preset = "medium";
        continue;
      }
      if (lower === "#detailed") {
        preset = "detailed";
        continue;
      }
      filtered.push(token);
    }

    const normalizedTopic = filtered.join(" ").trim();

    return {
      topic: normalizedTopic,
      lengthPreset: preset,
    };
  }

  private isAllowedUser(userId: number): boolean {
    return String(userId) === this.allowedUserId;
  }

  private async delay(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0) {
      return;
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        resolve();
      }, ms);

      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };

      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  private buildContentSnippet(payload: PageArticleCreatePayload): string {
    const blocks = Array.isArray(payload.data.content) ? payload.data.content : [];
    const paragraphs = blocks
      .filter((block: any) => block?.__component === "story.paragraph" && typeof block.text === "string")
      .slice(0, 3)
      .map((block: any) => (block.text as string).trim())
      .filter(Boolean);

    const merged = paragraphs.join("\n\n");
    if (merged.length <= 600) {
      return merged;
    }
    return `${merged.slice(0, 600)}...`;
  }

  private escapeHtml(input: string): string {
    return input
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  private ensureStrapiWarmup(runId: string): void {
    if (this.strapiWarmupPromises.has(runId)) {
      return;
    }

    const warmupPromise = (async () => {
      this.emit("log", {
        level: "info",
        message: "Initiating Strapi warm-up",
        details: { runId },
      });

      try {
        await this.strapiHealthCheck();
        this.emit("log", {
          level: "info",
          message: "Strapi warm-up completed",
          details: { runId },
        });
      } catch (error) {
        this.emit("log", {
          level: "warn",
          message: "Strapi warm-up failed",
          details: { runId, error },
        });
      }
    })();

    void warmupPromise.finally(() => {
      this.strapiWarmupPromises.delete(runId);
    });

    this.strapiWarmupPromises.set(runId, warmupPromise);
  }
}
