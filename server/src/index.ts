import "dotenv/config";
import express, { Request, Response } from "express";
import cors from "cors";
import { randomUUID } from "crypto";
import { resolve } from "path";

import { StrapiClient } from "./strapi/StrapiClient";
import { ProgressUpdate } from "./workflow/ArticleCrew";
import {
  ProgressRecorder,
  RecordedStageEvent,
} from "./utils/ProgressRecorder";
import { resetRunData } from "./utils/dataCleanup";
import {
  DEFAULT_LENGTH_PRESET,
  LengthPreset,
  isLengthPreset,
} from "./types/LengthPreset";
import { TelegramBotManager } from "./telegram/TelegramBotManager";
import { TelegramApprovalPayload, TelegramRunRecord } from "./telegram/types";
import { createArticleCrew } from "./workflow/createArticleCrew";
import { PageArticleCreatePayload } from "./types/StrapiArticle";

const normalizePublishFlag = (value: unknown): boolean => {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === "true" || trimmed === "1" || trimmed === "yes") {
      return true;
    }
    if (trimmed === "false" || trimmed === "0" || trimmed === "no") {
      return false;
    }
  }

  if (typeof value === "number") {
    return value === 1;
  }

  return false;
};

const app = express();

const progressDir = resolve(__dirname, "..", "..", "data", "progress");
const telegramRunsPath = resolve(
  __dirname,
  "..",
  "..",
  "data",
  "telegram",
  "runs.json"
);

const telegramBotManager = TelegramBotManager.initialize({
  runStorePath: telegramRunsPath,
});

const CONTROL_SECRET_HEADER = "x-control-secret";

const isLocalRequest = (req: Request): boolean => {
  const remoteAddress = req.ip ?? "";
  if (!remoteAddress) {
    return false;
  }

  if (remoteAddress === "::1" || remoteAddress === "127.0.0.1") {
    return true;
  }

  if (remoteAddress === "::ffff:127.0.0.1") {
    return true;
  }

  return false;
};

const ensureControlAuthorized = (req: Request, res: Response): boolean => {
  const controlSecret = (process.env.TELEGRAM_CONTROL_SECRET ?? "").trim();
  const headerSecret = (req.header(CONTROL_SECRET_HEADER) ?? "").trim();

  if (controlSecret) {
    if (headerSecret === controlSecret) {
      return true;
    }
    if (isLocalRequest(req)) {
      return true;
    }
    res.status(403).json({
      success: false,
      error: "Unauthorized",
    });
    return false;
  }

  if (isLocalRequest(req)) {
    return true;
  }

  res.status(403).json({
    success: false,
    error: "Unauthorized",
  });
  return false;
};

app.use(cors());
app.use(express.json());

app.post("/api/articles/generate", async (req, res) => {
  const topic = (req.body?.topic as string | undefined)?.trim();
  const publishRaw = req.body?.publish;
  const lengthPresetRaw = req.body?.lengthPreset as LengthPreset | undefined;
  const lengthPreset = isLengthPreset(lengthPresetRaw)
    ? lengthPresetRaw
    : DEFAULT_LENGTH_PRESET;

  const publish = normalizePublishFlag(publishRaw);

  if (!topic) {
    return res.status(400).json({
      success: false,
      error: "Topic is required",
    });
  }

  const runIdCandidate = (req.body?.runId as string | undefined)?.trim();
  const runId = runIdCandidate && runIdCandidate.length > 0
    ? runIdCandidate
    : randomUUID();
  const startedAt = new Date().toISOString();

  console.log(
    `[API] /api/articles/generate received` +
      ` topic="${topic}" publish=${publish} lengthPreset=${lengthPreset} runId=${runId}`
  );

  const crew = createArticleCrew(lengthPreset);

  try {
    await resetRunData();
  } catch (error) {
    console.warn("Failed to reset data directories", error);
  }

  const recorder = await (async () => {
    try {
      return await ProgressRecorder.create({
        dir: progressDir,
        runId,
        topic,
        publish,
        startedAt,
        lengthPreset,
      });
    } catch (error) {
      console.error("Failed to initialise progress recorder", error);
      res.status(500).json({
        success: false,
        error: "Unable to initialise progress tracking",
      });
      return null;
    }
  })();

  if (!recorder) {
    return;
  }

  const acceptHeader = req.headers.accept ?? "";
  const wantsStream = acceptHeader.includes("text/event-stream");

  console.log(
    `[API] Using ${wantsStream ? "SSE" : "JSON"} response for topic="${topic}"`
  );

  const recordEvent = (update: ProgressUpdate): RecordedStageEvent => {
    const event: RecordedStageEvent = {
      ...update,
      timestamp: new Date().toISOString(),
      runId,
    };
    recorder.record(event);
    return event;
  };

  if (wantsStream) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
      if (event === "stage") {
        const payload = data as ProgressUpdate & { timestamp?: string };
        console.log(
          `[API] Stage event ${payload.stage} -> ${payload.status}`,
          payload.data ?? ""
        );
      } else {
        console.log(`[API] Event ${event} dispatched`);
      }
    };

    sendEvent("metadata", {
      runId,
      topic,
      publish,
      startedAt,
      lengthPreset,
    });

    const reporter = (update: ProgressUpdate) => {
      const event = recordEvent(update);
      sendEvent("stage", { ...event, runId });
    };

    const onError = (error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Unexpected server error";
      sendEvent("error", {
        message,
        timestamp: new Date().toISOString(),
        runId,
      });
      console.error("[API] Generation failed", error);
      void recorder.finalize({
        success: false,
        error: message,
      });
      res.end();
    };

    req.on("close", () => {
      if (!res.writableEnded) {
        res.end();
      }
    });

    try {
      const { created, payload, published } = await crew.run(topic, reporter, {
        publish,
        runId,
        lengthPreset,
      });
      const articleId = (created as any)?.data?.id ?? null;
      const completedAt = new Date().toISOString();

      sendEvent("complete", {
        success: true,
        articleId,
        slug: payload.data.slug,
        published,
        strapiResponse: created,
        payload,
        timestamp: new Date().toISOString(),
        runId,
        lengthPreset,
      });

      console.log(
        `[API] Generation completed for topic="${topic}" slug=${payload.data.slug}`
      );

      await recorder.finalize({
        success: true,
        articleId,
        slug: payload.data.slug,
        published,
        payload,
        strapiResponse: created,
        completedAt,
      });

      res.end();
    } catch (error) {
      console.error("Failed to generate article", error);
      onError(error);
    }

    return;
  }

  try {
    const updates: RecordedStageEvent[] = [];

    const { created, payload, published } = await crew.run(
      topic,
      (update) => {
        const event = recordEvent(update);
        updates.push(event);
        console.log(
          `[API] Stage event ${update.stage} -> ${update.status}`,
          update.data ?? ""
        );
      },
      { publish, runId, lengthPreset }
    );

    const articleId = (created as any)?.data?.id ?? null;
    const completedAt = new Date().toISOString();

    console.log(
      `[API] Generation completed for topic="${topic}" slug=${payload.data.slug}`
    );

    await recorder.finalize({
      success: true,
      articleId,
      slug: payload.data.slug,
      published,
      payload,
      strapiResponse: created,
      completedAt,
    });

    return res.json({
      success: true,
      articleId,
      slug: payload.data.slug,
      published,
      strapiResponse: created,
      payload,
      progress: updates,
      runId,
      lengthPreset,
    });
  } catch (error) {
    console.error("Failed to generate article", error);

    const message =
      error instanceof Error ? error.message : "Unexpected server error";

    await recorder.finalize({
      success: false,
      error: message,
    });

    return res.status(500).json({
      success: false,
      error: message,
      runId,
      lengthPreset,
    });
  }
});

app.post("/api/articles/publish", async (req, res) => {
  const payload = req.body?.payload ?? req.body;

  console.log("[API] /api/articles/publish received");

  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    return res.status(400).json({
      success: false,
      error: "Valid payload is required to publish",
    });
  }

  const strapiClient = new StrapiClient();

  try {
    const response = await strapiClient.createArticle(payload);
    const articleId = (response as any)?.data?.id ?? null;

    console.log(`[API] Publish completed articleId=${articleId ?? "unknown"}`);

    return res.json({
      success: true,
      articleId,
      strapiResponse: response,
    });
  } catch (error) {
    console.error("Failed to publish article", error);

    return res.status(500).json({
      success: false,
      error:
        error instanceof Error ? error.message : "Unexpected server error",
    });
  }
});

app.get("/api/articles/progress/latest", async (_req, res) => {
  try {
    const snapshot = await ProgressRecorder.readLatest(progressDir);

    if (!snapshot) {
      res.setHeader("Cache-Control", "no-store");
      return res.json({
        events: [],
      });
    }

    res.setHeader("Cache-Control", "no-store");
    return res.json(snapshot);
  } catch (error) {
    console.error("Failed to read progress snapshot", error);
    return res.status(500).json({
      error: "Unable to read progress snapshot",
    });
  }
});

app.get("/api/telegram/status", (_req, res) => {
  const status = telegramBotManager.getStatus();
  res.json({
    success: true,
    status,
  });
});

app.get("/api/telegram/runs", (req, res) => {
  const limitParam = req.query.limit;
  const limit = typeof limitParam === "string" ? Number(limitParam) : undefined;
  const safeLimit = Number.isFinite(limit) && limit && limit > 0 ? limit : 20;

  const runs = telegramBotManager.listRecentRuns(safeLimit);
  const summary = telegramBotManager.getStatus();

  res.json({
    success: true,
    runs,
    summary,
  });
});

app.get("/api/telegram/runs/:runId/preview", (req, res) => {
  const runId = (req.params.runId ?? "").trim();
  const token = (req.query.token as string | undefined)?.trim();

  if (!runId) {
    return res.status(400).send("Missing runId");
  }

  if (!token) {
    return res.status(400).send("Missing token");
  }

  const run = telegramBotManager.getRunStore().getRun(runId);

  if (!run) {
    return res.status(404).send("Run not found");
  }

  if (run.approvalToken !== token) {
    return res.status(403).send("Invalid token");
  }

  const payload = run.payload as PageArticleCreatePayload | undefined;

  if (!payload || !payload.data) {
    return res.status(404).send("Preview unavailable");
  }

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(renderPreviewPage(run, payload));
});

app.post("/api/telegram/start", async (req, res) => {
  if (!ensureControlAuthorized(req, res)) {
    return;
  }

  try {
    const status = await telegramBotManager.start();
    res.json({
      success: true,
      status,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to start Telegram bot";
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

app.post("/api/telegram/stop", async (req, res) => {
  if (!ensureControlAuthorized(req, res)) {
    return;
  }

  try {
    const status = await telegramBotManager.stop();
    res.json({
      success: true,
      status,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to stop Telegram bot";
    res.status(500).json({
      success: false,
      error: message,
    });
  }
});

app.post("/api/telegram/approve", async (req, res) => {
  if (!ensureControlAuthorized(req, res)) {
    return;
  }

  const payload = req.body as TelegramApprovalPayload | undefined;
  const runId = payload?.runId?.trim();
  const approvalToken = payload?.approvalToken?.trim();
  const action = (payload?.action ?? "approve") as
    | "approve"
    | "reject"
    | "regen";

  if (!runId || !approvalToken) {
    res.status(400).json({
      success: false,
      error: "runId and approvalToken are required",
    });
    return;
  }

  try {
    const run = await telegramBotManager.handleApprovalAction(
      action,
      runId,
      approvalToken
    );

    res.json({
      success: true,
      run,
      action,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Approval failed";
    res.status(400).json({
      success: false,
      error: message,
    });
  }
});

function renderPreviewPage(
  run: TelegramRunRecord,
  payload: PageArticleCreatePayload
): string {
  const data = payload.data ?? ({} as PageArticleCreatePayload["data"]);
  const title = escapeHtml(data.title || run.topic);
  const description = data.description
    ? `<p class="description">${escapeHtml(data.description)}</p>`
    : "";
  const topicCopy = escapeHtml(run.topic);
  const lengthLabel = formatLengthPreset(run.lengthPreset);
  const readingTime = Number.isFinite(data.readingTime)
    ? Math.max(1, Number(data.readingTime))
    : null;
  const readingChip = readingTime ? `<span class="chip">${readingTime} min read</span>` : "";
  const publishChip = data.publishDate
    ? `<span class="chip">Publish date: ${escapeHtml(data.publishDate)}</span>`
    : "";
  const updated = run.updatedAt
    ? new Date(run.updatedAt).toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  const updatedNote = updated
    ? `<p class="meta-note">Last updated ${escapeHtml(updated)}</p>`
    : "";
  const contentHtml = renderContentBlocks(payload);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} · Preview</title>
    <style>
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
        background: #f5f6f9;
        color: #1f2933;
      }

      header {
        background: #111827;
        color: #ffffff;
        padding: 32px 16px;
        text-align: center;
      }

      header h1 {
        margin: 0 auto 8px;
        max-width: 720px;
        font-size: 28px;
        font-weight: 600;
        line-height: 1.3;
      }

      header p.topic {
        margin: 0 auto 16px;
        max-width: 720px;
        font-size: 16px;
        opacity: 0.85;
      }

      .chips {
        display: flex;
        gap: 8px;
        justify-content: center;
        flex-wrap: wrap;
      }

      .chip {
        display: inline-flex;
        align-items: center;
        border-radius: 999px;
        padding: 4px 12px;
        font-size: 13px;
        background: rgba(255, 255, 255, 0.16);
        color: #f9fafb;
      }

      main {
        max-width: 720px;
        margin: -32px auto 48px;
        background: #ffffff;
        border-radius: 16px;
        box-shadow: 0 16px 32px rgba(15, 23, 42, 0.12);
        padding: 32px 24px 48px;
      }

      main h2 {
        margin-top: 40px;
        font-size: 22px;
        font-weight: 600;
      }

      main p {
        line-height: 1.7;
        font-size: 16px;
        margin: 16px 0;
      }

      main p.description {
        font-size: 18px;
        font-weight: 500;
        color: #27303f;
      }

      blockquote {
        margin: 24px 0;
        padding: 16px 24px;
        border-left: 4px solid #2563eb;
        background: #eff6ff;
        color: #1d2b4d;
        font-style: italic;
      }

      blockquote footer {
        margin-top: 12px;
        font-size: 14px;
        font-style: normal;
        color: #1e3a8a;
      }

      .empty {
        margin: 32px 0;
        padding: 24px;
        border-radius: 12px;
        background: #f3f4f6;
        text-align: center;
        color: #6b7280;
      }

      footer.preview-meta {
        max-width: 720px;
        margin: 0 auto 48px;
        padding: 0 24px;
        color: #4b5563;
        font-size: 14px;
        text-align: center;
      }

      .meta-note {
        margin-top: 8px;
        color: #6b7280;
      }
    </style>
  </head>
  <body>
    <header>
      <h1>${title}</h1>
      <p class="topic">${topicCopy}</p>
      <div class="chips">
        <span class="chip">Length: ${escapeHtml(lengthLabel)}</span>
        ${readingChip}
        ${publishChip}
      </div>
    </header>
    <main>
      ${description}
      ${contentHtml}
    </main>
    <footer class="preview-meta">
      <p>
        This preview is generated for review only. Share the link cautiously; it is secured by the approval token.
      </p>
      ${updatedNote}
    </footer>
  </body>
</html>`;
}

function renderContentBlocks(payload: PageArticleCreatePayload): string {
  const blocks = Array.isArray(payload.data?.content) ? payload.data.content : [];

  if (!blocks.length) {
    return '<p class="empty">No content blocks generated yet.</p>';
  }

  const parts = blocks
    .map((block) => {
      if (!block || typeof block !== "object") {
        return "";
      }

      const component = (block as Record<string, unknown>).__component;

      if (component === "story.paragraph") {
        const text = typeof (block as any).text === "string" ? (block as any).text : "";
        if (!text.trim()) {
          return "";
        }
        return `<p>${escapeHtml(text)}</p>`;
      }

      if (component === "story.quote") {
        const quoteText = typeof (block as any).text === "string" ? (block as any).text : "";
        if (!quoteText.trim()) {
          return "";
        }
        const author = typeof (block as any).author === "string" ? (block as any).author.trim() : "";
        const attribution = typeof (block as any).attribution === "string" ? (block as any).attribution.trim() : "";
        let footer = "";
        if (author) {
          const details = attribution ? `${escapeHtml(author)}, ${escapeHtml(attribution)}` : escapeHtml(author);
          footer = `<footer>— ${details}</footer>`;
        }
        return `<blockquote><p>${escapeHtml(quoteText)}</p>${footer}</blockquote>`;
      }

      return "";
    })
    .filter((entry) => entry.length > 0);

  if (!parts.length) {
    return '<p class="empty">No readable content available.</p>';
  }

  return parts.join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatLengthPreset(preset: LengthPreset): string {
  const map: Record<LengthPreset, string> = {
    short: "Short",
    medium: "Medium",
    detailed: "Detailed",
  };

  return map[preset] ?? preset;
}

const port = Number(process.env.PORT ?? 4000);

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
