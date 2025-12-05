import { mkdtempSync, rmSync, readFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { TelegramRunStore } from "../TelegramRunStore";
import { DEFAULT_LENGTH_PRESET } from "../../types/LengthPreset";

const createTempPath = () => {
  const dir = mkdtempSync(join(tmpdir(), "telegram-store-"));
  const filePath = join(dir, "runs.json");
  return { dir, filePath };
};

describe("TelegramRunStore", () => {
  let tempDir: string;
  let filePath: string;
  let store: TelegramRunStore;

  beforeEach(() => {
    const paths = createTempPath();
    tempDir = paths.dir;
    filePath = paths.filePath;
    store = new TelegramRunStore(filePath);
  });

  afterEach(async () => {
    await store.waitForIdle();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("creates and retrieves runs", async () => {
    const run = store.createRun({
      topic: "The Glories of Jagannath",
      chatId: 123,
      lengthPreset: DEFAULT_LENGTH_PRESET,
      publish: false,
    });

    await store.waitForIdle();

    const fetched = store.getRun(run.runId);
    expect(fetched).not.toBeNull();
    expect(fetched?.topic).toBe("The Glories of Jagannath");
    expect(fetched?.status).toBe("queued");
    expect(existsSync(filePath)).toBe(true);

    const snapshot = JSON.parse(readFileSync(filePath, "utf8"));
    expect(Array.isArray(snapshot.runs)).toBe(true);
    expect(snapshot.runs[0].runId).toBe(run.runId);
  });

  it("updates status and merges metadata", async () => {
    const run = store.createRun({
      topic: "Balabhadra's Devotion",
      chatId: 456,
      lengthPreset: "short",
      publish: false,
      metadata: { initial: true },
    });

    store.updateRunStatus(run.runId, {
      status: "running",
      metadata: { started: true },
    });

    await store.waitForIdle();

    const awaiting = store.updateRunStatus(run.runId, {
      status: "awaiting_approval",
      approvalToken: "token-123",
      metadata: { completed: true },
    });

    await store.waitForIdle();

    expect(awaiting?.status).toBe("awaiting_approval");
    expect(awaiting?.approvalToken).toBe("token-123");
    expect(awaiting?.metadata).toMatchObject({
      initial: true,
      started: true,
      completed: true,
    });
  });

  it("provides queue summary and respects deletions", async () => {
    const first = store.createRun({
      topic: "Lord Jagannath's Rath Yatra",
      chatId: 999,
      lengthPreset: "medium",
      publish: false,
    });

    const second = store.createRun({
      topic: "Mahaprasad Miracles",
      chatId: 999,
      lengthPreset: "medium",
      publish: false,
    });

    const third = store.createRun({
      topic: "Glories of Nilachala",
      chatId: 999,
      lengthPreset: "medium",
      publish: false,
    });

    store.updateRunStatus(first.runId, { status: "publishing" });
    store.updateRunStatus(second.runId, { status: "awaiting_approval" });
    store.updateRunStatus(third.runId, { status: "retry_requested" });

    await store.waitForIdle();

    const summary = store.getSummary();
    expect(summary.queueSize).toBe(2);
    expect(summary.awaitingApproval).toBe(1);
    expect(summary.totalRuns).toBe(3);

    store.deleteRun(first.runId);
    await store.waitForIdle();

    const afterDelete = store.getSummary();
    expect(afterDelete.totalRuns).toBe(2);
    expect(afterDelete.queueSize).toBe(1);
  });
});
