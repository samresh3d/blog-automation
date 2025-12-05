import { mkdtempSync, rmSync, existsSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import axios from "axios";

import { TelegramRunStore } from "../TelegramRunStore";
import { TelegramService } from "../TelegramService";
import { DEFAULT_LENGTH_PRESET, LengthPreset } from "../../types/LengthPreset";
import { PageArticleCreatePayload } from "../../types/StrapiArticle";
import { ArticleCrew } from "../../workflow/ArticleCrew";

const createTempStore = () => {
  const dir = mkdtempSync(join(tmpdir(), "telegram-service-"));
  const filePath = join(dir, "runs.json");
  return { dir, filePath };
};

const createMockAxios = () => {
  let messageId = 1;
  const sentMessages: Array<{ endpoint: string; payload: any }> = [];
  const post = vi.fn(async (endpoint: string, payload: any) => {
    sentMessages.push({ endpoint, payload });

    if (endpoint === "sendMessage") {
      return {
        data: {
          ok: true,
          result: {
            message_id: messageId++,
            chat: { id: payload.chat_id, type: "private" },
          },
        },
      };
    }

    return {
      data: {
        ok: true,
        result: true,
      },
    };
  });

  const get = vi.fn(async () => ({ data: { ok: true, result: [] } }));

  return { post, get, sentMessages };
};

describe("TelegramService", () => {
  const resources: Array<{ dir: string; store: TelegramRunStore }> = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.STRAPI_BASE_URL = "https://strapi.example.com";
    process.env.STRAPI_TOKEN = "test-token";
  });

  afterEach(async () => {
    for (const entry of resources.splice(0, resources.length)) {
      await entry.store.waitForIdle();
      rmSync(entry.dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
    delete process.env.STRAPI_BASE_URL;
    delete process.env.STRAPI_TOKEN;
  });

  const waitForActiveRuns = async (service: TelegramService) => {
    const start = Date.now();
    const anyService = service as any;
    while ((anyService.activeRuns?.size ?? 0) > 0) {
      if (Date.now() - start > 2_000) {
        throw new Error("Timed out waiting for runs to complete");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  };

  const createService = () => {
    const paths = createTempStore();
    const store = new TelegramRunStore(paths.filePath);
    resources.push({ dir: paths.dir, store });

    const mockAxios = createMockAxios();
    vi.spyOn(axios, "create").mockReturnValue(mockAxios as any);

    const payload: PageArticleCreatePayload = {
      data: {
        title: "Jagannath's Mercy",
        slug: "jagannaths-mercy",
        description: "A story of divine compassion.",
        contentType: "devotion",
        publishDate: new Date().toISOString().slice(0, 10),
        readingTime: 5,
        featured: true,
        imageAlt: "",
        author: undefined,
        featuredImage: undefined as any,
        content: [
          {
            __component: "story.paragraph",
            text: "Lord Jagannath showered grace upon the devotee.",
          },
        ],
        seo: {
          metaTitle: "Jagannath's Mercy",
          metaDescription: "A beautiful tale of the Lord's grace",
          keywords: "Jagannath, devotion",
          canonicalURL: null,
        },
        quotes: [],
      },
    };

    const crewRun = vi.fn(async () => ({
      payload,
      created: null,
      published: false,
    }));

    const createCrewMock = vi.fn((lengthPreset: LengthPreset) => ({
      run: crewRun,
      lengthPreset,
    }));

    const createArticleCrew = (lengthPreset: LengthPreset): ArticleCrew =>
      createCrewMock(lengthPreset) as unknown as ArticleCrew;

    const strapiPublisher = vi.fn(async () => ({ data: { id: 4321 } }));
    const strapiHealthCheck = vi.fn(async () => undefined);
    const approvedDir = join(paths.dir, "approved");

    const service = new TelegramService({
      botToken: "token",
      allowedUserId: "999",
      runStore: store,
      heartbeatIntervalMs: 50,
      pollingTimeoutMs: 100,
      createArticleCrew,
      strapiPublisher,
      strapiHealthCheck,
      approvedPayloadDir: approvedDir,
    });

    return {
      service,
      store,
      payload,
      createCrewMock,
      crewRun,
      strapiPublisher,
      strapiHealthCheck,
      approvedDir,
      mockAxios,
    };
  };

  it("processes an idea and publishes on approval", async () => {
    const {
      service,
      store,
      payload,
      strapiPublisher,
      strapiHealthCheck,
      mockAxios,
      createCrewMock,
      approvedDir,
    } = createService();

    const message = {
      message_id: 101,
      chat: { id: 111, type: "private" },
      date: Math.floor(Date.now() / 1000),
      text: "/newidea Miracles of Lord Jagannath #short",
      from: { id: 999, is_bot: false },
    };

    await (service as any).handleMessage(message);
    await waitForActiveRuns(service);

    expect(strapiHealthCheck).toHaveBeenCalledTimes(1);

    const runsSnapshot = store.listRecent(1);
    expect(runsSnapshot).toHaveLength(1);
    const run = runsSnapshot[0];

    expect(run.status).toBe("awaiting_approval");
    expect(run.approvalToken).toBeTypeOf("string");
    expect(
      mockAxios.sentMessages.filter((entry) => entry.endpoint === "sendMessage").length
    ).toBeGreaterThanOrEqual(2);
    expect(
      mockAxios.sentMessages.some((entry) => entry.endpoint === "deleteMessage")
    ).toBe(true);
    expect(createCrewMock).toHaveBeenCalledWith("short");

    await service.handleApprovalAction("approve", run.runId, run.approvalToken);

    const updated = store.getRun(run.runId);
    expect(updated?.status).toBe("published");
    expect(updated?.strapiArticleId).toBe(4321);
    expect(
      updated?.stageEvents?.some(
        (event) =>
          event.stage === "publish" &&
          event.status === "completed" &&
          event.message === "Publish succeeded"
      )
    ).toBe(true);
    expect(strapiPublisher).toHaveBeenCalledTimes(1);
    expect(strapiHealthCheck.mock.calls.length).toBeGreaterThanOrEqual(2);

    const scriptPath = join(approvedDir, `${run.runId}.curl.sh`);
    const payloadPath = join(approvedDir, `${run.runId}.payload.json`);
    expect(existsSync(scriptPath)).toBe(true);
    expect(existsSync(payloadPath)).toBe(true);
    const scriptContent = readFileSync(scriptPath, "utf8");
    expect(scriptContent).toContain("curl -X POST");
    const payloadContent = readFileSync(payloadPath, "utf8");
    expect(payloadContent).toContain(payload.data.title);
    expect(payloadContent).toContain(payload.data.slug);
  });

  it("requests regeneration using the existing run", async () => {
    const { service, store, mockAxios } = createService();

    const run = store.createRun({
      topic: "Festival of Chandan Yatra",
      chatId: 222,
      lengthPreset: DEFAULT_LENGTH_PRESET,
      publish: false,
    });

    store.updateRunStatus(run.runId, {
      status: "awaiting_approval",
      approvalToken: "token-regen",
      payload: {
        data: {
          title: "Festival of Chandan Yatra",
          slug: "festival-of-chandan-yatra",
          description: "",
          contentType: "devotion",
          publishDate: new Date().toISOString().slice(0, 10),
          readingTime: 4,
          featured: true,
          imageAlt: "",
          content: [],
          featuredImage: undefined,
          seo: null,
          quotes: [],
        },
      },
      messageId: 5,
    });

    const processSpy = vi.spyOn(service as any, "processRun").mockResolvedValue(undefined);

    await service.handleApprovalAction("regen", run.runId, "token-regen");

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(mockAxios.sentMessages.some((entry) => entry.endpoint === "sendMessage")).toBe(true);

    processSpy.mockRestore();
  });

  it("rejects invalid approval tokens", async () => {
    const { service, store } = createService();

    const run = store.createRun({
      topic: "Glories of Mahaprasad",
      chatId: 222,
      lengthPreset: DEFAULT_LENGTH_PRESET,
      publish: false,
    });

    store.updateRunStatus(run.runId, {
      status: "awaiting_approval",
      approvalToken: "correct-token",
    });

    await expect(
      service.handleApprovalAction("approve", run.runId, "wrong-token")
    ).rejects.toThrow("Invalid approval token");
  });

});
