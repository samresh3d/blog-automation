import { LengthPreset } from "../types/LengthPreset";

export type TelegramRunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "publishing"
  | "approved"
  | "rejected"
  | "retry_requested"
  | "failed"
  | "published"
  | "stopped"
  | "cancelled";

export type TelegramRunStage = "planner" | "writer" | "qa" | "seo" | "publish";

export interface TelegramRunStageEvent {
  stage: TelegramRunStage;
  status: "started" | "completed" | "error";
  message?: string;
  data?: Record<string, unknown>;
  timestamp: string;
}

export interface TelegramRunRecord {
  runId: string;
  topic: string;
  status: TelegramRunStatus;
  chatId: number;
  messageId?: number;
  approvalToken: string;
  publish: boolean;
  lengthPreset: LengthPreset;
  payload?: Record<string, unknown>;
  strapiArticleId?: number | null;
  strapiSlug?: string | null;
  lastError?: string | null;
  stageEvents?: TelegramRunStageEvent[];
  approvalRequestedAt?: string | null;
  approvedAt?: string | null;
  cancelledAt?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TelegramRunStoreSnapshot {
  version: number;
  savedAt: string;
  runs: TelegramRunRecord[];
}

export interface TelegramBotStatus {
  running: boolean;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
  lastHeartbeatAt: string | null;
  queueSize: number;
  awaitingApproval: number;
  totalRuns: number;
}

export interface TelegramIdeaPayload {
  topic: string;
  chatId: number;
  messageId?: number;
  lengthPreset: LengthPreset;
  publish: boolean;
  metadata?: Record<string, unknown>;
}

export interface TelegramApprovalPayload {
  runId: string;
  approvalToken: string;
  action?: "approve" | "reject" | "regen";
}
