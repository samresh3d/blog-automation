import { existsSync, mkdirSync, readFileSync } from "fs";
import { promises as fs } from "fs";
import { dirname } from "path";
import { randomUUID } from "crypto";

import {
  TelegramRunRecord,
  TelegramRunStageEvent,
  TelegramRunStatus,
  TelegramRunStoreSnapshot,
} from "./types";
import { LengthPreset } from "../types/LengthPreset";

export interface CreateRunInput {
  topic: string;
  chatId: number;
  messageId?: number;
  lengthPreset: LengthPreset;
  publish: boolean;
  approvalToken?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateRunStatusInput {
  status: TelegramRunStatus;
  payload?: Record<string, unknown>;
  strapiArticleId?: number | null;
  strapiSlug?: string | null;
  lastError?: string | null;
  metadata?: Record<string, unknown>;
  approvalToken?: string;
  messageId?: number;
  stageEvents?: TelegramRunStageEvent[];
  approvalRequestedAt?: string | null;
  approvedAt?: string | null;
  cancelledAt?: string | null;
}

export interface RunStoreSummary {
  queueSize: number;
  awaitingApproval: number;
  totalRuns: number;
}

export class TelegramRunStore {
  private readonly filePath: string;
  private readonly backupPath: string;
  private readonly runs = new Map<string, TelegramRunRecord>();
  private lastPersistedAt: string | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
    this.backupPath = `${filePath}.bak`;

    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true });

    this.loadFromDisk();
  }

  createRun(input: CreateRunInput, runId?: string): TelegramRunRecord {
    const id = runId ?? randomUUID();
    const now = new Date().toISOString();

    const record: TelegramRunRecord = {
      runId: id,
      topic: input.topic,
      chatId: input.chatId,
      messageId: input.messageId,
      status: "queued",
      approvalToken: input.approvalToken ?? randomUUID(),
      publish: input.publish,
      lengthPreset: input.lengthPreset,
      payload: undefined,
      strapiArticleId: null,
      strapiSlug: null,
      lastError: null,
      stageEvents: [],
      approvalRequestedAt: null,
      approvedAt: null,
      cancelledAt: null,
      metadata: input.metadata,
      createdAt: now,
      updatedAt: now,
    };

    this.runs.set(id, record);
    this.schedulePersist();
    return record;
  }

  updateRunStatus(runId: string, update: UpdateRunStatusInput): TelegramRunRecord | null {
    const existing = this.runs.get(runId);
    if (!existing) {
      return null;
    }

    const metadata = update.metadata
      ? { ...(existing.metadata ?? {}), ...update.metadata }
      : existing.metadata;

    const updated: TelegramRunRecord = {
      ...existing,
      status: update.status,
      payload: update.payload ?? existing.payload,
      strapiArticleId: update.strapiArticleId ?? existing.strapiArticleId,
      strapiSlug: update.strapiSlug ?? existing.strapiSlug,
      lastError:
        update.lastError !== undefined ? update.lastError : existing.lastError ?? null,
      metadata,
      approvalToken: update.approvalToken ?? existing.approvalToken,
      messageId: update.messageId ?? existing.messageId,
      stageEvents: update.stageEvents ?? existing.stageEvents,
      approvalRequestedAt:
        update.approvalRequestedAt !== undefined
          ? update.approvalRequestedAt
          : existing.approvalRequestedAt ?? null,
      approvedAt:
        update.approvedAt !== undefined
          ? update.approvedAt
          : existing.approvedAt ?? null,
      cancelledAt:
        update.cancelledAt !== undefined
          ? update.cancelledAt
          : existing.cancelledAt ?? null,
      updatedAt: new Date().toISOString(),
    };

    this.runs.set(runId, updated);
    this.schedulePersist();
    return updated;
  }

  getRun(runId: string): TelegramRunRecord | null {
    return this.runs.get(runId) ?? null;
  }

  listRecent(limit = 20): TelegramRunRecord[] {
    return Array.from(this.runs.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  deleteRun(runId: string): boolean {
    const removed = this.runs.delete(runId);
    if (removed) {
      this.schedulePersist();
    }
    return removed;
  }

  getSummary(): RunStoreSummary {
    let queueSize = 0;
    let awaitingApproval = 0;

    for (const run of this.runs.values()) {
      if (
        run.status === "queued" ||
        run.status === "running" ||
        run.status === "retry_requested" ||
        run.status === "publishing"
      ) {
        queueSize += 1;
      }
      if (run.status === "awaiting_approval") {
        awaitingApproval += 1;
      }
    }

    return {
      queueSize,
      awaitingApproval,
      totalRuns: this.runs.size,
    };
  }

  getLastPersistedAt(): string | null {
    return this.lastPersistedAt;
  }

  async waitForIdle(): Promise<void> {
    await this.persistChain;
  }

  listByChat(chatId: number): TelegramRunRecord[] {
    return Array.from(this.runs.values()).filter((run) => run.chatId === chatId);
  }

  appendStageEvent(runId: string, event: TelegramRunStageEvent): TelegramRunRecord | null {
    const run = this.runs.get(runId);
    if (!run) {
      return null;
    }

    const stageEvents = [...(run.stageEvents ?? []), event];
    return this.updateRunStatus(runId, {
      status: run.status,
      stageEvents,
      metadata: {
        ...(run.metadata ?? {}),
      },
    });
  }

  private loadFromDisk(): void {
    if (!existsSync(this.filePath)) {
      return;
    }

    try {
      const raw = readFileSync(this.filePath, "utf8");
      const snapshot = JSON.parse(raw) as TelegramRunStoreSnapshot;
      if (!snapshot || !Array.isArray(snapshot.runs)) {
        console.warn("[TelegramRunStore] Ignoring malformed snapshot on load");
        return;
      }

      this.runs.clear();
      for (const run of snapshot.runs) {
        if (!run?.runId) {
          continue;
        }
        this.runs.set(run.runId, run);
      }
      this.lastPersistedAt = snapshot.savedAt ?? null;
    } catch (error) {
      console.error("[TelegramRunStore] Failed to load snapshot", error);
    }
  }

  private schedulePersist(): void {
    this.persistChain = this.persistChain.then(() => this.persist()).catch((error) => {
      console.error("[TelegramRunStore] Failed to persist snapshot", error);
    });
  }

  private async persist(): Promise<void> {
    const now = new Date().toISOString();
    const snapshot: TelegramRunStoreSnapshot = {
      version: 1,
      savedAt: now,
      runs: Array.from(this.runs.values()).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      ),
    };

    const payload = JSON.stringify(snapshot, null, 2);
    const tempPath = `${this.filePath}.tmp`;

    await fs.writeFile(tempPath, payload, "utf8");

    if (existsSync(this.filePath)) {
      try {
        await fs.copyFile(this.filePath, this.backupPath);
      } catch (backupError) {
        console.warn("[TelegramRunStore] Failed to create backup", backupError);
      }
    }

    await fs.rename(tempPath, this.filePath);
    this.lastPersistedAt = now;
  }
}
