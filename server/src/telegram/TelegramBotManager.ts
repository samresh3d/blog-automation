import { TelegramRunStore } from "./TelegramRunStore";
import { TelegramService } from "./TelegramService";
import { TelegramBotStatus, TelegramRunRecord } from "./types";
import { LengthPreset } from "../types/LengthPreset";
import { ArticleCrew } from "../workflow/ArticleCrew";
import { createArticleCrew as defaultCreateArticleCrew } from "../workflow/createArticleCrew";

export type ArticleCrewFactory = (lengthPreset: LengthPreset) => ArticleCrew;

export interface TelegramBotManagerOptions {
  runStorePath: string;
  botToken?: string;
  allowedUserId?: string;
  heartbeatIntervalMs?: number;
  pollingTimeoutMs?: number;
  createArticleCrew?: ArticleCrewFactory;
}

export class TelegramBotManager {
  private static instance: TelegramBotManager | null = null;

  static initialize(options: TelegramBotManagerOptions): TelegramBotManager {
    if (!this.instance) {
      this.instance = new TelegramBotManager(options);
    }
    return this.instance;
  }

  static getInstance(): TelegramBotManager {
    if (!this.instance) {
      throw new Error("TelegramBotManager has not been initialised");
    }
    return this.instance;
  }

  private readonly runStore: TelegramRunStore;
  private readonly options: TelegramBotManagerOptions;
  private readonly crewFactory: ArticleCrewFactory;
  private service: TelegramService | null = null;
  private running = false;
  private lastStartedAt: string | null = null;
  private lastStoppedAt: string | null = null;
  private lastHeartbeatAt: string | null = null;

  private constructor(options: TelegramBotManagerOptions) {
    this.options = options;
    this.runStore = new TelegramRunStore(options.runStorePath);
    this.crewFactory = options.createArticleCrew ?? defaultCreateArticleCrew;
  }

  async start(): Promise<TelegramBotStatus> {
    if (this.running && this.service?.isRunning()) {
      return this.getStatus();
    }

    const botToken = (this.options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
    const allowedUserId = (this.options.allowedUserId ?? process.env.TELEGRAM_ALLOWED_USER_ID ?? "").trim();

    if (!botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured");
    }

    if (!allowedUserId) {
      throw new Error("TELEGRAM_ALLOWED_USER_ID is not configured");
    }

    if (!this.service) {
      this.service = this.createService(botToken, allowedUserId);
    }

    if (!this.service.isRunning()) {
      await this.service.start();
    }

    this.running = true;
    this.lastStartedAt = new Date().toISOString();
    return this.getStatus();
  }

  async stop(): Promise<TelegramBotStatus> {
    if (!this.running && !this.service?.isRunning()) {
      return this.getStatus();
    }

    if (this.service) {
      await this.service.stop();
    }

    this.running = false;
    this.lastStoppedAt = new Date().toISOString();
    return this.getStatus();
  }

  getStatus(): TelegramBotStatus {
    const summary = this.runStore.getSummary();
    return {
      running: this.running && (this.service?.isRunning() ?? false),
      lastStartedAt: this.lastStartedAt,
      lastStoppedAt: this.lastStoppedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      queueSize: summary.queueSize,
      awaitingApproval: summary.awaitingApproval,
      totalRuns: summary.totalRuns,
    };
  }

  getRunStore(): TelegramRunStore {
    return this.runStore;
  }

  listRecentRuns(limit?: number): TelegramRunRecord[] {
    return this.runStore.listRecent(limit);
  }

  async handleApprovalAction(
    action: "approve" | "reject" | "regen",
    runId: string,
    approvalToken: string
  ): Promise<TelegramRunRecord> {
    if (!runId.trim() || !approvalToken.trim()) {
      throw new Error("runId and approvalToken are required");
    }

    const run = this.runStore.getRun(runId);
    if (!run) {
      throw new Error("Run not found");
    }

    if (run.approvalToken !== approvalToken) {
      throw new Error("Invalid approval token");
    }

    if (!this.service || !this.service.isRunning()) {
      throw new Error("Telegram service is not running");
    }

    return await this.service.handleApprovalAction(action, runId, approvalToken);
  }

  private createService(botToken: string, allowedUserId: string): TelegramService {
    const service = new TelegramService({
      botToken,
      allowedUserId,
      runStore: this.runStore,
      heartbeatIntervalMs: this.options.heartbeatIntervalMs,
      pollingTimeoutMs: this.options.pollingTimeoutMs,
      createArticleCrew: this.crewFactory,
    });

    service.on("heartbeat", ({ timestamp }) => {
      this.lastHeartbeatAt = timestamp;
    });

    service.on("log", ({ level, message, details }) => {
      const prefix = "[TelegramService]";
      if (level === "error") {
        console.error(prefix, message, details ?? "");
      } else if (level === "warn") {
        console.warn(prefix, message, details ?? "");
      } else {
        console.log(prefix, message, details ?? "");
      }
    });

    service.on("fatal", ({ error }) => {
      console.error("[TelegramService] Fatal error", error);
      this.running = false;
      this.lastStoppedAt = new Date().toISOString();
    });

    return service;
  }
}
