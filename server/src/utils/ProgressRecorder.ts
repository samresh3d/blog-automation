import { promises as fs } from "fs";
import { join } from "path";
import { ProgressUpdate } from "../workflow/ArticleCrew";
import { LengthPreset } from "../types/LengthPreset";

export interface RecordedStageEvent extends ProgressUpdate {
  timestamp: string;
  runId: string;
}

export interface ProgressSnapshot {
  runId: string;
  topic: string;
  publish: boolean;
  startedAt: string;
  lengthPreset?: LengthPreset;
  completedAt?: string;
  success?: boolean;
  error?: string;
  articleId?: number | null;
  slug?: string;
  published?: boolean;
  payload?: unknown;
  strapiResponse?: unknown;
  events: RecordedStageEvent[];
}

interface ProgressRecorderOptions {
  dir: string;
  runId: string;
  topic: string;
  publish: boolean;
  startedAt: string;
  lengthPreset?: LengthPreset;
}

export class ProgressRecorder {
  private readonly primaryPath: string;
  private readonly latestPath: string;
  private snapshot: ProgressSnapshot;
  private writeChain: Promise<void> = Promise.resolve();

  private constructor(options: ProgressRecorderOptions, snapshot: ProgressSnapshot) {
    this.primaryPath = join(options.dir, `${options.runId}.json`);
    this.latestPath = join(options.dir, "latest.json");
    this.snapshot = snapshot;
  }

  static async create(options: ProgressRecorderOptions): Promise<ProgressRecorder> {
    await fs.mkdir(options.dir, { recursive: true });

    const snapshot: ProgressSnapshot = {
      runId: options.runId,
      topic: options.topic,
      publish: options.publish,
      startedAt: options.startedAt,
      lengthPreset: options.lengthPreset,
      events: [],
    };

    const recorder = new ProgressRecorder(options, snapshot);
    await recorder.saveSnapshot();
    return recorder;
  }

  record(event: RecordedStageEvent): void {
    this.snapshot.events.push(event);
    this.enqueueWrite();
  }

  async finalize(data: Partial<ProgressSnapshot>): Promise<void> {
    this.snapshot = {
      ...this.snapshot,
      ...data,
      completedAt: data.completedAt ?? new Date().toISOString(),
    };
    this.enqueueWrite();
    await this.writeChain;
  }

  private enqueueWrite(): void {
    this.writeChain = this.writeChain
      .then(() => this.saveSnapshot())
      .catch((error) => {
        console.error("Failed to write progress snapshot", error);
      });
  }

  private async saveSnapshot(): Promise<void> {
    const payload = JSON.stringify(this.snapshot, null, 2);
    await this.writeFileAtomic(this.primaryPath, payload);
    await this.writeFileAtomic(this.latestPath, payload);
  }

  static async readLatest(dir: string): Promise<ProgressSnapshot | null> {
    try {
      const latestPath = join(dir, "latest.json");
      const content = await fs.readFile(latestPath, "utf8");
      return JSON.parse(content) as ProgressSnapshot;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        return null;
      }
      if (error instanceof SyntaxError) {
        console.warn("Progress snapshot incomplete or malformed, will retry.");
        return null;
      }
      throw error;
    }
  }

  private async writeFileAtomic(path: string, payload: string): Promise<void> {
    const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, payload, "utf8");

    try {
      await fs.rename(tempPath, path);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;

      if (err.code === "EEXIST" || err.code === "EPERM") {
        await fs.rm(path, { force: true }).catch(() => undefined);
        await fs.rename(tempPath, path);
        return;
      }

      if (err.code === "EXDEV") {
        await fs.copyFile(tempPath, path);
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
        return;
      }

      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
