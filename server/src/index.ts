import "dotenv/config";
import express from "express";
import cors from "cors";
import { randomUUID } from "crypto";
import { resolve } from "path";

import { OllamaClient } from "./llm/OllamaClient";
import { StrapiClient } from "./strapi/StrapiClient";
import { TopicPlannerAgent } from "./agents/TopicPlannerAgent";
import { ArticleWriterAgent } from "./agents/ArticleWriterAgent";
import { SEOAgent } from "./agents/SEOAgent";
import { JsonRepairAgent } from "./agents/JsonRepairAgent";
import {
  ArticleCrew,
  ProgressUpdate,
} from "./workflow/ArticleCrew";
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

  const ollamaClient = new OllamaClient({ lengthPreset });
  const strapiClient = new StrapiClient();

  const jsonRepair = new JsonRepairAgent(ollamaClient);
  const topicPlanner = new TopicPlannerAgent(ollamaClient, jsonRepair);
  const articleWriter = new ArticleWriterAgent(ollamaClient, jsonRepair);
  const seoAgent = new SEOAgent(ollamaClient, jsonRepair);

  const crew = new ArticleCrew(
    topicPlanner,
    articleWriter,
    seoAgent,
    strapiClient
  );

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

const port = Number(process.env.PORT ?? 4000);

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
