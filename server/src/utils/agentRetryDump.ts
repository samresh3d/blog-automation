import { promises as fs } from "fs";
import { join, resolve } from "path";
import { createHash } from "crypto";

export interface RetryDumpContext {
  runId?: string;
  topic?: string;
}

const DEFAULT_DIR = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "data",
  "agent-dumps"
);

function sanitizeSegment(value: string, fallbackLength = 64): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  if (cleaned.length === 0) {
    return createHash("sha1").update(value).digest("hex").slice(0, 8);
  }

  return cleaned.slice(0, fallbackLength);
}

function sanitizeRunId(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "");
  if (cleaned.length === 0) {
    return createHash("sha1").update(value).digest("hex").slice(0, 8);
  }
  return cleaned.slice(0, 64);
}

function getBaseDir(): string {
  return process.env.AGENT_RETRY_DUMP_DIR
    ? resolve(process.env.AGENT_RETRY_DUMP_DIR)
    : DEFAULT_DIR;
}

function buildFilePath(
  stage: string,
  attempt: number,
  context: RetryDumpContext,
  kind: string,
  extension: string
): string {
  const baseDir = getBaseDir();

  const timestamp = new Date().toISOString().replace(/[.:]/g, "-");
  const attemptLabel = `attempt-${attempt + 1}`;
  const runLabel = context.runId ? sanitizeRunId(context.runId) : null;
  const topicLabel = context.topic ? sanitizeSegment(context.topic, 48) : null;
  const hashLabel = createHash("sha1")
    .update(
      `${context.runId ?? ""}|${context.topic ?? ""}|${stage}|${attempt}|${kind}`
    )
    .digest("hex")
    .slice(0, 8);

  const parts: string[] = [timestamp, stage, attemptLabel, kind];
  if (runLabel) {
    parts.push(runLabel);
  }
  if (topicLabel) {
    parts.push(topicLabel);
  }
  parts.push(hashLabel);

  const fileName = `${parts.join("_")}${extension}`;

  return join(baseDir, fileName);
}

export async function writeStageRetryDump(
  stage: string,
  attempt: number,
  raw: string,
  context: RetryDumpContext = {}
): Promise<string> {
  const filePath = buildFilePath(stage, attempt, context, "raw", ".txt");

  await fs.mkdir(getBaseDir(), { recursive: true });
  await fs.writeFile(filePath, raw, "utf8");

  return filePath;
}

export interface StageExchangeRecord {
  stage: string;
  attempt: number;
  retry: boolean;
  timestamp: string;
  runId: string | null;
  topic: string | null;
  prompt: string;
  response: string;
  durationMs: number;
}

export async function writeStageExchange(
  stage: string,
  attempt: number,
  prompt: string,
  response: string,
  retry: boolean,
  durationMs: number,
  context: RetryDumpContext = {}
): Promise<string> {
  const payload: StageExchangeRecord = {
    stage,
    attempt: attempt + 1,
    retry,
    timestamp: new Date().toISOString(),
    runId: context.runId ?? null,
    topic: context.topic ?? null,
    prompt,
    response,
    durationMs,
  };

  const filePath = buildFilePath(stage, attempt, context, "exchange", ".json");

  await fs.mkdir(getBaseDir(), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");

  return filePath;
}
