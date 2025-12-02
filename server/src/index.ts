import "dotenv/config";
import express from "express";
import cors from "cors";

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

const app = express();

app.use(cors());
app.use(express.json());

app.post("/api/articles/generate", async (req, res) => {
  const topic = (req.body?.topic as string | undefined)?.trim();
  const publishRaw = req.body?.publish;

  const publish =
    typeof publishRaw === "string"
      ? publishRaw.toLowerCase() === "true"
      : Boolean(publishRaw);

  if (!topic) {
    return res.status(400).json({
      success: false,
      error: "Topic is required",
    });
  }

  const ollamaClient = new OllamaClient();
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

  const acceptHeader = req.headers.accept ?? "";
  const wantsStream = acceptHeader.includes("text/event-stream");

  if (wantsStream) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const reporter = (update: ProgressUpdate) => {
      sendEvent("stage", {
        ...update,
        timestamp: new Date().toISOString(),
      });
    };

    const onError = (error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Unexpected server error";
      sendEvent("error", {
        message,
        timestamp: new Date().toISOString(),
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
      });
      const articleId = (created as any)?.data?.id ?? null;

      sendEvent("complete", {
        success: true,
        articleId,
        slug: payload.data.slug,
        published,
        strapiResponse: created,
        payload,
        timestamp: new Date().toISOString(),
      });

      res.end();
    } catch (error) {
      console.error("Failed to generate article", error);
      onError(error);
    }

    return;
  }

  try {
    const updates: Array<ProgressUpdate & { timestamp: string }> = [];

    const { created, payload, published } = await crew.run(
      topic,
      (update) => {
      updates.push({ ...update, timestamp: new Date().toISOString() });
      },
      { publish }
    );

    const articleId = (created as any)?.data?.id ?? null;

    return res.json({
      success: true,
      articleId,
      slug: payload.data.slug,
      published,
      strapiResponse: created,
      payload,
      progress: updates,
    });
  } catch (error) {
    console.error("Failed to generate article", error);

    return res.status(500).json({
      success: false,
      error:
        error instanceof Error ? error.message : "Unexpected server error",
    });
  }
});

app.post("/api/articles/publish", async (req, res) => {
  const payload = req.body?.payload ?? req.body;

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

const port = Number(process.env.PORT ?? 4000);

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});
